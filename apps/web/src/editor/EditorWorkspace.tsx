import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, request } from "../api";
import { LoadingState, PageHeader } from "../design-system";
import "./editor.css";

const formats = {
  nota:"Nota institucional", release:"Release", servico:"Aviso de serviço", imprensa:"Resposta à imprensa",
  qa:"Perguntas e respostas", porta_voz:"Porta-voz", interno:"Comunicado interno", crise:"Comunicado de crise",
} as const;
type Format=keyof typeof formats;
const statuses = {draft:"Minuta", approved:"Aprovada", rejected:"Rejeitada", evidence_unavailable:"Evidências indisponíveis"} as const;
type Status=keyof typeof statuses;
const reviewLabels = {
  claimsChecked:"Conferi as afirmações", operationalFactsChecked:"Validei as informações operacionais",
  privacyChecked:"Verifiquei a privacidade", channelChecked:"Verifiquei a adequação ao canal",
  uncertaintyChecked:"Identifiquei as incertezas",
};
type Check=keyof typeof reviewLabels;
type Ref = {id:string;version:string;quote:string};
type Source = {id:string;version:string;text:string;title:string;locator:string;kind:"approved_fact"|"institutional_reference";validUntil:number|null};
type Draft = {id:string;format:Format;title:string;creatorId:string;authorName:string;assignedReviewer:string|null;
  assignedName:string|null;status:Status;revision:number};
type Revision = {revision:number;body:string|null;refs:Ref[];context:Ref[];authorName:string;origin:"human"|"ai";createdAt:string;
  evidenceAvailable:boolean;decision:Exclude<Status,"draft">|null;reviewerName:string|null;reviewedAt:string|null;reason:string|null;checklist:Record<Check,boolean>|null};
type Detail = {draft:Draft;revisions:Revision[]};
type Options = {revision:string;canEdit:boolean;canReview:boolean;preview:boolean;reviewers:{id:string;name:string}[];
  municipalities:{id:string;name:string}[]};
const date=(value:string)=>new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeStyle:"short",timeZone:"America/Fortaleza"})
  .format(new Date(value.includes("T")?value:value.replace(" ","T")+"Z"));
const message=(error:unknown)=>error instanceof ApiError?error.message:"Não foi possível acessar o Content Studio.";
const emptyChecklist=()=>Object.fromEntries(Object.keys(reviewLabels).map(key=>[key,false])) as Record<Check,boolean>;

export function EditorWorkspace({userId}:{userId:string}) {
  const [options,setOptions]=useState<Options|null>(null);
  const [failure,setFailure]=useState("");
  useEffect(()=>{
    const abort=new AbortController();
    let active=false;
    async function refresh(){
      if(active) return;
      active=true;
      try {
        const data=await request<Options>("/api/editor/options",{signal:abort.signal});
        if(!abort.signal.aborted){setOptions(data);setFailure("");}
      } catch(error) {
        if(!abort.signal.aborted){setOptions(null);setFailure(message(error));}
      } finally {active=false;}
    }
    void refresh();
    const timer=window.setInterval(refresh,20000);
    window.addEventListener("focus",refresh);
    return ()=>{abort.abort();window.clearInterval(timer);window.removeEventListener("focus",refresh);};
  },[]);
  return <div className="obs-editor">
    <PageHeader title="Content Studio" eyebrow="Conhecimento" description="Prepare minutas, reúna evidências e registre a revisão editorial." />
    {failure&&<p className="form-error" role="alert">{failure}</p>}
    {!options&&!failure&&<LoadingState label="Carregando o Editor…" />}
    {options&&<Studio key={options.revision} options={options} userId={userId} />}
  </div>;
}

