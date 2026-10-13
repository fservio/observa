import {expect,it,vi} from 'vitest';
import {testDatabase} from './database';
import {listMentions,getDashboardSummary} from '../src/data';
import {recoverClassificationJobs} from '../src/jobs';
import {classifyStoredMention} from '../src/classification-service';
it('keeps dismissed extraction false positives out of monitoring, indicators and AI recovery',async()=>{
 const {env,sqlite}=testDatabase();try{
  sqlite.exec("INSERT INTO mentions(id,tenant_id,title,content,content_hash,channel,status,classification_status,classification_kind,relevance_score,severity) VALUES('bad','a','Pesquisa','Conteúdo contaminado','bad','web','dismissed','pending','complaint',0.99,'P1'),('good','a','Água','Matéria correta','good','web','new','pending',NULL,NULL,NULL);");
  sqlite.exec("INSERT INTO cases(id,tenant_id,title,category,severity,status) VALUES('case-bad','a','Caso inválido','Outros','P1','dismissed');");
  expect(await listMentions(env,'a',null)).toMatchObject([{id:'good'}]);
  const dashboard=await getDashboardSummary(env,'a',null);expect(dashboard.kpis.mentions).toBe(1);expect(dashboard.kpis.relevantMentions).toBe(0);expect(dashboard.kpis.highRiskMentions).toBe(0);expect(dashboard.severities).toEqual([]);
  await recoverClassificationJobs(env,'a');expect(sqlite.prepare('SELECT mention_id FROM work_jobs').all()).toEqual([{mention_id:'good'}]);
  const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);await expect(classifyStoredMention(env,'a','bad',null)).rejects.toThrow('descartada');expect(fetcher).not.toHaveBeenCalled();
 }finally{sqlite.close();vi.unstubAllGlobals();}
});
