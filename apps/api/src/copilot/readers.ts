import { HttpError } from "../http";
import type { AuthUser, Env } from "../types";
import { minimizePublicMessage, searchPublicReports } from "../ai-core/source";
import { atlasWindow,catalogFor,municipality } from "../atlas/repository";
import { searchMemory } from "../memory/repository";
import { readMemoryEvidence } from "../memory/documents";
import { embeddingConfig } from "../semantic/config";
import { hybrid } from "../semantic/engine";
import { MemoryRepository } from "../semantic/repository";
import { requestDigest,semanticCore } from "../semantic/service";
import type { Context,Evidence } from "../ai-core/core";
import type { Input,ReadResult,Reference } from "./engine";
import type { copilotAccess } from "./access";

type Access = Awaited<ReturnType<typeof copilotAccess>>;
const iso=(timestamp:number)=>new Date(timestamp).toISOString();
const temporal=(window:{startMs:number;endMs:number})=>({start:iso(window.startMs),endExclusive:iso(window.endMs)});
const calendar=new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Fortaleza",dateStyle:"short"});
const range=(window:{startMs:number;endMs:number})=>`${calendar.format(window.startMs)} a ${calendar.format(window.endMs-1)} (Fortaleza)`;
const mapLink=(code:string)=>"#/atlas?code="+code;
const docLink=(id:string)=>"#/conhecimento?documento="+encodeURIComponent(id);

export function createReaders(env:Env,refresh:()=>Promise<Access>,anchor:number,semanticNonce:string) {
  let semantic:ReturnType<ReturnType<typeof semanticCore>["search"]>|undefined;
  async function knowledge(ctx:Context,input:Input,auth:Access):Promise<ReadResult> {
    const scope=auth.preview?"local":"ai", now=Date.now();
    const code=input.municipality;
    if (code && !auth.municipalities.some(city=>city.id===code)) throw new HttpError(404,"Município indisponível no escopo autorizado.");
    async function reports():Promise<ReadResult> {
      if (!auth.reportAccess) return {evidence:[],references:[],complete:true};
      const {items,partial}=await searchPublicReports(env,auth.user,input.question,code??null);
      const evidence=items.map(item=>({id:"report-"+item.mentionId,tenantId:auth.user.tenantId,
        kind:"public_report" as const,version:item.version,text:item.text}));
      const references=items.map((item,i)=>({id:evidence[i].id,kind:evidence[i].kind,version:item.version,
        source:item.source,scope:item.municipality??"Publicação monitorada",updatedAt:iso(now),excerpt:item.text,
        link:"#/ia-core?mencao="+encodeURIComponent(item.mentionId)}));
      return {evidence,references,complete:!partial};
    }
    if (!auth.hasDocuments && !input.useSemantic) return reports();
    if (input.useSemantic && !auth.hybrid) throw new HttpError(403,"Busca híbrida indisponível para esta análise.");
    if (input.useSemantic) {
      semantic??=semanticCore(env,auth.user,semanticNonce,async()=>{
        const latest=await refresh();
        if (!latest.hybrid || !latest.modes.includes("knowledge")) throw new HttpError(409,"A autorização de recuperação mudou.");
        return latest.user;
      },code??null).search(ctx,input.question);
      try {
        const evidence=await semantic;
        const latest=await Promise.all(evidence.map(async source=>{
          const row=await readMemoryEvidence(env,auth.user,source.id.slice(7),source.version,Date.now());
          // Territorial bindings and grants must also be checked on every re-read.
          if(!row || row.text!==source.text) throw new HttpError(409,"A evidência ou sua versão mudou.");
          return { ...source,documentId:row.documentId,title:row.title,locator:row.locator,validUntil:row.validUntil };
        }));
        if (code) {
          const current=await new MemoryRepository(env.DB,auth.user,embeddingConfig(env).space,code,false).candidates(ctx,input.question,"ai",Date.now());
          const ids=new Set(current.rows.map(row=>row.id));
          if(!current.complete || latest.some(row=>!ids.has(row.id))) return {evidence:[],references:[],complete:false};
        }
        return knowledgePayload(latest,now,code);
      } catch (error) {
        if (error instanceof Error && ["incomplete_retrieval","Cobertura vetorial insuficiente para esta consulta."].includes(error.message))
          return {evidence:[],references:[],complete:false};
        throw error;
      }
    }
    try {
      if (code) {
        const {space}=embeddingConfig(env);
        const repo=new MemoryRepository(env.DB,auth.user,space,code,false);
        const candidates=await repo.candidates(ctx,input.question,scope,now);
        if(!candidates.complete) return {evidence:[],references:[],complete:false};
        const result=hybrid(ctx,input.question,null,space,candidates.rows,scope,now,{complete:true});
        const byId=new Map(candidates.rows.map(row=>[row.id,row]));
        if (!result.results.length) return reports();
        return knowledgePayload(result.results.flatMap(({candidate})=>byId.get(candidate.id)??[]),now,code,auth.preview);
      }
      const rows=await searchMemory(env.DB,ctx,input.question,scope,now);
      if (!rows.length) return reports();
      return knowledgePayload(rows.map(row=>({...row,id:"memory:"+row.chunkId,version:row.versionId})),now,undefined,auth.preview);
    } catch (error) {
      if(error instanceof Error && error.message==="candidate_limit_refine_query") return {evidence:[],references:[],complete:false};
      throw error;
    }
  }

  async function operational(ctx:Context,input:Input,auth:Access):Promise<ReadResult> {
    const code=input.municipality;
    if (!code || !auth.municipalities.some(city=>city.id===code))
      throw new HttpError(404,"Município indisponível no escopo autorizado.");
    const window=atlasWindow(7,anchor), now=Date.now();
    const c=await catalogFor(env);
    const profile=await municipality(env,auth.user,c,code,window,now);
    const evidence:Evidence[]=[], references:Reference[]=[];
    const locality=profile.municipality.name;
    async function add(id:string,source:string,text:string,kind:Evidence["kind"]="observed_record",version?:string,validUntil?:string) {
      const revision=version??await requestDigest([id,text,iso(window.startMs),iso(window.endMs)]);
      evidence.push({id,tenantId:ctx.tenantId,version:revision,kind,text});
      references.push({id,version:revision,kind,source,scope:locality+" · área autorizada",updatedAt:iso(now),
        ...(validUntil?{validUntil}:{}),period:temporal(window),link:mapLink(profile.municipality.code),excerpt:text});
    }
    if(!profile.operationalAvailable || !profile.signals?.complete || !profile.cases?.complete || !profile.incidents?.complete)
      return {evidence:[],references:[],complete:false};
    const exact=`No recorte autorizado de ${locality} (${code}), de ${range(window)}, o Observa registrou ${profile.signals.value} manifestações classificadas, ${profile.cases.value} casos canônicos e ${profile.incidents.value} incidentes cadastrados. São registros do sistema no recorte e a cobertura histórica não foi comprovada.`;
    await add("territory:"+code,"Atlas · matriz territorial do Command Center",exact);
    if (profile.coverage) {
      await add("coverage:"+code,"Radar · saúde atual das fontes",
        `Na leitura atual de ${locality}, ${profile.coverage.healthy} de ${profile.coverage.expected} fontes configuradas estão atualizadas. A leitura atual não comprova cobertura histórica.`);
    }
    if (profile.sentinel?.items.length) {
      const open=profile.sentinel.items.filter(row=>!row.closed).length;
      await add("sentinel:"+code,"Sentinel · alertas registrados",
        `A amostra de alertas registrados de ${locality} contém ${profile.sentinel.items.length} entradas, das quais ${open} estão abertas.${profile.sentinel.truncated?" A amostra foi limitada a 20 entradas.":""} Alertas não confirmam incidente operacional.`);
    }
    if (profile.nexus) {
      await add("nexus:"+code,"Nexus · relações candidatas",
        `No recorte de ${range(profile.nexus.window)}, o Nexus localizou ${profile.nexus.count} relações candidatas em ${locality}.${profile.nexus.complete?"":" A amostra é parcial."} As relações exigem revisão e não comprovam identidade de acontecimentos.`);
    }
    if (["crisis","editorial"].includes(input.mode)) {
      const records=await verifiedIncidents(env,auth.user,code,window,now);
      if (records.results.length>5) return {evidence:[],references:[],complete:false};
      for(const row of records.results) {
        const text=minimizePublicMessage(row.message);
        if (!text || new TextEncoder().encode(text).length>2400) return {evidence:[],references:[],complete:false};
        await add("incident:"+row.id,"Incidente · mensagem pública aprovada",text,
          "approved_fact",String(row.version),new Date(row.validUntil).toISOString());
      }
      if (input.mode==="editorial" && !evidence.some(row=>row.kind==="approved_fact")) return {evidence:[],references:[],complete:true};
    }
    return {evidence,references,complete:true};
  }

  return async(ctx:Context,input:Input)=>{
    const auth=await refresh();
    return input.mode==="knowledge"?knowledge(ctx,input,auth):operational(ctx,input,auth);
  };
}

