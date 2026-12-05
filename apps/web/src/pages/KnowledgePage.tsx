import { useEffect, useRef, useState, type FormEvent } from "react";
import { request } from "../api";
import { EmptyState, LoadingState, PageHeader } from "../design-system";
import type { DocumentDetail, Excerpt, Library, SearchHit, Version } from "../memory-types";
import type { User } from "../types";
import { MonitoringEvidenceSearch } from "./MonitoringEvidenceSearch";
import { SemanticSearch } from "./SemanticSearch";
import "./memory.css";

const base = "/api/memory/documents";
const date = (value: number | null) => value === null ? "Sem data de término" : new Date(value).toLocaleString("pt-BR");
const states = { draft:"Rascunho", approved:"Aprovada", superseded:"Substituída", revoked:"Revogada" };
const body = (method: string, value: object): RequestInit => ({ method, body:JSON.stringify(value) });

export function KnowledgePage({ user }: { user: User }) {
  const [libraryOpen,setLibraryOpen]=useState(()=>new URLSearchParams(window.location.hash.split("?")[1]).has("documento"));
  return <div className="obs-knowledge">
    <PageHeader title="Conhecimento" />
    {["platform_admin","tenant_admin","operator"].includes(user.role) &&
      <MonitoringEvidenceSearch territorial={!!user.atlasAvailable} canAnalyze={!!user.aiCoreAvailable} />}
    {(user.memoryAvailable || user.semanticAvailable) && <details className="panel" open={libraryOpen} onToggle={event=>setLibraryOpen(event.currentTarget.open)}>
      <summary>Biblioteca institucional (opcional)</summary>
      {libraryOpen && user.semanticAvailable && <SemanticSearch territorial={!!user.atlasAvailable} />}
      {libraryOpen && user.memoryAvailable && <Memory user={user} showBasicSearch={!user.semanticAvailable} />}
    </details>}
  </div>;
}

