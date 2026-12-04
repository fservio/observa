import {assertSpace,bytes,checkVector,type Space} from "./engine";
import { readBoundedJson } from "../shield/perimeter";
import type {Provider} from "./gateway";
export class OpenAIEmbeddingProvider implements Provider {
  constructor(private key:string,private transport:typeof fetch=(input,init)=>globalThis.fetch(input,init),private timeoutMs=15000){}
  async embed(text:string,space:Space){
    assertSpace(space);
    if(typeof text!=="string"||!text.trim()||bytes(text)>3000||!this.key||
      !["text-embedding-3-small","text-embedding-3-large"].includes(space.model)||
      space.dimensions>(space.model==="text-embedding-3-small"?1536:3072)||
      !Number.isInteger(this.timeoutMs)||this.timeoutMs<100||this.timeoutMs>60000)throw Error("invalid_provider_config");
    const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),this.timeoutMs);
    try {
      const response=await this.transport("https://api.openai.com/v1/embeddings",{
        method:"POST",headers:{"Authorization":`Bearer ${this.key}`,"Content-Type":"application/json"},
        redirect:"manual",signal:controller.signal,
        body:JSON.stringify({model:space.model,input:text,dimensions:space.dimensions,encoding_format:"float"})
      });
      if(!response.ok){await response.body?.cancel().catch(()=>{});throw Error("provider_http_error");}
      const raw=await readBoundedJson<unknown>(response,200_000);
      if(!raw||typeof raw!=="object")throw Error("provider_contract");
      const r=raw as {model?:unknown;data?:{index?:unknown;embedding?:unknown}[];usage?:{total_tokens?:unknown;prompt_tokens?:unknown}};
      if(r.model!==space.model||!Array.isArray(r.data)||r.data.length!==1||r.data[0]?.index!==0||
         !Array.isArray(r.data[0].embedding)||!Number.isSafeInteger(r.usage?.total_tokens)||
         Number(r.usage?.total_tokens)<1||Number(r.usage?.total_tokens)>10000000||
         r.usage?.prompt_tokens!==r.usage?.total_tokens)throw Error("provider_contract");
      const values=r.data[0].embedding as number[];checkVector(values,space);
      const ref=response.headers.get("x-request-id");
      return {values,tokens:r.usage!.total_tokens as number,providerId:ref && /^[A-Za-z0-9_-]{8,128}$/u.test(ref) ? ref : undefined};
    } finally {clearTimeout(timer);}
  }
}
