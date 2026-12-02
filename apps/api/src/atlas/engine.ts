/** OBS-012: pure territorial intelligence; no network or DB writes. */
export type Territory = { id:string; name:string };
export type Municipality = { code:string; name:string; territoryId:string|null; aliases?:readonly string[] };
export type Catalog = { edition:string; territories:readonly Territory[]; municipalities:readonly Municipality[] };
export type Window = { startMs:number; endMs:number };
export type Evidence = { sourceId:string; revision:string; observedAtMs:number };
export type Count = { value:number; complete:boolean; evidence:Evidence } | null;
export type Population = { value:number; year:number; evidence:Evidence } | null;
export type Coverage = { expected:number; healthy:number; comparableThroughoutWindow:boolean; evidence:Evidence } | null;
export type Snapshot = {
  tenantId:string; code:string; window:Window; scope:"authorized_service_area"|"municipality";
  signals:Count; cases:Count; incidents:Count; population:Population; coverage:Coverage;
};
const validId=(v:string)=>typeof v==="string"&&/^[A-Za-z0-9_.:-]{1,120}$/.test(v);
const int=(v:number,min=0,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const norm=(s:string)=>s.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
const nameOk=(s:string)=>typeof s==="string"&&s.length<=160&&norm(s).length>0;
const codeOk=(s:string)=>typeof s==="string"&&/^22\d{5}$/.test(s);
function demand(ok:boolean,msg:string):asserts ok {if(!ok)throw Error(msg);}
export function validateCatalog(c:Catalog, requireFull=false):void {
  demand(nameOk(c.edition)&&c.municipalities.length>0&&c.municipalities.length<=224&&c.territories.length<=12,"catalog limits");
  const ts=new Set<string>(), ids=new Set<string>();
  for(const t of c.territories){
    demand(validId(t.id)&&nameOk(t.name)&&!ts.has(t.id),"invalid territory");ts.add(t.id);
  }
  for(const m of c.municipalities){
    demand(codeOk(m.code)&&nameOk(m.name)&&!ids.has(m.code),"invalid municipality");
    demand(m.territoryId===null||ts.has(m.territoryId),"unknown territory");
    demand((m.aliases??[]).length<=30&&(m.aliases??[]).every(nameOk),"invalid aliases");
    ids.add(m.code);
  }
  if(requireFull) demand(ids.size===224&&ts.size===12&&c.municipalities.every(m=>m.territoryId!==null)&&
    new Set(c.municipalities.map(m=>m.territoryId)).size===12,"incomplete official catalog");
}
export function resolveMunicipality(c:Catalog, query:string) {
  validateCatalog(c);
  demand(typeof query==="string"&&query.length<=160,"invalid query");
  const q=norm(query);
  if(!q)return {status:"unknown" as const,candidates:[] as string[]};
  const matches=c.municipalities.filter(m=>m.code===query.trim()||
    [m.name,...(m.aliases??[])].some(n=>norm(n)===q)).map(m=>m.code).sort();
  return {status:matches.length===1?"exact" as const:matches.length>1?"ambiguous" as const:"unknown" as const,candidates:matches};
}
function windowOk(w:Window){return int(w.startMs)&&int(w.endMs)&&w.endMs>w.startMs&&w.endMs-w.startMs<=366*86400000;}
function evidenceOk(e:Evidence, now:number){return validId(e.sourceId)&&validId(e.revision)&&int(e.observedAtMs,0,now);}
function countOk(c:Count,w:Window,now:number){return c===null||(int(c.value,0,1e9)&&typeof c.complete==="boolean"&&evidenceOk(c.evidence,now)&&c.evidence.observedAtMs>=w.startMs&&(!c.complete||c.evidence.observedAtMs>=w.endMs));}
export function validateSnapshot(s:Snapshot,c:Catalog,tenant:string,now:number){
  demand(validId(tenant)&&s.tenantId===tenant&&int(now)&&windowOk(s.window)&&s.window.endMs<=now,"invalid scope or window");
  demand(c.municipalities.some(m=>m.code===s.code),"unknown municipality");
  demand(s.scope==="municipality"||s.scope==="authorized_service_area","invalid service scope");
  demand([s.signals,s.cases,s.incidents].every(x=>countOk(x,s.window,now)),"invalid count");
  demand(s.population===null||(int(s.population.value,1,1e9)&&int(s.population.year,1900,new Date(now).getUTCFullYear())&&evidenceOk(s.population.evidence,now)),"invalid population");
  demand(s.coverage===null||(int(s.coverage.expected,0,1e6)&&int(s.coverage.healthy,0,s.coverage.expected)&&typeof s.coverage.comparableThroughoutWindow==="boolean"&&evidenceOk(s.coverage.evidence,now)&&(!s.coverage.comparableThroughoutWindow||s.coverage.evidence.observedAtMs>=s.window.endMs)),"invalid coverage");
}
export function profile(c:Catalog,s:Snapshot,tenant:string,now:number,freshnessMs=86400000){
  validateCatalog(c);validateSnapshot(s,c,tenant,now);
  demand(int(freshnessMs,1,30*86400000),"invalid freshness");
  const m=c.municipalities.find(m=>m.code===s.code)!;
  const coverage=s.coverage;
  const fresh=coverage!==null&&now-coverage.evidence.observedAtMs<=freshnessMs;
  const ratio=fresh&&coverage!.expected>0?coverage!.healthy/coverage!.expected:null;
  const coverageStatus=!fresh?"unknown":ratio===null?"unknown":ratio===0?"blind_spot":ratio===1?"healthy":"partial";
  // A rate is descriptive only, never a risk score. Municipal population is
  // not a valid denominator for concession-only observations.
  const rate=s.scope==="municipality"&&s.signals?.complete&&s.population!==null&&ratio===1&&coverage?.comparableThroughoutWindow===true?
    s.signals.value/s.population.value*10000:null;
  return {municipality:m,territory:c.territories.find(t=>t.id===m.territoryId)??null,
    edition:c.edition,window:s.window,scope:s.scope,signals:s.signals,cases:s.cases,incidents:s.incidents,
    population:s.population,coverage,coverageStatus,coverageRatio:ratio,signalsPer10000:rate,
    interpretation:"Observed records only; neither service quality nor population-wide prevalence."};
}
type Key="signals"|"cases"|"incidents";
export function aggregateRegion(c:Catalog,territoryId:string,snapshots:readonly Snapshot[],tenant:string,now:number,window:Window,scope:Snapshot["scope"]){
  validateCatalog(c);
  demand(validId(tenant)&&int(now)&&windowOk(window)&&window.endMs<=now&&["municipality","authorized_service_area"].includes(scope),"invalid scope");
  demand(c.territories.some(t=>t.id===territoryId),"unknown territory");
  const members=c.municipalities.filter(m=>m.territoryId===territoryId);
  let fullCatalog=false; try {validateCatalog(c,true);fullCatalog=true;} catch { /* partial catalog */ }
  demand(snapshots.length<=224,"snapshot limit");
  const byCode=new Map<string,Snapshot>();
  for(const s of snapshots){
    validateSnapshot(s,c,tenant,now);
    demand(s.window.startMs===window.startMs&&s.window.endMs===window.endMs&&s.scope===scope,"incomparable snapshot");
    demand(!byCode.has(s.code),"duplicate snapshot");byCode.set(s.code,s);
  }
  const measure=(key:Key)=>{
    const known=members.map(m=>byCode.get(m.code)?.[key]??null).filter((x):x is NonNullable<Count>=>x!==null);
    const complete=known.filter(x=>x.complete);
    return {observedSubtotal:known.length?known.reduce((sum,x)=>sum+x.value,0):null,
      total:fullCatalog&&members.length>0&&complete.length===members.length?complete.reduce((sum,x)=>sum+x.value,0):null,
      expectedMunicipalities:members.length,reportedMunicipalities:known.length,completeMunicipalities:complete.length,
      evidence:known.map(x=>x.evidence)};
  };
  return {territoryId,edition:c.edition,window,scope,fullCatalog,
    missingCodes:members.filter(m=>!byCode.has(m.code)).map(m=>m.code),
    signals:measure("signals"),cases:measure("cases"),incidents:measure("incidents"),
    interpretation:"Counts are additive only for records assigned exclusively to one municipality; verify this in the adapter."};
}
export function distanceKm(a:{lat:number;lon:number},b:{lat:number;lon:number}){
  for(const p of [a,b])demand(Number.isFinite(p.lat)&&Number.isFinite(p.lon)&&Math.abs(p.lat)<=90&&Math.abs(p.lon)<=180,"invalid coordinates");
  const r=Math.PI/180,dlat=(b.lat-a.lat)*r,dlon=(b.lon-a.lon)*r;
  const h=Math.sin(dlat/2)**2+Math.cos(a.lat*r)*Math.cos(b.lat*r)*Math.sin(dlon/2)**2;
  return 6371.0088*2*Math.asin(Math.sqrt(Math.max(0,Math.min(1,h))));
}
