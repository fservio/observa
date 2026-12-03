import {inspectWav,sha256} from "./wav";

export interface Manifest {
 tenantId:string; sourceId:string; recordingId:string; revision:"1";
 authorizationId:string; policyVersion:string; audioHash:string;
 startSample:0; endSample:number; sampleRate:16000; captureSession:string;
 clipIndex:number; receivedAt:string; timestampPrecision:"clip_interval"; origin:"live_stream";
}
export interface WorkerIdentity {tenantId:string; workerId:string}
export interface IngestPorts {
 authenticate(req:Request):Promise<WorkerIdentity|null>;
 // Must verify source, policy version, expiry, transfer permission and worker scope server-side.
 authorize(actor:WorkerIdentity,m:Manifest):Promise<boolean>;
 // Durable idempotent commit: private immutable R2 object + D1 manifest + durable dispatch intent.
 // Recheck authorization at commit. Same ID and identical manifest/hash -> duplicate; changed -> conflict.
 // Never return accepted until all durable prerequisites are committed; use transactional outbox for queue.
 accept(actor:WorkerIdentity,m:Manifest,audio:Uint8Array):Promise<"accepted"|"duplicate"|"conflict"|"denied">;
 now():number;
}
const keys=["tenantId","sourceId","recordingId","revision","authorizationId","policyVersion","audioHash","startSample","endSample","sampleRate","captureSession","clipIndex","receivedAt","timestampPrecision","origin"].sort().join(",");
const id=(s:unknown):s is string=>typeof s==="string"&&/^[A-Za-z0-9_-]{1,100}$/.test(s);
const uuid=(s:unknown):s is string=>typeof s==="string"&&/^[a-f0-9]{32}$/.test(s);
function valid(m:unknown,now:number):m is Manifest {
 if(!m||typeof m!=="object"||Array.isArray(m)||Object.keys(m).sort().join(",")!==keys) return false;
 const a=m as Manifest, received=Date.parse(a.receivedAt);
 return id(a.tenantId)&&id(a.sourceId)&&uuid(a.recordingId)&&a.revision==="1"&&id(a.authorizationId)&&id(a.policyVersion)&&
 typeof a.audioHash==="string"&&/^[a-f0-9]{64}$/.test(a.audioHash)&&a.startSample===0&&Number.isInteger(a.endSample)&&
 a.endSample>=16000*15&&a.endSample<=16000*120&&a.sampleRate===16000&&uuid(a.captureSession)&&
 Number.isSafeInteger(a.clipIndex)&&a.clipIndex>=0&&a.clipIndex<=20&&typeof a.receivedAt==="string"&&
 /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|\+00:00)$/.test(a.receivedAt)&&
 Number.isFinite(now)&&Number.isFinite(received)&&received<=now+300000&&
 a.timestampPrecision==="clip_interval"&&a.origin==="live_stream";
}
const reply=(status:number,value:object)=>new Response(JSON.stringify(value),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
const MAX=5_200_000;
async function readBounded(req:Request):Promise<unknown>{
 const n=req.headers.get("Content-Length");
 if(n!==null&&(!/^\d+$/.test(n)||Number(n)>MAX)) throw Error("size");
 if(!req.body) throw Error("body");
 const reader=req.body.getReader(), decoder=new TextDecoder("utf-8",{fatal:true});
 let total=0, text="";
 let timer:ReturnType<typeof setTimeout>|undefined;
 const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("deadline")),15000);});
 try{
  while(true){const r=await Promise.race([reader.read(),deadline]); if(r.done) break; total+=r.value.length;
   if(total>MAX){await reader.cancel();throw Error("size");}
   text+=decoder.decode(r.value,{stream:true});
  }
  return JSON.parse(text+decoder.decode());
 } catch(error) {void reader.cancel().catch(()=>{});throw error;} finally {clearTimeout(timer);reader.releaseLock();}
}
export async function ingestRadio(req:Request,ports:IngestPorts,enabled:boolean):Promise<Response>{
 if(enabled!==true) return reply(404,{error:"disabled"});
 if(req.method!=="POST") return reply(405,{error:"method"});
 if(req.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase()!=="application/json") return reply(415,{error:"content_type"});
 // Service credentials only; no cookie fallback.
 if(!req.headers.get("Authorization")?.startsWith("Bearer ")) return reply(401,{error:"unauthorized"});
 try{
  const actor=await ports.authenticate(req);
  if(!actor||!id(actor.tenantId)||!id(actor.workerId)) return reply(401,{error:"unauthorized"});
  let input:unknown; try{input=await readBounded(req);}catch{return reply(400,{error:"invalid_body"});}
  if(!input||typeof input!=="object"||Object.keys(input).sort().join(",")!=="audioBase64,manifest") return reply(400,{error:"invalid_body"});
  const {manifest:m,audioBase64:b}=input as {manifest:unknown;audioBase64:unknown};
  if(!valid(m,ports.now())||req.headers.get("Idempotency-Key")!==m.recordingId) return reply(400,{error:"invalid_manifest"});
  if(m.tenantId!==actor.tenantId||!await ports.authorize(actor,m)) return reply(403,{error:"forbidden"});
  let audio:Uint8Array;
  try{
   if(typeof b!=="string"||b.length>5_120_060||b.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(b)) throw Error("base64");
   const decoded=atob(b);
   audio=new Uint8Array(decoded.length);
   for(let i=0;i<decoded.length;i++) audio[i]=decoded.charCodeAt(i);
   if(inspectWav(audio)!==m.endSample||await sha256(audio)!==m.audioHash) throw Error("integrity");
  }catch{return reply(400,{error:"audio_integrity"});}
  if(!await ports.authorize(actor,m)) return reply(403,{error:"forbidden"});
  const result=await ports.accept(actor,m,audio);
  if(result==="denied") return reply(403,{error:"forbidden"});
  if(result==="conflict") return reply(409,{error:"conflict"});
  if(result!=="accepted"&&result!=="duplicate") return reply(503,{error:"unavailable"});
  return reply(result==="accepted"?201:200,{accepted:true,recordingId:m.recordingId,audioHash:m.audioHash});
 }catch{return reply(503,{error:"unavailable"});}
}
