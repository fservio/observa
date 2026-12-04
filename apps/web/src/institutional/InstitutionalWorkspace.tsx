import {useEffect,useRef,useState,type FormEvent,type ReactNode} from "react";
import {ApiError,request} from "../api";
import {LoadingState,PageHeader} from "../design-system";
import "./institutional.css";

type Ref={id:string;version:string};
type Source={title:string;locator:string;documentId:string};
type Proof=Ref&Source;
type Kind="institution"|"act"|"meeting"|"relation";
type Entry={kind:Kind;title:string;ref:Ref;validUntil:number|null;institutionId:string|null;category?:string;competence?:string;
  actKind?:string;stage?:string;number?:string;publishedAt?:number|null;legalFrom?:number|null;legalUntil?:number|null;
  relatedId?:string|null;effect?:string|null;start?:number;end?:number;status?:string;incidentId?:string|null;responsibility?:string};
type Item={id:string;revision:number;recordedAt:number;entry:Entry;source?:Source};
type Queue={id:string;seq:number;status:string;due:string;owner:string;lastAt:number;
  record:{description:string;ownerId:string;institutionId:string;meetingId:string|null;dueAt:number|null;origin:Ref}};
type Dashboard={entries:Item[];commitments:Queue[];refs:Proof[];owners:{id:string;name:string}[];
  incidents:{id:string;title:string}[];asOf:number;truncated:boolean;write:boolean;manage:boolean};
type Context={sources:{name:string;url:string}[];linked:{id:string;responseRoom:string|null;alerts:number|null}[];
  relations:{count:number;complete:boolean}|null;atlas:boolean;radar:boolean;copilot:boolean;editor:boolean};
type EventItem={seq:number;kind:string;at:number;actor:string;reason:string|null;ref:Ref|null;source?:Source};
type HistoryPage<T>={items:T[];next:number|null};
type Send=(group:"records"|"commitments",id:string,expected:number,command:unknown)=>Promise<boolean>;

const api="/api/institutional/";
type Area=Kind|"commitments"|"briefing";
const dateFormat=new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeStyle:"short",timeZone:"America/Fortaleza"});
const fmt=(value:number|null|undefined)=>value==null?"Não informado":dateFormat.format(value);
const inputDate=(value:number|null|undefined)=>value==null?"":new Date(value-10800000).toISOString().slice(0,16);
const epoch=(value:FormDataEntryValue|null)=>value?Date.parse(String(value)+"-03:00"):null;
const error=(e:unknown)=>e instanceof ApiError?e.message:"Não foi possível acessar os registros institucionais.";
const kinds:Record<Kind,string>={institution:"Instituições",act:"Atos e versões",meeting:"Agenda de reuniões",relation:"Relações institucionais"};
const labels:Record<string,string>={executive:"Executivo",legislative:"Legislativo",regulatory:"Regulação",justice:"Justiça",civil:"Sociedade civil",other:"Outra",
  proposal:"Proposição",norm:"Norma",notice:"Comunicado",decision:"Decisão",introduced:"Apresentado",in_progress:"Em tramitação",
  published:"Publicado",withdrawn:"Retirado",revoked:"Revogado",unknown:"Etapa desconhecida",scheduled:"Agendada",held:"Realizada",cancelled:"Cancelado",
  open:"Em aberto",completed:"Concluído",overdue:"Prazo interno vencido",pending:"No prazo interno",no_deadline:"Sem prazo registrado",closed:"Encerrado",
  create:"Registro inicial",complete:"Conclusão",cancel:"Cancelamento",reopen:"Reabertura",origin:"Origem em proposição",amends:"Altera",revokes:"Revoga"};

