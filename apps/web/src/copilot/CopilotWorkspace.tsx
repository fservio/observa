import { useEffect,useRef,useState,type FormEvent } from "react";
import { ApiError,request } from "../api";
import { EmptyState,LoadingState,PageHeader } from "../design-system";
import type { CoreResult } from "../ai-core-types";
import "./copilot.css";

const labels={executive:"Briefing executivo",crisis:"Análise de crise",territory:"Inteligência territorial",
  knowledge:"Pesquisa de conhecimento",editorial:"Minuta institucional"} as const;
type Mode=keyof typeof labels;
const prompts:Record<Mode,string>={
  executive:"Quais alertas e prioridades merecem atenção?",
  crisis:"Quais registros de incidentes e lacunas precisam ser verificados?",
  territory:"O que a cobertura e os registros do recorte mostram?",
  knowledge:"Quais reclamações foram registradas em Parnaíba?",
  editorial:"Prepare uma minuta interna a partir das mensagens operacionais aprovadas.",
};
const kinds={reported:"Relato",confirmed:"Mensagem operacional aprovada",hypothesis:"Hipótese",
  institutional_reference:"Referência institucional",observed_record:"Registro do sistema"};
type Reference={id:string;version:string;kind:"public_report"|"approved_fact"|"institutional_reference"|"observed_record";
  source:string;scope:string;updatedAt:string;validUntil?:string;locator?:string;excerpt:string;link?:string;
  period?:{start:string;endExclusive:string}};
type Options={revision:string;modes:Mode[];municipalities:{id:string;name:string}[];preview:boolean;hybrid:boolean};
type Reply={mode:Mode;status:"insufficient";reason:"no_evidence"|"incomplete_scope"}
  |{mode:Mode;status:"evidence_only";reason?:"unverified_analysis";references:Reference[]}
  |{mode:Mode;status:"answered";references:Reference[];result:CoreResult};
