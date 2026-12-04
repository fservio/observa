import {useEffect,useRef,useState,type FormEvent} from "react";
import {ApiError,request} from "../api";
import {LoadingState,PageHeader} from "../design-system";
import "./response.css";

type Item={id:string;title:string;city:string;type:string;incidentStatus:string;seq:number|null;roomStatus:string|null;roomTitle:string|null;canCreate:number};
type Who={id:string;name:string};
type Ref={id:string;version:string};
type Evidence=Ref&{title:string;source:string;resolution:number;locator:string|null};
type Playbook={category:string;approval:string;version:string;title:string;documentId:string;validUntil:number|null};
type Task={id:string;assigneeId:string;description:string;dueAt:string;completedAt:string|null;cancelledAt:string|null};
type Event={seq:number;actorId:string;at:string;command:{kind:string;note?:string;title?:string;taskId?:string;description?:string;
  dueAt?:string;assigneeId?:string;refs?:Ref[]}};
type Detail={
  place:{id:string;title:string;status:string;type:string;city:string;cityName:string};
  room:{seq:number;title:string;status:string;tasks:Task[];closure:{actorId:string;refs:Ref[]}|null;reviewed:boolean};
  members:Who[];actors:Who[];references:Evidence[];playbooks:Playbook[];timeline:Event[];nextBefore:number|null;
  capabilities:{coordinate:boolean;contribute:boolean;approve:boolean};sla:{taskId:string;status:string}[];asOf:string;writable:boolean;
};
type Index={rooms:Item[];preview:boolean;writable:boolean};
type Context={linkedSignals:number;activeAlerts:number|null;reviewedClips:number|null;nexus:{count:number;complete:boolean}|null;
  forecast:{origin:string;above:boolean}|null;copilot:boolean};
type Command=Record<string,unknown>;
const endpoint="/api/response/rooms";
const fmt=(when:string)=>new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeStyle:"short",timeZone:"America/Fortaleza"}).format(new Date(when));
const statuses:Record<string,string>={draft:"Em preparação",active:"Ativa",closing:"Em aprovação de encerramento",closed:"Encerrada",
  pending:"Pendente",overdue:"Prazo interno vencido",cancelled:"Cancelada",completed_on_time:"Concluída no prazo",completed_late:"Concluída após o prazo",
  investigating:"Em investigação",confirmed:"Confirmado",in_progress:"Em andamento",normalized:"Normalizado"};
const events:Record<string,string>={create:"Sala criada",activate:"Sala ativada",task:"Tarefa atribuída",complete:"Tarefa concluída",
  reassign:"Tarefa reatribuída",cancel_task:"Tarefa cancelada",decision:"Decisão registrada",request_close:"Encerramento solicitado",
  close:"Encerramento aprovado",reopen:"Sala reaberta",review:"Revisão pós-crise registrada"};
const categories={water:"Abastecimento",quality:"Qualidade da água",sewage:"Esgoto",billing:"Faturamento",works:"Obras",communication:"Crises de comunicação"};
const sources:Record<string,string>={incident:"Registro operacional",memory:"Referência institucional",editor:"Posicionamento aprovado no Editor"};
const error=(e:unknown)=>e instanceof ApiError?e.message:"Não foi possível concluir a operação.";
const url=(room:string)=>endpoint+"/"+encodeURIComponent(room);

