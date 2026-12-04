import {productionInternal} from "../production";
import { requireRole } from "../auth";
import { corsHeaders, HttpError, json, readJson } from "../http";
import { enforceRequestRate } from "../shield/worker";
import type { AuthUser, Env } from "../types";
import { buildQueries, suggestSources, candidateUrl, intervalMinutes, type Topic } from "./engine";
import { territorialCoverage } from "./coverage";
import { callGateway, RadarGatewayError, radarExecutionAllowed } from "./gateway";
import { applyBackoff, finalize, reconcile, reserve, startReservation } from "./ledger";
import { policies } from "./scheduler";

const topics: Topic[] = ["supply","billing","sewage","works","quality"];
const reviewers = ["platform_admin","tenant_admin"] as const;
const readable = ["platform_admin","tenant_admin","technician"] as const;
export function radarAvailable(env: Env, user: AuthUser) {
  const staging = env.APP_ENV === "staging" && (env.RADAR_PREVIEW_ENABLED === "true" || radarExecutionAllowed(env));
  const inventory = productionInternal(env) && env.RADAR_PREVIEW_ENABLED !== "true" &&
    env.RADAR_ENABLED === "true" && env.RADAR_RELEASE_APPROVED === "true";
  return (staging || inventory) && readable.some(role => role === user.role);
}

async function municipality(env: Env, code: unknown) {
  if (typeof code !== "string" || !/^22\d{5}$/u.test(code)) throw new HttpError(400, "Selecione um município do Piauí.");
  const row = await env.DB.prepare("SELECT ibge_code AS code,name FROM municipalities WHERE ibge_code=?")
    .bind(code).first<{ code: string; name: string }>();
  if (!row) throw new HttpError(404, "Município ausente do catálogo oficial.");
  return row;
}

async function snapshot(env: Env, tenant: string, now: number) {
  const day = new Date(now).toISOString().slice(0,10);
  const [sources,candidates,cities,minutes,budget,health] = await Promise.all([
    env.DB.prepare(`SELECT id,name,type,provider,status,last_collected_at,
      CASE WHEN last_error IS NULL THEN 0 ELSE 1 END AS warning
      FROM sources WHERE tenant_id=? AND deleted_at IS NULL ORDER BY (status='active') DESC,name,id LIMIT 501`).bind(tenant).all(),
    env.DB.prepare(`SELECT c.id,c.domain,c.url,c.title,c.provider,c.topic,c.discovery_query,c.status,c.review_note,c.discovered_at,m.name AS municipality
      FROM radar_candidates c JOIN municipalities m ON m.ibge_code=c.municipality_code
      WHERE c.tenant_id=? ORDER BY c.discovered_at DESC,c.id LIMIT 101`).bind(tenant).all(),
    env.DB.prepare("SELECT ibge_code AS code,name FROM municipalities WHERE ibge_code LIKE '22%' ORDER BY name").all<{ code:string; name:string }>(),
    policies(env,tenant,now),
    env.DB.prepare(`SELECT b.daily_micros,
      COALESCE(SUM(r.charged_micros),0) AS committed,
      COALESCE(SUM(r.request_count),0) AS requests,
      COALESCE(SUM(CASE WHEN r.state IN ('unknown','reserved','running') THEN r.charged_micros ELSE 0 END),0) AS pending
      FROM radar_budget b LEFT JOIN radar_reservations r ON r.tenant_id=b.tenant_id AND r.day=?
      WHERE b.tenant_id=? GROUP BY b.tenant_id`).bind(day,tenant).first(),
    env.DB.prepare(`SELECT p.source_id AS id,p.failures,
      (SELECT count(*) FROM radar_reservations r JOIN collection_runs c ON c.id=r.run_id AND c.tenant_id=r.tenant_id
        WHERE r.tenant_id=p.tenant_id AND r.source_id=p.source_id AND datetime(c.created_at)>=datetime('now','-7 days')
        AND c.status IN ('completed','failed','partial')) AS closed,
      (SELECT count(*) FROM radar_reservations r JOIN collection_runs c ON c.id=r.run_id AND c.tenant_id=r.tenant_id
        WHERE r.tenant_id=p.tenant_id AND r.source_id=p.source_id AND datetime(c.created_at)>=datetime('now','-7 days')
        AND c.status='completed') AS succeeded,
      (SELECT count(*) FROM work_jobs j WHERE j.tenant_id=p.tenant_id AND j.source_id=p.source_id
        AND j.state IN ('pending','dispatched','processing')) AS backlog,
      (SELECT sum(u.items_created) FROM collection_usage u JOIN radar_reservations r ON r.run_id=u.run_id AND r.tenant_id=u.tenant_id
        WHERE u.tenant_id=p.tenant_id AND u.source_id=p.source_id AND datetime(u.created_at)>=datetime('now','-7 days')) AS newMentions,
      (SELECT sum(max(u.items_found-u.items_created,0)) FROM collection_usage u JOIN radar_reservations r ON r.run_id=u.run_id AND r.tenant_id=u.tenant_id
        WHERE u.tenant_id=p.tenant_id AND u.source_id=p.source_id AND datetime(u.created_at)>=datetime('now','-7 days')) AS duplicates,
      (SELECT round(avg(u.duration_ms)) FROM collection_usage u JOIN radar_reservations r ON r.run_id=u.run_id AND r.tenant_id=u.tenant_id
        WHERE u.tenant_id=p.tenant_id AND u.source_id=p.source_id AND datetime(u.created_at)>=datetime('now','-7 days')) AS averageMs,
      (SELECT sum(r.charged_micros) FROM radar_reservations r WHERE r.tenant_id=p.tenant_id AND r.source_id=p.source_id
        AND r.state IN ('settled','reconciled') AND datetime(r.created_at)>=datetime('now','-7 days')) AS reportedMicroUsd
      FROM radar_source_policy p WHERE p.tenant_id=? ORDER BY p.source_id LIMIT 200`).bind(tenant).all(),
  ]);
  const territory = await territorialCoverage(env,tenant,cities.results.map(city => ({ code:city.code, signals:0 })),now);
  return { sources: sources.results.slice(0,500), health:health.results, candidates:candidates.results.slice(0,100),
    cities: cities.results, coverage: territory, budget, day,
    plans: minutes.entries.map(entry => ({ id:entry.id, interval:intervalMinutes(entry), reason:entry.reason,
      nextAt: entry.enabled && radarExecutionAllowed(env) ? entry.nextAt : null, blockedUntil:entry.blockedUntilMs })),
    truncated: sources.results.length>500 || candidates.results.length>100 || minutes.truncated || territory.some(item => item.truncated),
    schedulingAvailable: radarExecutionAllowed(env),
    discoveryAvailable: env.APP_ENV==="staging" && radarExecutionAllowed(env) && env.RADAR_DISCOVERY_ENABLED === "true",
  };
}

