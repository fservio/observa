import {Daily,Request,Scope,dayEnd,dayMs,shift,forecast,demand,sameScope,validateRow,validateScope,DAY} from "./engine";
export type Fold={request:Request;history:readonly Daily[];actuals:readonly Daily[]};
type Pair={horizon:number;actual:number;central:number;baseline:number};
function metrics(p:readonly Pair[],k:"central"|"baseline"){
 if(!p.length)return null;
 const errors=p.map(v=>v[k]-v.actual);
 return {n:p.length,mae:errors.reduce((s,v)=>s+Math.abs(v),0)/p.length,bias:errors.reduce((s,v)=>s+v,0)/p.length};
}
/** Explicit archived vintages only: do not reconstruct historical availability from current tables. */
export function backtest(scope:Scope,folds:readonly Fold[],evaluationAsOfMs:number){
 validateScope(scope);
 demand(Number.isSafeInteger(evaluationAsOfMs)&&evaluationAsOfMs>=0&&folds.length<=52,"invalid evaluation");
 const sorted=[...folds].sort((a,b)=>a.request.originDay.localeCompare(b.request.originDay));
 const manifests:{originDay:string;asOfMs:number;history:{day:string;revision:string;sourceRef:string;availableAtMs:number}[];actuals:{day:string;revision:string;sourceRef:string;availableAtMs:number}[]}[]=[];
 const pairs:Pair[]=[],skipped:{originDay:string;reason:string}[]=[];
 let last=-Infinity;
 for(const f of sorted){
   const origin=dayMs(f.request.originDay);
   demand(origin-last>=7*DAY&&sameScope(f.request.scope,scope)&&f.request.asOfMs<=evaluationAsOfMs,"overlapping folds or invalid scope");
   last=origin;
   demand(f.actuals.length<=7,"actual limit");
   const actual=new Map<string,Daily>();
   for(const a of f.actuals){
     validateRow(a,scope);
     demand(a.day>=shift(f.request.originDay,1)&&a.day<=shift(f.request.originDay,7)&&!actual.has(a.day),"invalid actual window");
     actual.set(a.day,a);
   }
   const pred=forecast(f.request,f.history);
   if(pred.status!=="ready"){skipped.push({originDay:f.request.originDay,reason:pred.status});continue;}
   // Use all seven comparable realized days or exclude the whole fold.
   if(pred.points.some(v=>{const a=actual.get(v.day);return !a||a.count===null||!a.complete||!a.comparable||a.availableAtMs>evaluationAsOfMs||dayEnd(v.day)>evaluationAsOfMs;})){
     skipped.push({originDay:f.request.originDay,reason:"actuals_unavailable_or_incomparable"});continue;
   }
   manifests.push({originDay:pred.originDay,asOfMs:pred.asOfMs,history:pred.evidence,actuals:pred.points.map(v=>{const {day,revision,sourceRef,availableAtMs}=actual.get(v.day)!;return {day,revision,sourceRef,availableAtMs};})});
   pred.points.forEach((v,i)=>pairs.push({horizon:i+1,actual:actual.get(v.day)!.count!,central:v.central,baseline:v.baseline}));
 }
 const candidate=metrics(pairs,"central"),baseline=metrics(pairs,"baseline");
 const improvement=candidate&&baseline&&baseline.mae>0?1-candidate.mae/baseline.mae:null;
 return {folds:folds.length,eligibleFolds:pairs.length/7,skipped,manifests,candidate,baseline,improvement,
 byHorizon:Array.from({length:7},(_,i)=>({horizon:i+1,candidate:metrics(pairs.filter(v=>v.horizon===i+1),"central"),baseline:metrics(pairs.filter(v=>v.horizon===i+1),"baseline")})),
 status:pairs.length/7>=12?"evaluation_available":"insufficient_evaluation",
 interpretation:"Paired descriptive evaluation on supplied vintages; no guarantee of future performance or production approval."};
}
