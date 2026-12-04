import type { dashboardFilters } from "../dashboard-filters";
import type { AuthUser, Env } from "../types";
import { HttpError } from "../http";
import { access as memoryAccess, current as memoryCurrent } from "../memory/documents";
import { memoryAvailable } from "../memory/routes";
import { correlate, type Signal } from "../nexus/engine";
import { nexusAvailable } from "../nexus/routes";
import { TERRITORIAL_TIME_ZONE } from "../nexus/coverage";
import { radarAvailable } from "../radar/routes";
import { territorialCoverage } from "../radar/coverage";
import { buildCatalog } from "./catalog";
import { aggregateRegion, profile, type Catalog, type Count, type Snapshot, type Window } from "./engine";
import official from "./official-data.json";

export const editions = {
  localities:{label:"IBGE · API de Localidades", url:"https://servicodados.ibge.gov.br/api/v1/localidades/estados/22/municipios",
    revision:"localidades-v1",sha256:"f485605d2fd236462fb59f1c61dceed09aa105dc6b0c9224a60745277a3db8bb",retrieved:"2026-12-02"},
  territories:{label:"SEPLAN · Anexo da Lei 6.967/2017",url:"https://sapl.al.pi.leg.br/norma/4102",
    revision:"pi-lei-6967-2017",sha256:"94c1ae38f73734da9756760c4bb409967d804dabd6fdd94bf53b9cd09a19af46",retrieved:"2026-12-02"},
  population:{label:"IBGE · Censo Demográfico 2022, SIDRA 4714",url:"https://sidra.ibge.gov.br/tabela/4714",
    revision:"sidra-4714-v93-2022",sha256:"4290029c8bd7e2560864ffb7afb0019effd99767905beea7cdcf3f8e8771d1e6",retrieved:"2026-12-02"},
  geometry:{label:"IBGE · API de Malhas v3, qualidade mínima",url:"https://servicodados.ibge.gov.br/api/docs/malhas?versao=3",
    revision:"malhas-v3-obs004",sha256:"3bdb760207a12889b58f3765b6b0b6fae57632fd1482a320fba5ad7a0ea4d20f",retrieved:"2026-12-02"},
} as const;

const officialRows = new Map(Object.entries(official.rows));
const censusRetrieved = Date.parse(editions.population.retrieved+"T00:00:00-03:00");
const DAY = 86_400_000;
const localDate = new Intl.DateTimeFormat("en-CA",{timeZone:TERRITORIAL_TIME_ZONE,year:"numeric",month:"2-digit",day:"2-digit"});
const scope = "authorized_service_area" as const;
type Grant = {code:string; historyFrom:number};
type Metrics = {code:string; signals:number; cases:number; incidents:number};

export function atlasWindow(days:number,now:number): Window {
  const parts=Object.fromEntries(localDate.formatToParts(new Date(now)).map(part=>[part.type,part.value]));
  // Atlases use 7/30/90 completed civil days in Fortaleza (UTC−03 for these windows).
  const endMs=Date.parse(parts.year+"-"+parts.month+"-"+parts.day+"T00:00:00-03:00");
  return {startMs:endMs-days*DAY,endMs};
}
const iso=(time:number)=>new Date(time).toISOString();

