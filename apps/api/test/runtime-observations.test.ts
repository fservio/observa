import {expect,it,vi} from "vitest";
import {testDatabase} from "./database";
import {observe,runtimeWindow,collectionCycle,pruneObservations} from "../src/runtime-observations";
import {triageCachedCaptions} from "../src/collectors/instagram";

it("isolates planner failures, dispatches healthy work and measures missing slots without counting retries twice",async()=>{
  const {env,sqlite}=testDatabase(),now=Date.UTC(2026,11,6),start=now-900000;
  try{
    sqlite.prepare("UPDATE runtime_monitoring_epoch SET started_ms=?").run(start);
    sqlite.exec("UPDATE tenants SET created_at='2026-01-01'");
    const dispatch=vi.fn(async()=>{});
    const fail=async()=>{throw Error("unavailable");};
    expect(await collectionCycle(env,"a",start,{web:fail,rss:async()=>{}},dispatch)).toBe(false);
    expect(await collectionCycle(env,"a",start,{web:async()=>{}},dispatch)).toBe(true);
    await collectionCycle(env,"a",start+300000,{rss:fail},dispatch);
    await collectionCycle(env,"b",start+600000,{},dispatch);
    expect(dispatch).toHaveBeenCalledTimes(4);
    await observe(env,"a","api_read",122,now-3600000);
    await observe(env,"a","api_read_5xx",520,now-3600000);
    await observe(env,"a","lcp",31000,now-3600000);
    await observe(env,"b","lcp",100,now-3600000);
    const w=await runtimeWindow(env,"a",7,now);
    expect(w).toMatchObject({planned:3,observed:2,completed:1,serverErrors:1,
      api:{samples:2,within:1,upperMs:750},lcp:{samples:1,within:0,upperMs:null,overRange:true}});
    await pruneObservations(env,now+36*86400000);
    expect(sqlite.prepare("SELECT count(*) n FROM runtime_histograms").get()?.n).toBe(0);
  }finally{sqlite.close();}
});

it("triages only cached captions from authorized profiles with active terms and makes no network calls",async()=>{
  const {env,sqlite}=testDatabase(),network=vi.fn(()=>{throw Error("network");});
  vi.stubGlobal("fetch",network);
  try{
    sqlite.exec(`INSERT INTO sources(id,tenant_id,type,provider,name,status) VALUES
      ('ig','a','instagram','scrapfly','A','active'),('other','b','instagram','scrapfly','B','active');
      INSERT INTO managed_instagram_program VALUES('a','running',NULL),('b','running',NULL);
      INSERT INTO monitoring_terms(id,tenant_id,term,action,match_type,channels_json,status)
        VALUES('w','a','sem água','include','phrase','["instagram"]','active')`);
    const insert=sqlite.prepare("INSERT INTO instagram_backlog(tenant_id,source_id,external_id,canonical_url,item_json) VALUES(?,?,?,?,?)");
    for(const [id,text] of [["1","Estamos sem água"],["2","futebol"],["3","Bad"],["4","missing"]])
      insert.run("a","ig",id,"https://www.instagram.com/p/"+id+"/",id==="4"?null:id==="3"?"{":JSON.stringify({content:text}));
    insert.run("b","other","1","https://www.instagram.com/p/1/",JSON.stringify({content:"outra organização"}));
    sqlite.exec("INSERT INTO instagram_collection_locks VALUES('ig','a','x',datetime('now','+1 hour'))");
    await triageCachedCaptions(env,"a");
    expect(sqlite.prepare("SELECT COUNT(*) n FROM instagram_backlog WHERE state='pending'").get()?.n).toBe(5);
    sqlite.exec("DELETE FROM instagram_collection_locks");
    await triageCachedCaptions(env,"a");await triageCachedCaptions(env,"a");
    expect(sqlite.prepare("SELECT state FROM instagram_backlog ORDER BY id").all().map(r=>r.state))
      .toEqual(["ready","filtered","pending","pending","pending"]);
    expect(network).not.toHaveBeenCalled();
  }finally{vi.unstubAllGlobals();sqlite.close();}
});