async function discover(env: Env, user: AuthUser, city: {code:string;name:string}, selected: Topic[], queries: string[]) {
  const estimate = Number(env.RADAR_DISCOVERY_RESERVE_MICROS);
  if (!radarExecutionAllowed(env) || env.RADAR_DISCOVERY_ENABLED !== "true" || !Number.isSafeInteger(estimate) ||
      estimate <= 0 || estimate > 1_000_000_000) throw new HttpError(503, "Descoberta externa e orçamento de pesquisa aguardam aprovação.");
  const now = Date.now(), run = crypto.randomUUID(), job = "discovery:" + run;
  const claimed = await reserve(env.DB,{run,job,tenant:user.tenantId,source:null,host:"verified_search",estimate,provider:"verified_search",now,
    key:["search",new Date(now).toISOString().slice(0,10),city.code,...[...selected].sort()].join(":")}).run();
  if (claimed.meta.changes !== 1) throw new HttpError(409, "Limite, bloqueio do fornecedor ou reserva duplicada.");
  await startReservation(env,user.tenantId,job);
  let result: Record<string, unknown>;
  try { result = await callGateway(env,"search",{ queryBatch:JSON.stringify(queries), requestId:job },user.tenantId); }
  catch (error) {
    await finalize(env,user.tenantId,job,null);
    if (error instanceof RadarGatewayError && error.retryAt) await applyBackoff(env,"verified_search","verified_search",error.retryAt);
    throw new HttpError(502,"Descoberta indisponível. A reserva foi preservada para conciliação.");
  }
  await finalize(env,user.tenantId,job,result.chargedMicros);
  if (!Array.isArray(result.candidates) || result.candidates.length>100) throw new HttpError(502,"Contrato de descoberta inválido.");
  const raw = result.candidates.flatMap(item => {
    if (!item || typeof item !== "object" || typeof item.url !== "string" ||
      typeof item.title !== "string" || typeof item.discoveryQuery !== "string") return [];
    const url = candidateUrl(item.url);
    if (!url) return [];
    url.search = "";
    return [{url:url.href,title:item.title,discoveryQuery:item.discoveryQuery}];
  });
  const found = suggestSources(raw,queries,25);
  const inserted = found.length ? await env.DB.batch(found.map(item => env.DB.prepare(`INSERT OR IGNORE INTO radar_candidates
    (id,tenant_id,domain,url,title,provider,topic,discovery_query,municipality_code)
    VALUES (?,?,?,?,?,'verified_search',?,?,?)`)
    .bind(crypto.randomUUID(),user.tenantId,item.host,item.url,item.title,
      selected.find(topic => buildQueries(city,[topic]).includes(item.discoveryQuery)) ?? selected[0],item.discoveryQuery,city.code))) : [];
  return { candidates:inserted.reduce((sum,row)=>sum+row.meta.changes,0) };
}

