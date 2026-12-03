import {inspectWav,sha256,RATE} from "./wav";
export interface Actor {tenantId:string;userId:string}
export interface AudioGrant {
  tenantId:string; recordingId:string; revision:string; sourceId:string;
  audioHash:string; startSample:number; endSample:number; model:string;
  authorized:boolean; externalProcessing:boolean; expiresAt:number;
}
export interface Ports {
  // Authoritative store, object-level access, current version and permissions. Never client supplied.
  grant(actor:Actor,recordingId:string,revision:string,startSample:number):Promise<AudioGrant|null>;
  // Private immutable bytes of the exact approved segment, not a user URL.
  audio(grant:AudioGrant):Promise<Uint8Array>;
  // Atomically reserve across all relevant budgets and deduplicate by tenant + job key.
  // Reservation is retained on every uncertain failure; no auto retries.
  reserve(tenantId:string,key:string,amountMicroUsd:number):Promise<boolean>;
  // Persist transcript and financial disposition atomically, rechecking grant version in transaction.
  complete(actor:Actor,grant:AudioGrant,result:Transcript):Promise<boolean>;
  transcribe(audio:Uint8Array,model:string):Promise<string>;
  now():number;
}
export interface Transcript {
  key:string; tenantId:string; recordingId:string; revision:string; sourceId:string;
  audioHash:string; model:string; startSample:number; endSample:number; sampleRate:16000;
  text:string; status:"unreviewed"; evidenceKind:"transcript_report";
  timestampPrecision:"clip_interval"; reservedMicroUsd:number;
}
const safe=(s:unknown):s is string=>typeof s==="string"&&s.length>0&&s.length<=200&&!/[\x00-\x1f]/.test(s);
function allowed(a:Actor,g:AudioGrant|null,recordingId:string,revision:string,startSample:number,now:number):g is AudioGrant {
 return !!g&&safe(a.tenantId)&&safe(a.userId)&&g.tenantId===a.tenantId&&g.recordingId===recordingId&&
  g.revision===revision&&g.startSample===startSample&&safe(g.sourceId)&&safe(g.model)&&
  /^[a-f0-9]{64}$/.test(g.audioHash)&&Number.isSafeInteger(g.startSample)&&g.startSample>=0&&
  Number.isSafeInteger(g.endSample)&&g.endSample>g.startSample&&g.endSample<=RATE*600&&
  g.authorized===true&&g.externalProcessing===true&&Number.isFinite(now)&&Number.isFinite(g.expiresAt)&&g.expiresAt>now;
}
function equal(a:AudioGrant,b:AudioGrant):boolean{
 return a.tenantId===b.tenantId&&a.recordingId===b.recordingId&&a.revision===b.revision&&
 a.sourceId===b.sourceId&&a.audioHash===b.audioHash&&a.startSample===b.startSample&&a.endSample===b.endSample&&a.model===b.model;
}
export function reserveCost(samples:number,rateMicroUsdPerMinute:number):number{
 if(!Number.isSafeInteger(samples)||samples<=0||samples>RATE*120||!Number.isSafeInteger(rateMicroUsdPerMinute)||rateMicroUsdPerMinute<=0||rateMicroUsdPerMinute>1e9) throw Error("invalid_price_or_duration");
 return Math.ceil(samples/(RATE*60))*rateMicroUsdPerMinute;
}
export async function runVoice(ports:Ports,actor:Actor,request:{recordingId:string;revision:string;startSample:number},config:{enabled:boolean;egressEnabled:boolean;rateMicroUsdPerMinute:number;model:string}):Promise<Transcript>{
 if(config.enabled!==true||config.egressEnabled!==true) throw Error("disabled");
 const {recordingId,revision,startSample}=request;
 if(!safe(recordingId)||!safe(revision)||!Number.isSafeInteger(startSample)||startSample<0) throw Error("invalid_request");
 const g=await ports.grant(actor,recordingId,revision,startSample);
 if(!allowed(actor,g,recordingId,revision,startSample,ports.now())||g.model!==config.model) throw Error("not_authorized");
 // Snapshot avoids accidental mutation of a returned grant object.
 const grant={...g};
 const audio=new Uint8Array(await ports.audio(grant));
 const samples=inspectWav(audio);
 if(samples!==grant.endSample-grant.startSample||samples>RATE*120||await sha256(audio)!==grant.audioHash) throw Error("audio_integrity");
 const amount=reserveCost(samples,config.rateMicroUsdPerMinute);
 const key=await sha256(new TextEncoder().encode(JSON.stringify([actor.tenantId,recordingId,revision,startSample,grant.endSample,grant.audioHash,grant.model])));
 const check=async()=>{
   const current=await ports.grant(actor,recordingId,revision,startSample);
   if(!allowed(actor,current,recordingId,revision,startSample,ports.now())||!equal(grant,current)) throw Error("authorization_changed");
 };
 await check();
 if(!await ports.reserve(actor.tenantId,key,amount)) throw Error("budget_or_duplicate");
 await check();
 const text=await ports.transcribe(audio,grant.model);
 if(typeof text!=="string"||new TextEncoder().encode(text).length>24000||/[\x00]/.test(text)) throw Error("invalid_transcript");
 // Empty text is allowed: it does not prove absence of speech or a problem.
 await check();
 const result:Transcript={key,tenantId:actor.tenantId,recordingId,revision,sourceId:grant.sourceId,
 audioHash:grant.audioHash,model:grant.model,startSample,endSample:grant.endSample,sampleRate:16000,
 text:text.trim(),status:"unreviewed",evidenceKind:"transcript_report",timestampPrecision:"clip_interval",reservedMicroUsd:amount};
 if(!await ports.complete(actor,grant,result)) throw Error("commit_rejected");
 return result;
}
