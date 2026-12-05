import {runtimeWindow} from "./runtime-observations";
import type { Env } from "./types";

const day = 86_400_000;
const W = [
  ["collection",20],["classification",15],["ai",15],["automation",15],
  ["availability",10],["performance",10],["integrity",10],["finops",5],
] as const;

export async function efficiencySnapshot(env: Env, tenant: string, now = Date.now()) {
  const cutoff = (days: number) => new Date(now - days * day).toISOString();
  const [history, windows, inventory] = await Promise.all([
    env.DB.prepare(`SELECT count(*) AS total, count(*) FILTER(WHERE m.classification_status='completed') AS completed,
      count(*) FILTER(WHERE m.classification_status='failed') AS failed,
      count(*) FILTER(WHERE m.classification_status='failed' AND m.classification_error IS NULL) AS failedWithoutCause
      FROM bootstrap_origin b JOIN mentions m ON m.tenant_id=b.tenant_id AND m.id=b.destination_id
      WHERE b.tenant_id=? AND b.entity='mentions'`).bind(tenant)
      .first<{total:number;completed:number;failed:number;failedWithoutCause:number}>(),
    Promise.all([7,30].map(async days => {
      const [mentions,jobs,runs,runtime] = await Promise.all([
        env.DB.prepare(`SELECT count(*) AS total,count(*) FILTER(WHERE classification_status='completed') AS completed
          FROM mentions WHERE tenant_id=? AND captured_at>=? AND datetime(captured_at)>=datetime(?)
          AND datetime(captured_at)<datetime(?)`).bind(tenant,cutoff(days).slice(0,10),cutoff(days),cutoff(0))
          .first<{total:number;completed:number}>(),
        env.DB.prepare(`SELECT count(*) AS observed,count(*) FILTER(WHERE state='completed') AS completed
          FROM work_jobs WHERE tenant_id=? AND trigger_type='scheduled'
          AND datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?)`).bind(tenant,cutoff(days),cutoff(0))
          .first<{observed:number;completed:number}>(),
        env.DB.prepare(`SELECT count(*) AS observed,count(*) FILTER(WHERE status='completed') AS completed
          FROM collection_runs WHERE tenant_id=? AND trigger_type='scheduled' AND source_count>0
          AND datetime(created_at)>=datetime(?) AND datetime(created_at)<datetime(?)`).bind(tenant,cutoff(days),cutoff(0))
          .first<{observed:number;completed:number}>(),
        runtimeWindow(env,tenant,days,now),
      ]);
      return {days,mentions,jobs,runs,runtime};
    })),
    env.DB.prepare(`SELECT
      (SELECT count(*) FROM instagram_backlog WHERE tenant_id=?1 AND state='pending' AND item_json IS NOT NULL) AS captionsCached,
      (SELECT count(*) FROM instagram_backlog WHERE tenant_id=?1 AND state='ready') AS captionsReady,
      (SELECT count(*) FROM instagram_backlog WHERE tenant_id=?1 AND state='pending' AND item_json IS NULL) AS captionsToRead,
      (SELECT count(*) FROM sources s WHERE s.tenant_id=?1 AND s.deleted_at IS NULL AND s.status='active') AS activeSources,
      (SELECT count(*) FROM sources s WHERE s.tenant_id=?1 AND s.deleted_at IS NULL) AS catalogSources,
      (SELECT max(completed_at) FROM sentinel_scan_state WHERE tenant_id=?1) AS sentinelCheckpoint,
      (SELECT quote_day FROM finops_active_ptax) AS quoteDay,
      (SELECT count(*) FROM finops_meter_dispatches d JOIN finops_meter_entries m ON m.id=d.meter_id WHERE m.tenant_id=?1) AS meteredDispatches`)
      .bind(tenant).first(),
  ]);
  // Observed jobs do not establish the denominator of planned windows or eligible automation.
  // Until all definitions have representative evidence, publish the available base counts alone.
  return {asOf:cutoff(0),score:null,dimensions:W.map(([id,weight])=>({id,weight,score:null})),history,windows,inventory};
}