export async function radarRoute(request: Request, env: Env, user: AuthUser, path: string) {
  if (!path.startsWith("/api/radar/")) return null;
  if (!radarAvailable(env,user)) throw new HttpError(404,"Radar indisponível.");
  const headers = corsHeaders(request,env);
  if (path === "/api/radar/overview" && request.method === "GET") return json({ ...await snapshot(env,user.tenantId,Date.now()), canReview:reviewers.some(role => role===user.role) },200,headers);
  requireRole(user,[...reviewers]);
  if (path === "/api/radar/queries" && request.method === "POST") {
    const input = await readJson<{ municipalityCode?:string; topics?:Topic[]; execute?:boolean }>(request);
    const city = await municipality(env,input.municipalityCode);
    const selected = Array.isArray(input.topics) ? [...new Set(input.topics)] : [];
    if (!selected.length || selected.some(topic => !topics.includes(topic))) throw new HttpError(400,"Escolha temas de saneamento do catálogo.");
    const queries = buildQueries(city,selected,8);
    if (!input.execute) return json({queries},200,headers);
    await enforceRequestRate(request,env,"radar_discovery",3,[user.tenantId,user.id]);
    return json(await discover(env,user,city,selected,queries),200,headers);
  }
  if (path === "/api/radar/coverage" && request.method === "PUT") {
    const input = await readJson<{ sourceId?:string; municipalityCode?:string; expected?:boolean }>(request);
    const city = await municipality(env,input.municipalityCode);
    if (!input.sourceId || typeof input.expected !== "boolean") throw new HttpError(400,"Informe a fonte e seu vínculo territorial.");
    const source = await env.DB.prepare("SELECT id FROM sources WHERE id=? AND tenant_id=? AND deleted_at IS NULL")
      .bind(input.sourceId,user.tenantId).first();
    if (!source) throw new HttpError(404,"Fonte não encontrada.");
    if (input.expected) await env.DB.prepare(`INSERT OR IGNORE INTO radar_expected_sources(tenant_id,source_id,municipality_code,added_by)
      VALUES (?,?,?,?)`).bind(user.tenantId,input.sourceId,city.code,user.id).run();
    else await env.DB.prepare("DELETE FROM radar_expected_sources WHERE tenant_id=? AND source_id=? AND municipality_code=?")
      .bind(user.tenantId,input.sourceId,city.code).run();
    return json({ saved:true },200,headers);
  }
  if (path === "/api/radar/budget" && request.method === "PUT") {
    requireRole(user,["platform_admin"]);
    const { dailyMicros } = await readJson<{ dailyMicros?:number }>(request);
    if (dailyMicros === undefined || !Number.isSafeInteger(dailyMicros) || dailyMicros < 0 || dailyMicros > 1_000_000_000) {
      throw new HttpError(400,"Informe um orçamento válido em micros de dólar.");
    }
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO radar_budget(tenant_id,daily_micros) VALUES(?,?)
        ON CONFLICT(tenant_id) DO UPDATE SET daily_micros=excluded.daily_micros`).bind(user.tenantId,dailyMicros),
      env.DB.prepare(`INSERT INTO audit_logs(id,tenant_id,user_id,action,entity_type,entity_id,metadata_json)
        VALUES (?,?,?,'radar.budget_updated','tenant',?,?)`).bind(crypto.randomUUID(),user.tenantId,user.id,user.tenantId,JSON.stringify({dailyMicros})),
    ]);
    return json({ saved:true },200,headers);
  }
  if (path === "/api/radar/reconcile" && request.method === "POST") {
    requireRole(user,["platform_admin"]);
    const input = await readJson<{ jobId?:string; amount?:number; reference?:string }>(request);
    if (!input.jobId || input.amount === undefined || !input.reference) throw new HttpError(400,"Informe os dados de conciliação.");
    await reconcile(env,user.tenantId,user.id,input.jobId,input.amount,input.reference);
    return json({ saved:true },200,headers);
  }
  const review = path.match(/^\/api\/radar\/candidates\/([a-zA-Z0-9_-]{1,100})$/u);
  if (review && request.method === "PATCH") {
    const input = await readJson<{ decision?: string; note?:string }>(request);
    if (!input.note?.trim() || !input.decision || !["approved","rejected"].includes(input.decision)) {
      throw new HttpError(400,"Informe decisão e justificativa de revisão.");
    }
    const result = await env.DB.prepare(`UPDATE radar_candidates SET status=?,review_note=?,reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP
      WHERE id=? AND tenant_id=? AND status='pending_review'`).bind(input.decision,input.note.trim(),user.id,review[1],user.tenantId).run();
    if (!result.meta.changes) throw new HttpError(404,"Candidata indisponível para revisão.");
    return json({ saved:true },200,headers);
  }
  throw new HttpError(404,"Rota Radar inexistente.");
}
