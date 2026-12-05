import { efficiencySnapshot } from "../src/efficiency";
import { expect, it, vi } from 'vitest';
import { testDatabase } from './database';
import { getDashboardSummary } from '../src/data';
import worker from '../src/index';
import { createSession, sessionCookie } from '../src/auth';

it('filters all BI aggregates and linked cases without duplicates or cross-tenant data', async () => {
  const {env, sqlite} = testDatabase();
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  try {
    const insert = sqlite.prepare(`INSERT INTO mentions(id,tenant_id,content,content_hash,channel,territory,category,municipality,severity,classification_kind,relevance_score)
      VALUES(?,?,'Texto',?,?,?,?,'Teresina','P1','complaint',.9)`);
    insert.run('one','a','one','web','Sul','Água'); insert.run('two','a','two','web','Sul','Água');
    insert.run('three','a','three','instagram','Norte','Esgoto'); insert.run('foreign','b','foreign','web','Sul','Segredo');
    sqlite.exec(`INSERT INTO cases(id,tenant_id,title,category,severity) VALUES('case-a','a','Caso A','Água','P1'),('case-b','a','Caso B','Esgoto','P2'),('foreign','b','Segredo','Água','P1');
      INSERT INTO case_mentions(case_id,mention_id) VALUES('case-a','one'),('case-a','two'),('case-b','three'),('foreign','foreign');`);
    const data = await getDashboardSummary(env,'a','7',{channel:'web',territory:'Sul',category:'Água'});
    expect(data.kpis).toMatchObject({mentions:2, relevantMentions:2, criticalOpen:1, activeClusters:1});
    expect(data.severities).toEqual([{label:'P1',value:1}]);
    expect(data.channels).toEqual([{label:'web',value:2}]);
    expect(data.categories).toEqual([{label:'Água',value:2}]);
    expect(data.territories).toEqual([{label:'Sul',value:2}]);
    expect(data.municipalities[0].mentions).toBe(2);
    expect(data.timeline.reduce((sum,row)=>sum+row.mentions,0)).toBe(2);
    expect(data.filterOptions.channels).toEqual(['instagram','web']);
    expect(JSON.stringify(data)).not.toContain('Segredo');
    expect(fetcher).not.toHaveBeenCalled();
    const empty = await getDashboardSummary(env,'a','7',{channel:"web' OR 1=1 --"});
    expect(empty.kpis.mentions).toBe(0); expect(empty.kpis.criticalOpen).toBe(0); expect(empty.pressureClusters).toEqual([]);
    await expect(getDashboardSummary(env,'a','7',{category:'x'.repeat(201)})).rejects.toThrow('inválido');
  } finally { sqlite.close(); vi.unstubAllGlobals(); }
});

it('normalizes absent labels, excludes merged cases and keeps all municipalities', async () => {
  const {env,sqlite}=testDatabase();
  try {
    for(let i=0;i<15;i++) sqlite.prepare("INSERT INTO mentions(id,tenant_id,content,content_hash,channel,municipality,territory) VALUES(?,'a','Texto',?,'web',?,?)")
      .run('m'+i,'m'+i,i<2?'null':'Cidade '+i,i<2?'null':null);
    sqlite.exec(`INSERT INTO cases(id,tenant_id,title,category,severity) VALUES('original','a','Original','Água','P1'),('merged','a','Fundido','Água','P1'); UPDATE cases SET merged_into='original' WHERE id='merged';`);
    const data = await getDashboardSummary(env,'a','30');
    expect(data.municipalities).toHaveLength(14); expect(data.municipalities.find(row=>row.label==='Não identificado')?.mentions).toBe(2);
    expect(data.kpis.activeClusters).toBe(1); expect(data.kpis.criticalOpen).toBe(1);
    expect(data.municipalities.every(row => !row.hasPressureSignal)).toBe(true);
    expect(data.quality.pendingClassifications).toBe(15);
    expect(data.territories).toEqual([{label:'Não identificado',value:15}]);
    expect((await getDashboardSummary(env,'a','30',{territory:'Não identificado',category:'Não classificado'})).kpis.mentions).toBe(15);
  } finally { sqlite.close(); }
});

