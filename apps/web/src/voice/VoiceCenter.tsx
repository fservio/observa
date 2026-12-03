import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, request, voiceAudio } from "../api";
import { LoadingState, PageHeader } from "../design-system";
import "./voice.css";

type Option={id:string;name:string};
type Source={id:string;station:string;program:string;provenance:string;municipality:string;rightsRef:string;expires:number;
  retentionDays:number;manage:number;review:number;inactive:number;egress:number};
type RecordRow={id:string;station:string;program:string;samples:number;airedAt:string|null;bytes:number;segments:number};
type Info=RecordRow&{canReview:number;originRef:string;rightsRef:string;hash:string;municipality:string;processingMs:number;expires:number};
type Row={startSample:number;endSample:number;hash:string;state:string;version:number|null;origin:"machine"|"reviewer"|null;
  text:string|null;textHash:string|null;reviewer:string|null;revisedAt:number|null;
  hints:{topic:string;hits:string[]}[];billing:string|null;charged:number|null;reserved:number|null};
type Detail={record:Info;rows:Row[]};
type Overview={manage:boolean;preview:boolean;egressAvailable:boolean;finance:boolean;reviewers:Option[];municipalities:Option[];
  sources:Source[];recordings:RecordRow[]};
type Search=Pick<RecordRow,"id"|"station"|"program">&{startSample:number;origin:"machine"|"reviewer";version:number};
type Run={id:string;day:string;model:string;samples:number;state:string;charged:number;reserved:number;tariff:string};

const root="/api/voice/";
const formatTime=(sample:number)=>new Intl.NumberFormat("pt-BR",{maximumFractionDigits:2}).format(sample/16000)+" s";
const formatDate=(value:number|string)=>new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeStyle:"short",timeZone:"America/Fortaleza"}).format(new Date(value));
const currency=(micros:number)=>new Intl.NumberFormat("pt-BR",{style:"currency",currency:"USD",minimumFractionDigits:4}).format(micros/1e6);
const showError=(error:unknown)=>error instanceof ApiError?error.message:"Não foi possível concluir a operação no Voice.";
const states:Record<string,string>={queued:"Na fila",processing:"Processando",local:"Áudio validado",transcribed:"Transcrito",
  blocked:"Processamento bloqueado",failed:"Falha de processamento",unknown:"Cobrança incerta",reserved:"Reserva ativa",
  estimated:"Estimativa pendente de conciliação",reconciled:"Conciliado",void:"Reserva liberada"};

