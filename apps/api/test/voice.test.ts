import {expect,it,vi} from "vitest";
import {MODELS} from "../src/ai-core/config";
import {createSession} from "../src/auth";
import {listPilotUsage,D1Ledger} from "../src/ai-core/ledger";
import worker from "../src/index";
import {maintainVoice,runVoiceJob,type VoiceJob} from "../src/voice/worker";
import {inspectWav,RATE,segmentWav,sha256} from "../src/voice/wav";
import {testDatabase} from "./database";

const origin="http://127.0.0.1:8803",city="2211001",now=Date.now(),future=new Date(now+86400000).toISOString();
function wav(samples=16000){
  const bytes=new Uint8Array(44+samples*2),view=new DataView(bytes.buffer),write=(s:string,o:number)=>bytes.set(new TextEncoder().encode(s),o);
  write("RIFF",0);write("WAVEfmt ",8);write("data",36);
  view.setUint32(4,bytes.length-8,true);view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
  view.setUint32(24,RATE,true);view.setUint32(28,RATE*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);
  view.setUint32(40,samples*2,true);
  return bytes;
}
function fixture(preview=true){
  const db=testDatabase();
  const jobs:VoiceJob[]=[];
  const objects=new Map<string,{bytes:Uint8Array;customMetadata:Record<string,string>}>();
  const bucket={
    async put(key:string,bytes:Uint8Array,opts:{customMetadata:Record<string,string>}){objects.set(key,{bytes:new Uint8Array(bytes).slice(),customMetadata:opts.customMetadata});},
    async get(key:string,{range}:{range:{offset:number;length:number}}){
      const stored=objects.get(key);
      if(!stored)return null;
      return {customMetadata:stored.customMetadata,arrayBuffer:async()=>stored.bytes.slice(range.offset,range.offset+range.length).buffer};
    },
    async delete(key:string){objects.delete(key);},
  } as unknown as R2Bucket;
  const queue={async sendBatch(batch:{body:VoiceJob}[]){jobs.push(...batch.map(item=>item.body));}} as unknown as Queue<VoiceJob>;
  Object.assign(db.env,{APP_ENV:"staging",WEB_ORIGIN:origin,VOICE_ENABLED:"true",VOICE_RELEASE_APPROVED:"true",VOICE_PREVIEW_ENABLED:String(preview),
    VOICE_AI_EGRESS_ENABLED:"true",VOICE_MODEL:"gpt-transcribe",VOICE_QUEUE:queue,VOICE_AUDIO:bucket,
    AI_CORE_ENABLED:"true",OPENAI_API_KEY:"unit-test-transport-only",SHIELD_CLOUDFLARE_INGRESS:"true",SHIELD_RATE_SECRET:"voice-synthetic-minimum-32-bytes"});
  db.sqlite.exec(`UPDATE users SET role='platform_admin',can_approve=1 WHERE id='user-a';
    INSERT INTO users(id,tenant_id,name,email,password_hash,role,can_approve) VALUES
    ('r','a','Revisora','r@example.test','fixture','director',1),('no','a','Sem atribuição','n@example.test','fixture','technician',1),
    ('other','b','Outro tenant','o@example.test','fixture','tenant_admin',1);
    INSERT INTO atlas_service_grants SELECT 'a',id,'${city}',${now-10000},${now+200000},0,'synthetic' FROM users WHERE tenant_id='a';
    INSERT INTO ai_core_tenant_settings (tenant_id,enabled,daily_micro_usd,routine_model,strategic_model,updated_by)
      VALUES('a',1,8000,'${MODELS[0].id}','${MODELS[1].id}','user-a');`);
  return {...db,jobs,objects};
}
type Fixture=ReturnType<typeof fixture>;
function invoke(db:Fixture,token:string,path:string,body?:object|Uint8Array,requestOrigin=origin){
  const raw=body instanceof Uint8Array;
  return worker.fetch(new Request(origin+"/api/voice/"+path,{method:body?"POST":"GET",
    headers:{Origin:requestOrigin,Cookie:"observa_session="+token,"CF-Connecting-IP":"192.0.2.76",
      "Content-Type":raw?"audio/wav":"application/json",...(raw?{"X-Observa-Voice-Origin":"arquivo%20sint%C3%A9tico"}:{})},
    body:raw?new Uint8Array(body):body&&JSON.stringify(body)}),db.env);
}
async function send(db:Fixture,id:string) {
  const token=await createSession(db.env,id);
  return (path:string,body?:object|Uint8Array,originOverride?:string)=>invoke(db,token,path,body,originOverride);
}
async function read(response:Response,status:number){
  const data=await response.json() as {id:string;record:{hash:string};rows:Record<string,unknown>[];matches:unknown[];duplicate?:boolean};
  expect(response.status,JSON.stringify(data)).toBe(status);
  return data;
}
async function source(author:Awaited<ReturnType<typeof send>>,egress=false){
  return (await read(await author("sources",{station:"Emissora de teste",program:"Boletim sintético",provenance:"Arquivo de validação",
    municipality:city,rightsRef:"fixture-rights",reviewerId:"r",expires:future,retentionDays:5,publicBroadcast:true,
    ...(egress?{egressRef:"fixture-egress"}:{})}),201)).id;
}
it("processes authorized WAV through identifier-only queues, private range playback, review and retention",async()=>{
  const db=fixture();
  try{
    const author=await send(db,"user-a"),reviewer=await send(db,"r"),outsider=await send(db,"other"), unassigned=await send(db,"no");
    const channel=await source(author), path="sources/"+channel+"/recordings", audio=wav();
    const rejected=audio.slice();rejected[0]=0;
    await read(await author(path,rejected),400);
    await read(await author(path,audio,"https://denied.example"),403);
    const {id}=await read(await author(path,audio),201);
    expect(await read(await author(path,audio),201)).toMatchObject({id,duplicate:true});
    expect(db.objects.size).toBe(1);
    expect(db.jobs).toEqual([{kind:"voice",tenantId:"a",recordingId:id,startSample:0}]);
    const transport=vi.fn();
    await Promise.all(db.jobs.concat(db.jobs).map(job=>runVoiceJob(db.env,job,transport)));
    expect(transport).not.toHaveBeenCalled();
    const recording="recordings/"+id;
    const detail=await read(await reviewer(recording),200);
    expect(detail.record.hash).toBe(await sha256(audio));
    expect(detail.rows[0]).toMatchObject({state:"local",version:null,startSample:0,endSample:RATE});
    const playable=await reviewer(recording+"/0/audio");
    expect(playable.status).toBe(200);
    expect(playable.headers.get("Cache-Control")).toBe("no-store");
    expect(new Uint8Array(await playable.arrayBuffer())).toEqual(audio);
    expect((await outsider(recording+"/0/audio")).status).toBe(404);
    expect((await unassigned(recording)).status).toBe(404);
    expect((await author(recording+"/0/review",{expected:0,text:"Sem revisão independente."})).status).toBe(409);
    const revisions=await Promise.all(["Relato de falta de água na área.","Versão concorrente"].map(text=>reviewer(recording+"/0/review",{expected:0,text})));
    expect(revisions.map(r=>r.status).sort()).toEqual([201,409]);
    await read(await reviewer(recording+"/0/review",{expected:1,text:"Não há confirmação da falta de água no exercício."}),201);
    expect((await read(await reviewer(recording),200)).rows.map(r=>r.version)).toEqual([2,1]);
    expect((await read(await reviewer("search",{term:"confirmação"}),200)).matches).toHaveLength(1);
    expect((await read(await outsider("search",{term:"confirmação"}),200)).matches).toHaveLength(0);
    expect(db.sqlite.prepare("SELECT group_concat(metadata_json) AS audit FROM audit_logs WHERE entity_type='voice'").get()?.audit).not.toMatch(/falta|confirmação/);
    await read(await author("sources/"+channel+"/revoke",{}),200);
    expect((await reviewer(recording+"/0/audio")).status).toBe(404);
    await maintainVoice(db.env);
    expect(db.objects.size).toBe(0);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM voice_transcripts").get()?.n).toBe(0);
  }finally{db.sqlite.close();}
});