const validId=(x:unknown)=>typeof x==="string"&&/^[A-Za-z0-9_.:-]{1,128}$/u.test(x);
const string=(x:unknown,max=8000)=>typeof x==="string"&&x.length<=max;
const time=(x:unknown)=>typeof x==="string"&&x.length<=40&&Number.isFinite(Date.parse(x));
function object(x:unknown): x is Record<string,unknown> {return !!x && typeof x==="object" && !Array.isArray(x);}
const modeAllowed=(m:unknown):m is Mode=>typeof m==="string"&&Object.hasOwn(labels,m);
const safeLink=(x:unknown)=>typeof x==="string"&&/^#\/(?:atlas\?code=22\d{5}|ia-core\?mencao=[A-Za-z0-9_.:%-]{1,384}|conhecimento\?documento=(?:[A-Za-z0-9_.-]|%[0-9A-F]{2}){1,384})$/u.test(x);
function parseOptions(value:unknown):Options {
  if(!object(value)||typeof value.revision!=="string"||!/^[a-f0-9]{64}$/u.test(value.revision)||typeof value.preview!=="boolean"||
     typeof value.hybrid!=="boolean"||!Array.isArray(value.modes)||value.modes.length>5||!value.modes.every(modeAllowed)||
     !Array.isArray(value.municipalities)||value.municipalities.length>224||!value.municipalities.every(city=>
       object(city)&&typeof city.id==="string"&&/^22\d{5}$/u.test(city.id)&&string(city.name,160))) throw new Error("Permissões indisponíveis.");
  return value as Options;
}
function validReference(x:unknown):x is Reference {
  return object(x)&&validId(x.id)&&validId(x.version)&&["public_report","approved_fact","institutional_reference","observed_record"].includes(String(x.kind))&&
    string(x.source,400)&&string(x.scope,400)&&time(x.updatedAt)&&string(x.excerpt,8000)&&
    (!x.locator||string(x.locator,400))&&(!x.validUntil||time(x.validUntil))&&
    (!x.period||object(x.period)&&time(x.period.start)&&time(x.period.endExclusive)&&Date.parse(x.period.start as string)<Date.parse(x.period.endExclusive as string))&&
    (!x.link||safeLink(x.link));
}
const textList=(x:unknown)=>Array.isArray(x)&&x.length<=8&&x.every(t=>string(t,1500));
function parseReply(value:unknown,mode:Mode):Reply {
  const invalid=()=>new Error("A resposta não pôde ser verificada.");
  if(!object(value)||value.mode!==mode) throw invalid();
  if(value.status==="insufficient"&&["no_evidence","incomplete_scope"].includes(String(value.reason))) return value as Reply;
  if(!Array.isArray(value.references)||value.references.length>20||!value.references.every(validReference)||
     new Set(value.references.map(ref=>ref.id)).size!==value.references.length) throw invalid();
  if(value.status==="evidence_only") return value as Reply;
  const result=value.result;
  if(value.status!=="answered"||!object(result)||result.requiresHumanReview!==true||!validId(result.model)||!validId(result.requestId)||
    !Number.isSafeInteger(result.estimatedMicroUsd)||Number(result.estimatedMicroUsd)<0||!object(result.answer)) throw invalid();
  const {answer}=result, refs=new Map(value.references.map(ref=>[ref.id,ref]));
  if(!Array.isArray(answer.claims)||answer.claims.length>12||!textList(answer.nextSteps)||!textList(answer.gaps)||!string(answer.draft)) throw invalid();
  if(!answer.claims.every(claim=>object(claim)&&string(claim.text)&&typeof claim.kind==="string"&&Object.hasOwn(kinds,claim.kind)&&
      Array.isArray(claim.refs)&&claim.refs.length>0&&claim.refs.length<=5&&claim.refs.every(ref=>{
        if(!object(ref)||typeof ref.id!=="string"||typeof ref.quote!=="string"||!ref.quote) return false;
        const candidate=refs.get(ref.id);
        return candidate?.version===ref.version && !!candidate?.excerpt.includes(ref.quote);
      }))) throw invalid();
  return value as Reply;
}

const dateFormat=new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeStyle:"short",timeZone:"America/Fortaleza"});
const calendar=new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeZone:"America/Fortaleza"});
const costFormat=new Intl.NumberFormat("pt-BR",{style:"currency",currency:"USD",maximumFractionDigits:6});
function provenance(ref:Reference){
  return <div className="copilot-provenance">
    <p>{ref.source}{ref.locator?" · "+ref.locator:""}</p>
    <p>{ref.scope}{ref.period?" · "+calendar.format(new Date(ref.period.start))+" a "+calendar.format(Date.parse(ref.period.endExclusive)-1):""}</p>
    <small>Versão {ref.version} · Leitura {dateFormat.format(new Date(ref.updatedAt))}{ref.validUntil?" · Vigência até "+dateFormat.format(new Date(ref.validUntil)):""}</small>
    {ref.link&&safeLink(ref.link)&&<a href={ref.link}>Abrir fonte no Observa</a>}
  </div>;
}
function Analysis({data}:{data:Exclude<Reply,{status:"insufficient"}>}) {
  const references=new Map(data.references.map(ref=>[ref.id,ref]));
  if(data.status==="evidence_only") return <section className="panel copilot-panel" aria-labelledby="copilot-evidence">
    <h2 id="copilot-evidence">Evidências autorizadas</h2>
    <p className="copilot-muted">{data.reason==="unverified_analysis" ? "O modelo respondeu, mas a análise não passou pela verificação. Confira as evidências disponíveis abaixo." : "Consulta local das evidências autorizadas."}</p>
    <ul className="copilot-references">{data.references.map(ref=><li key={ref.id}>
      <h3>{ref.source}</h3><blockquote>{ref.excerpt}</blockquote>{provenance(ref)}</li>)}</ul>
  </section>;
  const {answer,model,estimatedMicroUsd}=data.result;
  return <section className="panel copilot-panel" aria-labelledby="copilot-analysis">
    <h2 id="copilot-analysis">Resultado da análise</h2>
    <p className="copilot-warning">Revisão humana obrigatória. Confira se as evidências sustentam as conclusões e a minuta.</p>
    {answer.claims.map((claim,i)=><article className="copilot-claim" key={i}>
      <h3>{kinds[claim.kind]}</h3><p>{claim.text}</p>
      <details><summary>Ver evidências ({claim.refs.length})</summary>{claim.refs.map(ref=><div key={ref.id} className="copilot-reference">
        <blockquote>{ref.quote}</blockquote>{provenance(references.get(ref.id)!)}</div>)}</details>
    </article>)}
    {!!answer.nextSteps.length&&<section><h3>Encaminhamentos recomendados</h3><ul>{answer.nextSteps.map((step,i)=><li key={i}>{step}</li>)}</ul></section>}
    {!!answer.gaps.length&&<section><h3>Lacunas</h3><ul>{answer.gaps.map((gap,i)=><li key={i}>{gap}</li>)}</ul></section>}
    {data.mode==="editorial"&&answer.draft&&<section><h3>Minuta interna sujeita à revisão</h3><p className="copilot-draft">{answer.draft}</p></section>}
    <small>{model} · Consumo estimado de geração {costFormat.format(estimatedMicroUsd/1e6)}</small>
  </section>;
}

