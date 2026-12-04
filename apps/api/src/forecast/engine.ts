/** OBS-017. Pure descriptive/forecast engine. Counts of observed signals, not crisis probabilities. */
export const VERSION="forecast-0.1.1";
export const DAY=86400000;
export type Metric="signals"|"cases"|"confirmed_incidents"|"radio_reviews";
export type Scope={tenantId:string;municipalityCode:string;areaId:string;metric:Metric;basisId:string};
export type Daily={scope:Scope;day:string;count:number|null;complete:boolean;comparable:boolean;availableAtMs:number;revision:string;sourceRef:string};
export type Request={scope:Scope;originDay:string;asOfMs:number;enabled:boolean};
const id=(x:unknown):x is string=>typeof x==="string"&&/^[A-Za-z0-9_.:-]{1,120}$/.test(x);
const int=(x:unknown,min=0,max=Number.MAX_SAFE_INTEGER):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=min&&x<=max;
export function demand(ok:boolean,msg:string):asserts ok {if(!ok)throw Error(msg);}
export function dayMs(s:string):number{
 demand(typeof s==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(s),"invalid date");
 const t=Date.parse(s+"T00:00:00Z");
 demand(Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===s&&t>=Date.UTC(2000,0,1)&&t<Date.UTC(2100,0,1),"invalid date");
 return t;
}
export function shift(day:string,n:number){return new Date(dayMs(day)+n*DAY).toISOString().slice(0,10);}
// Local calendar in America/Fortaleza (UTC-03 for supported contemporary deployment).
// Adapter must verify timezone conventions and not group by UTC.
export function dayEnd(day:string){return dayMs(day)+DAY+3*3600000;}
export function validateScope(s:Scope){
 demand(!!s&&id(s.tenantId)&&typeof s.municipalityCode==="string"&&/^22\d{5}$/.test(s.municipalityCode)&&id(s.areaId)&&id(s.basisId)&&["signals","cases","confirmed_incidents","radio_reviews"].includes(s.metric),"invalid scope");
}
export function sameScope(a:Scope,b:Scope){return a.tenantId===b.tenantId&&a.municipalityCode===b.municipalityCode&&a.areaId===b.areaId&&a.metric===b.metric&&a.basisId===b.basisId;}
export function validateRow(d:Daily,s:Scope){
 validateScope(d.scope);
 demand(sameScope(d.scope,s),"scope mismatch");
 demand((d.count===null||int(d.count,0,1e9))&&typeof d.complete==="boolean"&&typeof d.comparable==="boolean"&&int(d.availableAtMs,dayEnd(d.day))&&id(d.revision)&&id(d.sourceRef),"invalid daily snapshot");
}
const mean=(a:readonly number[])=>a.reduce((x,y)=>x+y,0)/a.length;
export function median(a:readonly number[]){
 demand(a.length>0&&a.every(Number.isFinite),"invalid median");
 const v=[...a].sort((x,y)=>x-y),m=Math.floor(v.length/2);return v.length%2?v[m]:(v[m-1]+v[m])/2;
}
const round=(n:number)=>Math.round(n*100)/100;
export type Point={day:string;baseline:number;central:number;lowerScenario:number;upperScenario:number};
export type Forecast=
 | {status:"disabled"|"insufficient_data";reasons:string[];points:[]}
 | {status:"ready";version:string;scope:Scope;originDay:string;asOfMs:number;points:Point[];
 trend:{recentMean:number;priorMean:number;delta:number;direction:"rising"|"falling"|"stable"};
 anomaly:{observed:number;baseline:number;threshold:number;above:boolean};
 evidence:{day:string;revision:string;sourceRef:string;availableAtMs:number}[];
 interpretation:string};
export function forecast(r:Request,rows:readonly Daily[]):Forecast{
 validateScope(r.scope);
 demand(typeof r.enabled==="boolean"&&int(r.asOfMs,dayEnd(r.originDay),dayEnd(r.originDay)+DAY-1),"invalid origin cutoff");
 if(!r.enabled)return {status:"disabled",reasons:["feature_disabled"],points:[]};
 demand(rows.length<=366,"history limit");
 const index=new Map<string,Daily>();
 for(const d of rows){
   validateRow(d,r.scope);
   demand(d.day<=r.originDay&&!index.has(d.day),"future or duplicate day");
   index.set(d.day,d);
 }
 const selected:Daily[]=[],reasons:string[]=[];
 // 28 full consecutive local days, no interpolation and no late revisions.
 for(let i=27;i>=0;i--){
   const day=shift(r.originDay,-i),d=index.get(day);
   if(!d)reasons.push(day+":missing");
   else if(d.availableAtMs>r.asOfMs)reasons.push(day+":not_available_at_origin");
   else if(!d.complete||!d.comparable||d.count===null)reasons.push(day+":incomplete_or_incomparable");
   else selected.push(d);
 }
 if(reasons.length)return {status:"insufficient_data",reasons,points:[]};
 const values=selected.map(d=>d.count!);
 const recent=mean(values.slice(21)),prior=mean(values.slice(14,21)),delta=recent-prior;
 // Descriptive direction, not statistical significance.
 const direction=delta>=Math.max(1,prior*.1)?"rising":delta<=-Math.max(1,prior*.1)?"falling":"stable";
 const prev=values.slice(0,27),m=median(prev),mad=median(prev.map(v=>Math.abs(v-m)));
 const threshold=m+Math.max(5,3*1.4826*mad);
 // Seasonal naive (last observed same weekday) is the independent benchmark.
 // Candidate: median of four same weekdays plus a damped recent level shift.
 // Scenario spread is descriptive historical variability, NOT a confidence interval.
 const points=Array.from({length:7},(_,i)=>{
   const same=[values[i],values[i+7],values[i+14],values[i+21]];
   const central=Math.max(0,median(same)+.5*delta);
   const spread=Math.max(1,...same.map(v=>Math.abs(v-median(same))),Math.abs(delta));
   return {day:shift(r.originDay,i+1),baseline:same[3],central:round(central),lowerScenario:round(Math.max(0,central-spread)),upperScenario:round(central+spread)};
 });
 return {status:"ready",version:VERSION,scope:{...r.scope},originDay:r.originDay,asOfMs:r.asOfMs,points,
 trend:{recentMean:round(recent),priorMean:round(prior),delta:round(delta),direction},
 anomaly:{observed:values[27],baseline:m,threshold:round(threshold),above:values[27]>=threshold},
 evidence:selected.map(({day,revision,sourceRef,availableAtMs})=>({day,revision,sourceRef,availableAtMs})),
 interpretation:"Observed counts only. Scenarios are not probability intervals or confirmed future events."};
}
