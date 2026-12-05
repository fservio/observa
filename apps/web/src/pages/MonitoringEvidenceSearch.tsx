import { useEffect, useRef, useState, type FormEvent } from "react";
import { request } from "../api";
import { EmptyState, LoadingState } from "../design-system";
import "./semantic.css";

type Hit = {mentionId:string;title:string;text:string;url:string;source:string;municipality:string|null;observedAt:string};
type Matches = {items:Hit[];partial:boolean};

export function MonitoringEvidenceSearch({territorial,canAnalyze}:{territorial:boolean;canAnalyze:boolean}) {
  const [query,setQuery]=useState("");
  const [city,setCity]=useState("");
  const [result,setResult]=useState<Matches>();
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  async function search(event:FormEvent) {
    event.preventDefault();
    active.current?.abort();
    const current=new AbortController();
    active.current=current;
    setBusy(true);setError("");setResult(undefined);
    try {
      const data=await request<Matches>("/api/semantic/mentions",{method:"POST",signal:current.signal,
        body:JSON.stringify({query,...(city?{municipalityCode:city}:{})})});
      if (!current.signal.aborted) setResult(data);
    } catch(err) {
      if (!current.signal.aborted) setError(err instanceof Error?err.message:"Falha na busca.");
    } finally { if (!current.signal.aborted) setBusy(false); }
  }
  return <section className="panel semantic-panel" aria-labelledby="report-search">
    <h2 id="report-search">Menções monitoradas</h2>
    <form className="semantic-form" onSubmit={search}>
      <label>Assunto ou município<input type="search" required maxLength={400} disabled={busy} value={query}
        placeholder="Ex.: Parnaíba" onChange={e=>{setQuery(e.target.value);setResult(undefined);}} /></label>
      {territorial && <label>Código IBGE (opcional)<input inputMode="numeric" pattern="22[0-9]{5}" maxLength={7} disabled={busy}
        value={city} onChange={e=>{setCity(e.target.value);setResult(undefined);}} /></label>}
      <button className="primary-button" disabled={busy||!query.trim()}>Buscar menções</button>
    </form>
    {error && <p className="form-error" role="alert">{error}</p>}
    {busy && <LoadingState label="Buscando nas menções coletadas…" />}
    {result && <div className="semantic-results" aria-live="polite">
      {result.items.map(hit=><article key={hit.mentionId} className="semantic-hit">
        <h3>{hit.title}</h3><p>Relato público · {hit.source}{hit.municipality && " · "+hit.municipality} · {hit.observedAt.slice(0,10).split("-").reverse().join("/")}</p>
        <blockquote>{hit.text}</blockquote>
        <div className="button-row"><a href={hit.url} rel="noopener noreferrer" target="_blank">Abrir publicação original</a>
          {canAnalyze && <a href={"#/ia-core?mencao="+encodeURIComponent(hit.mentionId)}>Analisar esta menção</a>}</div>
      </article>)}
      {!result.items.length && <EmptyState title="Nenhuma menção encontrada" description="Experimente outro termo ou município entre os relatos coletados com fonte verificável." />}
      {result.partial && <p>A busca considera até 64 publicações candidatas mais recentes e exibe até oito resultados. Refine os termos para restringir o recorte.</p>}
    </div>}
  </section>;
}
