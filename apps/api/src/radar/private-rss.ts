// Private Worker invoked through a service binding. The caller cannot pick a destination.
export const fixedPolicy = "fixed-public-https-no-redirects-robots-v1";
const feeds = new Map([
  ["https://www.pi.gov.br/feed/", "https://www.pi.gov.br/robots.txt"],
  ["https://somosnoticia.com.br/feed/", "https://somosnoticia.com.br/robots.txt"],
]);
const userAgent = "ObservaRadar";

export function robotsAllows(text: string, path: string): boolean {
  const groups: {agents:string[]; rules:{allow:boolean;pattern:string}[]}[] = [];
  let group:{agents:string[];rules:{allow:boolean;pattern:string}[]}|undefined;
  let inRules=false;
  for(const raw of text.split(/\r?\n/u)){
    const hit=raw.replace(/#.*$/u,"").match(/^\s*([A-Za-z-]+)\s*:\s*(.*?)\s*$/u);
    if (!hit) continue;
    const [,key,value]=hit;
    const field=key.toLowerCase();
    if(field==="user-agent"){
      if(!group||inRules){group={agents:[],rules:[]};groups.push(group);inRules=false;}
      group.agents.push(value.toLowerCase());
    }else if(group&&(field==="disallow"||field==="allow")){
      inRules=true;
      if(value)group.rules.push({allow:field==="allow",pattern:value});
    }
  }
  const scoped=groups.filter(item=>item.agents.includes(userAgent.toLowerCase()));
  const applicable=scoped.length?scoped:groups.filter(item=>item.agents.includes("*"));
  let length=-1, allowed=true;
  for(const {rules} of applicable)for(const rule of rules){
    if(!rule.pattern.startsWith("/"))continue;
    const terminal=rule.pattern.endsWith("$");
    const value=terminal?rule.pattern.slice(0,-1):rule.pattern;
    const expression=value.split("*").map(piece=>piece.replace(/[.*+?^${}()|[\]\\]/gu,"\\$&")).join(".*");
    if(!new RegExp("^"+expression+(terminal?"$":""),"u").test(path))continue;
    const size=value.replaceAll("*","").length;
    if(size>length||(size===length&&rule.allow)){length=size;allowed=rule.allow;}
  }
  return allowed;
}

async function boundedText(response: Pick<Response,"body"|"headers">,limit:number) {
  const reader=response.body?.getReader();
  if(!reader)throw new Error("empty_body");
  const decoder=new TextDecoder("utf-8",{fatal:true});
  let bytes=0,text="";
  try {
    while(true){
      const part=await reader.read();
      if(part.done) break;
      bytes+=part.value.byteLength;
      if(bytes>limit){await reader.cancel();throw new Error("body_too_large");}
      text+=decoder.decode(part.value,{stream:true});
    }
    return text+decoder.decode();
  }finally{reader.releaseLock();}
}

export async function handleFeed(request:Request, transport:typeof fetch=(input,init)=>globalThis.fetch(input,init)) {
  if(request.method!=="POST"||request.url!=="https://radar-egress.invalid/v1/rss")return new Response(null,{status:404});
  let input:{url?:unknown;host?:unknown};
  try{input=JSON.parse(await boundedText(request,4096));}catch{return new Response(null,{status:400});}
  if(!input||typeof input.url!=="string"||!feeds.has(input.url)||input.host!==new URL(input.url).hostname)
    return new Response(null,{status:400});
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),10_000);
  const init:RequestInit={redirect:"manual",signal:controller.signal,headers:{"User-Agent":userAgent}};
  const get=async(url:string)=>{
    const reply=await transport(url,init);
    if(reply.status===200&&!reply.redirected)return reply;
    await reply.body?.cancel().catch(()=>{});
    const retry=reply.headers.get("retry-after");
    throw new Response(null,{status:502,headers:retry?{"Retry-After":retry}:undefined});
  };
  try {
    const robots=await boundedText(await get(feeds.get(input.url)!),16_000);
    if(!/^[ \t]*user-agent\s*:/imu.test(robots)||!robotsAllows(robots,new URL(input.url).pathname))
      return new Response(null,{status:403});
    const xml=await boundedText(await get(input.url),90_000);
    if(!/<(?:rss|feed|rdf:RDF)(?:\s|>)/iu.test(xml.slice(0,4096))||/<!DOCTYPE|<!ENTITY/iu.test(xml))
      return new Response(null,{status:502});
    return Response.json({xml,chargedMicros:0},{headers:{"X-Radar-Access-Policy":fixedPolicy,"Cache-Control":"no-store"}});
  }catch(error){return error instanceof Response?error:new Response(null,{status:502});}
  finally{clearTimeout(timer);}
}
export default {fetch(request:Request){return handleFeed(request);}};