type KnowledgeRow = Pick<Evidence,"id"|"version"|"kind"|"text"|"tenantId"> & {
  documentId:string; title:string; locator:string; validUntil:number|null;
};
function knowledgePayload(rows:readonly KnowledgeRow[],now:number,code?:string,preview=false):ReadResult{
  const evidence:Evidence[]=[], references:Reference[]=[];
  let total=0;
  for(const row of rows){
    const text=preview?row.text:minimizePublicMessage(row.text), len=new TextEncoder().encode(text).length;
    if (!text || len>3500 || total+len>24000) return {evidence:[],references:[],complete:false};
    total+=len;
    evidence.push({id:row.id,version:row.version,kind:row.kind,text,tenantId:row.tenantId});
    references.push({id:row.id,version:row.version,kind:row.kind,source:row.title,scope:code?"Biblioteca autorizada · IBGE "+code:"Biblioteca autorizada",
      updatedAt:iso(now),locator:row.locator,excerpt:text,link:docLink(row.documentId),...(row.validUntil?{validUntil:iso(row.validUntil)}:{})});
  }
  return {evidence,references,complete:true};
}
function verifiedIncidents(env:Env,user:AuthUser,code:string,window:{startMs:number;endMs:number},now:number){
  return env.DB.prepare(`SELECT i.id,i.version,i.public_message AS message,i.valid_until AS validUntil
    FROM operational_incidents i JOIN atlas_service_grants g ON g.tenant_id=i.tenant_id AND g.municipality_code=i.municipality_code
    WHERE i.tenant_id=? AND i.municipality_code=? AND g.actor_id=? AND g.valid_from_ms<=? AND g.expires_at_ms>?
    AND i.status IN ('confirmed','in_progress','normalized')
    AND i.confirmed_by IS NOT NULL AND i.confirmed_at IS NOT NULL AND julianday(i.valid_until)>julianday(?)
    AND julianday(i.confirmed_at)>=julianday(?) AND julianday(i.confirmed_at)<julianday(?) AND trim(i.public_message)<>''
    ORDER BY julianday(i.confirmed_at) DESC,i.id LIMIT 6`)
    .bind(user.tenantId,code,user.id,now,now,iso(now),iso(window.startMs),iso(window.endMs))
    .all<{id:string;version:number;message:string;validUntil:string}>();
}
