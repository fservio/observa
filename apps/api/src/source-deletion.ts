import type {Env} from './types';
import {HttpError} from './http';
import {refreshRun} from './jobs';
export async function deleteSource(env:Env,tenantId:string,sourceId:string,userId:string){
 const source=await env.DB.prepare('SELECT id,name,base_url,deleted_at FROM sources WHERE id=? AND tenant_id=?').bind(sourceId,tenantId).first<{id:string;name:string;base_url:string|null;deleted_at:string|null}>();
 if(!source)throw new HttpError(404,'Fonte não encontrada.');
 const runs=await env.DB.prepare("SELECT DISTINCT run_id FROM work_jobs WHERE tenant_id=? AND source_id=? AND kind='collect_source' AND run_id IS NOT NULL").bind(tenantId,sourceId).all<{run_id:string}>();
 await env.DB.batch([
  env.DB.prepare(`INSERT INTO audit_logs(id,tenant_id,user_id,action,entity_type,entity_id,metadata_json)
   SELECT ?,tenant_id,?,'source.deleted','source',id,json_object('name',name,'url',base_url,'previousStatus',status,'historyPreserved',1)
   FROM sources WHERE id=? AND tenant_id=? AND deleted_at IS NULL`).bind(crypto.randomUUID(),userId,sourceId,tenantId),
  env.DB.prepare("UPDATE sources SET deleted_at=COALESCE(deleted_at,CURRENT_TIMESTAMP),status='paused',credential_ref=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind(sourceId,tenantId),
  env.DB.prepare('DELETE FROM integration_credentials WHERE source_id=? AND tenant_id=?').bind(sourceId,tenantId),
  env.DB.prepare("UPDATE work_jobs SET state='completed',lease_token=NULL,lease_until=NULL,last_error='Coleta cancelada: fonte excluída.',updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND source_id=? AND kind='collect_source' AND state IN ('pending','dispatched','processing')").bind(tenantId,sourceId),
 ]);
 for(const r of runs.results)await refreshRun(env,r.run_id,tenantId);
 return {deleted:true,historyPreserved:true};
}