export async function catalogFor(env:Env):Promise<Catalog> {
  const {results}=await env.DB.prepare(`SELECT ibge_code AS id,name AS nome,aliases_json AS aliases
    FROM municipalities WHERE ibge_code LIKE '22%' ORDER BY ibge_code`).all<{id:string;nome:string;aliases:string}>();
  const crosswalk=[...officialRows].map(([code,[territoryId]])=>({code,territoryId:String(territoryId)}));
  const base=buildCatalog(results,crosswalk,official.territories,"IBGE e SEPLAN (Lei 6.967/2017)");
  const aliases=new Map(results.map(row=>[row.id,JSON.parse(row.aliases) as string[]]));
  return {...base,municipalities:base.municipalities.map(city=>({...city,aliases:aliases.get(city.code)??[]}))};
}
export async function activeGrants(env:Env,user:AuthUser,now:number,code:string|null=null) {
  const {results}=await env.DB.prepare(`SELECT g.municipality_code AS code,g.history_from_ms AS historyFrom
    FROM atlas_service_grants g JOIN users u ON u.id=g.actor_id AND u.tenant_id=g.tenant_id AND u.status='active'
    JOIN tenants t ON t.id=g.tenant_id AND t.status='active'
    WHERE g.tenant_id=? AND g.actor_id=? AND g.valid_from_ms<=? AND g.expires_at_ms>?
    AND (? IS NULL OR g.municipality_code=?) ORDER BY g.municipality_code`)
    .bind(user.tenantId,user.id,now,now,code,code).all<Grant>();
  return results;
}
const periodFilter=(field:string)=>`julianday(${field})>=julianday(w.since) AND julianday(${field})<julianday(w.until)`;
const streams=[
  {table:"mentions", key:"signals", time:"captured_at", predicate:"r.status<>'dismissed' AND r.classification_status='completed'"},
  {table:"cases", key:"cases", time:"created_at", predicate:"r.merged_into IS NULL AND r.status<>'dismissed'"},
  {table:"operational_incidents", key:"incidents", time:"created_at", predicate:"1=1"},
] as const;
const scopedRows=`WITH w AS (
  SELECT json_extract(value,'$.code') AS code,json_extract(value,'$.since') AS since,? AS until,? AS tenant
  FROM json_each(?)
)`;
type ExecutiveSelection = ReturnType<typeof dashboardFilters>;
const joined=(stream:typeof streams[number],executive?:ExecutiveSelection)=>{
  const predicate=stream.key==="signals"&&executive
    ? "r.status<>'dismissed'"+executive.aliasSql.replaceAll("m.","r.")
    : stream.predicate;
  return `FROM w JOIN ${stream.table} r ON r.tenant_id=w.tenant
    AND r.municipality_code=w.code WHERE ${predicate} AND ${periodFilter("r."+stream.time)}`;
};
const countSQL=(executive?:ExecutiveSelection)=>`${scopedRows}
 SELECT code,
   SUM(CASE WHEN kind='signals' THEN total ELSE 0 END) AS signals,
   SUM(CASE WHEN kind='cases' THEN total ELSE 0 END) AS cases,
   SUM(CASE WHEN kind='incidents' THEN total ELSE 0 END) AS incidents
 FROM (${streams.map(stream=>`SELECT w.code,'${stream.key}' AS kind,COUNT(*) AS total ${joined(stream,executive)} GROUP BY w.code`).join(" UNION ALL ")})
 GROUP BY code`;

function effectiveGrants(grants:Grant[],window:Window) {
  return grants.filter(g=>g.historyFrom<window.endMs).map(g=>({code:g.code,since:iso(Math.max(g.historyFrom,window.startMs))}));
}
async function snapshots(env:Env,user:AuthUser,grants:Grant[],window:Window,now:number,executive?:ExecutiveSelection) {
  const choices=effectiveGrants(grants,window);
  const counts=choices.length ? (await env.DB.prepare(countSQL(executive))
    .bind(iso(window.endMs),user.tenantId,JSON.stringify(choices),...(executive?.values??[])).all<Metrics>()).results : [];
  const countByCode=new Map(counts.map(row=>[row.code,row]));
  const coverage = radarAvailable(env,user) && grants.length
    ? await territorialCoverage(env,user.tenantId,grants.map(g=>({code:g.code,signals:countByCode.get(g.code)?.signals??0})),now) : [];
  const coverageByCode=new Map(coverage.map(row=>[row.municipalityCode,row]));
  return grants.map((grant): Snapshot & {radarStatus:string|null}=>{
    const allowed=grant.historyFrom<window.endMs;
    const measure=(key:Exclude<keyof Metrics,"code">, sourceId:string):Count=>allowed ? {
      value:countByCode.get(grant.code)?.[key]??0,complete:grant.historyFrom<=window.startMs,
      evidence:{sourceId,revision:"atlas-window-v1",observedAtMs:now},
    } : null;
    const radar=coverageByCode.get(grant.code);
    return {tenantId:user.tenantId,code:grant.code,window,scope,
      signals:measure("signals","observa-monitoramento"),cases:measure("cases","observa-casos"),
      incidents:measure("incidents","observa-incidentes"),population:population(grant.code,now),
      radarStatus:radar?.status??null,
      coverage:radar && radar.expected!==null && radar.healthy!==null && !radar.truncated ? {
        expected:radar.expected,healthy:radar.healthy,comparableThroughoutWindow:false,
        evidence:{sourceId:"observa-radar",revision:"radar-configured-sources-v1",observedAtMs:now},
      } : null,
    };
  });
}
export function population(code:string,now:number):Snapshot["population"]{
  const value=officialRows.get(code)?.[1];
  return typeof value==="number" && censusRetrieved<=now ? {value,year:2022,
    evidence:{sourceId:"ibge-sidra",revision:editions.population.revision,observedAtMs:censusRetrieved}} : null;
}