it('protects the dashboard endpoint, disables shared caching and accepts filters', async () => {
  const {env,sqlite}=testDatabase();
  try {
    expect((await worker.fetch(new Request('https://app.example/api/dashboard'),env)).status).toBe(401);
    const token=await createSession(env,'user-a');
    const rejected=await worker.fetch(new Request('https://app.example/api/dashboard?expectedTenant=b',{headers:{Cookie:sessionCookie(token,env)}}),env);
    expect(rejected.status).toBe(403);
    expect(await rejected.json()).toMatchObject({error:'dashboard_session_changed'});
    const r=await worker.fetch(new Request('https://app.example/api/dashboard?days=7&channel=instagram&expectedTenant=a',{headers:{Cookie:sessionCookie(token,env)}}),env);
    expect(r.status).toBe(200); expect(r.headers.get('Cache-Control')).toBe('no-store');
    expect(await r.json()).toMatchObject({periodDays:7,filters:{channel:'instagram'},kpis:{mentions:0}});
  } finally {sqlite.close();}
});

it('shows current municipal pressure without linking a case and separates statewide mentions', async () => {
  const {env, sqlite} = testDatabase();
  try {
    sqlite.exec(`INSERT INTO mentions(id,tenant_id,content,content_hash,channel,municipality,municipality_code,municipality_key,
      territory,category_code,classification_kind,relevance_score,classification_status,published_at,captured_at)
      VALUES
      ('complaint','a','Relato','one','web','Parnaíba','2207702','ibge:2207702',NULL,'water_outage','complaint',.9,'completed',datetime('now','-15 minutes'),datetime('now','-5 minutes')),
      ('pending','a','Em análise','two','web','Cocal','2202703','ibge:2202703',NULL,NULL,NULL,NULL,'pending',datetime('now','-15 minutes'),datetime('now','-5 minutes')),
      ('state','a','Tarifa','three','web',NULL,NULL,'unknown','Piauí','billing','news',.9,'completed',datetime('now','-15 minutes'),datetime('now','-5 minutes')),
      ('unknown','a','Sem identificação','four','web',NULL,NULL,'unknown',NULL,'water_outage','complaint',.9,'completed',datetime('now','-15 minutes'),datetime('now','-5 minutes')),
      ('foreign','b','Outra organização','five','web','Cocal','2202703','ibge:2202703',NULL,'water_outage','complaint',.9,'completed',datetime('now','-15 minutes'),datetime('now','-5 minutes'));`);
    const summary = await getDashboardSummary(env, 'a', '30');
    expect(summary.kpis.activeClusters).toBe(0);
    expect(summary.pressureClusters).toEqual([]);
    expect(summary.municipalities).toEqual(expect.arrayContaining([
      expect.objectContaining({label:'Parnaíba',hasPressureSignal:true,pressureScore:7,geographicScope:'municipal'}),
      expect.objectContaining({label:'Cocal',hasPressureSignal:false,pendingClassifications:1,geographicScope:'municipal'}),
      expect.objectContaining({label:'Piauí (abrangência estadual)',mentions:1,hasPressureSignal:false,geographicScope:'statewide'}),
      expect.objectContaining({label:'Não identificado',mentions:1,hasPressureSignal:false,geographicScope:'unresolved'}),
    ]));
  } finally {sqlite.close();}
});

it('keeps excluded, dismissed and territorial decisions out of the active processing queue',async()=>{
  const {env,sqlite}=testDatabase();
  try {
    sqlite.exec(`INSERT INTO mentions(id,tenant_id,content,content_hash,channel,municipality_code,status) VALUES
      ('excluded','a','texto','x','web','2202703','new'),('unlocated','a','texto','y','web','2202703','new'),
      ('discard','a','texto','z','web',NULL,'dismissed'),('waiting','a','texto','w','web','2207702','new');
      INSERT INTO historical_recovery_items(tenant_id,mention_id,position,content_hash,state,outcome,source_mode) VALUES
      ('a','excluded',1,'x','ineligible','public_origin_or_terms','radar'),
      ('a','unlocated',2,'y','review','territory_unconfirmed','radar');`);
    const data=await getDashboardSummary(env,'a','7');
    expect(data.quality.pendingClassifications).toBe(1);
    expect(data.municipalities.find(city=>city.ibgeCode==='2202703')?.pendingClassifications).toBe(0);
    const window=(await efficiencySnapshot(env,'a',Date.now()+1000)).windows[0]!;
    expect(window.mentions).toMatchObject({total:4,pending:1,ineligible:1,evidence:1,territory:1,dismissed:1,failed:0});
  } finally{sqlite.close();}
});
