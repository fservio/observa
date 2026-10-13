import {expect,it,vi,afterEach} from 'vitest';
import {testDatabase} from './database';
import {collectSource} from '../src/collectors';
import {collectOpenAISearch,piauiSearchContext,searchReferences} from '../src/collectors/openai-search';
import {listWebDiscoveries} from '../src/web-discoveries';
import {hasPiauiEvidence,searchableArticleUrl} from '../src/collectors/direct-web';
import type {CollectionSource} from '../src/types';
afterEach(()=>vi.unstubAllGlobals());
it('prioritizes cited news and skips files and index pages before fetching',()=>{
  const refs=searchReferences([{type:'web_search_call',status:'completed',action:{sources:[{url:'https://portal.example/background'}]}},{type:'message',content:[{annotations:[{type:'url_citation',url:'https://portal.example/noticia'}]}]}]);
  expect([...refs.keys()][0]).toBe('https://portal.example/noticia');
  expect(searchableArticleUrl('https://portal.example/lei.pdf')).toBe(false);
  expect(searchableArticleUrl('https://portal.example/comunicados/')).toBe(false);
  expect(searchableArticleUrl('https://portal.example/comunicados/falta-de-agua')).toBe(true);
});
it('recognizes official municipality plus PI while keeping ambiguous names out',()=>{
  expect(hasPiauiEvidence('Oeiras (PI): sem água nos bairros.',['Oeiras'])).toBe(true);
  expect(hasPiauiEvidence('Oeiras em Portugal: moradores sem água.',['Oeiras'])).toBe(false);
  expect(hasPiauiEvidence('Teresina enfrenta falta de água.',[])).toBe(true);
});
function fixture(){
  const db=testDatabase();db.env.OPENAI_API_KEY='fixture-key';
  db.sqlite.exec(`INSERT INTO sources(id,tenant_id,type,provider,name,config_json) VALUES('s','a','website','openai','Busca','{"automatic":true,"dailyRequests":3}');
    INSERT INTO collection_runs(id,tenant_id,trigger_type) VALUES('r','a','manual'),('r2','a','scheduled');
    INSERT INTO monitoring_terms(id,tenant_id,term,channels_json) VALUES('term','a','sem água','["web"]');`);
  return db;
}
function result(urls:string[]){return Response.json({status:'completed',usage:{input_tokens:120,output_tokens:50},output:[
  {type:'web_search_call',status:'completed',action:{sources:urls.map(url=>({url,title:'Título da busca'}))}},
  {type:'message',content:[{type:'output_text',text:'Resumo fabricado sem água no Piauí.'}]},
]});}
function article(body:string){return new Response(`<html><h1>Matéria original</h1><article><div class="entry-content"><p>${body.repeat(5)}</p></div></article><aside><h2>Últimas notícias</h2><p>Moradores sem água no Piauí.</p></aside></html>`);}