export function VoiceCenter() {
  const [overview,setOverview]=useState<Overview|null>(null);
  const [detail,setDetail]=useState<Detail|null>(null);
  const [recordId,setRecordId]=useState("");
  const [position,setPosition]=useState<number|null>(null);
  const [failure,setFailure]=useState("");
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const [search,setSearch]=useState<Search[]|null>(null);
  const controller=useRef(new AbortController());
  const detailRequest=useRef(0);
  const session=()=>controller.current.signal;
  const call=<T,>(path:string,body?:object)=>request<T>(root+path,{signal:session(),
    ...(body===undefined?{}:{method:"POST",body:JSON.stringify(body)})});

  async function refresh(){
    const signal=session();
    try {
      const info=await call<Overview>("overview");
      if(!signal.aborted) setOverview(info);
    } catch(error) {
      if(!signal.aborted){setOverview(null);setDetail(null);setSearch(null);setFailure(showError(error));}
    }
  }
  async function get(id:string,signal=session()){
    const token=++detailRequest.current;
    try {
      const result=await request<Detail>(root+"recordings/"+id,{signal});
      if(!signal.aborted&&token===detailRequest.current) setDetail(result);
    } catch(error) {
      if(!signal.aborted&&token===detailRequest.current){setDetail(null);setFailure(showError(error));}
    }
  }
  useEffect(()=>{
    controller.current=new AbortController();
    void refresh();
    const update=()=>{void refresh();};
    window.addEventListener("focus",update);
    const timer=window.setInterval(update,20000);
    return ()=>{controller.current.abort();window.removeEventListener("focus",update);window.clearInterval(timer);};
  },[]);
  useEffect(()=>{
    if(!recordId) return;
    const abort=new AbortController();
    const update=()=>{void get(recordId,abort.signal);};
    update();
    const timer=window.setInterval(update,9000);
    window.addEventListener("focus",update);
    return ()=>{abort.abort();window.removeEventListener("focus",update);window.clearInterval(timer);};
  },[recordId]);

  function open(id:string,segment:number|null=null){
    if(id!==recordId){setDetail(null);++detailRequest.current;}
    setRecordId(id);setPosition(segment);setFailure("");
  }
  async function mutate(work:()=>Promise<void>,message:string){
    setBusy(true);setFailure("");setNotice("");
    try{await work();setNotice(message);}
    catch(error){setFailure(showError(error));}
    finally{setBusy(false);}
  }
  function saveSource(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const form=new FormData(e.currentTarget),expires=String(form.get("expires"));
    const egressRef=String(form.get("egressRef")??"").trim();
    void mutate(async()=>{
      await call("sources",{station:form.get("station"),program:form.get("program"),provenance:form.get("provenance"),
        municipality:form.get("municipality"),rightsRef:form.get("rightsRef"),reviewerId:form.get("reviewerId"),
        expires:new Date(expires+"T23:59:59-03:00").toISOString(),retentionDays:Number(form.get("retentionDays")),
        publicBroadcast:form.get("authorized")==="on",...(egressRef?{egressRef}:{})});
      await refresh();
    },"Fonte cadastrada.");
  }
  function upload(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const form=new FormData(e.currentTarget),wav=form.get("wav");
    const source=String(form.get("source")),aired=String(form.get("aired"));
    if(!(wav instanceof File)||!wav.size){setFailure("Selecione um arquivo WAV.");return;}
    void mutate(async()=>{
      const result=await request<{id:string}>(root+"sources/"+source+"/recordings",{method:"POST",body:wav,signal:session(),
        headers:{"Content-Type":"audio/wav","X-Observa-Voice-Origin":encodeURIComponent(String(form.get("origin"))),
          ...(aired?{"X-Observa-Voice-Aired":new Date(aired+"-03:00").toISOString()}:{})}});
      await refresh();open(result.id);
    },"Gravação recebida. Acompanhe o processamento na timeline.");
  }
  async function lookup(e:FormEvent<HTMLFormElement>){
    e.preventDefault();setFailure("");setSearch(null);
    const term=new FormData(e.currentTarget).get("term");
    try{
      const result=await call<{matches:Search[]}>("search",{term});
      setSearch(result.matches);
    }catch(error){setFailure(showError(error));}
  }
  const allowed=overview?.sources.filter(source=>source.manage&&!source.inactive)??[];
  return <div className="obs-voice">
    <PageHeader title="Voice Intelligence Center" eyebrow="Conhecimento" description="Gravações autorizadas, transcrições e revisão humana por trecho." />
    {overview?.preview&&<p className="voice-notice">Prévia local com envio externo desabilitado.</p>}
    {failure&&<p className="form-error" role="alert">{failure}</p>}
    {notice&&<p className="voice-notice" role="status">{notice}</p>}
    {!overview&&!failure&&<LoadingState label="Carregando Voice…" />}
    {overview&&<>
      <section className="panel voice-panel" aria-label="Fontes e ingestão">
        <h2>Fontes autorizadas</h2>
        {overview.sources.length?<ul className="voice-list">{overview.sources.map(source=><li key={source.id}>
          <strong>{source.station} · {source.program}</strong>
          <span>{source.provenance} · IBGE {source.municipality}</span>
          <small>Autorização {source.rightsRef} · vigência até {formatDate(source.expires)} · retenção de {source.retentionDays} dias</small>
          <small>{source.inactive?"Fonte inativa":source.egress?"Envio autorizado para esta fonte":"Processamento local"}</small>
          {!!source.manage&&!source.inactive&&<details>
            <summary>Revogar fonte</summary><p>Remove o acesso a gravações e transcrições dessa fonte e solicita descarte.</p>
            <button className="secondary-button" disabled={busy} type="button" onClick={()=>void mutate(async()=>{
              await call("sources/"+source.id+"/revoke",{});setDetail(null);setRecordId("");setSearch(null);await refresh();
            },"Fonte revogada.")}>Confirmar revogação</button>
          </details>}
        </li>)}</ul>:<p>Nenhuma fonte sonora no seu escopo.</p>}
        <div className="voice-grid">
        {overview.manage&&<details><summary>Cadastrar fonte</summary>
          <form className="voice-fields" onSubmit={saveSource}>
            <label>Emissora<input name="station" maxLength={240} required /></label>
            <label>Programa<input name="program" maxLength={240} required /></label>
            <label>Origem e método<input name="provenance" maxLength={400} required /></label>
            <label>Município<select name="municipality" required><option value="">Selecione</option>
              {overview.municipalities.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <label>Autorização de uso<input name="rightsRef" maxLength={240} required /></label>
            <label>Vigência até<input type="date" name="expires" required /></label>
            <label>Retenção em dias<input type="number" name="retentionDays" min={1} max={90} defaultValue={30} required /></label>
            <label>Responsável pela revisão<select name="reviewerId" required><option value="">Selecione</option>
              {overview.reviewers.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            {overview.egressAvailable&&<label>Autorização separada de envio à IA<input name="egressRef" maxLength={240} /></label>}
            <label className="voice-check"><input type="checkbox" name="authorized" required /> Confirmo que é transmissão pública autorizada para armazenamento.</label>
            <button className="primary-button" disabled={busy}>Cadastrar fonte</button>
          </form>
        </details>}
        {allowed.length>0&&<details><summary>Enviar gravação</summary>
          <form className="voice-fields" onSubmit={upload}>
            <label>Fonte da gravação<select name="source" required>{allowed.map(item=><option key={item.id} value={item.id}>{item.station} · {item.program}</option>)}</select></label>
            <label>Arquivo WAV<input type="file" name="wav" accept=".wav,audio/wav" required /></label>
            <small>PCM mono, 16 kHz, 16 bits. Até dez minutos.</small>
            <label>Referência de origem<input name="origin" required maxLength={320} /></label>
            <label>Transmissão verificada (Fortaleza, opcional)<input type="datetime-local" name="aired" /></label>
            <button className="primary-button" disabled={busy}>Enviar arquivo</button>
          </form>
        </details>}
        </div>
      </section>

      <div className="voice-grid voice-workspace">
        <section className="panel voice-panel" aria-label="Lista de gravações">
          <h2>Gravações</h2>
          <form className="voice-fields" onSubmit={lookup}>
            <label>Pesquisar transcrições<input name="term" minLength={2} maxLength={160} required /></label>
            <button className="secondary-button">Pesquisar</button>
          </form>
          {search&&<div className="voice-fields"><h3>Resultados</h3>
            <button type="button" className="secondary-button" onClick={()=>setSearch(null)}>Limpar pesquisa</button>
            <ul className="voice-list">{search.map(item=><li key={item.id+item.startSample}>
              <button type="button" className="secondary-button" onClick={()=>open(item.id,item.startSample)}>
                {item.station} · {formatTime(item.startSample)} · {item.origin==="reviewer"?"Revisada":"Automática"}
              </button>
            </li>)}</ul>
            {!search.length&&<p>Nenhuma transcrição encontrada.</p>}
          </div>}
          {overview.recordings.length?<ul className="voice-list">{overview.recordings.map(record=><li key={record.id}>
            <button type="button" aria-pressed={record.id===recordId} onClick={()=>open(record.id)}>
              <strong>{record.station} · {record.program}</strong><span>{formatTime(record.samples)} · {record.segments} trecho(s)</span>
            </button>
          </li>)}</ul>:<p>Nenhuma gravação disponível.</p>}
        </section>
        {detail&&<Recording key={detail.record.id} detail={detail} position={position} busy={busy}
          save={(start,expected,text)=>void mutate(async()=>{
            await call("recordings/"+detail.record.id+"/"+start+"/review",{expected,text});
            await get(detail.record.id);
          },"Versão revisada registrada.")} />}
        {recordId&&!detail&&!failure&&<LoadingState label="Carregando segmentos…" />}
      </div>

      {overview.finance&&<Finance />}
    </>}
  </div>;
}

function Recording({detail,position,busy,save}:{detail:Detail;position:number|null;busy:boolean;save:(start:number,expected:number,text:string)=>void}){
  const [segment,setSegment]=useState(position??detail.rows[0].startSample);
  useEffect(()=>{if(position!==null)setSegment(position);},[position]);
  const segments=detail.rows.filter((row,index,array)=>index===0||row.startSample!==array[index-1].startSample);
  const versions=detail.rows.filter(row=>row.startSample===segment);
  const latest=versions[0];
  const {record}=detail;
  const charged=segments.filter(row=>row.charged!==null);
  return <section className="panel voice-panel" aria-label="Detalhes da gravação">
    <h2>{record.station} · {record.program}</h2>
    <p>IBGE {record.municipality} · {record.airedAt?"Transmissão em "+formatDate(record.airedAt):"Horário da transmissão desconhecido"}</p>
    <details><summary>Origem e custos</summary><dl className="voice-fields">
      <div><dt>Origem</dt><dd>{record.originRef}</dd></div>
      <div><dt>Autorização</dt><dd>{record.rightsRef}</dd></div>
      <div><dt>Hash SHA-256</dt><dd>{record.hash}</dd></div>
      <div><dt>Descarte previsto</dt><dd>{formatDate(record.expires)}</dd></div>
      <div><dt>Captura</dt><dd>Arquivo fornecido · valor não registrado</dd></div>
      <div><dt>Processamento</dt><dd>{record.processingMs} ms na ingestão · custo não conciliado</dd></div>
      <div><dt>Armazenamento</dt><dd>{record.bytes.toLocaleString("pt-BR")} bytes privados · custo não conciliado</dd></div>
      <div><dt>Transcrição</dt><dd>{charged.length?currency(charged.reduce((total,row)=>total+(row.charged??0),0))+" em reservas e valores conciliados":"Nenhuma transcrição externa registrada"}</dd></div>
    </dl></details>
    <label className="voice-fields">Trechos da gravação<select value={segment} onChange={e=>setSegment(Number(e.target.value))}>
      {segments.map(row=><option value={row.startSample} key={row.startSample}>
        {formatTime(row.startSample)} – {formatTime(row.endSample)} · {states[row.state]??row.state}
      </option>)}
    </select></label>
    {latest&&<>
      <Player key={latest.startSample} id={record.id} start={latest.startSample} />
      <p>Intervalo original {formatTime(latest.startSample)} – {formatTime(latest.endSample)}</p>
      <details><summary>Referência do trecho</summary><p className="voice-wrap">{record.id} · SHA-256 {latest.hash}</p></details>
      {!!record.canReview&&!["queued","processing","failed","blocked"].includes(latest.state)&&<Review key={latest.startSample+":"+latest.version}
        row={latest} busy={busy} save={text=>save(latest.startSample,latest.version??0,text)} />}
      <h3>Histórico da transcrição</h3>
      <ul className="voice-list">{versions.filter(row=>row.version!==null).map(row=><li key={row.version}>
        <strong>Versão {row.version} · {row.origin==="reviewer"?"Revisada por pessoa":"Automática, sem revisão"}</strong>
        {row.reviewer&&row.revisedAt!==null&&<small>{row.reviewer} · {formatDate(row.revisedAt)}</small>}
        <p className="voice-transcript">{row.text||"Nenhum texto nesta versão."}</p>
        {row.hints.length>0&&<small>Temas para conferência · {row.hints.map(h=>h.hits.join(", ")).join(" · ")}</small>}
        {row.textHash&&<details><summary>Hash da versão</summary><p className="voice-wrap">{row.textHash}</p></details>}
      </li>)}</ul>
      {!latest.version&&<p>Nenhuma transcrição neste trecho.</p>}
    </>}
  </section>;
}
function Player({id,start}:{id:string;start:number}){
  const [url,setUrl]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const operation=useRef<AbortController|null>(null);
  const object=useRef("");
  useEffect(()=>()=>{operation.current?.abort();if(object.current) URL.revokeObjectURL(object.current);},[]);
  async function load(){
    const controller=new AbortController();
    operation.current=controller;
    setBusy(true);setError("");
    try{
      const audio=await voiceAudio(id,start,controller.signal);
      if(!controller.signal.aborted){object.current=URL.createObjectURL(audio);setUrl(object.current);}
    }catch(error){if(!controller.signal.aborted)setError(showError(error));}
    finally{if(!controller.signal.aborted)setBusy(false);}
  }
  return <div className="voice-fields">{url?<audio aria-label="Reprodução do trecho autorizado" controls src={url} controlsList="nodownload" />:
    <button type="button" className="secondary-button" disabled={busy} onClick={()=>void load()}>{busy?"Carregando áudio…":"Abrir áudio do trecho"}</button>}
    {error&&<p className="form-error" role="alert">{error}</p>}</div>;
}
function Review({row,busy,save}:{row:Row;busy:boolean;save:(text:string)=>void}){
  const [text,setText]=useState(row.text??"");
  return <form className="voice-fields" onSubmit={e=>{e.preventDefault();save(text);}}>
    <label>Transcrição revisada<textarea rows={5} maxLength={24000} value={text} onChange={e=>setText(e.target.value)} /></label>
    <label className="voice-check"><input type="checkbox" required /> Conferi o áudio deste trecho.</label>
    <button className="primary-button" disabled={busy}>Registrar revisão</button>
  </form>;
}

function Finance(){
  const [runs,setRuns]=useState<Run[]|null>(null);
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);
  const controller=useRef(new AbortController());
  useEffect(()=>{controller.current=new AbortController();return ()=>controller.current.abort();},[]);
  async function list(){
    const data=await request<{runs:Run[]}>(root+"finance",{signal:controller.current.signal});
    setRuns(data.runs);
  }
  async function reconcile(event:FormEvent<HTMLFormElement>,id:string){
    event.preventDefault();setMessage("");setBusy(true);
    const form=new FormData(event.currentTarget);
    try{
      await request(root+"reconcile",{method:"POST",body:JSON.stringify({id,amount:Number(form.get("amount")),reference:form.get("ref")}),
        signal:controller.current.signal});
      await list();setMessage("Cobrança conciliada.");
    }catch(error){setMessage(showError(error));}
    finally{setBusy(false);}
  }
  return <details className="panel voice-panel"><summary>Conciliação de transcrição</summary>
    <button type="button" className="secondary-button" onClick={()=>void list().catch(error=>setMessage(showError(error)))}>Consultar registros de custo</button>
    {message&&<p role="status">{message}</p>}
    {runs?.length===0&&<p>Nenhum custo de transcrição registrado.</p>}
    <ul className="voice-list">{runs?.map(run=><li key={run.id}>
      <strong>{run.day} · {run.model} · {states[run.state]??run.state}</strong>
      <p>{formatTime(run.samples)} · débito no orçamento {currency(run.charged)} · reserva {currency(run.reserved)}</p><small>{run.tariff}</small>
      {["estimated","unknown"].includes(run.state)&&<form className="voice-fields" onSubmit={event=>void reconcile(event,run.id)}>
        <label>Valor faturado (milionésimos de USD)<input type="number" name="amount" min={0} max={1e9} required /></label>
        <label>Referência individual do provedor<input name="ref" minLength={8} maxLength={128} required /></label>
        <button className="secondary-button" disabled={busy}>Conciliar cobrança</button>
      </form>}
    </li>)}</ul>
  </details>;
}
