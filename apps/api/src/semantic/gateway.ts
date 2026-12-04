import {assertContext,assertSpace,bytes,checkVector,ident,type Context,type Space} from "./engine";
export interface Provider {embed(text:string,space:Space):Promise<{values:number[];tokens:number;providerId?:string}>}
export interface Ledger {
  // Atomic, tenant-scoped reservation. Reject duplicate request IDs. Persist unknown charges.
  reserve(tenantId:string,requestId:string,microUsd:number,dayUtc:string,cap:number):Promise<boolean>;
  settle(tenantId:string,requestId:string,microUsd:number,tokens:number,providerId?:string,reason?:string):Promise<void>;
  unknown?(tenantId:string,requestId:string,reason:string):Promise<void>;
}
export type Config={enabled:boolean;space:Space;usdPerMillion:number;dailyMicroUsd:number};
export class Gateway {
  constructor(private provider:Provider,private ledger:Ledger,private config:Config,private clock:()=>number=Date.now,
    private beforeProvider?:(ctx:Context,requestId:string)=>Promise<void>){}
  // egressAllowed must come from server policy, never request body. No automatic retries.
  async embed(ctx:Context,text:string,requestId:string,egressAllowed:boolean,guard?:()=>Promise<void>){
    assertContext(ctx);assertSpace(this.config.space);
    if(typeof text!=="string"||!text.trim()||bytes(text)>3000)throw Error("invalid_embedding_input");
    if(this.config.enabled!==true||egressAllowed!==true)throw Error("egress_denied");
    if(!ident(requestId)||!Number.isFinite(this.config.usdPerMillion)||this.config.usdPerMillion<=0||
      this.config.usdPerMillion>10000||!Number.isSafeInteger(this.config.dailyMicroUsd)||this.config.dailyMicroUsd<=0)throw Error("invalid_config");
    const now=this.clock();if(!Number.isSafeInteger(now)||now<0)throw Error("invalid_clock");
    // Conservative byte-based input estimate, not provider billing guarantee.
    const reserve=Math.ceil((bytes(text)+32)*this.config.usdPerMillion);
    if(!await this.ledger.reserve(ctx.tenantId,requestId,reserve,new Date(now).toISOString().slice(0,10),this.config.dailyMicroUsd))throw Error("budget_or_duplicate");
    if (guard) {
      try { await guard(); }
      catch (error) {
        await this.ledger.settle(ctx.tenantId,requestId,0,0,undefined,"egress_revalidation_denied");
        throw error;
      }
    }
    let r: Awaited<ReturnType<Provider["embed"]>>;
    try {
      await this.beforeProvider?.(ctx,requestId);
      r=await this.provider.embed(text,this.config.space);
      checkVector(r.values,this.config.space);
      if(!Number.isSafeInteger(r.tokens)||r.tokens<1||r.tokens>10000000)throw Error("invalid_usage");
    } catch (error) {
      await this.ledger.unknown?.(ctx.tenantId,requestId,"provider_outcome_unknown");
      throw error;
    }
    const actual=Math.ceil(r.tokens*this.config.usdPerMillion);
    await this.ledger.settle(ctx.tenantId,requestId,actual,r.tokens,r.providerId);
    return {space:{...this.config.space},values:r.values,tokens:r.tokens,estimatedMicroUsd:actual};
  }
}