it('reads original bodies, filters before classification, reuses the same search on continuation and audits provenance',async()=>{
  const {env,sqlite}=fixture();let searches=0;
  try{
    vi.stubGlobal('fetch',vi.fn(async(url:string,init:RequestInit)=>{
      if(url.includes('api.openai.com')){searches++;const body=JSON.parse(init.body as string);expect(body.tools[0].user_location.region).toBe('Piauí');expect(JSON.parse(body.input).geography.totalMunicipalities).toBe(224);return result(['https://portal.example/agua','https://portal.example/politica','https://portal.example/outro-estado']);}
      if(url.endsWith('/agua'))return article('No Piauí, moradores estão sem água e pedem esclarecimentos sobre a interrupção do abastecimento. ');
      if(url.endsWith('/politica'))return article('Os candidatos discutiram as eleições e os resultados da pesquisa no encontro realizado nesta segunda-feira. ');
      return article('Moradores de uma cidade da Bahia estão sem água e relatam transtornos para realizar as atividades de casa. ');
    }));
    const first=await collectSource(env,'a','s','r');expect(first.created).toBe(1);
    const mention=sqlite.prepare('SELECT * FROM mentions').get();expect(mention?.title).toBe('Matéria original');expect(mention?.content).not.toContain('Resumo fabricado');expect(mention?.content).not.toContain('Últimas notícias');expect(mention?.municipality).toBeNull();expect(mention?.published_at).toBeNull();
    expect(sqlite.prepare('SELECT COUNT(*) n FROM work_jobs').get()?.n).toBe(1);
    expect(sqlite.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='discovery.auto_accepted'").get()?.n).toBe(1);
    expect((await listWebDiscoveries(env,'a')).map(row=>row.canonical_url)).toEqual(['https://portal.example/outro-estado']);
    expect((await collectSource(env,'a','s','r')).created).toBe(0);expect(searches).toBe(1);
    expect((await collectSource(env,'a','s','r2')).created).toBe(0);expect(searches).toBe(2);
  }finally{sqlite.close();}
});

it('rotates public municipalities without sending internal cases or incidents',async()=>{
  const {env,sqlite}=fixture();try{
    sqlite.exec(`INSERT INTO cases(id,tenant_id,title,category,severity,municipality_code) VALUES('ca','a','Privado','Falta de água','P1','2211001'),('cb','b','Segredo','Segredo','P1','2207702');
      INSERT INTO operational_incidents(id,tenant_id,title,incident_type,municipality,municipality_code,status,started_at,created_by) VALUES('ia','a','Nota interna','Manutenção','Teresina','2211001','confirmed',CURRENT_TIMESTAMP,'user-a');`);
    const a=await piauiSearchContext(env,0,8),b=await piauiSearchContext(env,1,8);
    expect(a.totalMunicipalities).toBe(224);expect(a.rotatingMunicipalities.some(city=>b.rotatingMunicipalities.includes(city))).toBe(false);
    expect(a).not.toHaveProperty('activeTopics');expect(JSON.stringify(a)).not.toMatch(/Segredo|Privado|Nota interna/u);
  }finally{sqlite.close();}
});

it('never buys a repeated failed search in the same automatic routine',async()=>{
  const {env,sqlite}=fixture();try{
    vi.stubGlobal('fetch',vi.fn(async()=>new Response('private error body',{status:429})));
    const source=sqlite.prepare('SELECT * FROM sources WHERE id=\'s\'').get() as unknown as CollectionSource;
    const terms=(await env.DB.prepare('SELECT * FROM monitoring_terms').all()).results as any;
    await expect(collectOpenAISearch(env,source,terms,'r')).rejects.toThrow('HTTP 429');
    await expect(collectOpenAISearch(env,source,terms,'r')).rejects.toThrow('já foi tentada');
    expect(fetch).toHaveBeenCalledTimes(1);expect(JSON.stringify(sqlite.prepare('SELECT * FROM collection_usage').all())).not.toContain('private error body');
  }finally{sqlite.close();}
});

it('rejects redirects outside the cited host and drains more than one batch without another search',async()=>{
  const {env,sqlite}=fixture();let searches=0;let reads=0;try{
    sqlite.exec("UPDATE sources SET config_json='{\"automatic\":true,\"maxCandidates\":30}' WHERE id='s'");
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
      if(url.includes('api.openai.com')){searches++;return result(Array.from({length:20},(_,i)=>'https://portal.example/'+i));}
      reads++;
      if(url.endsWith('/0'))return new Response('',{status:302,headers:{location:'http://127.0.0.1/private'}});
      expect(url.startsWith('https://portal.example/')).toBe(true);
      return article('Moradores sem água no Piauí aguardam a conclusão dos reparos e informam dificuldades com o abastecimento. ');
    }));
    const first=await collectSource(env,'a','s','r');expect(first.pending).toBeGreaterThan(0);expect(reads).toBeLessThanOrEqual(16);
    await collectSource(env,'a','s','r');expect(searches).toBe(1);
    expect(sqlite.prepare('SELECT COUNT(*) n FROM mentions').get()?.n).toBe(19);
  }finally{sqlite.close();}
});
