import {expect,it} from "vitest";
import {createSession} from "../src/auth";
import {archiveScope,lastClosed} from "../src/forecast/repository";
import {DAY,dayEnd,shift} from "../src/forecast/engine";
import worker from "../src/index";
import {testDatabase} from "./database";

const origin="http://127.0.0.1:8805",city="2211001", now=Date.now(), last=lastClosed(now), basis="a".repeat(64);
const metric="cases" as const;
const ref={source:"nexus-canonical-cases",expectedSources:0,successfulJobs:0,failedJobs:0,unclassified:0,refs:[]};
function setup(){
  const db=testDatabase(), start=dayEnd(shift(last,-150))-DAY;
  Object.assign(db.env,{APP_ENV:"staging",WEB_ORIGIN:origin,FORECAST_ENABLED:"true",FORECAST_SHADOW_ENABLED:"true",
    FORECAST_PREVIEW_ENABLED:"true",SHIELD_RATE_SECRET:"forecast-test-synthetic-rate-key-32",SHIELD_CLOUDFLARE_INGRESS:"true"});
  db.sqlite.exec(`UPDATE users SET role='tenant_admin',can_approve=1 WHERE id='user-a';
    INSERT INTO users(id,tenant_id,name,email,password_hash,role) VALUES
      ('field','a','Técnica','field@example.test','fixture','technician'),
      ('outside','b','Outra organização','foreign@example.test','fixture','tenant_admin');
    INSERT INTO atlas_service_grants VALUES ('a','user-a','${city}',${now-60000},${now+DAY},${start},'fixture'),
      ('a','field','${city}',${now-60000},${now+DAY},${start},'fixture'),
      ('b','outside','${city}',${now-60000},${now+DAY},${start},'fixture');
    INSERT INTO forecast_scopes VALUES ('a','${city}','cases',${start},'fixture',NULL),
      ('a','${city}','confirmed_incidents',${start},'fixture',NULL);`);
  return {...db,start};
}
type Fixture=ReturnType<typeof setup>;
function synthetic(db:Fixture,fn:(index:number)=>number,options:{late?:boolean}={}){
  const query=db.sqlite.prepare(`INSERT INTO forecast_snapshots VALUES ('a',?,'cases',?,?,?,?,?,1,?,'synthetic')`);
  for(let i=0;i<140;i++){
    const day=shift(last,i-139), time=dayEnd(day)+1000;
    query.run(city,day,time,"fixture-"+i,basis,fn(i),JSON.stringify(ref));
    if(options.late&&i===27) query.run(city,day,time+DAY+1000,"late-correction",basis,5000,JSON.stringify(ref));
  }
}
async function fetchScoped(db:Fixture,token:string,query="outlook?city="+city+"&metric=cases",method="GET"){
  return worker.fetch(new Request(origin+"/api/forecast/"+query,{method,headers:{Origin:origin,Cookie:"observa_session="+token,
    "CF-Connecting-IP":"192.0.2.90"}}),db.env);
}
it("keeps zero absent without proof, promotes on trusted current closure and prevents backdating",async()=>{
  const db=setup(), config={tenantId:"a",municipalityCode:city,metric,starts:db.start};
  try {
    const parallel=await Promise.all(Array.from({length:5},()=>archiveScope(db.env,config,now)));
    expect(parallel.filter(Boolean)).toHaveLength(1);
    const partial=db.sqlite.prepare("SELECT observed_count,comparable,basis FROM forecast_snapshots").get()!;
    expect(partial).toMatchObject({observed_count:null,comparable:0});
    expect(()=>db.sqlite.prepare(`INSERT INTO forecast_closures VALUES('a',?,'cases',?,?,?,'user-a',?)`)
      .run(city,last,partial.basis,"fixture",dayEnd(last)-1)).toThrow();
    db.sqlite.prepare("INSERT INTO forecast_closures(tenant_id,municipality_code,metric,day,basis,proof,signed_by) VALUES('a',?,'cases',?,?,?,'user-a')")
      .run(city,last,partial.basis,"fixture-proof");
    expect(await archiveScope(db.env,config,now)).toBe(true);
    expect(db.sqlite.prepare("SELECT observed_count,comparable FROM forecast_snapshots ORDER BY published_ms DESC LIMIT 1").get())
      .toMatchObject({observed_count:0,comparable:1});
    expect(()=>db.sqlite.exec("UPDATE forecast_snapshots SET observed_count=99")).toThrow();
    expect(await archiveScope(db.env,{...config,starts:now},now)).toBe(false);
  }finally{db.sqlite.close();}
});

it("compares 12 disjoint final folds, separates late revisions and uses no undocumented city or client parameters",async()=>{
  const db=setup();
  try{
    synthetic(db,i=>20+Math.round(11*Math.sin(Math.floor(i/7)*8/5))+i%7,{late:true});
    const token=await createSession(db.env,"user-a");
    const result=await fetchScoped(db,token);
    expect(result.status).toBe(200);
    const data=await result.json<Record<string, any>>();
    expect(data.synthetic).toBe(true);
    expect(data.calibration.eligible).toBe(4);
    expect(data.evaluation.eligibleFolds).toBe(12);
    expect(data.decision).toBe("candidate_shadow");
    expect(data.evaluation.improvement).toBeGreaterThan(.1);
    expect(data.projection.points).toHaveLength(7);
    expect(data.manifests[0].history.some((r:{revision:string})=>r.revision==="late-correction")).toBe(false);
    expect((await fetchScoped(db,token,"outlook?city=2207702&metric=cases")).status).toBe(404);
    expect((await fetchScoped(db,token,"outlook?city="+city+"&metric=cases&asOf=2025")).status).toBe(400);
    expect((await fetchScoped(db,token,"outlook?city="+city+"&metric=cases","POST")).status).toBe(405);
    for(const name of ["field","outside"]){
      const limited=await createSession(db.env,name);
      expect((await fetchScoped(db,limited)).status).toBe(404);
    }
    db.env.FORECAST_PREVIEW_ENABLED="false";
    const shadow=await (await fetchScoped(db,token)).json<Record<string,any>>();
    expect(shadow.synthetic).toBe(false);
    expect(shadow.projection).toBeNull();
  }finally{db.sqlite.close();}
});

it("retains the seasonal reference when its error is zero and aborts on access revocation during a read",async()=>{
  const db=setup();
  try{
    synthetic(db,()=>0);
    const token=await createSession(db.env,"user-a");
    const data=await (await fetchScoped(db,token)).json<Record<string,any>>();
    expect(data.decision).toBe("baseline");
    expect(data.evaluation.baseline.mae).toBe(0);
    expect(data.evaluation.improvement).toBeNull();
    expect(data.projection.points.every((p:object)=>!("central" in p))).toBe(true);
    const prepare=db.env.DB.prepare.bind(db.env.DB);
    db.env.DB.prepare=(sql:string)=>{
      if(sql.includes("LIMIT 2001")) db.sqlite.exec("DELETE FROM atlas_service_grants WHERE actor_id='user-a'");
      return prepare(sql);
    };
    expect((await fetchScoped(db,token)).status).toBe(404);
  }finally{db.sqlite.close();}
});

it("rolls civil days at midnight in Fortaleza",()=>{
  expect(lastClosed(Date.parse("2026-12-03T02:59:59Z"))).toBe("2026-12-01");
  expect(lastClosed(Date.parse("2026-12-03T03:00:00Z"))).toBe("2026-12-02");
});
