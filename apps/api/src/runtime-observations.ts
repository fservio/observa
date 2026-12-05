import type { Env } from "./types";
const hour=3_600_000;
const buckets=[50,100,200,300,400,500,750,1000,1500,2000,2500,3000,4000,5000,10000,30000];
type Metric="api_read"|"api_read_5xx"|"lcp";
type Bin={metric:Metric;bucket_ms:number;samples:number};

// -1 represents the open-ended tail. It must sort after all finite latency buckets.
export async function observe(env:Env,tenant:string,metric:Metric,ms:number,now=Date.now()) {
  if(!Number.isFinite(ms)||ms<0)return;
  const bound=buckets.find(limit=>ms<=limit)??-1;
  await env.DB.prepare(`INSERT INTO runtime_histograms VALUES(?,?,?,?,1)
    ON CONFLICT(tenant_id,hour_ms,metric,bucket_ms) DO UPDATE SET samples=samples+1`)
    .bind(tenant,Math.floor(now/hour)*hour,metric,bound).run();
}

export function distribution(rows:Bin[],percentile:number,target:number){
  const sorted=[...rows].sort((a,b)=>(a.bucket_ms<0?Infinity:a.bucket_ms)-(b.bucket_ms<0?Infinity:b.bucket_ms));
  const samples=sorted.reduce((sum,b)=>sum+b.samples,0);
  const within=sorted.reduce((sum,b)=>sum+(b.bucket_ms>=0&&b.bucket_ms<=target?b.samples:0),0);
  let accumulated=0;
  const rank=Math.ceil(samples*percentile);
  const bucket=sorted.find(b=>(accumulated+=b.samples)>=rank)?.bucket_ms;
  return {samples,within,upperMs:bucket!==undefined&&bucket>=0?bucket:null,overRange:bucket===-1};
}

export async function runtimeWindow(env:Env,tenant:string,days:number,now:number){
  // Histograms cover full UTC hours. Scheduler slots include only closed five-minute intervals.
  const end=Math.floor(now/hour)*hour, start=end-days*24*hour, step=300000;
  const toTick=Math.floor(now/step)*step;
  const [histogram,origin,ticks]=await Promise.all([
    env.DB.prepare(`SELECT metric,bucket_ms,SUM(samples) AS samples FROM runtime_histograms
      WHERE tenant_id=? AND hour_ms>=? AND hour_ms<? GROUP BY metric,bucket_ms`).bind(tenant,start,end).all<Bin>(),
    env.DB.prepare(`SELECT max(e.started_ms,unixepoch(t.created_at)*1000) AS started FROM runtime_monitoring_epoch e
      JOIN tenants t ON t.id=? WHERE e.id=1`).bind(tenant).first<{started:number}>(),
    env.DB.prepare(`SELECT COUNT(*) AS observed,COALESCE(SUM(success),0) AS completed FROM scheduler_observations
      WHERE tenant_id=? AND tick_ms>=? AND tick_ms<?`).bind(tenant,toTick-days*86400000,toTick).first<{observed:number;completed:number}>()
  ]);
  const fromTick=Math.max(toTick-days*86400000,Math.ceil((origin?.started??now)/step)*step);
  const planned=Math.max(0,(toTick-fromTick)/step);
  const rows=histogram.results;
  return {fromHour:start,toHour:end,fromTick,toTick,planned,observed:ticks?.observed??0,completed:ticks?.completed??0,
    api:distribution(rows.filter(b=>b.metric!=="lcp"),.95,500),
    serverErrors:rows.filter(b=>b.metric==="api_read_5xx").reduce((sum,b)=>sum+b.samples,0),
    lcp:distribution(rows.filter(b=>b.metric==="lcp"),.75,2500)};
}

export async function pruneObservations(env:Env,now=Date.now()){
  const limit=now-35*24*hour;
  await env.DB.batch([env.DB.prepare("DELETE FROM scheduler_observations WHERE tick_ms<?").bind(limit),
    env.DB.prepare("DELETE FROM runtime_histograms WHERE hour_ms<?").bind(limit)]);
}

export async function collectionCycle(env:Env,tenant:string,tick:number|undefined,
    planners:Record<string,()=>Promise<unknown>>,dispatch:()=>Promise<unknown>){
  const started=Date.now(),failed:string[]=[];
  const run=async(name:string,action:()=>Promise<unknown>)=>{
    try{ await action(); } catch{ failed.push(name); console.error("scheduler.step_failed",name); }
  };
  await Promise.all(Object.entries(planners).map(([name,action])=>run(name,action)));
  await run("dispatch",dispatch);
  if(tick!==undefined){
    await env.DB.prepare(`INSERT INTO scheduler_observations VALUES(?,?,?,?,?)
      ON CONFLICT(tenant_id,tick_ms) DO UPDATE SET success=excluded.success,elapsed_ms=excluded.elapsed_ms,
      failed_steps=excluded.failed_steps WHERE scheduler_observations.success=0`)
      .bind(tenant,tick,Number(failed.length===0),Math.max(0,Date.now()-started),failed.sort().join(",")).run();
  }
  return !failed.length;
}
