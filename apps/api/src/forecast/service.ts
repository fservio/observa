import {Scope,Daily,Request,Forecast,forecast,demand,sameScope,validateScope} from "./engine";
export type Actor={tenantId:string;actorId:string};
export interface Repository {
 // Both methods must use authoritative identity, ACL, catalog and frozen daily vintages.
 authorize(actor:Actor,scope:Scope):Promise<boolean>;
 history(actor:Actor,request:Request):Promise<readonly Daily[]>;
}
export async function runForecast(actor:Actor,request:Request,enabled:boolean,repo:Repository):Promise<Forecast>{
 validateScope(request.scope);
 demand(typeof enabled==="boolean"&&!!actor.actorId&&actor.tenantId===request.scope.tenantId,"forbidden");
 if(!enabled)return {status:"disabled",reasons:["feature_disabled"],points:[]};
 demand(await repo.authorize(actor,request.scope),"forbidden");
 const rows=await repo.history(actor,{...request,enabled:true});
 demand(rows.every(d=>sameScope(d.scope,request.scope)),"scope mismatch");
 const result=forecast({...request,enabled:true},rows);
 demand(await repo.authorize(actor,request.scope),"forbidden");
 return result;
}