function Studio({options,userId}:{options:Options;userId:string}) {
  const abort=useRef(new AbortController());
  const [drafts,setDrafts]=useState<Draft[]|null>(null);
  const [truncated,setTruncated]=useState(false);
  const [selected,setSelected]=useState("");
  const [detail,setDetail]=useState<Detail|null>(null);
  const [status,setStatus]=useState<Status|"">("");
  const [formatFilter,setFormatFilter]=useState<Format|"">("");
  const [result,setResult]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const latest=useRef(0);
  const createNonce=useRef(crypto.randomUUID());
  function call<T>(suffix:string, body?:unknown, signal=abort.current.signal) {
    return request<T>("/api/editor/"+suffix,{signal,headers:{"X-Observa-Editor-Revision":options.revision},
      ...(body===undefined?{}:{method:"POST",body:JSON.stringify(body)})});
  }
  async function list() {
    const data=await call<{drafts:Draft[];truncated:boolean}>("drafts");
    if(!abort.current.signal.aborted) {setDrafts(data.drafts);setTruncated(data.truncated);}
  }
  async function open(id:string, signal=abort.current.signal) {
    const seq=++latest.current;
    try {
      const data=await call<Detail>("drafts/"+encodeURIComponent(id),undefined,signal);
      if(!signal.aborted&&seq===latest.current){setDetail(data);setError("");}
    } catch(error) {
      if(!signal.aborted&&seq===latest.current){setDetail(null);setError(message(error));}
    }
  }
  useEffect(()=>{
    abort.current=new AbortController();
    void list().catch(error=>{if(!abort.current.signal.aborted)setError(message(error));});
    const refresh=()=>void list().catch(()=>{});
    window.addEventListener("focus",refresh);
    return ()=>{abort.current.abort();window.removeEventListener("focus",refresh);};
  },[options.revision]);
  useEffect(()=>{
    if(!selected) return;
    const controller=new AbortController();
    const verify=()=>void open(selected,controller.signal);
    verify();
    window.addEventListener("focus",verify);
    const timer=window.setInterval(verify,20000);
    return ()=>{controller.abort();window.clearInterval(timer);window.removeEventListener("focus",verify);};
  },[selected,options.revision]);
  function choose(id:string) {
    if(id===selected) return;
    ++latest.current;
    setDetail(null);setSelected(id);setResult("");setError("");
  }
  async function mutate(change:()=>Promise<void>, confirmation:string) {
    setBusy(true);setError("");setResult("");
    try {await change();setResult(confirmation);}
    catch(error){setError(message(error));}
    finally {setBusy(false);}
  }
  function create(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data=new FormData(e.currentTarget);
    void mutate(async()=>{
      const created=await call<{id:string}>("drafts",{title:data.get("title"),format:data.get("format"),
        nonce:createNonce.current});
      createNonce.current=crypto.randomUUID();
      await list();choose(created.id);
    },"Minuta criada.");
  }
  async function update(action:string, body:unknown) {
    await call("drafts/"+selected+"/"+action,body);
    if(action==="seal"){choose("");await list();return;}
    await open(selected);
    await list();
  }
  const visible=(drafts??[]).filter(d=>(!status||d.status===status)&&(!formatFilter||d.format===formatFilter));
  const current=detail?.revisions[0];
  return <>
    {options.preview&&<p className="editor-notice">Prévia local do fluxo editorial. A geração por IA está desabilitada.</p>}
    {error&&<p className="form-error" role="alert">{error}</p>}
    {result&&<p className="editor-notice" role="status">{result}</p>}
    <div className="editor-grid">
      <section className="panel editor-panel" aria-labelledby="editor-list">
        <h2 id="editor-list">Minutas</h2>
        <div className="editor-fields">
          <label>Formato<select value={formatFilter} onChange={e=>setFormatFilter(e.target.value as Format|"")}><option value="">Todos</option>
            {Object.entries(formats).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
          <label>Situação<select value={status} onChange={e=>setStatus(e.target.value as Status|"")}><option value="">Todas</option>
            {Object.entries(statuses).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
        </div>
        <ul className="editor-list">{visible.map(d=><li key={d.id}>
          <button type="button" aria-pressed={selected===d.id} disabled={busy} onClick={()=>choose(d.id)}>
            <strong>{d.title}</strong><span>{formats[d.format]} · {statuses[d.status]}</span>
          </button>
        </li>)}</ul>
        {!drafts&&!error&&<LoadingState label="Carregando minutas…" />}
        {drafts&&!visible.length&&<p>Nenhuma minuta corresponde aos filtros.</p>}
        {truncated&&<p>Exibindo as 100 minutas mais recentes.</p>}
        {options.canEdit&&<details>
          <summary>Nova minuta</summary>
          <form className="editor-fields" onSubmit={create}>
            <label>Título<input name="title" required maxLength={240} /></label>
            <label>Formato da minuta<select name="format">{Object.entries(formats).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
            <button className="primary-button" disabled={busy}>Criar minuta</button>
          </form>
        </details>}
      </section>
      {detail&&<section className="panel editor-panel" aria-labelledby="editor-detail">
        <h2 id="editor-detail">{detail.draft.title}</h2>
        <p>{formats[detail.draft.format]} · {statuses[detail.draft.status]}</p>
        <p>Criada por {detail.draft.authorName} · {detail.draft.assignedName ? `Revisão atribuída a ${detail.draft.assignedName}` : "Revisão ainda sem responsável"}</p>
        {options.canEdit&&detail.draft.creatorId===userId&&<RevisionForm key={[detail.draft.id,detail.draft.revision,current?.evidenceAvailable].join(":")}
          current={current} busy={busy} municipalities={options.municipalities}
          search={async(term)=>(await call<{sources:Source[]}>("sources",{term})).sources}
          save={(body,refs)=>void mutate(()=>update("revisions",{expectedRevision:detail.draft.revision,body,refs}),"Nova versão registrada.")}
          generate={(municipality,nonce)=>void mutate(()=>update("generation",{expectedRevision:detail.draft.revision,municipality,nonce}),"Minuta assistida registrada para revisão.")} />}
        {current&&options.canEdit&&detail.draft.creatorId===userId&&!detail.draft.assignedReviewer&&options.reviewers.length>0&&
          <form className="editor-fields" onSubmit={event=>{
            event.preventDefault();
            const reviewerId=new FormData(event.currentTarget).get("reviewer");
            void mutate(()=>update("reviewer",{reviewerId}),"Revisor atribuído.");
          }}>
            <label>Enviar para revisão<select name="reviewer" required defaultValue=""><option value="" disabled>Selecione o revisor</option>
              {options.reviewers.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
            <button className="secondary-button" disabled={busy}>Atribuir revisão</button>
          </form>}
        {current&&options.canReview&&detail.draft.assignedReviewer===userId&&!current.decision&&<ReviewForm
          key={detail.draft.id+":"+current.revision} current={current} busy={busy}
          submit={(decision,reason,checklist)=>void mutate(()=>update("decision",{revision:current.revision,decision,reason,checklist}),"Decisão registrada.")} />}
        <History key={detail.draft.id} revisions={detail.revisions} />
        {options.canEdit&&detail.draft.creatorId===userId&&<details>
          <summary>Retirar minuta</summary><p>A minuta deixa de ser acessível aos participantes. A trilha de auditoria é preservada.</p>
          <button className="secondary-button" disabled={busy} onClick={()=>void mutate(()=>update("seal",{}),"Minuta retirada.")}>Confirmar retirada</button>
        </details>}
      </section>}
      {selected&&!detail&&!error&&<LoadingState label="Carregando versões…" />}
    </div>
  </>;
}

function RevisionForm({current,busy,search,save,generate,municipalities}:{
  current?:Revision;busy:boolean;search:(term:string)=>Promise<Source[]>;
  save:(body:string,refs:Ref[])=>void;generate:(municipality:string,nonce:string)=>void;municipalities:Options["municipalities"];
}) {
  const [body,setBody]=useState(current?.body??"");
  const [refs,setRefs]=useState<Ref[]>(current?.refs??[]);
  const [term,setTerm]=useState("");
  const [sources,setSources]=useState<Source[]>([]);
  const [searchState,setSearchState]=useState("");
  const [searching,setSearching]=useState(false);
  const [municipality,setMunicipality]=useState("");
  const generationRequests=useRef(new Map<string,string>());
  async function lookup(e:FormEvent) {
    e.preventDefault();setSearching(true);setSearchState("");setSources([]);
    try {const found=await search(term);setSources(found);if(!found.length)setSearchState("Nenhuma fonte vigente encontrada.");}
    catch(error){setSearchState(message(error));}
    finally {setSearching(false);}
  }
  return <>
    <form className="editor-fields" onSubmit={e=>{e.preventDefault();save(body,refs);}}>
      <label>Texto da minuta<textarea value={body} onChange={e=>setBody(e.target.value)} rows={7} required maxLength={12000} /></label>
      {current&&!current.evidenceAvailable&&<p className="editor-notice">A versão anterior foi ocultada porque uma fonte deixou de estar acessível.</p>}
      {refs.length>0&&<ul className="editor-reference-list">{refs.map((ref,i)=><li key={ref.id+ref.version+i}>
        <blockquote>{ref.quote}</blockquote><small>Versão {ref.version}</small>
        <button className="secondary-button" type="button" onClick={()=>setRefs(items=>items.filter((_,index)=>index!==i))}>Remover referência {i+1}</button>
      </li>)}</ul>}
      <button className="primary-button" disabled={busy||!body.trim()}>Salvar nova versão</button>
    </form>
    <details>
      <summary>Consultar evidências</summary>
      <form className="editor-fields" onSubmit={lookup}><label>Pesquisar por título ou trecho
        <input value={term} minLength={2} maxLength={160} required onChange={e=>setTerm(e.target.value)} /></label>
        <button className="secondary-button" disabled={searching||busy}>{searching?"Buscando…":"Pesquisar fontes"}</button>
      </form>
      {searchState&&<p role="status">{searchState}</p>}
      <ul className="editor-reference-list">{sources.map(source=><li key={source.id+source.version}>
        <strong>{source.title}</strong>
        <small>{source.kind==="approved_fact"?"Mensagem operacional aprovada":"Referência institucional"} · {source.locator}</small>
        <blockquote>{source.text}</blockquote>
        <small>{source.validUntil?"Vigência até "+date(new Date(source.validUntil).toISOString()):"Sem data final cadastrada"}</small>
        <button className="secondary-button" type="button" disabled={busy||refs.length>=20||source.text.trim().length<8||
          refs.some(ref=>ref.id===source.id&&ref.version===source.version&&ref.quote===source.text)}
          onClick={()=>setRefs([...refs,{id:source.id,version:source.version,quote:source.text}])}>Adicionar referência</button>
      </li>)}</ul>
    </details>
    {!!municipalities.length&&<details><summary>Gerar minuta assistida</summary>
      <p>A geração usa mensagens operacionais aprovadas para o município e consome o orçamento compartilhado de IA.</p>
      <form className="editor-fields" onSubmit={e=>{e.preventDefault();
        const nonce=generationRequests.current.get(municipality)??crypto.randomUUID();
        generationRequests.current.set(municipality,nonce);
        generate(municipality,nonce);}}>
        <label>Município<select required value={municipality} onChange={e=>setMunicipality(e.target.value)}>
          <option value="">Selecione o município</option>{municipalities.map(city=><option key={city.id} value={city.id}>{city.name}</option>)}
        </select></label>
        <button className="secondary-button" disabled={busy}>Solicitar geração</button>
      </form>
    </details>}
  </>;
}

function ReviewForm({current,busy,submit}:{current:Revision;busy:boolean;submit:(decision:"approved"|"rejected",reason:string,checklist:Record<Check,boolean>)=>void}) {
  const [checklist,setChecklist]=useState(emptyChecklist);
  const [reason,setReason]=useState("");
  return <form className="editor-fields" onSubmit={e=>{
    e.preventDefault();
    const action=(e.nativeEvent as SubmitEvent).submitter;
    if(action instanceof HTMLButtonElement && (action.value==="approved"||action.value==="rejected"))submit(action.value,reason,checklist);
  }}>
    <fieldset><legend>Checklist da versão {current.revision}</legend>
      {(Object.keys(reviewLabels) as Check[]).map(key=><label className="editor-check" key={key}>
        <input type="checkbox" checked={checklist[key]} onChange={e=>setChecklist({...checklist,[key]:e.target.checked})} />
        {reviewLabels[key]}
      </label>)}
    </fieldset>
    <label>Motivo da decisão<textarea maxLength={2000} required value={reason} onChange={e=>setReason(e.target.value)} /></label>
    {current.origin==="ai"&&<p>A aprovação da versão assistida está bloqueada. A rejeição pode ser registrada pelo revisor.</p>}
    <div className="editor-actions">
      <button className="primary-button" value="approved" disabled={busy||current.origin==="ai"||!current.refs.length||!Object.values(checklist).every(Boolean)}>Aprovar versão</button>
      <button className="secondary-button" value="rejected" disabled={busy}>Rejeitar versão</button>
    </div>
  </form>;
}

function History({revisions}:{revisions:Revision[]}) {
  const [selected,setSelected]=useState(0);
  const [compare,setCompare]=useState(0);
  const current=revisions.find(row=>row.revision===selected)??revisions[0];
  const prior=revisions.find(row=>row.revision===compare&&row!==current);
  return <section className="editor-fields" aria-label="Histórico de versões">
    <h3>Histórico de versões</h3>
    {!current?<p>Nenhuma versão registrada.</p>:<>
      <div className="editor-actions">
        <label>Versão exibida<select value={current.revision} onChange={e=>setSelected(Number(e.target.value))}>
          {revisions.map(row=><option key={row.revision} value={row.revision}>Versão {row.revision}</option>)}
        </select></label>
        <label>Comparar com<select value={prior?.revision??0} onChange={e=>setCompare(Number(e.target.value))}>
          <option value={0}>Sem comparação</option>
          {revisions.filter(row=>row!==current).map(row=><option key={row.revision} value={row.revision}>Versão {row.revision}</option>)}
        </select></label>
      </div>
      <div className={prior?"editor-compare":"editor-version"}>
        {[current,...(prior?[prior]:[])].map(row=><article key={row.revision}>
          <h4>Versão {row.revision} · {row.origin==="human"?"Humana":"Assistida por IA"}</h4>
          <p>{row.authorName} · {date(row.createdAt)}</p>
          {row.body?<p className="editor-body">{row.body}</p>:<p>Conteúdo indisponível por mudança de evidência ou acesso.</p>}
          {row.decision&&<p>{statuses[row.decision]} · {row.reviewerName}{row.reviewedAt&&" · "+date(row.reviewedAt)}{row.reason&&" · "+row.reason}</p>}
          {row.checklist&&<details><summary>Checklist registrado</summary><ul>{(Object.keys(reviewLabels) as Check[]).map(key=>
            <li key={key}>{reviewLabels[key]} · {row.checklist?.[key]?"Sim":"Não"}</li>)}</ul></details>}
          {row.refs.length>0&&<details><summary>Referências ({row.refs.length})</summary><ul className="editor-reference-list">{row.refs.map((ref,i)=>
            <li key={ref.id+i}><blockquote>{ref.quote}</blockquote><small>{ref.id} · versão {ref.version}</small></li>)}</ul></details>}
          {row.context.length>0&&<details><summary>Fontes de contexto da geração ({row.context.length})</summary><ul className="editor-reference-list">{row.context.map(ref=>
            <li key={ref.id}><blockquote>{ref.quote}</blockquote><small>{ref.id} · versão {ref.version}</small></li>)}</ul></details>}
        </article>)}
      </div>
    </>}
  </section>;
}
