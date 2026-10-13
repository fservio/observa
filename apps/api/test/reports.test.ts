import {expect,it} from 'vitest';
import {testDatabase} from './database';
import {generateReport} from '../src/reports';
import {createSession,sessionCookie} from '../src/auth';
import worker from '../src/index';
it('reports only authenticated tenant data in the selected period, excluding dismissed and merged records',async()=>{
 const {env,sqlite}=testDatabase();try{
  sqlite.exec("INSERT INTO mentions(id,tenant_id,title,content,content_hash,channel,status,captured_at,classification_kind,relevance_score,classification_status,municipality) VALUES ('own','a','Água','Texto','a','web','new',CURRENT_TIMESTAMP,'complaint',0.9,'completed','Teresina'),('foreign','b','Outra','Texto','b','web','new',CURRENT_TIMESTAMP,'complaint',0.9,'completed','Segredo'),('old','a','Antiga','Texto','c','web','new','2020-01-01','complaint',0.9,'completed','Antiga'),('bad','a','Descartada','Texto','d','web','dismissed',CURRENT_TIMESTAMP,'complaint',0.9,'completed','Inválida'); INSERT INTO cases(id,tenant_id,title,category,severity,status,municipality,created_at) VALUES('ok','a','Caso atual','Água','P1','open','Teresina',CURRENT_TIMESTAMP),('bad','a','Caso inválido','Água','P1','dismissed','Teresina',CURRENT_TIMESTAMP),('other','b','Caso secreto','Água','P1','open','Segredo',CURRENT_TIMESTAMP),('old','a','Caso antigo','Água','P1','open','Teresina','2020-01-01');");
  const report=await generateReport(env,'a','7','executive');expect(report.sections[0].rows[0]).toEqual(['Menções monitoradas',1]);expect(report.sections[0].rows[1]).toEqual(['Reclamações relevantes',1]);expect(JSON.stringify(report)).not.toContain('Segredo');expect(JSON.stringify(report)).not.toContain('Antiga');
  const territory=await generateReport(env,'a','7','territory');expect(territory.sections[0].rows).toEqual([['Não informado','Teresina',1,1,0]]);
  const critical=await generateReport(env,'a','7','critical');expect(critical.sections.at(-1)?.rows).toHaveLength(1);expect(critical.sections.at(-1)?.rows[0][0]).toBe('Caso atual');expect(critical.sections[0].rows[3][1]).toBeNull();
  const unauth=await worker.fetch(new Request('https://app.example/api/reports'),env);expect(unauth.status).toBe(401);
  const token=await createSession(env,'user-a');const response=await worker.fetch(new Request('https://app.example/api/reports?days=7&kind=executive',{headers:{Cookie:sessionCookie(token,env)}}),env);expect(response.status).toBe(200);expect(response.headers.get('Cache-Control')).toBe('no-store');
  await expect(generateReport(env,'a','2','executive')).rejects.toThrow('válidos');await expect(generateReport(env,'a','7','anything')).rejects.toThrow('válidos');
 }finally{sqlite.close();}
});
it('returns explicit empty reports and all municipalities rather than the dashboard top ten',async()=>{
 const {env,sqlite}=testDatabase();try{
  const empty=await generateReport(env,'a','30','critical');expect(empty.sections.at(-1)?.rows).toEqual([]);
  for(let i=0;i<15;i++)sqlite.prepare("INSERT INTO mentions(id,tenant_id,content,content_hash,channel,municipality) VALUES(?,'a','Texto',?,'web',?)").run('m'+i,'hash'+i,'Cidade '+i);
  const report=await generateReport(env,'a','30','territory');expect(report.sections[0].rows).toHaveLength(15);
 }finally{sqlite.close();}
});