export function InstitutionalWorkspace({userId}:{userId:string}){
  const [cities,setCities]=useState<{code:string;name:string}[]|null>(null),[city,setCity]=useState(""),[failure,setFailure]=useState("");
  useEffect(()=>{
    const ctrl=new AbortController();
    void request<{cities:{code:string;name:string}[]}>(api+"cities",{signal:ctrl.signal})
      .then(data=>{if(!ctrl.signal.aborted){
        const requested=new URLSearchParams(window.location.hash.split("?")[1]).get("municipio");
        setCities(data.cities);setCity(data.cities.find(c=>c.code===requested)?.code??data.cities[0]?.code??"");
      }})
      .catch(e=>{if(!ctrl.signal.aborted)setFailure(error(e));});
    return ()=>ctrl.abort();
  },[]);
  return <div className="institutional-workspace">
    <PageHeader eyebrow="Inteligência" title="Inteligência institucional" description="Acompanhe instituições, atos, reuniões e compromissos documentados." />
    {failure&&<p role="alert" className="form-error">{failure}</p>}
    {!failure&&!cities&&<LoadingState label="Consultando municípios autorizados…" />}
    {cities?.length===0&&<p>Nenhum município no seu escopo.</p>}
    {!!cities?.length&&<label className="institutional-city">Município
      <select value={city} onChange={e=>setCity(e.target.value)}>{cities.map(c=><option key={c.code} value={c.code}>{c.name} · {c.code}</option>)}</select>
    </label>}
    {city&&<MunicipalWorkspace key={city} city={city} userId={userId} />}
  </div>;
}

