import { useEffect,useRef,useState,type FormEvent } from "react";
import { request } from "../api";
import { LoadingState,EmptyState } from "../design-system";
import "./semantic.css";

type Source={chunkId:string;documentId:string;versionId:string;version?:number;
  title:string;locator:string;validUntil:number|null;indexed?:boolean;eligibleForIndex?:boolean};
type Hit=Source & {text:string;lexicalRank:number|null;semanticRank:number|null};
type Search={mode:"lexical"|"hybrid";complete:boolean;coverage:number|null;omitted?:number;results:Hit[]};
type Status={space:{model:string;revision:string;dimensions:number};canHybrid:boolean;canIndex:boolean;
  candidateCount:number;complete:boolean;indexed:number;samples:Source[]};
const percentage=new Intl.NumberFormat("pt-BR",{style:"percent",maximumFractionDigits:0});
const date=new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Fortaleza",dateStyle:"medium"});
const body=(data:object):RequestInit=>({method:"POST",body:JSON.stringify(data)});

export function SemanticSearch({territorial}:{territorial:boolean}) {
  const initial=new URLSearchParams(window.location.hash.split("?")[1]).get("ibge")||"";
  const [city,setCity]=useState(territorial && /^22\d{5}$/u.test(initial)?initial:"");
  const [activeCity,setActiveCity]=useState(city);
  const [query,setQuery]=useState("");
  const [mode,setMode]=useState<"lexical"|"hybrid">("lexical");
  const [status,setStatus]=useState<Status>();
  const [result,setResult]=useState<Search>();
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [pending,setPending]=useState(false);
  const [revision,setRevision]=useState(0);
  const running=useRef<AbortController|null>(null);

  useEffect(()=>{
    const controller=new AbortController();
    setStatus(undefined);
    setError("");
    request<Status>("/api/semantic/status"+(activeCity?"?municipalityCode="+activeCity:""),{signal:controller.signal})
      .then(data=>{
        if(controller.signal.aborted) return;
        setStatus(data);
        if(!data.canHybrid || !data.indexed) setMode("lexical");
      }).catch((err:Error)=>{ if(!controller.signal.aborted) setError(err.message); });
    return ()=>controller.abort();
  },[activeCity,revision]);
  useEffect(()=>()=>running.current?.abort(),[]);

  async function perform(action:(signal:AbortSignal)=>Promise<void>) {
    if (running.current) return;
    const current=new AbortController();
    running.current=current;
    setError("");setNotice("");setPending(true);
    try { await action(current.signal); }
    catch (err) { if(!current.signal.aborted) setError(err instanceof Error?err.message:"Consulta indisponível."); }
    finally { running.current=null; if(!current.signal.aborted) setPending(false); }
  }
  function search(event:FormEvent) {
    event.preventDefault();
    const code=city.trim();
    if (code && !/^22\d{5}$/u.test(code)) {setResult(undefined);setError("Informe o código IBGE de sete dígitos.");return;}
    setResult(undefined);
    setActiveCity(code);
    void perform(async signal=>{
      const data=await request<Search>("/api/semantic/search",{...body({query,mode,...(code?{municipalityCode:code}:{}),
        ...(mode==="hybrid"?{nonce:crypto.randomUUID()}: {})}),signal});
      if(!signal.aborted) setResult(data);
    });
  }
  function refreshIndex(chunkId:string) {
    void perform(async signal=>{
      const data=await request<{state:string}>("/api/semantic/index",{...body({chunkId,nonce:crypto.randomUUID()}),signal});
      if(!signal.aborted){ setRevision(value=>value+1);setNotice(data.state==="cached"?"Trecho já indexado.":"Índice atualizado."); }
    });
  }
  return <section className="panel semantic-panel" aria-labelledby="semantic-title">
    <div className="semantic-header"><div><h2 id="semantic-title">Pesquisa de evidências</h2>
      <p>Localize trechos vigentes da biblioteca e consulte a origem e a versão.</p></div></div>
    <form className="semantic-form" onSubmit={search}>
      <label>Consulta<input type="search" value={query} onChange={event=>setQuery(event.target.value)} required maxLength={400} /></label>
      {territorial&&<label>Código IBGE do recorte (opcional)<input inputMode="numeric" pattern="22[0-9]{5}" maxLength={7}
        value={city} onChange={event=>{setCity(event.target.value);setResult(undefined);}} /></label>}
      <label>Modo de busca<select value={mode} onChange={event=>{setMode(event.target.value==="hybrid"?"hybrid":"lexical");setResult(undefined);}}>
        <option value="lexical">Lexical</option><option value="hybrid" disabled={!status?.canHybrid || !status.indexed}>Híbrida</option>
      </select></label>
      <button className="primary-button" disabled={pending||!query.trim()}>Pesquisar</button>
    </form>
    {status&&<div className="semantic-coverage"><div><strong>{status.indexed} / {status.candidateCount}</strong><span>trechos indexados no recorte consultado</span></div>
      <p>{status.canHybrid?(status.indexed?"Busca híbrida disponível":"Busca híbrida aguardando indexação"):"Busca híbrida indisponível neste ambiente"}</p>
      {!status.complete&&<small>Inventário limitado aos primeiros 200 trechos autorizados.</small>}
    </div>}
    {mode==="hybrid"&&<p className="semantic-note">A busca híbrida envia o texto minimizado da consulta ao provedor autorizado e pode consumir orçamento.</p>}
    {pending&&<LoadingState label="Processando evidências…" />}
    {error&&<p className="form-error" role="alert">{error}</p>}
    {notice&&<p role="status">{notice}</p>}
    {result&&<div className="semantic-results" aria-live="polite">
      {(!result.complete||result.coverage!==null&&result.coverage<1)&&<p className="semantic-note">Resultados parciais. {result.coverage===null?"O recorte excedeu o limite de candidatos.":percentage.format(result.coverage)+" dos candidatos avaliados tinham vetor compatível."}</p>}
      {!!result.omitted&&<p className="semantic-note">Outros trechos corresponderam à consulta. A resposta exibe até oito evidências.</p>}
      {result.results.length===0&&<EmptyState title="Nenhum trecho encontrado" description={result.complete&&!(result.coverage!==null&&result.coverage<1)
        ?"Os registros autorizados consultados não contêm trechos correspondentes.":"A leitura parcial pode deixar trechos relevantes de fora."} />}
      {result.results.map((hit,i)=><article className="semantic-hit" key={hit.chunkId}>
        <div className="semantic-hit-title"><h3>{hit.title}</h3><span>Posição {i+1} de {result.results.length}</span></div>
        <p>{hit.locator} · Versão {hit.version ?? status?.samples.find(item=>item.versionId===hit.versionId)?.version ?? hit.versionId}{hit.validUntil ? " · Vigência até "+date.format(hit.validUntil):""}</p>
        <blockquote>{hit.text}</blockquote>
        <a href={`#/conhecimento?documento=${encodeURIComponent(hit.documentId)}`}>Abrir documento</a>
      </article>)}
      {!!result.results.length&&<small>Posição é relevância relativa dentro desta consulta. As referências institucionais exigem revisão.</small>}
    </div>}
    {status&&<details><summary>Estado da indexação</summary>
      <p>{status.space.model} · revisão {status.space.revision} · {status.space.dimensions} dimensões</p>
      <ul className="semantic-inventory">{status.samples.map(item=><li key={item.chunkId}>
        <span><b>{item.title}</b><small>{item.locator} · versão {item.version}</small></span>
        <span>{item.indexed?"Indexado":"Sem vetor compatível"}</span>
        {!item.indexed&&status.canIndex&&item.eligibleForIndex&&<button type="button" className="secondary-button" disabled={pending} onClick={()=>refreshIndex(item.chunkId)}>Indexar trecho</button>}
      </li>)}</ul>
      {!status.samples.length&&<p>Nenhum trecho vigente e autorizado no recorte.</p>}
    </details>}
  </section>;
}