export function ResponseWorkspace({userId}:{userId:string}){
  const [list,setList]=useState<Index|null>(null),[selection,setSelection]=useState(()=>new URLSearchParams(window.location.hash.split("?")[1]).get("incidente")??""),[detail,setDetail]=useState<Detail|null>(null);
  const [note,setNote]=useState(""),[failure,setFailure]=useState(""),[busy,setBusy]=useState(false);
  const pending=useRef(new Map<string,string>());
  const controller=useRef(new AbortController());
  const sequence=useRef(0);
  const selected=list?.rooms.find(room=>room.id===selection);
  const load=async()=>{
    const signal=controller.current.signal;
    const data=await request<Index>(endpoint,{signal});
    if(!signal.aborted)setList(data);
  };
  const read=async(room:string,signal=controller.current.signal)=>{
    const order=++sequence.current;
    try{
      const data=await request<Detail>(url(room),{signal});
      if(!signal.aborted&&order===sequence.current)setDetail(data);
    }catch(e){
      if(!signal.aborted&&order===sequence.current){setDetail(null);setFailure(error(e));}
    }
  };
  useEffect(()=>{
    const abort=new AbortController();
    controller.current=abort;
    void load().catch(e=>{if(!abort.signal.aborted)setFailure(error(e));});
    const refresh=()=>void load().catch(e=>{if(!abort.signal.aborted){setList(null);setDetail(null);setFailure(error(e));}});
    window.addEventListener("focus",refresh);
    return ()=>{abort.abort();window.removeEventListener("focus",refresh);};
  },[]);
  const identified=selected?.seq!=null;
  useEffect(()=>{
    setDetail(null);
    if(!selection||!identified)return;
    const abort=new AbortController();
    const update=()=>void read(selection,abort.signal);
    update();
    const timer=window.setInterval(update,20000);
    window.addEventListener("focus",update);
    return ()=>{abort.abort();window.clearInterval(timer);window.removeEventListener("focus",update);};
  },[selection,identified]);
  function choose(id:string){if(id===selection)return;++sequence.current;setSelection(id);setDetail(null);setNote("");setFailure("");}
  async function command(payload:Command,expected:number){
    if(!selected) return false;
    const room=selected.id, key=JSON.stringify([room,expected,payload]);
    const nonce=pending.current.get(key)??crypto.randomUUID();
    pending.current.set(key,nonce);
    setBusy(true);setNote("");setFailure("");
    try{
      await request(url(room)+"/command",{signal:controller.current.signal,method:"POST",body:JSON.stringify({expectedSeq:expected,nonce,command:payload})});
      pending.current.delete(key);
      await load();
      if(identified)await read(room);
      setNote("Ação registrada no histórico.");
      return true;
    }catch(e){
      setFailure(error(e));
      if(e instanceof ApiError&&e.status===409&&identified)await read(room);
      return false;
    }finally{setBusy(false);}
  }
  return <div className="obs-response">
    <PageHeader title="Crisis Room" eyebrow="Resposta" description="Coordene ações e decisões sobre incidentes vinculados." />
    {list?.preview&&<p className="response-notice">Prévia de validação local. Sem publicação, notificações ou acionamento externo.</p>}
    {failure&&<p role="alert" className="form-error">{failure}</p>}
    {note&&<p role="status" className="response-notice">{note}</p>}
    {!list&&!failure&&<LoadingState label="Buscando incidentes autorizados…" />}
    {list&&<div className="response-grid">
      <section className="panel response-panel" aria-label="Salas e incidentes">
        <h2>Salas e incidentes</h2>
        {!list.rooms.length&&<p>Nenhum incidente disponível no seu escopo.</p>}
        <ul className="response-list">{list.rooms.map(room=><li key={room.id}><button type="button" aria-pressed={selection===room.id}
          disabled={busy} onClick={()=>choose(room.id)}>
          <strong>{room.roomTitle??room.title}</strong><span>{room.roomStatus?statuses[room.roomStatus]:"Sem sala"} · IBGE {room.city}</span>
        </button></li>)}</ul>
      </section>
      {selected&&!identified&&<section className="panel response-panel">
        <h2>{selected.title}</h2><p>Incidente vinculado · IBGE {selected.city}</p>
        {list.writable&&!!selected.canCreate&&<form className="response-fields" onSubmit={e=>{
          e.preventDefault();const form=new FormData(e.currentTarget);
          void command({kind:"create",incidentId:selected.id,title:form.get("title")},0);
        }}>
          <label>Título da sala<input name="title" maxLength={240} required defaultValue={selected.title} /></label>
          <button className="primary-button" disabled={busy}>Criar sala</button>
        </form>}
      </section>}
      {selected&&identified&&!detail&&!failure&&<LoadingState label="Buscando linha do tempo…" />}
      {detail?.place.id===selection&&<RoomWorkspace key={selection} detail={detail} userId={userId} busy={busy}
        send={(cmd)=>command(cmd,detail.room.seq)} />}
    </div>}
  </div>;
}

