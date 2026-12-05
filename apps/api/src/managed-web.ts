import { PRICE_VERSION, TEXT_MODEL } from "./ai-core/config";
import { claimMeteredDispatch, meteredEnvironment } from "./finops/dispatch";
import type { Env } from "./types";

export const isManagedWeb = (id?: string) => id?.startsWith("web-managed:") === true;
export const managedWebAllowed = (env: Env) => env.APP_ENV === "production" && meteredEnvironment(env);
const searchReserveMicros = 100_000;

export async function scheduleManagedWeb(env: Env, tenantId: string) {
  if (!managedWebAllowed(env)) return;
  const day = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const prefix = "web-managed:" + day + ":";
  const rows = await env.DB.prepare(`SELECT s.id,s.provider FROM sources s JOIN managed_web_program p ON p.tenant_id=s.tenant_id AND p.enabled=1
    WHERE s.tenant_id=?1 AND s.deleted_at IS NULL AND s.status IN ('active','error')
      AND ((s.provider='direct' AND s.type='news_portal' AND s.base_url LIKE 'https://%') OR (s.provider='openai' AND s.type='website'))
      AND (s.provider<>'openai' OR EXISTS(SELECT 1 FROM finops_monthly_balance b CROSS JOIN finops_active_ptax q
        WHERE (b.used_cents+(100000*q.cents_per_usd+999999)/1000000)*100<=b.cap_cents*90))
      AND NOT EXISTS(SELECT 1 FROM work_jobs w WHERE w.id=?2||s.id)
    ORDER BY (s.provider='openai') DESC,s.last_collected_at,s.id LIMIT 2`).bind(tenantId,prefix).all<{id:string;provider:string}>();
  for (const row of rows.results) {
    const id = prefix + row.id;
    const paid = row.provider === "openai";
    const statements = [];
    if (paid) statements.push(env.DB.prepare(`INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
      SELECT p.tenant_id,'openai',?1,?2,q.cents_per_usd,'PTAX:'||q.quote_day,?4
      FROM managed_web_program p CROSS JOIN finops_monthly_balance b CROSS JOIN finops_active_ptax q
      WHERE p.tenant_id=?3 AND p.enabled=1 AND (b.used_cents+(?2*q.cents_per_usd+999999)/1000000)*100<=b.cap_cents*90
      ON CONFLICT(tenant_id,service,request_id) DO NOTHING`).bind(id,searchReserveMicros,tenantId,PRICE_VERSION));
    statements.push(
      env.DB.prepare(`INSERT OR IGNORE INTO collection_runs (id,tenant_id,trigger_type,status,source_count)
        SELECT ?1,?2,'scheduled','queued',1 WHERE EXISTS(SELECT 1 FROM managed_web_program WHERE tenant_id=?2 AND enabled=1)
        ${paid ? "AND changes()=1" : ""}`).bind(id,tenantId),
      env.DB.prepare(`INSERT OR IGNORE INTO work_jobs(id,tenant_id,kind,run_id,source_id,trigger_type)
        SELECT id,tenant_id,'collect_source',id,?3,'scheduled' FROM collection_runs
        WHERE id=?1 AND tenant_id=?2 AND changes()=1`).bind(id,tenantId,row.id),
    );
    await env.DB.batch(statements);
  }
}

export async function assertManagedWeb(env: Env, tenantId: string) {
  if (!managedWebAllowed(env) || !await env.DB.prepare("SELECT 1 FROM managed_web_program WHERE tenant_id=? AND enabled=1").bind(tenantId).first())
    throw new Error("Coleta web pausada.");
}

export async function beginManagedSearch(env: Env, tenantId: string, jobId: string) {
  await assertManagedWeb(env,tenantId);
  await claimMeteredDispatch(env,tenantId,"openai",jobId);
}

export async function closeManagedWeb(env: Env, tenantId: string, jobId: string) {
  await env.DB.prepare(`WITH reservation AS (
      SELECT m.id,m.cents_per_usd,d.meter_id AS sent
      FROM finops_meter_entries m LEFT JOIN finops_meter_dispatches d ON d.meter_id=m.id
      WHERE m.tenant_id=?1 AND m.service='openai' AND m.request_id=?2
    ), usage AS (
      SELECT SUM(CASE json_extract(metadata_json,'$.model')
        WHEN ?3 THEN json_extract(metadata_json,'$.inputTokens')*?4+json_extract(metadata_json,'$.outputTokens')*?5
        -- Keep the recorded rate for searches performed before the model switch.
        WHEN 'gpt-5.4-mini-2026-03-17' THEN json_extract(metadata_json,'$.inputTokens')*0.75+json_extract(metadata_json,'$.outputTokens')*4.5
        END+10000*json_extract(metadata_json,'$.toolCalls')) AS micros
      FROM collection_usage WHERE tenant_id=?1 AND run_id=?2 AND provider='openai' AND request_count>0
    )
    UPDATE finops_obligations SET state=CASE WHEN (SELECT sent FROM reservation) IS NULL THEN 'released' ELSE 'uncertain' END,
      cents=CASE WHEN (SELECT sent FROM reservation) IS NULL THEN 0
        ELSE MAX(cents,COALESCE(CAST(ceil((SELECT micros FROM usage)*(SELECT cents_per_usd FROM reservation)/1000000) AS INTEGER),0)) END,
      recorded_ms=CAST(unixepoch('subsec')*1000 AS INTEGER)
    WHERE tenant_id=?1 AND state='reserved' AND id=(SELECT 'meter:'||id FROM reservation)`).bind(tenantId,jobId,TEXT_MODEL.id,TEXT_MODEL.inputUsdPerMillion,TEXT_MODEL.outputUsdPerMillion).run();
}