export function CopilotWorkspace({institutionalAvailable=false,canSearchReports=false}:{institutionalAvailable?:boolean;canSearchReports?:boolean}={}) {
  const [options,setOptions]=useState<Options>();
  const [error,setError]=useState("");
  const refresh=useRef<AbortController|null>(null);
  useEffect(()=>{
    async function load(){
      refresh.current?.abort();
      const controller=new AbortController();
      refresh.current=controller;
      try {
        const value=parseOptions(await request<unknown>("/api/copilot/options",{signal:controller.signal}));
        if(!controller.signal.aborted){setOptions(value);setError("");}
      }catch(err){
        if(!controller.signal.aborted){setOptions(undefined);setError(err instanceof Error?err.message:"Permissões indisponíveis.");}
      }
    }
    void load();
    const onFocus=()=>{void load();};
    const poll=window.setInterval(onFocus,20000);
    window.addEventListener("focus",onFocus);
    return()=>{refresh.current?.abort();window.clearInterval(poll);window.removeEventListener("focus",onFocus);};
  },[]);
  return <div className="obs-copilot">
    <PageHeader eyebrow="Inteligência" title="Copilot" description="Consulte evidências autorizadas por especialização e município." />
    {canSearchReports && <p><a href="#/conhecimento">Pesquisar menções monitoradas por assunto ou município</a></p>}
    {institutionalAvailable&&<p><a href="#/institutional?briefing">Abrir briefing institucional com referências autorizadas</a></p>}
    {error&&<p role="alert" className="form-error">{error}</p>}
    {!options&&!error&&<LoadingState label="Verificando permissões do Copilot…" />}
    {options&&!options.modes.length&&<EmptyState title="Análise indisponível" description="Nenhuma especialização está disponível para a sessão atual." />}
    {options&&!!options.modes.length&&<Workspace key={options.revision} options={options} />}
  </div>;
}