function RoomWorkspace({detail,userId,busy,send}:{detail:Detail;userId:string;busy:boolean;send:(cmd:Command)=>Promise<boolean>}){
  const {room,place,members,capabilities,actors,references}=detail;
  const [contextOpen,setContextOpen]=useState(false);
  const actor=(id:string)=>actors.find(w=>w.id===id)?.name??members.find(w=>w.id===id)?.name??"Responsável registrado";
  const write=detail.writable&&capabilities.coordinate, active=room.status==="active";
  const outstanding=room.tasks.filter(t=>!t.completedAt&&!t.cancelledAt).length;
  const [taskId,setTaskId]=useState(()=>crypto.randomUUID());
  return <section className="panel response-panel" aria-label="Sala de crise">
    <h2>{room.title}</h2>
    <p>{statuses[room.status]} · Revisão {room.seq} · Atualizada em {fmt(detail.asOf)} (Fortaleza)</p>
    <p>Incidente vinculado <strong>{place.title}</strong> · {place.cityName} · {statuses[place.status]??place.status}</p>
    {write&&room.status==="draft"&&<button className="primary-button" type="button" disabled={busy} onClick={()=>void send({kind:"activate"})}>Ativar sala</button>}
    <section className="response-fields" aria-label="Action Tracker e SLA">
      <h3>Action Tracker e SLA interno</h3>
      <p>{outstanding} tarefa(s) pendente(s). Prazos são definidos na atribuição, no horário de Fortaleza.</p>
      {!!room.tasks.length&&<p className="response-table-help" id="response-task-table-help">Deslize a tabela para consultar todas as colunas.</p>}
      {!!room.tasks.length&&<div className="response-overflow" aria-describedby="response-task-table-help" role="region" aria-label="Tabela de tarefas" tabIndex={0}><table>
        <thead><tr><th scope="col">Tarefa</th><th scope="col">Responsável</th><th scope="col">Prazo interno</th><th scope="col">Situação</th></tr></thead>
        <tbody>{room.tasks.map(task=><tr key={task.id}><th scope="row">{task.description}</th><td>{actor(task.assigneeId)}</td>
          <td>{fmt(task.dueAt)}</td><td>{statuses[detail.sla.find(s=>s.taskId===task.id)?.status??"pending"]}</td></tr>)}</tbody>
      </table></div>}
      {!room.tasks.length&&<p>Nenhuma tarefa registrada.</p>}
      {active&&room.tasks.filter(t=>!t.completedAt&&!t.cancelledAt&&(write||detail.writable&&capabilities.contribute&&t.assigneeId===userId))
        .map(t=><details key={t.id}><summary>Atualizar tarefa · {t.description}</summary><TaskActions key={t.assigneeId} task={t}
          members={members} write={write} busy={busy} send={send} /></details>)}
      {write&&active&&<details><summary>Nova tarefa</summary>
        <form className="response-fields" onSubmit={async e=>{
          e.preventDefault(); const form=new FormData(e.currentTarget), date=Date.parse(String(form.get("due"))+"-03:00");
          if(!Number.isFinite(date))return;
          if(await send({kind:"task",taskId,description:form.get("description"),assigneeId:form.get("assigneeId"),dueAt:new Date(date).toISOString()}))
            setTaskId(crypto.randomUUID());
        }}>
          <label>Descrição<input name="description" maxLength={2000} required /></label>
          <label>Responsável<select name="assigneeId" required><option value="">Selecione</option>{members.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
          <label>Prazo interno (Fortaleza)<input name="due" type="datetime-local" required /></label>
          <button className="primary-button" disabled={busy}>Atribuir tarefa</button>
        </form>
      </details>}
    </section>
    <section className="response-fields" aria-label="Decision Log e encerramento">
      <h3>Decision Log e encerramento</h3>
      {active&&detail.writable&&(capabilities.coordinate||capabilities.contribute)&&<details><summary>Registrar decisão</summary>
        <WithRefs references={references} label="Registrar decisão" kind="decision" busy={busy} send={send} /></details>}
      {write&&active&&<details><summary>Solicitar encerramento</summary>
        {outstanding>0?<p>Finalize ou cancele as tarefas pendentes para solicitar o encerramento.</p>:
          <WithRefs references={references} label="Solicitar encerramento" kind="request_close" busy={busy} send={send} />}
      </details>}
      {room.status==="closing"&&room.closure&&<div className="response-fields">
        <p>Solicitado por {actor(room.closure.actorId)}. O encerramento da sala é administrativo.</p>
        {detail.writable&&capabilities.approve&&userId!==room.closure.actorId&&
          <button type="button" className="primary-button" disabled={busy} onClick={()=>void send({kind:"close"})}>Aprovar encerramento</button>}
      </div>}
      {write&&["closing","closed"].includes(room.status)&&<details><summary>Reabrir sala</summary><NoteAction kind="reopen"
        label="Reabrir sala" busy={busy} send={send} /></details>}
      {room.status==="closed"&&<div className="response-fields"><h4>Revisão pós-crise</h4>
        {room.reviewed?<p>Revisão registrada neste ciclo.</p>:write?<NoteAction kind="review" label="Registrar revisão pós-crise" busy={busy} send={send} />:
          <p>Revisão pendente.</p>}
      </div>}
    </section>
    <Timeline key={room.seq} room={place.id} start={detail.timeline} next={detail.nextBefore} actor={actor} references={references} />
    <details onToggle={e=>setContextOpen(e.currentTarget.open)}><summary>Contexto e referências autorizadas</summary>
      {contextOpen&&<OperationalContext room={place.id} references={references} playbooks={detail.playbooks} />}
    </details>
  </section>;
}

function NoteAction({kind,label,busy,send}:{kind:string;label:string;busy:boolean;send:(cmd:Command)=>Promise<boolean>}){
  return <form className="response-fields" onSubmit={e=>{
    e.preventDefault();void send({kind,note:new FormData(e.currentTarget).get("note")});
  }}>
    <label>Justificativa<textarea name="note" required maxLength={4000} /></label>
    <button disabled={busy} className="secondary-button">{label}</button>
  </form>;
}
function TaskActions({task,members,write,busy,send}:{task:Task;members:Who[];write:boolean;busy:boolean;send:(cmd:Command)=>Promise<boolean>}){
  const [action,setAction]=useState("complete");
  return <form className="response-fields" onSubmit={e=>{
    e.preventDefault();const form=new FormData(e.currentTarget);
    void send({kind:action,taskId:task.id,note:form.get("note"),...(action==="reassign"?{assigneeId:form.get("assigneeId")}:{})});
  }}>
    <label>Ação sobre a tarefa<select value={action} onChange={e=>setAction(e.target.value)}><option value="complete">Concluir</option>
      {write&&<><option value="reassign">Reatribuir</option><option value="cancel_task">Cancelar com justificativa</option></>}
    </select></label>
    {action==="reassign"&&<label>Novo responsável<select name="assigneeId" required><option value="">Selecione</option>
      {members.filter(w=>w.id!==task.assigneeId).map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></label>}
    <label>Justificativa<textarea name="note" required maxLength={4000} /></label>
    <button className="secondary-button" disabled={busy}>Registrar mudança</button>
  </form>;
}
function WithRefs({references,label,kind,busy,send}:{references:Evidence[];label:string;kind:string;busy:boolean;send:(cmd:Command)=>Promise<boolean>}){
  const [chosen,setChosen]=useState<string[]>([]);
  const hasResolution=chosen.some(id=>references.some(r=>r.id===id&&r.resolution));
  const requireResolution=kind==="request_close";
  if(!references.length||(requireResolution&&!references.some(r=>r.resolution)))return <p>Evidência vigente de resolução indisponível para este comando.</p>;
  return <form className="response-fields" onSubmit={e=>{
    e.preventDefault();const form=new FormData(e.currentTarget);
    void send({kind,note:form.get("note"),refs:references.filter(r=>chosen.includes(r.id)).map(({id,version})=>({id,version}))});
  }}>
    <label>Justificativa<textarea name="note" maxLength={4000} required /></label>
    <fieldset><legend>Evidências vigentes (até 20)</legend>
      {references.map(ref=><label className="response-check" key={ref.id}>
        <input type="checkbox" checked={chosen.includes(ref.id)} disabled={chosen.length>=20&&!chosen.includes(ref.id)}
          onChange={e=>setChosen(values=>e.target.checked?[...values,ref.id]:values.filter(id=>id!==ref.id))} />
        {ref.title} · {sources[ref.source]}{ref.resolution?" · comprovação de resolução":""}
      </label>)}
    </fieldset>
    <button className="primary-button" disabled={busy||!chosen.length||(requireResolution&&!hasResolution)}>{label}</button>
  </form>;
}
function Timeline({room,start,next:initial,actor,references}:{room:string;start:Event[];next:number|null;actor:(id:string)=>string;references:Evidence[]}){
  const [page,setPage]=useState(start),[next,setNext]=useState(initial),[errorText,setError]=useState(""),[loading,setLoading]=useState(false);
  async function more(){
    setLoading(true);setError("");
    try{
      const data=await request<Detail>(url(room)+"?before="+next);
      setPage(values=>[...values,...data.timeline]);setNext(data.nextBefore);
    } catch(e){setError(error(e));}
    finally{setLoading(false);}
  }
  return <section className="response-fields" aria-label="Cronologia da sala">
    <h3>Cronologia</h3>
    <ol className="response-events">{page.map(event=>{
      const c=event.command;
      return <li key={event.seq}><strong>{event.seq} · {events[c.kind]}</strong>
        <small>{actor(event.actorId)} · {fmt(event.at)}</small>
        {c.description&&<p>{c.description}{c.assigneeId?" · "+actor(c.assigneeId):""}{c.dueAt?" · Prazo interno "+fmt(c.dueAt):""}</p>}
        {c.note&&<p className="response-note">{c.note}</p>}
        {c.refs?.length&&<ul>{c.refs.map(r=>{
          const match=references.find(row=>row.id===r.id&&row.version===r.version);
          return <li key={r.id}>{match?match.title+" · versão "+r.version:"Referência histórica indisponível"}</li>;
        })}</ul>}
      </li>;
    })}</ol>
    {errorText&&<p role="alert">{errorText}</p>}
    {next&&<button type="button" className="secondary-button" disabled={loading} onClick={()=>void more()}>Eventos anteriores</button>}
  </section>;
}
function OperationalContext({room,references,playbooks}:{room:string;references:Evidence[];playbooks:Playbook[]}){
  const [data,setData]=useState<Context|null>(null),[failure,setFailure]=useState("");
  useEffect(()=>{
    const abort=new AbortController();
    request<Context>(url(room)+"/context",{signal:abort.signal}).then(result=>{if(!abort.signal.aborted)setData(result);})
      .catch(e=>{if(!abort.signal.aborted)setFailure(error(e));});
    return ()=>abort.abort();
  },[room]);
  return <div className="response-fields">
    {failure&&<p role="alert">{failure}</p>}
    {!data&&!failure&&<LoadingState label="Consultando contexto autorizado…" />}
    {data&&<ul>
      <li>Manifestações vinculadas ao incidente · {data.linkedSignals}</li>
      {data.activeAlerts!==null&&<li>Alertas ativos vinculados no Sentinel · {data.activeAlerts}</li>}
      {data.reviewedClips!==null&&<li>Trechos de rádio revisados no município nos últimos sete dias · {data.reviewedClips}</li>}
      {data.nexus&&<li>Relações candidatas no Nexus · {data.nexus.count}{data.nexus.complete?"":" em amostra parcial"}</li>}
      {data.forecast&&<li>Forecast · {data.forecast.above?"Há sinal descritivo para investigar.":"Sem sinal acima da regra descritiva."}</li>}
    </ul>}
    {data?.copilot&&<a href="#/copilot">Consultar o Copilot</a>}
    <h4>Protocolos autorizados do Memory</h4>
    <ul>{Object.entries(categories).map(([id,label])=><li key={id}><strong>{label}</strong>
      {playbooks.filter(p=>p.category===id).length?<ul>{playbooks.filter(p=>p.category===id).map(p=><li key={p.version}>
        <a href={"#/conhecimento?documento="+encodeURIComponent(p.documentId)}>{p.title}</a> · versão {p.version} · {p.approval}
        {p.validUntil? " · válido até "+fmt(new Date(p.validUntil).toISOString()):""}
      </li>)}</ul>:<span> · Sem protocolo publicado para este escopo.</span>}
    </li>)}</ul>
    {!references.length&&<p>Nenhuma evidência vigente está disponível neste escopo.</p>}
    <ul>{references.map(ref=><li key={ref.id}>{ref.title} · {sources[ref.source]} · versão {ref.version}{ref.locator?" · "+ref.locator:""}</li>)}</ul>
  </div>;
}