it("reserves against the shared ledger once, stores duration only and reconciles per request",async()=>{
  const db=fixture(false);
  const transport=vi.fn(async (url:unknown,init:RequestInit={})=>{
    expect(url).toBe("https://api.openai.com/v1/audio/transcriptions");
    expect(init.redirect).toBe("error");
    expect((init.body as FormData).get("model")).toBe("gpt-transcribe");
    return Response.json({text:"Trecho sintético de avaliação do gateway."});
  });
  try{
    const author=await send(db,"user-a"),reviewer=await send(db,"r");
    const channel=await source(author,true);
    const {id}=await read(await author("sources/"+channel+"/recordings",wav()),201);
    await Promise.all([runVoiceJob(db.env,db.jobs[0],transport),runVoiceJob(db.env,db.jobs[0],transport)]);
    expect(transport).toHaveBeenCalledTimes(1);
    expect((await read(await reviewer("recordings/"+id),200)).rows[0]).toMatchObject({origin:"machine",version:1,billing:"estimated"});
    const row=db.sqlite.prepare("SELECT request_id,state,samples,charged_micro_usd FROM ai_audio_runs").get()!;
    expect(row).toMatchObject({state:"estimated",samples:RATE,charged_micro_usd:4500});
    expect((await listPilotUsage(db.env.DB,"a")).totals?.charged).toBe(4500);
    expect(await new D1Ledger(db.env.DB,"user-a").reserve("a",new Date().toISOString().slice(0,10),"text-spend",4000,8000,MODELS[0].id,"briefing")).toBe(false);
    const reconciliation={id:row.request_id as string,reference:"invoice-synthetic-1",amount:75};
    await read(await author("reconcile",reconciliation),200);
    await read(await author("reconcile",reconciliation),409);
    expect((await listPilotUsage(db.env.DB,"a")).totals?.charged).toBe(75);
  }finally{db.sqlite.close();}
});

