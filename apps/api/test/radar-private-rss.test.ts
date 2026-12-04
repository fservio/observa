import {expect,it,vi} from "vitest";
import {fixedPolicy,handleFeed,robotsAllows} from "../src/radar/private-rss";

const feed="https://www.pi.gov.br/feed/";
const request=(url=feed,host="www.pi.gov.br")=>new Request("https://radar-egress.invalid/v1/rss",{
  method:"POST",body:JSON.stringify({url,host}),
});

it("only fetches the two fixed URL paths and refuses redirects or robots denials",async()=>{
  const transport=vi.fn(async()=>new Response("User-agent: *\nDisallow: /feed/"));
  for(const url of ["https://127.0.0.1/feed/","https://www.pi.gov.br@private.test/feed/",
    "https://www.pi.gov.br/other","https://www.pi.gov.br/feed/?to=another","http://www.pi.gov.br/feed/"]){
    expect((await handleFeed(request(url),transport)).status).toBe(400);
  }
  expect(transport).not.toHaveBeenCalled();
  expect((await handleFeed(request(),transport)).status).toBe(403);
  expect(transport).toHaveBeenCalledOnce();
  const redirect=vi.fn(async()=>new Response(null,{status:302,headers:{Location:"https://another.test/feed/"}}));
  expect((await handleFeed(request(),redirect)).status).toBe(502);
  expect(redirect).toHaveBeenCalledOnce();
  expect(robotsAllows("User-agent: *\nDisallow: /\n\nUser-agent: ObservaRadar\nAllow: /feed/$","/feed/")).toBe(true);
});

it("validates both responses and reports zero external fee only on a valid feed",async()=>{
  const transport=vi.fn(async(input,init)=>{
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    return new Response(String(input).endsWith("robots.txt")?
      "User-agent: *\nDisallow: /wp-admin/":"<rss><channel></channel></rss>");
  });
  const response=await handleFeed(request(),transport);
  expect(response.status).toBe(200);
  expect(response.headers.get("X-Radar-Access-Policy")).toBe(fixedPolicy);
  expect(await response.json()).toMatchObject({chargedMicros:0});
  expect(transport.mock.calls.map(call=>call[0])).toEqual(["https://www.pi.gov.br/robots.txt",feed]);
  const oversized=vi.fn(async(input)=>new Response(String(input).endsWith("robots.txt")?
    "User-agent: *\nAllow: /":"<rss>"+ "x".repeat(90000)+"</rss>"));
  expect((await handleFeed(request(),oversized)).status).toBe(502);
});