function MunicipalWorkspace({city,userId}:{city:string;userId:string}){
  const [period,setPeriod]=useState(""),[category,setCategory]=useState<Area>(()=>new URLSearchParams(window.location.hash.split("?")[1]).has("briefing")?"briefing":"institution"),[institution,setInstitution]=useState("");
  const [data,setData]=useState<Dashboard|null>(null),[context,setContext]=useState<Context|null>(null),[contextOpen,setContextOpen]=useState(false);
  const [failure,setFailure]=useState(""),[message,setMessage]=useState(""),[contextError,setContextError]=useState(""),[busy,setBusy]=useState(false);
  const [refresh,setRefresh]=useState(0),pending=useRef(new Map<string,string>());
  const base=api+city;
  useEffect(()=>{
    const ctrl=new AbortController();
    setData(null);
    const load=()=>void request<Dashboard>(base+period,{signal:ctrl.signal}).then(result=>{if(!ctrl.signal.aborted)setData(result);})
      .catch(e=>{if(!ctrl.signal.aborted){setData(null);setFailure(error(e));}});
    load();
    window.addEventListener("focus",load);
    return ()=>{ctrl.abort();window.removeEventListener("focus",load);};
  },[base,period,refresh]);
  useEffect(()=>{
    if(!contextOpen)return;
    const ctrl=new AbortController();
    void request<Context>(base+"/context",{signal:ctrl.signal}).then(c=>{if(!ctrl.signal.aborted){setContext(c);setContextError("");}})
      .catch(e=>{if(!ctrl.signal.aborted){setContext(null);setContextError(error(e));}});
    return ()=>ctrl.abort();
  },[base,contextOpen,refresh]);
  const send:Send=async(group,id,expected,command)=>{
    const key=JSON.stringify([group,id,expected,command]),nonce=pending.current.get(key)??crypto.randomUUID();
    if(pending.current.size>=64)pending.current.clear();
    pending.current.set(key,nonce);
    setBusy(true);setFailure("");setMessage("");
    try{
      await request(base+"/"+group+"/"+encodeURIComponent(id),{method:"POST",body:JSON.stringify({expected,nonce,command})});
      pending.current.delete(key);setMessage("Registro salvo.");setRefresh(n=>n+1);return true;
    }catch(e){setFailure(error(e));return false;}
    finally{setBusy(false);}
  };
  const institutions=data?.entries.filter(r=>r.entry.kind==="institution")??[];
  const names=new Map(institutions.map(r=>[r.id,r.entry.title]));
  const proof=(r:Ref)=>data?.refs.find(p=>p.id===r.id&&p.version===r.version);
  const items=data?.entries.filter(r=>r.entry.kind===category&&(!institution||(r.entry.kind==="institution"?r.id:r.entry.institutionId)===institution))??[];
  const queue=data?.commitments.filter(r=>!institution||r.record.institutionId===institution)??[];
  const heading=category==="commitments"?"Compromissos":category==="briefing"?"Briefing institucional":kinds[category];
  return <>
    {failure&&<p role="alert" className="form-error">{failure}</p>}
    {message&&<p role="status">{message}</p>}
    {failure&&!data&&<button type="button" className="secondary-button" onClick={()=>{setFailure("");setPeriod("");setRefresh(n=>n+1);}}>Recarregar registros</button>}
    {!failure&&!data&&<LoadingState label="Buscando registros autorizados…" />}
    {data&&<>
      <div className="panel institutional-panel">
        <dl className="institutional-metrics">
          <div><dt>Instituições nesta consulta</dt><dd>{institutions.length}</dd></div>
          <div><dt>Compromissos em aberto</dt><dd>{data.commitments.filter(i=>i.status==="open").length}</dd></div>
          <div><dt>Prazos internos vencidos</dt><dd>{data.commitments.filter(i=>i.due==="overdue").length}</dd></div>
        </dl>
        {data.truncated&&<p role="status">Resultado parcial. Os totais se referem somente aos registros exibidos na consulta.</p>}
        <p>Atualizado em {fmt(data.asOf)} · Horário de Fortaleza</p>
        <div className="institutional-controls">
          <label>Área
            <select value={category} onChange={e=>setCategory(e.target.value as Area)}>
              {Object.entries(kinds).map(([id,title])=><option key={id} value={id}>{title}</option>)}<option value="commitments">Compromissos</option><option value="briefing">Briefing institucional</option>
            </select>
          </label>
          <label>Instituição
            <select value={institution} onChange={e=>setInstitution(e.target.value)}>
              <option value="">Todas as autorizadas</option>{institutions.map(r=><option key={r.id} value={r.id}>{r.entry.title}</option>)}
            </select>
          </label>
        </div>
      </div>
      <section className="panel institutional-panel" aria-label={heading}>
        <h2>{heading}</h2>
        {category==="meeting"&&<form className="institutional-controls" onSubmit={e=>{
          e.preventDefault();const form=new FormData(e.currentTarget);
          const from=Date.parse(String(form.get("from"))+"T00:00:00-03:00"),to=Date.parse(String(form.get("to"))+"T00:00:00-03:00")+86400000;
          setFailure("");setPeriod("?from="+from+"&to="+to);
        }}>
          <label>De<input name="from" type="date" required /></label><label>Até<input name="to" type="date" required /></label>
          <button className="secondary-button">Filtrar agenda</button>
          <button type="button" className="secondary-button" onClick={()=>{setFailure("");setPeriod("");}}>Restaurar período</button>
        </form>}
        {category==="briefing"?<Briefing data={data} institution={institution} queue={queue} />:category==="commitments"?<>
          <p>Os prazos são de acompanhamento interno.</p>
          {data.manage&&data.write&&<details><summary>Novo compromisso</summary>
            <CommitmentForm data={data} institutions={institutions} busy={busy} send={send} />
          </details>}
          {!queue.length&&<p>Nenhum compromisso autorizado encontrado.</p>}
          {queue.map(r=><article className="institutional-record" key={r.id}>
            <h3>{r.record.description}</h3><p>{names.get(r.record.institutionId)} · {r.owner}</p>
            <p>{labels[r.status]} · {labels[r.due]} · Prazo {fmt(r.record.dueAt)}</p>
            <Reference value={r.record.origin} proof={proof(r.record.origin)} />
            <History<EventItem> key={r.seq} url={base+"/commitments/"+encodeURIComponent(r.id)} identity={r.seq}
              render={event=><><strong>{labels[event.kind]} · {fmt(event.at)}</strong><p>{event.actor}{event.reason?" · "+event.reason:""}</p>
                {event.ref?<Reference value={event.ref} proof={event.source??proof(event.ref)} />:<p>Referência indisponível.</p>}</>} />
            {data.write&&(data.manage||r.status==="open"&&r.record.ownerId===userId)&&<details><summary>Atualizar compromisso</summary>
              <form className="institutional-fields" onSubmit={e=>{
                e.preventDefault();const form=new FormData(e.currentTarget);
                void send("commitments",r.id,r.seq,{kind:form.get("kind"),reason:form.get("reason"),ref:readRef(form)});
              }}>
                <label>Ação<select name="kind">{r.status==="open"?<><option value="complete">Concluir</option>{data.manage&&<option value="cancel">Cancelar</option>}</>:<option value="reopen">Reabrir</option>}</select></label>
                <label>Justificativa<textarea name="reason" required maxLength={1800} /></label>
                <ProofSelect refs={data.refs} />
                <button className="primary-button" disabled={busy||!data.refs.length}>Registrar ação</button>
              </form>
            </details>}
          </article>)}
        </>:<>
          {data.manage&&data.write&&<details key={category}><summary>Novo registro</summary>
            <EntryForm kind={category} data={data} institutions={institutions} busy={busy} send={send} />
          </details>}
          {!items.length&&<p>Nenhum registro autorizado encontrado.</p>}
          {items.map(r=><article className="institutional-record" key={r.id}>
            <h3>{r.entry.title}</h3>
            <EntrySummary item={r} names={names} />
            <Reference value={r.entry.ref} proof={proof(r.entry.ref)} />
            <History<Item> key={r.revision} url={base+"/records/"+encodeURIComponent(r.id)} identity={r.revision}
              render={entry=><><strong>{entry.entry.title} · versão {entry.revision}</strong><EntrySummary item={entry} names={names} />
                <Reference value={entry.entry.ref} proof={entry.source??proof(entry.entry.ref)} /></>} />
            {data.manage&&data.write&&<details key={r.revision}><summary>Registrar nova versão</summary>
              <EntryForm kind={category} item={r} data={data} institutions={institutions} busy={busy} send={send} />
            </details>}
          </article>)}
        </>}
      </section>
      <details className="panel institutional-panel" onToggle={e=>setContextOpen(e.currentTarget.open)}><summary>Fontes oficiais e módulos relacionados</summary>
        {contextOpen&&contextError&&<p role="alert">{contextError}</p>}
        {contextOpen&&!context&&!contextError&&<LoadingState label="Consultando contexto autorizado…" />}
        {context&&<>
          <p>Fontes candidatas para consulta pública. A coleta está desabilitada.</p>
          <ul>{context.sources.map(s=><li key={s.url}><a href={s.url} target="_blank" rel="noreferrer">{s.name}</a></li>)}</ul>
          {context.relations&&<p>{context.relations.count} relações territoriais candidatas no Nexus, nos últimos sete dias{context.relations.complete?".":" · amostra parcial."}</p>}
          {!!context.linked.length&&<ul>{context.linked.map(i=><li key={i.id}>
            {i.responseRoom?<a href={"#/response?incidente="+encodeURIComponent(i.responseRoom)}>Abrir sala vinculada</a>:<span>Incidente vinculado</span>}
            {i.alerts!==null&&" · "+i.alerts+" alertas abertos associados"}
          </li>)}</ul>}
          <ul>{([[context.radar,"radar","Cobertura no Radar"],[context.atlas,"atlas","Contexto no Atlas"],
            [context.copilot,"copilot","Preparar briefing no Copilot"],[context.editor,"editor","Abrir minutas no Editor"]] as const)
              .filter(([enabled])=>enabled).map(([,page,label])=><li key={page}><a href={page==="atlas"?"#/atlas?code="+encodeURIComponent(city):"#/"+page}>{label}</a></li>)}</ul>
        </>}
      </details>
    </>}
  </>;
}

