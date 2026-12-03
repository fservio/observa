import { expect,it } from "vitest";
import { createSession } from "../src/auth";
import { maintainVoice, type VoiceJob } from "../src/voice/worker";
import { sha256 } from "../src/voice/wav";
import { dispatchRadio } from "../src/radio/service";
import server from "../src/index";
import { testDatabase } from "./database";

const origin="http://127.0.0.1:8804";
const token="43".repeat(32);
const source="d09842a6-b46c-4d28-84e4-9d98bdff1fe3";
const service="/api/internal/radio/";
const id="a".repeat(32);
function wave(){
  const samples=15*16000,array=new Uint8Array(44+samples*2),view=new DataView(array.buffer);
  array.set(new TextEncoder().encode("RIFF"),0);
  array.set(new TextEncoder().encode("WAVEfmt "),8);
  array.set(new TextEncoder().encode("data"),36);
  view.setUint32(4,array.length-8,true);view.setUint32(16,16,true);
  view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,16000,true);view.setUint32(28,32000,true);
  view.setUint16(32,2,true);view.setUint16(34,16,true);view.setUint32(40,samples*2,true);
  return array;
}

async function fixture(){
  const db=testDatabase(), now=Date.now(), digest=await sha256(new TextEncoder().encode(token));
  const stored=new Map<string,{size:number;customMetadata:{sha256:string};checksums:{toJSON():{sha256:string}}}>();
  const results:VoiceJob[]=[];
  const behavior={storageFailure:false,queueFailure:false,revokeDuringPut:false};
  const bucket={
    async put(key:string,audio:Uint8Array,opts:{sha256:string;customMetadata:{sha256:string}}){
      if(behavior.storageFailure) throw Error("fixture_storage_unavailable");
      const hash=await sha256(audio);
      expect(opts.sha256).toBe(hash);
      if(stored.has(key)) return null;
      const value={size:audio.length,customMetadata:opts.customMetadata,checksums:{toJSON:()=>({sha256:hash})}};
      stored.set(key,value);
      if(behavior.revokeDuringPut) db.sqlite.exec("UPDATE radio_workers SET revoked_ms=1");
      return value;
    },
    async head(key:string){return stored.get(key)??null;},
    async delete(key:string){stored.delete(key);},
  };
  const queue={async sendBatch(data:{body:VoiceJob}[]){
    if(behavior.queueFailure) throw Error("fixture_queue_unavailable");
    results.push(...data.map(row=>row.body));
  }};
  Object.assign(db.env,{APP_ENV:"staging",WEB_ORIGIN:origin,VOICE_PREVIEW_ENABLED:"true",RADIO_PREVIEW_ENABLED:"true",
    VOICE_AUDIO:bucket,VOICE_QUEUE:queue,SHIELD_CLOUDFLARE_INGRESS:"true",SHIELD_RATE_SECRET:"radio-fixture-minimum-32-bytes-key"});
  db.sqlite.exec(`UPDATE users SET role='tenant_admin' WHERE id='user-a';
    INSERT INTO users(id,tenant_id,name,email,password_hash,role,can_approve)
      VALUES('reviewer','a','Review','qa@example.test','x','director',1);
    INSERT INTO atlas_service_grants VALUES('a','user-a','2211001',${now-5000},${now+86400000},0,'qa');
    INSERT INTO voice_sources(tenant_id,id,owner_id,reviewer_id,station,program,provenance,municipality,
      rights_ref,expires_ms,retention_days,created_ms)
      VALUES('a','${source}','user-a','reviewer','Rádio teste','Exercício','Fixture','2211001','qa',${now+86400000},2,${now-5000});
    INSERT INTO radio_workers VALUES('a','collector','${digest}',${now+86400000},NULL,'user-a',${now-5000});
    INSERT INTO radio_directory VALUES('a','${source}','collector','https://stream.example.invalid/live','mp3','qa','own test',
      NULL,'p1','[{"days":[0,1,2,3,4,5,6],"start":"00:00","end":"23:59"},
      {"days":[0,1,2,3,4,5,6],"start":"23:58","end":"00:01"}]',${now+86400000},4000000,${now-5000},NULL);`);
  const wav=wave(),audioHash=await sha256(wav);
  const manifest={tenantId:"a",sourceId:source,recordingId:id,revision:"1",authorizationId:"qa",policyVersion:"p1",audioHash,
    startSample:0,endSample:240000,sampleRate:16000,captureSession:"c".repeat(32),clipIndex:0,
    receivedAt:new Date().toISOString().replace(/\.\d+Z$/u,"Z"),timestampPrecision:"clip_interval",origin:"live_stream"};
  const upload=(override:Partial<typeof manifest>={},bearer=token)=>{
    const data={...manifest,...override};
    return server.fetch(new Request(origin+service+"ingest",{method:"POST",
      headers:{Authorization:"Bearer "+bearer,"Content-Type":"application/json","Idempotency-Key":data.recordingId,"CF-Connecting-IP":"192.0.2.88"},
      body:JSON.stringify({manifest:data,audioBase64:Buffer.from(wav).toString("base64")})}),db.env);
  };
  return {...db,upload,stored,results,behavior,manifest};
}

