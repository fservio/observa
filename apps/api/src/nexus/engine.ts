export const VERSION = "nexus-0.1.0";
export interface Signal {
  id: string; tenantId: string; title: string; text: string;
  publishedAt: string; municipalityCode: string | null; categoryCode: string | null;
  sourceId: string | null; originId?: string | null; url?: string | null;
}
export interface Edge {
  from: string; to: string; kind: "same_document" | "possible_republication" | "possible_related";
  similarity: number; hours: number; reasons: string[];
}
const HOUR = 3600000;
const STOP = new Set("a o as os e de da do das dos em no na nos nas um uma uns umas para por com que se ao aos foi ser esta este isso essa esse como mais sua seu suas seus sobre entre pelo pela".split(" "));
export function tokens(s: string): Set<string> {
  return new Set(s.slice(0, 12000).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .split(/[^\p{L}\p{N}]+/u).filter(t=>t.length>=3 && !STOP.has(t)));
}
export function similarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  let n=0; for(const t of smaller) if(larger.has(t)) n++;
  return n/(a.size+b.size-n);
}
export function canonicalUrl(raw?: string|null): string|null {
  if(!raw || raw.length>4096) return null;
  try {
    const u=new URL(raw);
    if(!["http:","https:"].includes(u.protocol) || u.username || u.password) return null;
    // Preserve path, fragments, nontracking parameters and protocol:
    // overly aggressive URL normalization can collapse distinct documents.
    if (u.search) {
      const meaning = u.search.slice(1).split("&").filter(part => {
        let key: string;
        try { key = decodeURIComponent(part.split("=")[0]); } catch { return true; }
        return !/^utm_/i.test(key) && !["fbclid", "gclid", "msclkid"].includes(key.toLowerCase());
      });
      u.search = meaning.length ? "?" + meaning.join("&") : "";
    }
    return u.href;
  } catch { return null; }
}
export function parseTime(value: string): number {
  // Existing SQLite UTC timestamps or explicit ISO offset; no local timezone inference.
  const s=/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,3})?$/.test(value)?value.replace(" ","T")+"Z":value;
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(s)) return NaN;
  const day=Date.parse(s.slice(0,10)+"T00:00:00Z");
  if(!Number.isFinite(day)||new Date(day).toISOString().slice(0,10)!==s.slice(0,10)) return NaN;
  if(+s.slice(11,13)>23||+s.slice(14,16)>59||+s.slice(17,19)>59) return NaN;
  return Date.parse(s);
}
function validCode(s: string|null): boolean { return !!s && /^\d{7}$/.test(s); }
export function correlate(tenantId: string, signals: readonly Signal[], options: {maxHours?: number; maxSignals?: number; maxEdges?: number} = {}) {
  const maxHours=options.maxHours??48, maxSignals=options.maxSignals??400, maxEdges=options.maxEdges??1000;
  if(!tenantId||!Number.isFinite(maxHours)||maxHours<=0||maxHours>168||
    !Number.isInteger(maxSignals)||maxSignals<1||maxSignals>1000||
    !Number.isInteger(maxEdges)||maxEdges<1||maxEdges>5000) throw new Error("invalid limits");
  // Fail closed: never silently mix tenants or repeat conflicting IDs.
  if(signals.some(s=>s.tenantId!==tenantId)) throw new Error("tenant mismatch");
  if(new Set(signals.map(s=>s.id)).size!==signals.length||signals.some(s=>!s.id)) throw new Error("invalid or repeated signal id");
  if(signals.length>maxSignals) throw new Error("signal limit exceeded");
  const prepared=signals.map(s=>({s,t:parseTime(s.publishedAt),words:tokens(s.title+" "+s.text),url:canonicalUrl(s.url)}));
  const invalidTimeIds=prepared.filter(x=>!Number.isFinite(x.t)).map(x=>x.s.id);
  const rows=prepared.filter(x=>Number.isFinite(x.t)).sort((a,b)=>a.t-b.t||a.s.id.localeCompare(b.s.id));
  const edges: Edge[]=[]; let omittedEdges=0;
  for(let i=0;i<rows.length;i++) for(let j=i+1;j<rows.length;j++){
    const a=rows[i],b=rows[j],hours=(b.t-a.t)/HOUR;
    if(hours>maxHours) break;
    const sameCity=validCode(a.s.municipalityCode)&&a.s.municipalityCode===b.s.municipalityCode;
    const sameCategory=!!a.s.categoryCode?.trim()&&a.s.categoryCode===b.s.categoryCode;
    const sameUrl = !!a.url && a.url === b.url;
    if (!sameUrl && (!sameCity || !sameCategory)) continue;
    const sim=similarity(a.words,b.words);
    let kind: Edge["kind"]|null=null; let reasons:string[]=[];
    // URL alone does not prove that the material is identical (e.g. live blogs).
    if(sameUrl&&sim>=0.9&&a.words.size>=8&&b.words.size>=8){
      kind="same_document"; reasons=["canonical_url_match","lexical_similarity_high"];
    } else if(sameCity&&sameCategory&&a.words.size>=12&&b.words.size>=12&&sim>=0.85){
      kind="possible_republication"; reasons=["same_municipality","same_category","lexical_similarity_high"];
    } else if(sameCity&&sameCategory&&a.words.size>=6&&b.words.size>=6&&sim>=0.35){
      kind="possible_related"; reasons=["same_municipality","same_category","lexical_similarity"];
    }
    if(kind){
      if(edges.length<maxEdges) edges.push({from:a.s.id,to:b.s.id,kind,similarity:Math.round(sim*1000)/1000,hours:Math.round(hours*100)/100,reasons:[...reasons,"within_time_window"]});
      else omittedEdges++;
    }
  }
  return {version:VERSION,edges,invalidTimeIds,omittedEdges,processed:rows.length,complete:omittedEdges===0&&invalidTimeIds.length===0};
}
export function evidenceSummary(tenantId:string, signals:readonly Signal[]) {
  if(!tenantId||signals.some(s=>s.tenantId!==tenantId)) throw new Error("tenant mismatch");
  if(signals.length>1000||new Set(signals.map(s=>s.id)).size!==signals.length) throw new Error("invalid evidence set");
  const sources=new Set(signals.flatMap(s=>s.sourceId?[s.sourceId]:[]));
  // Origin IDs must be provided by trusted provenance, never inferred from source names.
  const origins=new Set(signals.flatMap(s=>s.originId?[s.originId]:[]));
  return {signals:signals.length,distinctSourceIds:sources.size,knownOriginIds:origins.size,
    missingOrigin:signals.filter(s=>!s.originId).length,
    missingValidTime:signals.filter(s=>!Number.isFinite(parseTime(s.publishedAt))).length,
    missingMunicipality:signals.filter(s=>!validCode(s.municipalityCode)).length,
    independentCorroboration:"not_established" as const};
}
