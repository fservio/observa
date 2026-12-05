import { claimMeteredDispatch, meteredEnvironment } from "./finops/dispatch";
import type { Env } from "./types";

export const isManagedInstagram = (id?: string) => id?.startsWith("instagram-managed:") === true;
export const managedInstagramAllowed = (env: Env) => env.APP_ENV === "production" && meteredEnvironment(env);
const reserveMicros = 50_000;

export async function scheduleManagedInstagram(env: Env, tenantId: string, recovery=false) {
  if (!managedInstagramAllowed(env)) return {queued:0};
  const day = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const prefix = (recovery?"instagram-managed:recovery:":"instagram-managed:") + day + ":";
  const retryable = ` AND s.status='error' AND p.mode='running'
    AND EXISTS (SELECT 1 FROM work_jobs prev JOIN collection_usage u ON u.tenant_id=prev.tenant_id
      AND u.run_id=prev.run_id AND u.source_id=prev.source_id AND u.provider='scrapfly'
      WHERE prev.tenant_id=s.tenant_id AND prev.source_id=s.id AND prev.state='failed'
      AND prev.id LIKE 'instagram-managed:%' AND prev.created_at>=datetime('now','-7 days')
      AND json_extract(u.metadata_json,'$.httpStatus')=200 AND json_extract(u.metadata_json,'$.outcome')='success')
    AND NOT EXISTS (SELECT 1 FROM work_jobs w WHERE w.tenant_id=s.tenant_id AND w.source_id=s.id AND
      (w.state IN ('pending','processing','dispatched') OR (w.id LIKE 'instagram-managed:recovery:%' AND w.created_at>=datetime('now','-7 days'))))`;
  let queued=0;
  const rows = await env.DB.prepare(`SELECT s.id FROM sources s
    JOIN managed_instagram_program p ON p.tenant_id=s.tenant_id
    JOIN shared_scrapfly_credentials k ON k.tenant_id=s.tenant_id
    WHERE s.tenant_id=?1 AND s.type='instagram' AND s.provider='scrapfly' AND s.deleted_at IS NULL
      AND s.status IN ('active','error') AND (p.mode='running' OR (p.mode='pilot' AND p.pilot_source_id=s.id))
      AND NOT EXISTS(SELECT 1 FROM work_jobs w WHERE w.id=?2||s.id)
      AND (p.mode<>'pilot' OR NOT EXISTS(SELECT 1 FROM work_jobs previous
        WHERE previous.tenant_id=s.tenant_id AND previous.source_id=s.id AND previous.id LIKE 'instagram-managed:%'))
      AND NOT EXISTS(SELECT 1 FROM finops_meter_entries m WHERE m.tenant_id=s.tenant_id
        AND m.service='external_api' AND m.request_id=?2||s.id)
    ${recovery?retryable:""} ORDER BY s.last_collected_at,s.id LIMIT ${recovery?25:2}`).bind(tenantId,prefix).all<{id:string}>();
  for (const source of rows.results) {
    const id = prefix + source.id;
    const results=await env.DB.batch([
      env.DB.prepare(`INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
        SELECT p.tenant_id,'external_api',?1,?2,q.cents_per_usd,'PTAX:'||q.quote_day,'managed-instagram-2-requests'
        FROM managed_instagram_program p JOIN tenants t ON t.id=p.tenant_id AND t.status='active'
        JOIN sources s ON s.id=?3 AND s.tenant_id=p.tenant_id AND s.deleted_at IS NULL
          AND s.type='instagram' AND s.provider='scrapfly' AND s.status IN ('active','error')
        JOIN shared_scrapfly_credentials k ON k.tenant_id=p.tenant_id
        CROSS JOIN finops_monthly_balance b CROSS JOIN finops_active_ptax q
        WHERE p.tenant_id=?4 AND (p.mode='running' OR (p.mode='pilot' AND p.pilot_source_id=s.id))
          AND (b.used_cents+(?2*q.cents_per_usd+999999)/1000000)*100<=b.cap_cents*90
        ${recovery?retryable:""} ON CONFLICT(tenant_id,service,request_id) DO NOTHING`).bind(id,reserveMicros,source.id,tenantId),
      env.DB.prepare(`INSERT OR IGNORE INTO collection_runs (id,tenant_id,trigger_type,status,source_count)
        SELECT ?1,?2,'scheduled','queued',1 WHERE changes()=1`).bind(id,tenantId),
      env.DB.prepare(`INSERT OR IGNORE INTO work_jobs(id,tenant_id,kind,run_id,source_id,trigger_type)
        SELECT id,tenant_id,'collect_source',id,?3,'scheduled' FROM collection_runs
        WHERE id=?1 AND tenant_id=?2 AND changes()=1`).bind(id,tenantId,source.id),
    ]);
    queued+=Number(results[2]?.meta.changes??0);
  }
  return {queued};
}

