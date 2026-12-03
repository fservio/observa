import {useEffect,useState,type FormEvent} from "react";
import {ApiError,request} from "../api";
import {LoadingState,PageHeader} from "../design-system";
import "./radio.css";

type Source={id:string;station:string;program:string;municipality:string};
type Worker={id:string;expires:number;revoked:number|null};
type Window={days:number[];start:string;end:string};
type Station=Source&{worker:string;format:string;authorization:string;transferRef:string;ai:number;version:string;
  windows:string;expires:number;maxBytes:number;inactive:number};
type Metrics={id:string;accepted:number;latest:number|null;seconds:number;storedLastDay:number;gaps:number;pending:number;
  failures:number;maxLatencyMs:number|null;cost:number|null;estimates:number};
type Data={voice:Source[];workers:Worker[];stations:Station[];metrics:Metrics[];preview:boolean;aiAvailable:boolean};
const days=["Seg","Ter","Qua","Qui","Sex","Sáb","Dom"];
const hours=(value:number)=>new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Fortaleza",dateStyle:"short",timeStyle:"short"}).format(value);
const number=(value:number)=>new Intl.NumberFormat("pt-BR",{maximumFractionDigits:1}).format(value);
const fail=(e:unknown)=>e instanceof ApiError?e.message:"Não foi possível consultar o catálogo de rádio.";
export function RadioCenter(){
  const [data,setData]=useState<Data|null>(null);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [loading,setLoading]=useState(false);
  const [filter,setFilter]=useState("");
  const [previewLease,setPreviewLease]=useState(false);
  const [dayWindow,setDayWindow]=useState<Window[]>([{days:[0,1,2,3,4],start:"07:00",end:"08:00"}]);
  const path="/api/radio/";
  const load=(signal?:AbortSignal)=>request<Data>(path+"overview",{signal});
  useEffect(()=>{
    const signal=new AbortController();
    let active=false;
    const refresh=async()=>{
      if(active) return;
      active=true;
      try{
        const next=await load(signal.signal);
        if(!signal.signal.aborted){setData(next);setError("");}
      }catch(e){
        if(!signal.signal.aborted){setData(null);setError(fail(e));}
      }finally{active=false;}
    };
    void refresh();
    const timer=window.setInterval(refresh,20000);
    window.addEventListener("focus",refresh);
    return ()=>{signal.abort();window.clearInterval(timer);window.removeEventListener("focus",refresh);};
  },[]);
  async function mutate(route:string,payload:object,done:string){
    setLoading(true);setNotice("");setError("");
    try{
      await request(path+route,{method:"POST",body:JSON.stringify(payload)});
      setData(await load());setNotice(done);
    }catch(e){setError(fail(e));}
    finally{setLoading(false);}
  }
  function worker(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    const payload={id:form.get("id"),hash:String(form.get("hash")).trim(),
      expires:new Date(Date.now()+Number(form.get("duration"))*3600000).toISOString()};
    void mutate("workers",payload,"Credencial registrada. O segredo permanece no coletor.");
  }
  function station(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=new FormData(event.currentTarget), ai=String(form.get("ai")??"").trim();
    const payload={sourceId:form.get("source"),workerId:form.get("worker"),stream:form.get("stream"),format:form.get("format"),
      authorizationId:form.get("rights"),transferRef:form.get("transfer"),approved:form.get("approved")==="on",
      expires:new Date(String(form.get("expires"))+"T23:59:59-03:00").toISOString(),maxBytes:Number(form.get("mbytes"))*1e6,
      windows:dayWindow,...(ai?{aiRef:ai}:{})};
    void mutate("directory",payload,"Política de captação cadastrada.");
  }
  const stations=data?.stations.filter(s=>[s.station,s.program,s.municipality].some(v=>v.toLocaleLowerCase("pt-BR").includes(filter.toLocaleLowerCase("pt-BR"))))??[];
  return <div className="obs-radio">
    <PageHeader eyebrow="Conhecimento" title="Radio Command Center" description="Emissoras autorizadas, janelas de captação e entregas ao Voice." />
    {data?.preview&&<p className="radio-notice">Prévia local. Captação de streams e envio para IA desabilitados.</p>}
    {error&&<p role="alert" className="form-error">{error}</p>}
    {notice&&<p className="radio-notice" role="status">{notice}</p>}
    {!data&&!error&&<LoadingState label="Carregando o catálogo…" />}
    {data&&<>
      <div className="radio-grid">
        <section className="panel radio-panel" aria-label="Emissoras cadastradas">
          <h2>Emissoras</h2>
          <label>Filtrar por emissora, programa ou código IBGE<input value={filter} onChange={e=>setFilter(e.target.value)} /></label>
          {!stations.length&&<p>Nenhuma emissora corresponde à consulta.</p>}
          {stations.map(p=>{
            const m=data.metrics.find(row=>row.id===p.id);
            const windows=JSON.parse(p.windows) as Window[];
            return <article className="radio-station" key={p.id}>
              <h3>{p.station}</h3>
              <p>{p.program} · IBGE {p.municipality} · {p.format.toUpperCase()}</p>
              <p>{p.inactive?"Política indisponível":"Política vigente"} · Até {hours(p.expires)}</p>
              <p>{windows.map(w=>w.days.map(day=>days[day]).join(", ")+" "+w.start+"–"+w.end).join(" · ")} · Fortaleza</p>
              <p>Processador {p.worker} · {p.ai?"Envio à IA autorizado na política":"Envio à IA desabilitado na política"}</p>
              <dl className="radio-metrics">
                <div><dt>Áudio recebido em 24 h</dt><dd>{m?number(m.seconds)+" s":"Sem dados"}</dd></div>
                <div><dt>Clipes aceitos</dt><dd>{m?number(m.accepted):"Sem dados"}</dd></div>
                <div><dt>Último recebimento informado</dt><dd>{m?.latest?hours(m.latest):"Sem dados"}</dd></div>
                <div><dt>Lacunas observáveis na sequência</dt><dd>{m?number(m.gaps):"Sem dados"}</dd></div>
                <div><dt>Pendências e falhas observadas</dt><dd>{m?number(m.pending)+" pendentes · "+number(m.failures)+" com falha":"Sem dados"}</dd></div>
                <div><dt>Maior latência de entrega</dt><dd>{m?.maxLatencyMs!=null?number(m.maxLatencyMs/1000)+" s":"Sem dados"}</dd></div>
                <div><dt>Dados de hoje retidos</dt><dd>{m?number(m.storedLastDay/1e6)+" MB":"Sem dados"}</dd></div>
                <div><dt>Valor no ledger de áudio</dt><dd>{m?.cost!=null?"US$ "+(m.cost/1e6).toFixed(4)+(m.estimates?" · inclui estimativas":" · conciliado"):"Sem registro"}</dd></div>
              </dl>
              <details><summary>Autorização e descarte</summary>
                <p>Captação {p.authorization} · transferência {p.transferRef}</p>
                <p>Política {p.version} · teto {number(p.maxBytes/1e6)} MB</p>
                {!p.inactive&&<button disabled={loading} className="secondary-button" type="button" onClick={()=>
                  void mutate("directory/"+p.id+"/revoke",{},"Política revogada. Os objetos entram no descarte programado.")}>Revogar política de captação</button>}
              </details>
            </article>;
          })}
          {data.stations.length>0&&<p>Os contadores descrevem clipes recebidos. Períodos sem telemetria podem conter falhas ou ausência de captação.</p>}
        </section>
        <section className="panel radio-panel" aria-label="Gestão do catálogo">
          <h2>Gestão do catálogo</h2>
          <details><summary>Credenciais de serviço</summary>
            <p>Cadastre apenas o hash SHA-256 da credencial criada no coletor.</p>
            <ul className="radio-list">{data.workers.map(w=><li key={w.id}><strong>{w.id}</strong>
              <span>{w.revoked?"Revogada":"Expira em "+hours(w.expires)}</span>
              {!w.revoked&&<button type="button" className="secondary-button" disabled={loading} onClick={()=>
                void mutate("workers/"+w.id+"/revoke",{},"Credencial revogada.")}>Revogar credencial {w.id}</button>}
            </li>)}</ul>
            <form className="radio-form" onSubmit={worker}>
              <label>Identificador do coletor<input name="id" pattern="[A-Za-z0-9_\-]+" maxLength={100} required /></label>
              <label>SHA-256 da credencial<input name="hash" pattern="[a-f0-9]{64}" maxLength={64} autoComplete="off" required /></label>
              <label>Validade da credencial<select name="duration"><option value="8">8 horas</option><option value="23">23 horas</option></select></label>
              <button className="secondary-button" disabled={loading}>Registrar ou rotacionar credencial</button>
            </form>
          </details>
          <details><summary>Cadastrar emissora</summary>
            <p>Vincule uma fonte do Observa Voice e um coletor com credencial vigente.</p>
            {!data.voice.length&&<a href="#/voice">Abrir cadastro de fontes do Voice</a>}
            <form className="radio-form" onSubmit={station}>
              <label>Fonte do Voice<select name="source" required><option value="">Selecione</option>
                {data.voice.map(s=><option key={s.id} value={s.id}>{s.station} · {s.program}</option>)}</select></label>
              <label>Coletor<select name="worker" required><option value="">Selecione</option>
                {data.workers.filter(w=>!w.revoked&&w.expires>Date.now()).map(w=><option key={w.id} value={w.id}>{w.id}</option>)}</select></label>
              <label>Stream oficial HTTPS<input type="url" name="stream" maxLength={2048} required /></label>
              <label>Formato<select name="format"><option value="mp3">MP3</option><option value="aac">AAC ADTS</option></select></label>
              <label>Identificador da autorização de captação<input name="rights" pattern="[A-Za-z0-9_\-]+" required /></label>
              <label>Referência da autorização de transferência<input name="transfer" maxLength={240} required /></label>
              {data.aiAvailable&&<label>Autorização separada de IA<input name="ai" maxLength={240} /></label>}
              <label>Autorização válida até<input type="date" name="expires" required /></label>
              <label>Limite de armazenamento (MB)<input type="number" name="mbytes" min={4} max={4294} defaultValue={500} required /></label>
              {dayWindow.map((w,i)=><fieldset key={i}><legend>Janela {i+1} · Fortaleza</legend>
                <div className="radio-days">{days.map((label,d)=><label key={label}><input type="checkbox" checked={w.days.includes(d)}
                  onChange={e=>setDayWindow(items=>items.map((x,j)=>j!==i?x:{...x,days:e.target.checked?[...x.days,d]:x.days.filter(v=>v!==d)}))} />{label}</label>)}</div>
                <label>Início<input type="time" value={w.start} required onChange={e=>setDayWindow(items=>items.map((x,j)=>j===i?{...x,start:e.target.value}:x))} /></label>
                <label>Fim<input type="time" value={w.end} required onChange={e=>setDayWindow(items=>items.map((x,j)=>j===i?{...x,end:e.target.value}:x))} /></label>
              </fieldset>)}
              <button className="secondary-button" type="button" disabled={dayWindow.length>=30} onClick={()=>setDayWindow([...dayWindow,{days:[0],start:"07:00",end:"08:00"}])}>Adicionar janela</button>
              <label className="radio-check"><input type="checkbox" name="approved" required checked={previewLease}
                onChange={e=>setPreviewLease(e.target.checked)} /> Conferi o stream oficial e as autorizações.</label>
              <button className="primary-button" disabled={loading||dayWindow.some(w=>!w.days.length)}>Salvar política</button>
            </form>
          </details>
        </section>
      </div>
    </>}
  </div>;
}