function Memory({ user,showBasicSearch }: { user: User; showBasicSearch:boolean }) {
  const [library,setLibrary] = useState<Library>();
  const [detail,setDetail] = useState<DocumentDetail>();
  const [preview,setPreview] = useState<{id:string; chunks:Excerpt[]}>();
  const [hits,setHits] = useState<SearchHit[]>();
  const [pending,setPending] = useState(false);
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const running = useRef<AbortController | null>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    void run(async signal => {
      setLibrary(await request<Library>(base,{signal}));
      const documentId=new URLSearchParams(window.location.hash.split("?")[1]).get("documento");
      if (documentId && /^[A-Za-z0-9_.:-]{1,128}$/u.test(documentId)) await loadDocument(documentId,signal);
    });
    return () => { running.current?.abort(); running.current=null; };
  }, []);

  useEffect(() => { if (detail) detailHeading.current?.focus(); }, [detail]);

  async function run(operation:(signal:AbortSignal)=>Promise<void>) {
    if (running.current) return;
    const controller=new AbortController();
    running.current=controller;
    setPending(true); setError(""); setNotice("");
    try { await operation(controller.signal); }
    catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Operação indisponível.");
    } finally {
      if (running.current===controller) {
        running.current=null;
        setPending(false);
      }
    }
  }

  async function loadDocument(id:string, signal:AbortSignal) {
    setPreview(undefined); setDetail(undefined);
    setDetail(await request<DocumentDetail>(base+"/"+id,{signal}));
  }

  function search(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query=new FormData(event.currentTarget).get("query");
    setHits(undefined);
    void run(async signal => setHits((await request<{results:SearchHit[]}>("/api/memory/search",
      { ...body("POST",{query}), signal })).results));
  }

  function upload(event:FormEvent<HTMLFormElement>, id?:string) {
    event.preventDefault();
    const form=event.currentTarget;
    const data=new FormData(form);
    void run(async signal => {
      const file=data.get("document");
      if (!(file instanceof File) || !file.size || file.size>24000) throw new Error("Selecione um arquivo .txt de até 24.000 bytes.");
      const bytes=new Uint8Array(await file.arrayBuffer());
      const content=btoa(String.fromCharCode(...bytes));
      const locator=String(data.get("locator") || "").trim();
      const payload={...(id ? {} : {title:String(data.get("title"))}), filename:file.name,content,
        ...(locator ? {locator} : {}), validDays:Number(data.get("days")),egress:data.get("egress")==="on"};
      const saved=await request<{documentId:string}>(id ? base+"/"+id+"/versions" : base,{...body("POST",payload),signal});
      form.reset();
      setLibrary(await request<Library>(base,{signal}));
      await loadDocument(saved.documentId,signal);
      setNotice("Rascunho registrado. A publicação exige revisão independente.");
    });
  }

  function change(url:string, init:RequestInit, message:string) {
    if (!detail) return;
    const {id}=detail;
    void run(async signal => {
      await request(url,{...init,signal});
      setHits(undefined);
      setLibrary(await request<Library>(base,{signal}));
      await loadDocument(id,signal);
      setNotice(message);
    });
  }

  function grant(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail) return;
    const data=new FormData(event.currentTarget);
    const days=String(data.get("days") || "");
    change(base+"/"+detail.id+"/grants",body("PUT",{actorId:String(data.get("actor")).trim(),days:days ? Number(days) : null,
      enabled:data.get("operation")==="grant"}),"Permissões atualizadas.");
  }

  function uploadFields(id?:string) {
    return <form className="memory-fields" onSubmit={event=>upload(event,id)}>
      {!id && <label>Título<input name="title" maxLength={200} required /></label>}
      <label>Arquivo de texto (.txt)<input type="file" name="document" accept=".txt,text/plain" required /></label>
      <label>Página ou seção na origem (opcional)<input name="locator" maxLength={120} /></label>
      <label>Vigência em dias<input type="number" name="days" min={1} max={365} defaultValue={90} required /></label>
      {library?.canRequestEgress && <label className="memory-toggle"><input type="checkbox" name="egress" /> Solicitar uso dos trechos pelo AI Core após revisão</label>}
      <button className="primary-button" disabled={pending}>Registrar rascunho</button>
    </form>;
  }

  function renderVersion(version:Version, document:DocumentDetail) {
    const url=base+"/"+document.id+"/versions/"+version.id;
    const opened=preview?.id===version.id ? preview.chunks : undefined;
    const valid=version.validUntil>Date.now();
    const review=version.state==="draft";
    const published=version.state==="approved";
    return <article className="memory-record" key={version.id}>
      <h3>Versão {version.number} · {states[version.state]}</h3>
      <p>{version.source} · {valid ? "Vigência até " : "Vencida em "}{date(version.validUntil)}</p>
      {version.reviewer && <p>Revisada em {date(version.approvedAt)} · {version.reviewer}</p>}
      <p>{version.egress ? (review ? "Envio para IA solicitado" : "Envio para IA autorizado no documento") : "Envio para IA desautorizado"}</p>
      <details><summary>Integridade e autoria</summary>
        <dl><dt>Autor</dt><dd>{version.author}</dd><dt>SHA-256 do arquivo</dt><dd>{version.hash}</dd>
          <dt>Manifesto dos trechos</dt><dd>{version.manifest}</dd></dl>
      </details>
      <div className="memory-actions">
        {(review || (published && valid)) && <button className="secondary-button" disabled={pending} onClick={()=>void run(async signal=>{
          setPreview(undefined);
          const value=await request<{chunks:Excerpt[]}>(url,{signal});
          setPreview({id:version.id,chunks:value.chunks});
        })}>Ver trechos</button>}
        {review && valid && opened && library?.canApprove && version.author!==user.id &&
          <button className="primary-button" disabled={pending} onClick={()=>change(url+"/approve",body("POST",{revision:document.revision,manifest:version.manifest}),"Versão publicada.")}>Aprovar e publicar</button>}
        {review && version.author===user.id && library?.canManage &&
          <button className="secondary-button" disabled={pending} onClick={()=>change(url+"/draft",{method:"DELETE"},"Rascunho descartado.")}>Descartar rascunho</button>}
        {published && library?.canManage && version.egress===1 &&
          <button className="secondary-button" disabled={pending} onClick={()=>change(url+"/egress",{method:"DELETE"},"Envio para IA revogado.")}>Revogar envio para IA</button>}
        {published && library?.canApprove &&
          <button className="secondary-button" disabled={pending} onClick={()=>change(url,{method:"DELETE"},"Versão revogada.")}>Revogar publicação</button>}
      </div>
      {opened?.map(chunk=><blockquote key={chunk.ordinal}><strong>{chunk.locator}</strong><p>{chunk.text}</p></blockquote>)}
    </article>;
  }

  return <div className="memory-center">
    {showBasicSearch && <section className="panel memory-panel">
      <h2>Buscar conteúdo</h2>
      <form className="memory-search" onSubmit={search}><label>Termos da busca<input name="query" required maxLength={300} /></label>
        <button className="primary-button" disabled={pending}>Buscar</button>
      </form>
      {hits?.length===0 && <p>Nenhum trecho vigente e autorizado corresponde aos termos.</p>}
      {!!hits?.length && <p role="status">{hits.length === 1 ? "1 trecho encontrado." : hits.length + " trechos encontrados."} Até oito resultados por consulta e três por documento.</p>}
      {hits?.map(hit=><article className="memory-record" key={hit.chunkId}><h3>{hit.title}</h3>
        <p>{hit.locator} · {date(hit.validUntil)}</p><blockquote>{hit.text}</blockquote>
        <button className="secondary-button" disabled={pending} onClick={()=>void run(signal=>loadDocument(hit.documentId,signal))}>Abrir documento</button>
      </article>)}
    </section>}
    {pending && <LoadingState label="Processando solicitação documental…" />}
    {error && <p className="form-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {library && <section className="panel memory-panel">
      <h2>Biblioteca documental</h2>
      <p>Uso institucional pelo AI Core {library.egressEnabled ? "disponível para trechos aprovados para envio." : "desabilitado neste ambiente."}</p>
      {!library.documents.length && <p>Nenhum documento autorizado disponível.</p>}
      {library.truncated && <p>A lista mostra os cem documentos mais recentes.</p>}
      <ul className="memory-list">{library.documents.map(doc=><li key={doc.id}>
        <button className="secondary-button" disabled={pending} onClick={()=>void run(signal=>loadDocument(doc.id,signal))}>{doc.title}</button>
        <span>{doc.liveVersion===null ? "Sem versão publicada" : (doc.validUntil ?? 0)>Date.now() ? "Em vigência" : "Vencido"}</span>
      </li>)}</ul>
      {library.canManage && <details><summary>Cadastrar documento</summary>{uploadFields()}</details>}
    </section>}
    {detail && <section className="panel memory-panel">
      <h2 ref={detailHeading} tabIndex={-1}>{detail.title}</h2>
      <p>Histórico de versões · revisão de publicação {detail.revision}</p>
      {detail.truncated && <p>O histórico ou a lista de permissões atingiu o limite de cem registros.</p>}
      {detail.versions.length ? detail.versions.map(version=>renderVersion(version,detail)) : <p>Nenhuma versão disponível para seu perfil.</p>}
      {library?.canManage && <>
        <details><summary>Adicionar nova versão</summary>{uploadFields(detail.id)}</details>
        <details><summary>Administrar permissões</summary>
          <ul className="memory-list">{detail.grants.map(entry=><li key={entry.actorId}>{entry.actorId} · {date(entry.expiresAt)}</li>)}</ul>
          <form className="memory-fields" onSubmit={grant}>
            <label>Identificador do usuário<input name="actor" maxLength={128} required /></label>
            <label>Ação<select name="operation"><option value="grant">Conceder ou renovar</option><option value="revoke">Revogar</option></select></label>
            <label>Validade em dias (opcional)<input name="days" type="number" min={1} max={365} /></label>
            <button className="primary-button" disabled={pending}>Atualizar permissão</button>
          </form>
        </details>
      </>}
    </section>}
  </div>;
}