function totals(data:ReturnType<typeof aggregateRegion>) {
  const compact = ({evidence:_,...metric}:ReturnType<typeof aggregateRegion>["signals"])=>metric;
  return {territoryId:data.territoryId,signals:compact(data.signals),cases:compact(data.cases),incidents:compact(data.incidents)};
}
export async function overview(env:Env,user:AuthUser,c:Catalog,window:Window,now:number,executive?:ExecutiveSelection) {
  const grants=await activeGrants(env,user,now);
  const data=await snapshots(env,user,grants,window,now,executive);
  await validateGrants(env,user,grants);
  const byCode=new Map(data.map(row=>[row.code,row]));
  const territoryByCode=new Map(c.municipalities.map(city=>[city.code,city.territoryId]));
  return {window,scope,generatedAt:now,sources:editions,territories:c.territories,
    regions:c.territories.map(t=>totals(aggregateRegion(c,t.id,data.filter(row=>territoryByCode.get(row.code)===t.id),user.tenantId,now,window,scope))),
    municipalities:c.municipalities.map(city=>{
      const row=byCode.get(city.code);
      const count=(value:Count|null|undefined)=>value ? {value:value.value,complete:value.complete} : null;
      return {...city, population:population(city.code,now)?.value??null,
        signals:count(row?.signals),cases:count(row?.cases),incidents:count(row?.incidents),radarStatus:row?.radarStatus??null};
    })};
}

async function validateGrants(env:Env,user:AuthUser,before:Grant[]) {
  if (!before.length) return;
  const after=new Map((await activeGrants(env,user,Date.now())).map(row=>[row.code,row.historyFrom]));
  if (before.some(row=>after.get(row.code)!==row.historyFrom)) throw new HttpError(409,"A área autorizada mudou durante a consulta.");
}

const incidentHistoryStatus = `CASE WHEN r.status IN ('confirmed','in_progress','normalized') AND
    (r.confirmed_by IS NULL OR r.confirmed_at IS NULL OR julianday(r.valid_until) IS NULL OR
      julianday(r.valid_until)<=julianday('now')) THEN 'confirmation_unavailable' ELSE r.status END`;

async function history(env:Env,user:AuthUser,grant:Grant,window:Window,executive?:ExecutiveSelection) {
  const choices=effectiveGrants([grant],window);
  if (!choices.length) return null;
  const sql=`${scopedRows}
    SELECT * FROM (
      ${streams.map(stream=>`SELECT '${stream.key}' AS kind, strftime('%Y-%m-%dT%H:%M:%fZ',r.${stream.time}) AS occurredAt,
      r.id AS id,${stream.key==="incidents"?incidentHistoryStatus:"r.status"} AS status ${joined(stream,executive)}`).join(" UNION ALL ")}
    ) ORDER BY occurredAt DESC,kind,id LIMIT 21`;
  const {results}=await env.DB.prepare(sql).bind(iso(window.endMs),user.tenantId,JSON.stringify(choices),...(executive?.values??[]))
    .all<{kind:string;id:string;occurredAt:string;status:string}>();
  return {items:results.slice(0,20).map(({id:_,...row})=>row),truncated:results.length>20};
}

export async function territorialRelations(env:Env,user:AuthUser,grant:Grant,window:Window) {
  if (!nexusAvailable(env,user)) return null;
  const since=Math.max(grant.historyFrom,window.startMs,window.endMs-7*DAY);
  if (since>=window.endMs) return null;
  const {results}=await env.DB.prepare(`SELECT id,tenant_id AS tenantId,substr(title,1,500) AS title,substr(content,1,2000) AS text,
    published_at AS publishedAt,municipality_code AS municipalityCode, category_code AS categoryCode,
    source_id AS sourceId,canonical_url AS url, (length(COALESCE(title,''))>500 OR length(content)>2000) AS clipped
    FROM mentions WHERE tenant_id=? AND municipality_code=? AND status<>'dismissed' AND classification_status='completed'
    AND julianday(captured_at)>=julianday(?) AND julianday(published_at)>=julianday(?) AND julianday(published_at)<julianday(?)
    ORDER BY julianday(published_at) DESC,id LIMIT 121`)
    .bind(user.tenantId,grant.code,iso(since),iso(since),iso(window.endMs)).all<Signal & {clipped:number}>();
  const data=correlate(user.tenantId,results.slice(0,120).map(item=>({...item,title:item.title??"",text:item.text??""})),
    {maxSignals:120,maxEdges:200,maxHours:48});
  return {count:data.edges.length,complete:data.complete && results.length<=120 && !results.some(r=>r.clipped),
    window:{startMs:since,endMs:window.endMs}, observedAt:Date.now()};
}