function Briefing({data,institution,queue}:{data:Dashboard;institution:string;queue:Queue[]}){
  const report=data.entries.filter(row=>(row.entry.kind==="act"||row.entry.kind==="meeting")
    &&(!institution||row.entry.institutionId===institution));
  const pending=queue.filter(item=>item.status==="open").sort((a,b)=>(a.record.dueAt??Infinity)-(b.record.dueAt??Infinity));
  const proof=(r:Ref)=>data.refs.find(p=>p.id===r.id&&p.version===r.version);
  return <>
    <p>Resumo dos registros autorizados, preparado localmente. Atualizado em {fmt(data.asOf)}.</p>
    <h3>Atos e reuniões registrados</h3>
    {!report.length&&<p>Nenhum ato ou reunião no recorte.</p>}
    {report.slice(0,8).map(({id,entry})=><article key={id} className="institutional-record">
      <strong>{entry.title}</strong>
      <p>{entry.kind==="act"?labels[entry.actKind??""]+" · "+labels[entry.stage??""]:labels[entry.status??""]+" · "+fmt(entry.start)}</p>
      <Reference value={entry.ref} proof={proof(entry.ref)} />
    </article>)}
    {report.length>8&&<p>Exibindo oito de {report.length} registros neste resumo.</p>}
    <h3>Compromissos em aberto</h3>
    {!pending.length&&<p>Nenhum compromisso em aberto no recorte.</p>}
    {pending.slice(0,8).map(item=><article key={item.id} className="institutional-record">
      <strong>{item.record.description}</strong><p>{item.owner} · {labels[item.due]} · {fmt(item.record.dueAt)}</p>
      <Reference value={item.record.origin} proof={proof(item.record.origin)} />
    </article>)}
    {pending.length>8&&<p>Exibindo oito de {pending.length} compromissos neste resumo.</p>}
  </>;
}

