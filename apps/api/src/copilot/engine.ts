import { runCore,prepareEvidence,CoreError,type Context,type Evidence,type Result,type Config,type Provider,type Ledger,type Task } from "../ai-core/core";
import { HttpError } from "../http";

export const modes=["executive","crisis","territory","knowledge","editorial"] as const;
export type Mode = typeof modes[number];
export type Input = {mode:Mode;question:string;municipality?:string;nonce:string;sessionRevision:string;useSemantic:boolean};
export type Scope = {ctx:Context;sessionId:string;revision:string;modes:readonly Mode[];preview:boolean};
export type Reference = {id:string;version:string;kind:Evidence["kind"];source:string;scope:string;updatedAt:string;excerpt:string;
  locator?:string;validUntil?:string;period?:{start:string;endExclusive:string};link?:string};
export type ReadResult = {evidence:readonly Evidence[];references:readonly Reference[];complete:boolean};
export type Reply =
  | {mode:Mode;status:"answered";result:Result;references:readonly Reference[]}
  | {mode:Mode;status:"evidence_only";reason?:"unverified_analysis";references:readonly Reference[]}
  | {mode:Mode;status:"insufficient";reason:"no_evidence"|"incomplete_scope"};

export interface Dependencies {
  editorialFormat?: string;
  authorize():Promise<Scope>;
  read(ctx:Context,input:Input):Promise<ReadResult>;
  core(ctx:Context,input:Input):Promise<{config:Config;provider:Provider;ledger:Ledger;id:string;checkReservation:()=>Promise<boolean>}>;
}

export class CopilotError extends Error { constructor(readonly code:string,readonly status=400){super(code);} }
const size=(s:string)=>new TextEncoder().encode(s).length;
const id=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_.:-]{1,128}$/u.test(v);
const nonce=/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu;
export function parseInput(raw:unknown):Input {
  if(!raw||typeof raw!=="object"||Array.isArray(raw)) throw new CopilotError("invalid_input");
  const o=raw as Record<string,unknown>;
  if(Object.keys(o).some(key=>!["mode","question","municipality","nonce","sessionRevision","useSemantic"].includes(key)) ||
     !modes.includes(o.mode as Mode) || typeof o.question!=="string" || !o.question.trim() || size(o.question)>1600 ||
     typeof o.nonce!=="string" || !nonce.test(o.nonce) || typeof o.sessionRevision!=="string" || !/^[a-f0-9]{64}$/u.test(o.sessionRevision) ||
     (o.municipality!==undefined && (typeof o.municipality!=="string" || !/^22\d{5}$/u.test(o.municipality))) ||
     (o.mode!=="knowledge" && !o.municipality) || (o.useSemantic!==undefined && typeof o.useSemantic!=="boolean") ||
     (o.useSemantic===true && o.mode!=="knowledge")) throw new CopilotError("invalid_input");
  return {mode:o.mode as Mode,question:o.question.trim(),municipality:o.municipality as string|undefined,
    nonce:o.nonce.toLowerCase(),sessionRevision:o.sessionRevision,useSemantic:o.useSemantic===true};
}