it("preserves uncertain charges after transport failure or revocation and never retries",async()=>{
  for(const reason of ["timeout","revocation"]){
    const db=fixture(false);
    try{
      const author=await send(db,"user-a");
      const channel=await source(author,true);
      await read(await author("sources/"+channel+"/recordings",wav()),201);
      const transport=vi.fn(async()=>{
        if(reason==="timeout") throw Error("fixture_timeout");
        db.sqlite.exec("UPDATE voice_sources SET revoked_ms=1");
        return Response.json({text:"Conteúdo retido após revogação."});
      });
      await runVoiceJob(db.env,db.jobs[0],transport);
      await runVoiceJob(db.env,db.jobs[0],transport);
      expect(transport).toHaveBeenCalledTimes(1);
      expect(db.sqlite.prepare("SELECT state,charged_micro_usd FROM ai_audio_runs").get()).toMatchObject({state:"unknown",charged_micro_usd:4500});
      expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM voice_transcripts").get()?.n).toBe(0);
    }finally{db.sqlite.close();}
  }
});

it("retains sample order through a quiet boundary and rejects corrupt R2 bytes before provider access",async()=>{
  const audio=wav(RATE*62);
  const clips=[...segmentWav(audio)];
  expect(clips).toHaveLength(2);
  expect(clips[0].endSample).toBeLessThan(60*RATE);
  expect(clips[1].startSample).toBe(clips[0].endSample);
  expect(clips.reduce((sum,c)=>sum+inspectWav(c.audio),0)).toBe(62*RATE);
  const db=fixture(false);
  try{
    const author=await send(db,"user-a"),channel=await source(author,true);
    await read(await author("sources/"+channel+"/recordings",wav()),201);
    db.objects.values().next().value!.bytes[44]=1;
    const transport=vi.fn();
    await expect(runVoiceJob(db.env,db.jobs[0],transport)).rejects.toThrow("audio_hash_mismatch");
    expect(transport).not.toHaveBeenCalled();
  }finally{db.sqlite.close();}
});
