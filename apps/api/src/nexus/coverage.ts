export interface SourceHealth { id:string; lastSuccessfulAt:string|null; state:"ok"|"error"|"unknown"; }
export interface CoverageInput { municipalityCode:string; expectedSourceIds:readonly string[]|null; signals:number; }
import {parseTime} from "./engine";
export function coverage(input:CoverageInput, health:readonly SourceHealth[], now:string, maxAgeHours=24) {
  const t=parseTime(now);
  if(!Number.isFinite(t)||!Number.isFinite(maxAgeHours)||maxAgeHours<=0||!Number.isSafeInteger(input.signals)||input.signals<0||
    !/^\d{7}$/.test(input.municipalityCode)||new Set(health.map(s=>s.id)).size!==health.length) throw new Error("invalid coverage");
  const ids=[...new Set(input.expectedSourceIds??[])];
  const lookup=new Map(health.map(s=>[s.id,s]));
  const unknown = ids.filter(id => !lookup.has(id) || lookup.get(id)?.state === "unknown").length;
  const healthy=ids.filter(id=>{const s=lookup.get(id), at=s?.lastSuccessfulAt?parseTime(s.lastSuccessfulAt):NaN;
    return s?.state==="ok"&&Number.isFinite(at)&&at<=t&&t-at<=maxAgeHours*3600000;}).length;
  return {municipalityCode:input.municipalityCode,signals:input.signals,expected:ids.length||null,healthy:ids.length?healthy:null,
    coverageRatio:ids.length?healthy/ids.length:null,
    status:!ids.length || (healthy === 0 && unknown > 0) ? "unknown" : healthy===ids.length?"configured_sources_current":healthy===0?"blind_spot":"partial",
    interpretation:"Coverage of configured sources only; not a measure of service quality."};
}
export interface Day { date:string; count:number; comparableCoverage:boolean; }
export function anomaly(history:readonly Day[], current:Day) {
  const valid=(d:Day)=>/^\d{4}-\d\d-\d\d$/.test(d.date)&&Number.isFinite(Date.parse(d.date+"T00:00:00Z"))&&
    new Date(d.date+"T00:00:00Z").toISOString().slice(0,10)===d.date&&Number.isSafeInteger(d.count)&&d.count>=0;
  if(!valid(current)||history.some(d=>!valid(d)||d.date>=current.date)||new Set(history.map(d=>d.date)).size!==history.length) throw new Error("invalid days");
  const days=history.filter(d=>d.comparableCoverage).sort((a,b)=>b.date.localeCompare(a.date)).slice(0,28);
  const med=(a:number[])=>{const s=[...a].sort((x,y)=>x-y),m=Math.floor(s.length/2);return s.length%2?s[m]:(s[m-1]+s[m])/2;};
  if(!current.comparableCoverage||days.length<14) return {status:"insufficient_data",baseline:null,threshold:null,sample:days.length};
  const baseline=med(days.map(d=>d.count)),mad=med(days.map(d=>Math.abs(d.count-baseline)));
  const threshold=baseline+Math.max(5,3*1.4826*mad);
  return {status:current.count>=threshold?"above_baseline":"within_rule",baseline,threshold,sample:days.length};
}

export const TERRITORIAL_TIME_ZONE = "America/Fortaleza";
const dayInTerritory = new Intl.DateTimeFormat("en-CA", { timeZone: TERRITORIAL_TIME_ZONE,
  year: "numeric", month: "2-digit", day: "2-digit" });

export interface ObservedDay {
  date: string;
  count: number;
  complete: boolean;
  // A server-attested revision of the source universe and counting method.
  coverageRevision: string | null;
}

export function territorialAnomaly(observations: readonly ObservedDay[], now: string) {
  const parts = dayInTerritory.formatToParts(new Date(parseTime(now)));
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "";
  const today = [part("year"), part("month"), part("day")].join("-");
  const yesterday = new Date(Date.parse(today + "T00:00:00Z") - 86_400_000).toISOString().slice(0, 10);
  const current = observations.find(day => day.date === yesterday && day.complete && day.coverageRevision);
  if (!current) return { status: "insufficient_data", baseline: null, threshold: null, sample: 0, date: yesterday };
  const comparable = observations.filter(day =>
    day.date < yesterday && day.complete && day.coverageRevision === current.coverageRevision,
  ).map(day => ({ date: day.date, count: day.count, comparableCoverage: true }));
  return { ...anomaly(comparable, { date: current.date, count: current.count, comparableCoverage: true }), date: yesterday };
}