export async function reserveDiscoveredInstagramRead(env: Env, tenantId: string, sourceId: string, jobId: string) {
  if (!managedInstagramAllowed(env)) return false;
  await env.DB.prepare(`INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
    SELECT p.tenant_id,'external_api',?1,?2,q.cents_per_usd,'PTAX:'||q.quote_day,'managed-instagram-2-requests'
    FROM managed_instagram_program p JOIN tenants t ON t.id=p.tenant_id AND t.status='active'
    JOIN sources s ON s.id=?3 AND s.tenant_id=p.tenant_id AND s.deleted_at IS NULL
      AND s.provider='scrapfly' AND s.type='instagram' AND s.status IN ('active','error')
    JOIN shared_scrapfly_credentials k ON k.tenant_id=p.tenant_id
    JOIN managed_web_program web ON web.tenant_id=p.tenant_id AND web.enabled=1
    JOIN work_jobs w ON w.id=?1 AND w.tenant_id=p.tenant_id AND w.state='processing'
    CROSS JOIN finops_monthly_balance b CROSS JOIN finops_active_ptax q
    WHERE p.tenant_id=?4 AND (p.mode='running' OR (p.mode='pilot' AND p.pilot_source_id=s.id))
      AND (b.used_cents+(?2*q.cents_per_usd+999999)/1000000)*100<=b.cap_cents*90
    ON CONFLICT(tenant_id,service,request_id) DO NOTHING`).bind(jobId,reserveMicros,sourceId,tenantId).run();
  return Boolean(await env.DB.prepare(`SELECT 1 FROM finops_meter_entries m
    JOIN finops_obligations o ON o.id='meter:'||m.id AND o.tenant_id=m.tenant_id AND o.state='reserved'
    LEFT JOIN finops_meter_dispatches d ON d.meter_id=m.id
    WHERE m.tenant_id=? AND m.service='external_api' AND m.request_id=? AND d.meter_id IS NULL`)
    .bind(tenantId,jobId).first());
}

export async function beginManagedInstagram(env: Env, tenantId: string, sourceId: string, jobId: string) {
  const approved = await env.DB.prepare(`SELECT 1 FROM managed_instagram_program p
    JOIN shared_scrapfly_credentials c ON c.tenant_id=p.tenant_id
    WHERE p.tenant_id=? AND (p.mode='running' OR (p.mode='pilot' AND p.pilot_source_id=?))`)
    .bind(tenantId,sourceId).first();
  if (!managedInstagramAllowed(env) || !approved) throw new Error("Instagram não habilitado para esta execução.");
  await claimMeteredDispatch(env,tenantId,"external_api",jobId);
}

export async function closeManagedInstagram(env: Env, tenantId: string, jobId: string) {
  await env.DB.prepare(`UPDATE finops_obligations SET state=CASE WHEN EXISTS(
      SELECT 1 FROM finops_meter_dispatches d JOIN finops_meter_entries m ON m.id=d.meter_id
      WHERE m.tenant_id=?1 AND m.service='external_api' AND m.request_id=?2
    ) THEN 'uncertain' ELSE 'released' END, cents=CASE WHEN EXISTS(
      SELECT 1 FROM finops_meter_dispatches d JOIN finops_meter_entries m ON m.id=d.meter_id
      WHERE m.tenant_id=?1 AND m.service='external_api' AND m.request_id=?2
    ) THEN cents ELSE 0 END,recorded_ms=CAST(unixepoch('subsec')*1000 AS INTEGER)
    WHERE tenant_id=?1 AND state='reserved' AND id=(SELECT 'meter:'||id FROM finops_meter_entries
      WHERE tenant_id=?1 AND service='external_api' AND request_id=?2)`).bind(tenantId,jobId).run();
  await env.DB.prepare(`UPDATE managed_instagram_program SET mode='paused' WHERE tenant_id=?1
    AND EXISTS(SELECT 1 FROM collection_usage u WHERE u.tenant_id=?1 AND u.run_id=?2 AND u.provider='scrapfly' AND u.request_count>0 AND (
      json_extract(u.metadata_json,'$.httpStatus') IN (401,402,403,429)
    ))`).bind(tenantId,jobId).run();
}
