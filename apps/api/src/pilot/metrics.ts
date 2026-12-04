type Definition={label:string;unit:"ratio"|"minutes";target:number;min:number;stat?:"median"|"p95";maximum?:boolean};
export const definitions={
  coverage:{label:"Cobertura de janelas digitais",unit:"ratio",target:.95,min:20},
  precision:{label:"Precisão de sinais",unit:"ratio",target:.85,min:30},
  recall:{label:"Recall de sinais",unit:"ratio",target:.80,min:30},
  digital_detection:{label:"Latência de detecção digital",unit:"minutes",target:30,min:20,stat:"p95"},
  acknowledgement:{label:"Tempo de reconhecimento",unit:"minutes",target:60,min:20,stat:"p95"},
  assignment:{label:"Tempo de atribuição",unit:"minutes",target:60,min:20,stat:"p95"},
  critical_traceability:{label:"Rastreabilidade de fatos críticos",unit:"ratio",target:1,min:20},
  editorial_review:{label:"Tempo de revisão editorial",unit:"minutes",target:60,min:10,stat:"median"},
  commitments_on_time:{label:"Compromissos no prazo",unit:"ratio",target:.90,min:10},
  radio_latency:{label:"Latência de transcrição",unit:"minutes",target:5,min:20,stat:"p95"},
  radio_coverage:{label:"Cobertura por emissora",unit:"ratio",target:.95,min:10},
  radio_wer:{label:"Taxa de erro de palavras (WER)",unit:"ratio",target:.25,min:1000,maximum:true},
} satisfies Record<string,Definition>;
export type Metric=keyof typeof definitions;
type SourceValue={numerator?:unknown;denominator?:unknown;eligible?:unknown;values?:unknown;period?:unknown;ref?:unknown;method?:unknown};
type Input=SourceValue&{baseline?:SourceValue;exclusions?:{reason:unknown;count:unknown}[];sampleRef?:unknown};
const count=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0&&x<=1_000_000_000;
const text=(x:unknown):x is string=>typeof x==="string"&&x.trim().length>0&&x.length<=200;

function summarize(input:SourceValue,metric:Metric){
  const def:Definition=definitions[metric];
  if(def.unit==="ratio"){
    const {numerator,denominator}=input;
    if(!count(numerator)||!count(denominator)||(!def.maximum&&numerator>denominator))return null;
    return {n:denominator,value:denominator?numerator/denominator:null,numerator,denominator,eligible:null,median:null,p95:null,complete:true};
  }
  const {eligible,values}=input;
  if(!count(eligible)||!Array.isArray(values)||values.length>Math.min(eligible,10000)||
    !values.every(x=>typeof x==="number"&&Number.isFinite(x)&&x>=0&&x<=1e12))return null;
  const sorted=[...values].sort((a,b)=>a-b),n=sorted.length;
  const median=n?(sorted[Math.floor((n-1)/2)]+sorted[Math.floor(n/2)])/2:null;
  const p95=n?sorted[Math.ceil(.95*n)-1]:null;
  return {n,value:def.stat==="median"?median:p95,numerator:null,denominator:null,eligible,median,p95,complete:eligible>0&&n/eligible>=.9};
}

export function evaluate(metric:Metric,raw:unknown,method:string){
  const input=raw&&typeof raw==="object"&&!Array.isArray(raw)?raw as Input:null;
  const result=input?summarize(input,metric):null;
  const def:Definition=definitions[metric];
  const exclusions=Array.isArray(input?.exclusions)?input.exclusions.filter((entry):entry is {reason:string;count:number}=>
    !!entry&&text(entry.reason)&&count(entry.count)).slice(0,25):[];
  const validExclusions=Array.isArray(input?.exclusions)&&exclusions.length===input.exclusions.length;
  const baselineRaw=input?.baseline;
  const baselineValue=baselineRaw&&baselineRaw.method===method&&text(baselineRaw.period)&&text(baselineRaw.ref)?summarize(baselineRaw,metric):null;
  const baseline=baselineValue?.complete&&baselineValue.n>=def.min&&baselineValue.value!==null?
    {...baselineValue,period:baselineRaw!.period,ref:baselineRaw!.ref}:null;
  const enough=result?.complete&&result.n>=def.min&&result.value!==null&&validExclusions&&text(input?.sampleRef);
  const pass=enough&&(def.unit==="minutes"||def.maximum?result.value!<=def.target:result.value!>=def.target);
  return {result,baseline,exclusions,sampleRef:text(input?.sampleRef)?input.sampleRef:null,
    status:(!enough?"insufficient":pass?"pass":"fail") as "insufficient"|"pass"|"fail"};
}