function EntrySummary({item,names}:{item:Item;names:Map<string,string>}){
  const e=item.entry;
  return <>
    <p>Versão {item.revision} · Disponível desde {fmt(item.recordedAt)}{e.institutionId&&names.has(e.institutionId)?" · "+names.get(e.institutionId):""}</p>
    {e.kind==="institution"&&<p>{labels[e.category??""]} · {e.competence} · Validade do cadastro {fmt(e.validUntil)}</p>}
    {e.kind==="act"&&<><p>{labels[e.actKind??""]} {e.number} · {labels[e.stage??""]}</p>
      <p>Publicação {fmt(e.publishedAt)} · Início de vigência documentada {fmt(e.legalFrom)} · Término {fmt(e.legalUntil)}</p>
      {e.effect&&<p>{labels[e.effect]} · Relação documentada</p>}</>}
    {e.kind==="meeting"&&<p>{labels[e.status??""]} · {fmt(e.start)} a {fmt(e.end)}</p>}
    {e.kind==="relation"&&<p>{e.relatedId?names.get(e.relatedId):""} · {e.responsibility}</p>}
  </>;
}

function Reference({value,proof}:{value:Ref;proof?:Source}){
  return proof?<p>Fonte <a href={"#/conhecimento?documento="+encodeURIComponent(proof.documentId)}>{proof.title}</a> · {proof.locator} · versão {value.version}</p>
    :<p>Referência versionada · {value.version}</p>;
}

function History<T>({url,identity,render}:{url:string;identity:number;render:(value:T)=>ReactNode}){
  const [open,setOpen]=useState(false),[list,setList]=useState<T[]>([]),[before,setBefore]=useState<number|null>(null),[next,setNext]=useState<number|null>(null);
  const [failure,setFailure]=useState(""),[loading,setLoading]=useState(false);
  useEffect(()=>{
    if(!open)return;
    const ctrl=new AbortController();
    setLoading(true);setFailure("");
    void request<HistoryPage<T>>(url+(before===null?"":"?before="+before),{signal:ctrl.signal}).then(page=>{
      if(!ctrl.signal.aborted){setList(current=>before===null?page.items:[...current,...page.items]);setNext(page.next);setLoading(false);}
    }).catch(e=>{if(!ctrl.signal.aborted){setFailure(error(e));setLoading(false);}});
    return ()=>ctrl.abort();
  },[url,open,before,identity]);
  return <details onToggle={e=>{setOpen(e.currentTarget.open);if(!e.currentTarget.open){setBefore(null);setList([]);}}}>
    <summary>Histórico e referências</summary>
    {loading&&<LoadingState label="Buscando histórico…" />}{failure&&<p role="alert">{failure}</p>}
    <ol className="institutional-history">{list.map((item,index)=><li key={index}>{render(item)}</li>)}</ol>
    {next!==null&&<button type="button" className="secondary-button" disabled={loading} onClick={()=>setBefore(next)}>Carregar anteriores</button>}
  </details>;
}

