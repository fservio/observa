/** OBS-010: pure planning engine. No network, DB writes or credentials. */
export type Topic = "supply" | "billing" | "sewage" | "works" | "quality";
const terms: Record<Topic, readonly string[]> = {
  supply: ["falta de água", "torneira seca", "baixa pressão", "desabastecimento"],
  billing: ["conta de água", "cobrança indevida", "tarifa de água"],
  sewage: ["esgoto a céu aberto", "extravasamento de esgoto", "rede de esgoto"],
  works: ["obra de saneamento", "recomposição asfáltica", "vazamento de água"],
  quality: ["água turva", "água com odor", "qualidade da água"],
};
const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
function validId(s: string): boolean { return typeof s === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(s); }
function cityCode(s: string): boolean { return /^22\d{5}$/.test(s); } // format only; authoritative catalog required
function integer(n: number, min = 0, max = Number.MAX_SAFE_INTEGER): boolean {
  return Number.isSafeInteger(n) && n >= min && n <= max;
}
export function buildQueries(city: {code:string; name:string}, topics: readonly Topic[], limit=12): string[] {
  if (!cityCode(city.code) || city.name.trim().length<2 || !/^[\p{L}\p{M} .'-]{2,80}$/u.test(city.name) || !integer(limit,1,30))
    throw new Error("invalid query scope");
  const selected = [...new Set(topics)];
  if (selected.some(t=>!Object.hasOwn(terms,t))) throw new Error("unknown topic");
  // Round-robin to avoid exhausting all slots on a single topic.
  const queries:string[]=[];
  for(let i=0;i<4;i++) for(const t of selected) {
    if (terms[t][i] && queries.length<limit) queries.push(`"${city.name.trim()}" Piauí "${terms[t][i]}"`);
  }
  return queries;
}
export type Candidate = {url:string; title:string; discoveryQuery:string};
export type Suggestion = {url:string; host:string; title:string; discoveryQuery:string; status:"pending_review"};
/** Strict syntactic filter for suggestions, NOT an SSRF defense or fetch authorization. */
export function candidateUrl(raw:string): URL | null {
  if(typeof raw!=="string" || raw.length>2048 || /[\s\\\u0000-\u001f]/u.test(raw)) return null;
  try {
    const u = new URL(raw);
    if(u.protocol!=="https:" || u.username || u.password || u.port || u.hostname.endsWith(".")) return null;
    const host=u.hostname.toLowerCase();
    if(!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host)) return null;
    if(/\.(?:local|localhost|internal|test|invalid|example|lan|onion|home|corp)$/.test(host)) return null;
    u.hash="";
    return u;
  } catch { return null; }
}
export function suggestSources(items:readonly Candidate[], allowedQueries:readonly string[], max=50):Suggestion[] {
  if(!integer(max,1,100)||items.length>1000) throw new Error("candidate limit");
  const allowed=new Set(allowedQueries), seen=new Set<string>(), out:Suggestion[]=[];
  for(const c of items) {
    if(!allowed.has(c.discoveryQuery) || typeof c.title!=="string" || !c.title.trim()) continue;
    const u=candidateUrl(c.url);
    if(!u || seen.has(u.href)) continue;
    seen.add(u.href);
    out.push({url:u.href,host:u.hostname,title:c.title.trim().slice(0,250),discoveryQuery:c.discoveryQuery,status:"pending_review"});
    if(out.length===max) break;
  }
  return out;
}
export type Source = {
 tenantId:string; id:string; host:string; municipality:string; approved:boolean; enabled:boolean;
 access:"allowed"|"denied"|"unknown"; priority:1|2|3; risk:"normal"|"attention"|"critical";
 baseMinutes:number; lastAttemptMs:number|null; lastSuccessMs:number|null;
 failures:number; blockedUntilMs:number|null; estimatedMicros:number;
};
export type Job = {tenantId:string; sourceId:string; host:string; estimatedMicros:number; idempotencyKey:string};
export function validateSource(s:Source,tenant:string,now:number) {
  if(s.tenantId!==tenant || !validId(s.id) || !cityCode(s.municipality)) throw new Error("invalid source scope");
  if(candidateUrl("https://"+s.host)?.hostname!==s.host || !integer(s.baseMinutes,15,1440) ||
    !integer(s.failures,0,1000000) || !integer(s.estimatedMicros,0,1000000000) ||
    ![1,2,3].includes(s.priority) || !["normal","attention","critical"].includes(s.risk) ||
    !["allowed","denied","unknown"].includes(s.access) ||
    typeof s.approved!=="boolean" || typeof s.enabled!=="boolean") throw new Error("invalid source");
  for(const t of [s.lastAttemptMs,s.lastSuccessMs]) if(t!==null&&!integer(t,0,now)) throw new Error("invalid timestamp");
  if(s.blockedUntilMs!==null&&!integer(s.blockedUntilMs)) throw new Error("invalid blockedUntil");
  if(s.lastSuccessMs!==null&&(s.lastAttemptMs===null||s.lastSuccessMs>s.lastAttemptMs)) throw new Error("invalid success timestamp");
}
export function intervalMinutes(s:Source):number {
  const factor=s.risk==="critical"?0.5:s.risk==="attention"?0.75:1;
  const regular=Math.max(15,Math.ceil(s.baseMinutes*factor));
  // Backoff cannot be overridden by a critical risk.
  return s.failures ? Math.max(regular,Math.min(1440,s.baseMinutes*2**Math.min(10,s.failures))) : regular;
}
export function planCollection(tenant:string, sources:readonly Source[], now:number, policy:{
 enabled:boolean; maxJobs:number; maxPerHost:number; budgetMicros:number; reservedMicros:number;
}):{jobs:Job[]; plannedMicros:number; skipped:{id:string;reason:string}[]} {
  if(!validId(tenant)||!integer(now)||!integer(policy.maxJobs,0,1000)||!integer(policy.maxPerHost,1,100)||
    !integer(policy.budgetMicros)||!integer(policy.reservedMicros)||sources.length>10000||
    typeof policy.enabled!=="boolean") throw new Error("invalid policy");
  const ids=new Set<string>();
  for(const s of sources){validateSource(s,tenant,now);if(ids.has(s.id))throw new Error("duplicate source");ids.add(s.id);}
  const jobs:Job[]=[], skipped:{id:string;reason:string}[]=[], hosts=new Map<string,number>();
  let plannedMicros=0;
  const remaining=Math.max(0,policy.budgetMicros-policy.reservedMicros);
  const risk={critical:3,attention:2,normal:1};
  // Long-overdue sources move ahead of normal priority ordering.
  const overdue = (s:Source) => s.lastAttemptMs === null || now - s.lastAttemptMs >= 2 * intervalMinutes(s) * 60000;
  const ordered=[...sources].sort((a,b)=>Number(overdue(b))-Number(overdue(a))||
    (overdue(a) && overdue(b) ? (a.lastAttemptMs??-1)-(b.lastAttemptMs??-1) : 0)||
    risk[b.risk]-risk[a.risk]||a.priority-b.priority||
    (a.lastAttemptMs??-1)-(b.lastAttemptMs??-1)||a.id.localeCompare(b.id));
  for(const s of ordered){
    let reason="";
    if(!policy.enabled)reason="disabled";
    else if(!s.approved||!s.enabled||s.access!=="allowed")reason="not_authorized";
    else if(s.blockedUntilMs!==null&&s.blockedUntilMs>now)reason="blocked";
    else if(s.lastAttemptMs!==null&&now-s.lastAttemptMs<intervalMinutes(s)*60000)reason="not_due";
    else if(jobs.length>=policy.maxJobs)reason="batch_limit";
    else if((hosts.get(s.host)??0)>=policy.maxPerHost)reason="host_limit";
    else if(s.estimatedMicros>remaining-plannedMicros)reason="budget";
    if(reason){skipped.push({id:s.id,reason});continue;}
    jobs.push({tenantId:tenant,sourceId:s.id,host:s.host,estimatedMicros:s.estimatedMicros,
      idempotencyKey:`radar:${tenant}:${s.id}:${s.lastAttemptMs??"initial"}`});
    plannedMicros+=s.estimatedMicros;hosts.set(s.host,(hosts.get(s.host)??0)+1);
  }
  return {jobs,plannedMicros,skipped};
}
export function coverage(tenant:string, municipality:string,sources:readonly Source[],now:number, freshMinutes:number){
  if(!validId(tenant)||!cityCode(municipality)||!integer(now)||!integer(freshMinutes,1,10080)) throw new Error("invalid coverage scope");
  const ids=new Set<string>();
  for(const s of sources){validateSource(s,tenant,now);if(ids.has(s.id))throw new Error("duplicate source");ids.add(s.id);}
  const expected=sources.filter(s=>s.municipality===municipality&&s.approved&&s.enabled);
  const healthy=expected.filter(s=>s.access==="allowed"&&s.failures===0&&
    (s.blockedUntilMs===null||s.blockedUntilMs<=now)&&s.lastSuccessMs!==null&&now-s.lastSuccessMs<=freshMinutes*60000);
  return {expected:expected.length,healthy:healthy.length,ratio:expected.length?healthy.length/expected.length:null,
    status:expected.length===0?"unknown":healthy.length===0?"blind_spot":healthy.length<expected.length?"partial":"healthy"};
}
export type RawSignal={tenantId:string;sourceId:string;url:string;title:string;text:string;publishedAtMs:number|null;collectedAtMs:number};
export function normalizeSignal(raw:RawSignal,source:Source,tenant:string,now:number){
  validateSource(source,tenant,now);
  if(!source.approved||!source.enabled||source.access!=="allowed"||raw.tenantId!==tenant||raw.sourceId!==source.id)
    throw new Error("unauthorized signal");
  const u=candidateUrl(raw.url);
  if(!u||u.hostname!==source.host||typeof raw.title!=="string"||!raw.title.trim()||
    typeof raw.text!=="string"||!raw.text.trim()||raw.text.length>100000||
    !integer(raw.collectedAtMs,0,now)||
    (raw.publishedAtMs!==null&&!integer(raw.publishedAtMs,0,raw.collectedAtMs))) throw new Error("invalid signal");
  return {...raw,url:u.href,title:raw.title.trim().slice(0,300),text:raw.text.trim(),
    sourceMunicipality:source.municipality, eventMunicipality:null,
    normalizedTitle:norm(raw.title).slice(0,300),trust:"unverified" as const};
}