function Workspace({options}:{options:Options}) {
  const [mode,setMode]=useState(options.modes[0]);
  const [question,setQuestion]=useState("");
  const [municipality,setMunicipality]=useState("");
  const [hybrid,setHybrid]=useState(false);
  const [reply,setReply]=useState<Reply>();
  const [error,setError]=useState("");
  const [pending,setPending]=useState(false);
  const running=useRef<AbortController|null>(null);
  useEffect(()=>()=>running.current?.abort(),[]);
  const needCity=mode!=="knowledge";
  const canSend=!!question.trim()&&new TextEncoder().encode(question).length<=1600&&(!needCity||!!municipality)&&!pending;
  function clear(){
    running.current?.abort();running.current=null;setPending(false);setReply(undefined);setError("");
  }
  async function submit(event:FormEvent){
    event.preventDefault();
    if(!canSend||running.current) return;
    const abort=new AbortController();
    running.current=abort;setPending(true);setReply(undefined);setError("");
    try {
      const value=await request<unknown>("/api/copilot/ask",{method:"POST",signal:abort.signal,body:JSON.stringify({
        mode,question:question.trim(),...(municipality?{municipality}:{}),nonce:crypto.randomUUID(),sessionRevision:options.revision,
        useSemantic:mode==="knowledge"&&hybrid,
      })});
      if(!abort.signal.aborted) setReply(parseReply(value,mode));
    }catch(err){
      if(!abort.signal.aborted) setError(err instanceof ApiError?err.message:"Não foi possível verificar a resposta. Tente uma nova consulta.");
    }finally {
      if(running.current===abort){running.current=null;setPending(false);}
    }
  }
  return <>
    {options.preview&&<p className="copilot-preview" role="status">Prévia local · consulta a evidências com geração por IA desabilitada.</p>}
    <form className="panel copilot-panel" onSubmit={submit}>
      <div className="copilot-form-fields">
        <label><span id="copilot-mode-label">Especialização</span>
          <select aria-labelledby="copilot-mode-label" value={mode} onChange={e=>{clear();setMode(e.target.value as Mode);setHybrid(false);setQuestion("");}}>
            {options.modes.map(key=><option key={key} value={key}>{labels[key]}</option>)}
          </select>
        </label>
        <label><span id="copilot-city-label">Município {needCity?"":"(opcional)"}</span>
          <select aria-labelledby="copilot-city-label" value={municipality} required={needCity} onChange={e=>{clear();setMunicipality(e.target.value);}}>
            <option value="">Selecione um município autorizado</option>
            {options.municipalities.map(city=><option key={city.id} value={city.id}>{city.name}</option>)}
          </select>
        </label>
      </div>
      <label>Pergunta<textarea rows={4} required maxLength={1600} value={question} placeholder={prompts[mode]}
        onChange={e=>{clear();setQuestion(e.target.value);}} /></label>
      {mode==="knowledge"&&options.hybrid&&<label className="copilot-hybrid"><input type="checkbox" checked={hybrid} onChange={e=>{clear();setHybrid(e.target.checked);}} />
        Usar busca híbrida com envio da consulta minimizada ao provedor</label>}
      {needCity&&!options.municipalities.length&&<p className="copilot-muted">Seu perfil precisa de autorização para uma área operacional.</p>}
      <div className="copilot-actions">
        <button type="button" className="secondary-button" onClick={()=>{clear();setQuestion(prompts[mode]);}}>Usar sugestão</button>
        <button type="submit" className="primary-button" disabled={!canSend}>{options.preview?"Consultar evidências":"Analisar"}</button>
        {pending&&<button type="button" className="secondary-button" onClick={clear}>Cancelar visualização</button>}
      </div>
      {!options.preview&&<small>Cancelar a visualização pode deixar a cobrança da tentativa em processamento.</small>}
    </form>
    {pending&&<LoadingState label="Verificando evidências autorizadas…" />}
    {error&&<p role="alert" className="form-error">{error}</p>}
    {reply?.status==="insufficient"&&<EmptyState title="Evidência insuficiente" description={reply.reason==="incomplete_scope"
      ?"O escopo da recuperação está incompleto para este recorte.":"Nenhuma evidência vigente e autorizada corresponde à consulta."} />}
    {reply&&reply.status!=="insufficient"&&<Analysis data={reply} />}
  </>;
}