function options(values:readonly string[]){return values.map(v=><option key={v} value={v}>{labels[v]}</option>);}
const readRef=(form:FormData)=>JSON.parse(String(form.get("proof"))) as Ref;

function ProofSelect({refs,value}:{refs:Proof[];value?:Ref}){
  const key=(proof:Ref)=>JSON.stringify({id:proof.id,version:proof.version});
  return <label>Referência aprovada no Memory
    <select name="proof" required defaultValue={value?key(value):""}><option value="">Selecione</option>
      {refs.map(ref=><option key={key(ref)} value={key(ref)}>{ref.title} · {ref.locator} · {ref.version}</option>)}
    </select>
  </label>;
}

function EntryForm({kind,item,data,institutions,busy,send}:{kind:Kind;item?:Item;data:Dashboard;institutions:Item[];busy:boolean;send:Send}){
  const [draftId,setDraftId]=useState(()=>crypto.randomUUID()),[actKind,setActKind]=useState(item?.entry.actKind??"proposal");
  const current=item?.entry;
  async function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=new FormData(event.currentTarget),val=(name:string)=>String(form.get(name)??"");
    const common={kind,title:val("title"),ref:readRef(form),validUntil:epoch(form.get("validUntil")),archived:val("archived")==="on"};
    const institutionId=current?.institutionId??val("institutionId");
    let entry:unknown;
    switch(kind){
      case "institution":entry={...common,category:val("category"),competence:val("competence")};break;
      case "act":entry={...common,institutionId,actKind,number:current?.number??val("number"),stage:val("stage"),
        publishedAt:epoch(form.get("publishedAt")),legalFrom:epoch(form.get("legalFrom")),legalUntil:epoch(form.get("legalUntil")),
        relatedId:val("relatedId")||null,effect:val("effect")||null};break;
      case "meeting":entry={...common,institutionId,start:epoch(form.get("start")),end:epoch(form.get("end")),status:val("status"),
        incidentId:val("incidentId")||null};break;
      case "relation":entry={...common,institutionId,relatedId:val("relatedId"),responsibility:val("responsibility")};break;
    }
    if(await send("records",item?.id??draftId,item?.revision??0,entry)&&!item)setDraftId(crypto.randomUUID());
  }
  return <form className="institutional-fields" onSubmit={save}>
    <label>Título<input name="title" defaultValue={current?.title} required maxLength={kind==="institution"?280:460} /></label>
    {kind!=="institution"&&!item&&<label>Instituição responsável<select name="institutionId" required><option value="">Selecione</option>
      {institutions.map(i=><option key={i.id} value={i.id}>{i.entry.title}</option>)}</select></label>}
    {kind==="institution"&&<>
      <label>Categoria<select name="category" defaultValue={current?.category}>{options(["executive","legislative","regulatory","justice","civil","other"])}</select></label>
      <label>Competência documentada<textarea name="competence" defaultValue={current?.competence} required maxLength={3500} /></label>
    </>}
    {kind==="act"&&<>
      <label>Categoria do ato<select disabled={!!item} value={actKind} onChange={e=>setActKind(e.target.value)}>{options(["proposal","norm","notice","decision"])}</select></label>
      <label>Número ou identificador oficial<input name="number" disabled={!!item} defaultValue={current?.number} required maxLength={80} /></label>
      <label>Etapa observada<select name="stage" key={actKind} defaultValue={current?.stage??"unknown"}>
        {options(actKind==="proposal"?["unknown","introduced","in_progress","published","withdrawn"]:["unknown","published","revoked"])}</select></label>
      <label>Publicação documentada<input type="datetime-local" name="publishedAt" defaultValue={inputDate(current?.publishedAt)} /></label>
      {(actKind==="norm"||actKind==="decision")&&<>
        <label>Início de vigência documentada<input type="datetime-local" name="legalFrom" defaultValue={inputDate(current?.legalFrom)} /></label>
        <label>Término de vigência documentada<input type="datetime-local" name="legalUntil" defaultValue={inputDate(current?.legalUntil)} /></label>
        <label>Relação com outro ato<select name="effect" defaultValue={current?.effect??""}><option value="">Nenhuma</option>{options(["origin","amends","revokes"])}</select></label>
        <label>Ato relacionado<select name="relatedId" defaultValue={current?.relatedId??""}><option value="">Nenhum</option>
          {data.entries.filter(r=>r.entry.kind==="act"&&r.id!==item?.id).map(r=><option key={r.id} value={r.id}>{r.entry.title}</option>)}</select></label>
      </>}
    </>}
    {kind==="meeting"&&<>
      <label>Início<input name="start" type="datetime-local" required defaultValue={inputDate(current?.start)} /></label>
      <label>Fim<input name="end" type="datetime-local" required defaultValue={inputDate(current?.end)} /></label>
      <label>Situação<select name="status" defaultValue={current?.status}>{options(["scheduled","held","cancelled"])}</select></label>
      <label>Incidente operacional associado<select name="incidentId" defaultValue={current?.incidentId??""}><option value="">Nenhum</option>
        {data.incidents.map(i=><option key={i.id} value={i.id}>{i.title}</option>)}</select></label>
    </>}
    {kind==="relation"&&<>
      <label>Instituição relacionada<select name="relatedId" defaultValue={current?.relatedId??""} required><option value="">Selecione</option>
        {institutions.map(r=><option key={r.id} value={r.id}>{r.entry.title}</option>)}</select></label>
      <label>Responsabilidade documentada<textarea name="responsibility" required defaultValue={current?.responsibility} maxLength={3500} /></label>
    </>}
    <ProofSelect refs={data.refs} value={current?.ref} />
    <label>Validade do cadastro<input name="validUntil" type="datetime-local" defaultValue={inputDate(current?.validUntil)} /></label>
    {item&&<label className="institutional-check"><input type="checkbox" name="archived" /> Arquivar registro</label>}
    {!data.refs.length&&<p>Nenhuma referência institucional aprovada para este município.</p>}
    <button className="primary-button" disabled={busy||!data.refs.length||kind!=="institution"&&!institutions.length}>Salvar versão</button>
  </form>;
}