export function plan(input:Input):{task:Task;strategic:boolean;query:string;providerQuestion:string} {
  const purpose:Record<Mode,string>={
    executive:"Prepare um briefing executivo sobre os registros e as lacunas do recorte.",
    crisis:"Separe mensagens operacionais confirmadas, hipóteses e verificações a fazer.",
    territory:"Descreva os indicadores territoriais observados e a cobertura conhecida.",
    knowledge:"Resuma as evidências recuperadas e atribua cada relato à sua fonte.",
    editorial:"Prepare minuta interna a partir das mensagens operacionais aprovadas.",
  };
  const normalized=input.question.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase();
  const focuses=[[/\b(?:prazo|sla)\b/u,"Prazos registrados"],[/\b(?:prioridade|urgencia|alerta)\b/u,"Alertas e prioridades"],
    [/\b(?:cobertura|fonte|lacuna)\b/u,"Cobertura e lacunas"],[/\b(?:risco|crise|incidente)\b/u,"Registros de incidentes"]] as const;
  const focus=focuses.filter(([pattern])=>pattern.test(normalized)).map(([,label])=>label);
  return {task:input.mode==="editorial"?"editorial":"briefing",strategic:input.mode==="crisis"||input.mode==="editorial",
    query:input.question,providerQuestion:purpose[input.mode]+(focus.length?" Foco solicitado: "+focus.join(", ")+".":"")};
}
function checkScope(scope:Scope,input:Input) {
  if(!id(scope.ctx.actorId)||!id(scope.ctx.tenantId)||!id(scope.sessionId)) throw new CopilotError("unauthenticated",401);
  if(scope.revision!==input.sessionRevision) throw new CopilotError("session_changed",409);
  if(!scope.modes.includes(input.mode)) throw new CopilotError("forbidden",403);
}
function validateReading(scope:Scope,out:ReadResult) {
  const evidence=prepareEvidence(scope.ctx,out.evidence);
  if(typeof out.complete!=="boolean" || out.references.length!==evidence.length ||
    new Set(out.references.map(ref=>ref.id)).size!==out.references.length ||
    evidence.some(e=>!out.references.some(ref=>ref.id===e.id&&ref.version===e.version&&ref.kind===e.kind&&ref.excerpt===e.text)))
    throw new CopilotError("invalid_reader",503);
  return { ...out,evidence };
}
export async function ask(deps:Dependencies,input:Input):Promise<Reply> {
  const scope=await deps.authorize();
  checkScope(scope,input);
  const refresh=async()=>{
    const latest=await deps.authorize();
    checkScope(latest,input);
    if(latest.ctx.tenantId!==scope.ctx.tenantId||latest.ctx.actorId!==scope.ctx.actorId||
       latest.sessionId!==scope.sessionId||latest.preview!==scope.preview) throw new CopilotError("session_changed",409);
  };
  const read=async()=>{
    await refresh();
    const out=validateReading(scope,await deps.read(scope.ctx,input));
    await refresh();
    return out;
  };
  const initial=await read();
  if(!initial.complete) return {mode:input.mode,status:"insufficient",reason:"incomplete_scope"};
  if(!initial.evidence.length) return {mode:input.mode,status:"insufficient",reason:"no_evidence"};
  if(scope.preview) return {mode:input.mode,status:"evidence_only",references:initial.references};

  const core=await deps.core(scope.ctx,input);
  const p=plan(input);
  let references=initial.references;
  async function verify(sent:readonly Evidence[]) {
    const current=await read();
    const byId=new Map(current.evidence.map(row=>[row.id,row]));
    if(!current.complete || sent.some(item=>{
      const latest=byId.get(item.id);
      return !latest || latest.version!==item.version || latest.kind!==item.kind || latest.text!==item.text;
    })) throw new CopilotError("evidence_changed",409);
    references=current.references.filter(ref=>sent.some(item=>item.id===ref.id));
  }
  const providerQuestion = p.providerQuestion + (deps.editorialFormat
    ? " Formato editorial: "+deps.editorialFormat+". Preserve incertezas. Use apenas afirmações operacionais literalmente sustentadas."
    : " Para cada registro observado, copie seu texto integral em claims.text e em refs.quote. Use o mesmo ID e a mesma versão da evidência e uma referência por afirmação. Registre sugestões de análise em nextSteps e informações ausentes em gaps. Deixe draft vazio.");
  const result=await runCore({...core,id:()=>core.id,providerQuestion,
    retrieval:{async search(ctx,query) {
      if(ctx.tenantId!==scope.ctx.tenantId || ctx.actorId!==scope.ctx.actorId || query!==p.query)
        throw new CopilotError("forbidden",403);
      return initial.evidence;
    }},
    beforeGenerate:async sent=>{
      await verify(sent);
      if(!await core.checkReservation()) throw new CopilotError("reservation_changed",409);
    }},scope.ctx,p.task,p.query,p.strategic).catch(error=>{
    if (!deps.editorialFormat && error instanceof CoreError && [
      "invalid_answer","invalid_claim","insufficient_evidence","invalid_reference","unverified_reference","unconfirmed_fact",
    ].includes(error.code)) return null;
    throw error;
  });
  await verify(initial.evidence);
  return result ? {mode:input.mode,status:"answered",result,references}
    : {mode:input.mode,status:"evidence_only",reason:"unverified_analysis",references};
}

export function publicError(error:unknown) {
  if(error instanceof CopilotError) return {status:error.status,code:error.code};
  if(error instanceof HttpError && [400,401,403,404,409,422,429,503].includes(error.status))
    return {status:error.status,code:error.status===409?"evidence_changed":error.status===503?"analysis_unavailable":
      error.status===404?"object_unavailable":error.status===401?"unauthenticated":error.status===429?"rate_limited":
      error.status===403?"forbidden":"invalid_input"};
  if(error instanceof CoreError && error.code==="budget_or_duplicate") return {status:429,code:"budget_unavailable"};
  if(error instanceof CoreError && ["unverified_reference","unconfirmed_fact","invalid_reference"].includes(error.code))
    return {status:422,code:"invalid_evidence"};
  return {status:503,code:"analysis_unavailable"};
}