async function alerts(env:Env,user:AuthUser,grant:Grant,window:Window) {
  if (env.SENTINEL_ENABLED!=="true" || grant.historyFrom>=window.endMs) return null;
  const {results}=await env.DB.prepare(`SELECT a.kind,a.priority,strftime('%Y-%m-%dT%H:%M:%fZ',a.opened_at) AS openedAt,
    CASE WHEN a.closed_at IS NULL THEN 0 ELSE 1 END AS closed
    FROM sentinel_alerts a JOIN cases c ON c.id=a.case_id AND c.tenant_id=a.tenant_id
    WHERE a.tenant_id=? AND c.municipality_code=? AND c.merged_into IS NULL
    AND julianday(a.opened_at)>=julianday(?) AND julianday(a.opened_at)<julianday(?)
    ORDER BY julianday(a.opened_at) DESC,a.id LIMIT 21`)
    .bind(user.tenantId,grant.code,iso(Math.max(grant.historyFrom,window.startMs)),iso(window.endMs))
    .all<{kind:string;priority:number;openedAt:string;closed:number}>();
  return {items:results.slice(0,20),truncated:results.length>20};
}

async function documents(env:Env,user:AuthUser,grant:Grant,now:number) {
  if (!memoryAvailable(env)) return null;
  const {results}=await env.DB.prepare(`SELECT d.id,d.title,v.version_no AS version,v.valid_until AS validUntil
    FROM atlas_memory_links link
    JOIN memory_documents d ON d.tenant_id=link.tenant_id AND d.id=link.document_id
    JOIN memory_versions v ON v.tenant_id=d.tenant_id AND v.document_id=d.id AND v.id=link.version_id
    JOIN users reviewer ON reviewer.id=link.reviewed_by AND reviewer.tenant_id=d.tenant_id
    WHERE d.tenant_id=? AND link.municipality_code=? AND link.reviewed_at_ms<=?
     AND ${memoryCurrent} AND ${memoryAccess}
    ORDER BY d.title,d.id LIMIT 21`)
    .bind(user.tenantId,grant.code,now,now,now,now,user.id,now)
    .all<{id:string;title:string;version:number;validUntil:number|null}>();
  return {items:results.slice(0,20).map(({id:_,...item})=>item),truncated:results.length>20};
}

export async function municipality(env:Env,user:AuthUser,c:Catalog,code:string,window:Window,now:number,executive?:ExecutiveSelection) {
  const city=c.municipalities.find(item=>item.code===code);
  if (!city) throw new HttpError(404,"Município indisponível no catálogo.");
  const [grant]=await activeGrants(env,user,now,code);
  const blank:Snapshot={tenantId:user.tenantId,code,window,scope,signals:null,cases:null,incidents:null,
    population:population(code,now),coverage:null};
  const [snapshot,events,nexus,sentinel,memory]=grant ? await Promise.all([
    snapshots(env,user,[grant],window,now,executive).then(rows=>rows[0]),
    history(env,user,grant,window,executive),territorialRelations(env,user,grant,window),alerts(env,user,grant,window),documents(env,user,grant,now),
  ]) : [null,null,null,null,null];
  if (grant) await validateGrants(env,user,[grant]);
  const result=profile(c,snapshot??blank,user.tenantId,now);
  return {...result, coverageStatus:snapshot?.radarStatus??"unknown",atlasScope:scope,operationalAvailable:!!grant,
    generatedAt:now,events,nexus,sentinel,memory};
}

// Local contract for a future AI Core task. Counts are observations and always
// carry source/version; this serializer cannot authorize a provider or transmit data.
export function territorialContext(data:Awaited<ReturnType<typeof municipality>>) {
  return {kind:"territorial_context" as const, municipalityCode:data.municipality.code, window:data.window,
    scope:data.atlasScope,signals:data.signals,cases:data.cases,incidents:data.incidents,
    coverageHistoricalComparable:false, requiresHumanReview:true};
}