function CommitmentForm({data,institutions,busy,send}:{data:Dashboard;institutions:Item[];busy:boolean;send:Send}){
  const [id,setId]=useState(()=>crypto.randomUUID()),[institutionId,setInstitutionId]=useState("");
  return <form className="institutional-fields" onSubmit={async e=>{
    e.preventDefault();const form=new FormData(e.currentTarget);
    if(await send("commitments",id,0,{kind:"create",record:{institutionId,meetingId:form.get("meetingId")||null,description:form.get("description"),
      ownerId:form.get("ownerId"),dueAt:epoch(form.get("dueAt")),origin:readRef(form)}}))setId(crypto.randomUUID());
  }}>
    <label>Descrição<textarea name="description" required maxLength={3500} /></label>
    <label>Instituição<select value={institutionId} onChange={e=>setInstitutionId(e.target.value)} required><option value="">Selecione</option>
      {institutions.map(r=><option key={r.id} value={r.id}>{r.entry.title}</option>)}</select></label>
    <label>Reunião associada<select key={institutionId} name="meetingId"><option value="">Nenhuma</option>
      {data.entries.filter(r=>r.entry.kind==="meeting"&&r.entry.institutionId===institutionId).map(r=><option key={r.id} value={r.id}>{r.entry.title}</option>)}</select></label>
    <label>Responsável interno<select name="ownerId" required><option value="">Selecione</option>{data.owners.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
    <label>Prazo interno<input name="dueAt" type="datetime-local" /></label>
    <ProofSelect refs={data.refs} />
    <button className="primary-button" disabled={busy||!data.refs.length||!institutions.length||!data.owners.length}>Criar compromisso</button>
  </form>;
}