it("recovers a failed object write and dispatches the persisted outbox after a broker interruption", async()=>{
  const db=await fixture();
  try{
    db.behavior.storageFailure=true;
    expect((await db.upload()).status).toBe(503);
    expect(db.sqlite.prepare("SELECT state FROM voice_recordings").get()?.state).toBe("uploading");
    expect(db.results).toHaveLength(0);
    db.behavior.storageFailure=false;db.behavior.queueFailure=true;
    expect((await db.upload()).status).toBe(201);
    expect(db.sqlite.prepare("SELECT status FROM radio_outbox").get()?.status).toBe("pending");
    db.behavior.queueFailure=false;
    await dispatchRadio(db.env);
    expect(db.results).toHaveLength(1);
    expect(Object.keys(db.results[0]).sort()).toEqual(["kind","recordingId","startSample","tenantId"]);
    expect((await db.upload()).status).toBe(200);
    expect(db.results).toHaveLength(1);
    expect((await db.upload({clipIndex:1})).status).toBe(409);
  }finally{db.sqlite.close();}
});

it("deduplicates concurrent identical transfers and refuses another tenant or a different recording ID for the same slot",async()=>{
  const db=await fixture();
  try{
    const retries=await Promise.all(Array.from({length:4},()=>db.upload()));
    expect(retries.map(response=>response.status).sort()).toEqual([200,200,200,201]);
    expect(db.stored.size).toBe(1);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM radio_outbox").get()?.n).toBe(1);
    expect((await db.upload({tenantId:"b"})).status).toBe(403);
    expect((await db.upload({recordingId:"b".repeat(32)})).status).toBe(409);
  }finally{db.sqlite.close();}
});

it("revalidates service authority after writing R2 and leaves no visible or ACKed clip after revocation",async()=>{
  const db=await fixture();
  try{
    db.behavior.revokeDuringPut=true;
    expect((await db.upload()).status).toBe(403);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM radio_outbox").get()?.n).toBe(0);
    expect((await db.upload()).status).toBe(401);
    db.sqlite.exec("UPDATE voice_recordings SET created_ms=0");
    await maintainVoice(db.env);
    expect(db.stored.size).toBe(0);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM radio_disposals").get()?.n).toBe(1);
  }finally{db.sqlite.close();}
});

it("leaves collector capture off in preview and does not grant directory access to a browser bearer",async()=>{
  const db=await fixture();
  try{
    const req=new Request(origin+service+"config",{headers:{Authorization:"Bearer "+token,"CF-Connecting-IP":"192.0.2.88"}});
    const config=await server.fetch(req,db.env);
    expect(await config.json()).toMatchObject({enabled:false,delivery_enabled:false,stations:[]});
    const session=await createSession(db.env,"reviewer");
    const directory=await server.fetch(new Request(origin+"/api/radio/overview",{headers:{Origin:origin,Cookie:"observa_session="+session}}),db.env);
    expect(directory.status).toBe(403);
    db.env.RADIO_PREVIEW_ENABLED="false";
    expect((await server.fetch(req,db.env)).status).toBe(404);
  }finally{db.sqlite.close();}
});
