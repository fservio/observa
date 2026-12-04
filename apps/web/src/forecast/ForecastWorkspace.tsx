import {useEffect,useState} from "react";
import {ApiError,request} from "../api";
import {LoadingState,PageHeader} from "../design-system";
import {SentinelInvestigationButton} from "../sentinel/SentinelProvider";
import "./forecast.css";

type Choice={code:string;name:string;metric:string;label:string};
type Source={source:string;expectedSources:number;successfulJobs:number;failedJobs:number;unclassified:number;refs:{id:string;revision:string;status:string}[]};
type Observation={day:string;value:number|null;quality:string;revision:string|null;basis:string|null;publishedMs:number|null;source:Source|null};
type Point={day:string;baseline:number;central?:number;lowerScenario?:number;upperScenario?:number};
type Stats={n:number;mae:number;bias:number};
type Pair={candidate:Stats|null;baseline:Stats|null};
type Reference={day:string;revision:string;sourceRef:string;availableAtMs:number};
type Data={
  scope:{municipality:string;code:string;metric:string;label:string;area:string;basis:string};
  origin:string;updated:number;version:string;preview:boolean;synthetic:boolean;history:Observation[];
  projection:{points:Point[];trend:{direction:string;delta:number};
    anomaly:{observed:number;above:boolean;threshold:number}}|null;
  decision:"descriptive"|"candidate_shadow"|"baseline";calibration:{folds:number;eligible:number};
  evaluation:Pair&{folds:number;eligibleFolds:number;improvement:number|null;status:string;byHorizon:(Pair&{horizon:number})[];
    skipped:{originDay:string;reason:string}[]};
  manifests:{originDay:string;asOfMs:number;history:Reference[];actuals:Reference[]}[];
  nexus:{count:number;complete:boolean;observedAt:number}|null;
};
const error=(e:unknown)=>e instanceof ApiError?e.message:"Não foi possível consultar o Forecast.";
const fmt=(n:number|null|undefined)=>n==null?"Indisponível":new Intl.NumberFormat("pt-BR",{maximumFractionDigits:2}).format(n);
const date=(day:string)=>day.slice(8)+"/"+day.slice(5,7)+"/"+day.slice(0,4);
const time=(n:number)=>new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Fortaleza",dateStyle:"short",timeStyle:"short"}).format(n);
const quality:Record<string,string>={missing:"Sem snapshot",partial:"Cobertura não atestada",different_basis:"Base diferente",comparable:"Comparável"};

export function ForecastWorkspace({compact=false}:{compact?:boolean}){
  const [open,setOpen]=useState(!compact);
  if(compact) return <details className="panel forecast-panel" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>Interpretar séries e projeções do Forecast</summary>
    {open&&<ForecastPanel compact />}
  </details>;
  return <div className="obs-forecast">
    <PageHeader title="Forecast Intelligence Center" eyebrow="Inteligência" description="Séries arquivadas e avaliação prospectiva por município e indicador." />
    <ForecastPanel compact={false} />
  </div>;
}

function ForecastPanel({compact}:{compact:boolean}){
  const [options,setOptions]=useState<Choice[]|null>(null);
  const [city,setCity]=useState("");
  const [metric,setMetric]=useState("");
  const [data,setData]=useState<Data|null>(null);
  const [failure,setFailure]=useState("");
  const [requestId,reload]=useState(0);
  useEffect(()=>{
    const abort=new AbortController();
    request<{options:Choice[]}>("/api/forecast/options",{signal:abort.signal}).then(result=>{
      if(abort.signal.aborted) return;
      setOptions(result.options);
      setCity(result.options[0]?.code??"");
      setMetric(result.options[0]?.metric??"");
    }).catch(e=>{if(!abort.signal.aborted)setFailure(error(e));});
    return ()=>abort.abort();
  },[requestId]);
  useEffect(()=>{
    setData(null);
    if(!city||!metric) return;
    const abort=new AbortController();
    let pending=false;
    const check=async()=>{
      if(pending) return;
      pending=true;
      try{
        const result=await request<Data>("/api/forecast/outlook?"+new URLSearchParams({city,metric}),{signal:abort.signal});
        if(!abort.signal.aborted){setData(result);setFailure("");}
      }catch(e){if(!abort.signal.aborted){setData(null);setFailure(error(e));}}
      finally{pending=false;}
    };
    void check();
    const interval=window.setInterval(check,60000);
    window.addEventListener("focus",check);
    return ()=>{abort.abort();window.clearInterval(interval);window.removeEventListener("focus",check);};
  },[city,metric,requestId]);
  const cities=Array.from(new Map(options?.map(o=>[o.code,o.name])).entries());
  const selected=options?.filter(o=>o.code===city)??[];
  const visible=data?.scope.code===city&&data.scope.metric===metric?data:null;
  return <div className="obs-forecast">
    {failure&&<p className="form-error" role="alert">{failure} <button type="button" className="secondary-button" onClick={()=>reload(x=>x+1)}>Atualizar</button></p>}
    {!options&&!failure&&<LoadingState label="Carregando escopos autorizados…" />}
    {options?.length===0&&<p>Nenhuma série está autorizada para este perfil.</p>}
    {!!cities.length&&<section className="panel forecast-panel" aria-label="Escopo da análise">
      <div className="forecast-fields">
        <label>Município<select value={city} onChange={e=>{setCity(e.target.value);setMetric(options?.find(o=>o.code===e.target.value)?.metric??"");}}>
          {cities.map(([code,name])=><option key={code} value={code}>{name}</option>)}
        </select></label>
        <label>Indicador<select value={metric} onChange={e=>setMetric(e.target.value)}>
          {selected.map(o=><option key={o.metric} value={o.metric}>{o.label}</option>)}
        </select></label>
      </div>
    </section>}
    {city&&metric&&!visible&&!failure&&<LoadingState label="Consultando as revisões disponíveis…" />}
    {visible&&<Result data={visible} compact={compact} />}
  </div>;
}

function Result({data,compact}:{data:Data;compact:boolean}){
  const {projection,history,evaluation}=data, points=projection?.points??[];
  const comparable=history.filter(row=>row.quality==="comparable").length;
  return <>
    {(data.preview||data.synthetic)&&<p className="forecast-notice">{data.synthetic?"Amostra sintética de teste. ":"Prévia local. "}Resultados destinados à revisão.</p>}
    <section className="panel forecast-panel" aria-label="Leitura do indicador">
      <h2>{data.scope.label} · {data.scope.municipality}</h2>
      <p>Área operacional IBGE {data.scope.code} · Dia de origem {date(data.origin)} · Fortaleza</p>
      <p>{comparable} de 28 dias comparáveis · Consulta em {time(data.updated)} · Método {data.version}</p>
      {!projection&&<p className="forecast-notice">Histórico insuficiente. A projeção exige 28 dias encerrados, consecutivos e comparáveis.</p>}
      {projection&&<>
        <p className="forecast-notice">{data.decision==="baseline"?"Referência sazonal exibida. O candidato ainda não atende aos critérios de avaliação.":"Projeção candidata em modo de observação. Os cenários representam variabilidade descritiva, sem probabilidade associada."}</p>
        <p>Tendência descritiva {projection.trend.direction==="stable"?"estável":projection.trend.direction==="rising"?"de alta":"de queda"}.
          Diferença entre as duas últimas médias semanais de {fmt(projection.trend.delta)}.</p>
        {projection.anomaly.above&&<p>Último registro acima da regra descritiva ({fmt(projection.anomaly.observed)} ante limiar de {fmt(projection.anomaly.threshold)}).
          Avalie qualidade e contexto antes de qualquer encaminhamento.</p>}
        {projection.anomaly.above&&!data.synthetic&&<SentinelInvestigationButton /> }
      </>}
      {data.nexus&&<p>Nexus registrou {fmt(data.nexus.count)} relações candidatas no recorte recente{data.nexus.complete?".":" em amostra parcial."} Relações requerem revisão.</p>}
      {compact?<a href="#/forecast">Abrir série, referências e avaliação retrospectiva</a>:<>
        <Chart history={history} points={points} />
        <details><summary>Tabela da série histórica</summary><div className="forecast-scroll" tabIndex={0} role="region" aria-label="Tabela de observações por dia"><table>
          <caption>Observações dos 28 dias civis até a origem</caption><thead><tr><th scope="col">Dia</th><th scope="col">Contagem</th><th scope="col">Qualidade</th><th scope="col">Disponível em</th></tr></thead>
          <tbody>{[...history].reverse().map(row=><tr key={row.day}><th scope="row">{date(row.day)}</th><td>{fmt(row.value)}</td>
            <td>{quality[row.quality]}</td><td>{row.publishedMs?time(row.publishedMs):"Indisponível"}</td></tr>)}</tbody></table></div></details>
        {!!points.length&&<div className="forecast-scroll" tabIndex={0} role="region" aria-label="Tabela de projeções semanais"><table>
          <caption>Semana após o dia de origem</caption><thead><tr><th scope="col">Dia</th><th scope="col">Referência sazonal</th>
          {data.decision==="candidate_shadow"&&<><th scope="col">Cenário baixo</th><th scope="col">Central</th><th scope="col">Cenário alto</th></>}</tr></thead>
          <tbody>{points.map(p=><tr key={p.day}><th scope="row">{date(p.day)}</th><td>{fmt(p.baseline)}</td>
            {data.decision==="candidate_shadow"&&<><td>{fmt(p.lowerScenario)}</td><td>{fmt(p.central)}</td><td>{fmt(p.upperScenario)}</td></>}</tr>)}</tbody></table></div>}
      </>}
    </section>
    {!compact&&<section className="panel forecast-panel" aria-label="Avaliação retrospectiva">
      <h2>Avaliação retrospectiva</h2>
      <p>{evaluation.eligibleFolds} de {evaluation.folds} janelas finais elegíveis · {data.calibration.eligible} janelas de calibração elegíveis.</p>
      {evaluation.eligibleFolds<12&&<p>A avaliação final exige pelo menos 12 janelas completas e sem sobreposição.</p>}
      <div className="forecast-scroll" tabIndex={0} role="region" aria-label="Tabela de métricas retrospectivas"><table>
        <caption>Erro absoluto médio (MAE) e viés na mesma amostra</caption><thead><tr><th scope="col">Horizonte</th><th scope="col">MAE candidato</th>
          <th scope="col">MAE referência</th><th scope="col">Viés candidato</th><th scope="col">Viés referência</th></tr></thead>
        <tbody>{[{horizon:0,candidate:evaluation.candidate,baseline:evaluation.baseline},...evaluation.byHorizon].map(row=><tr key={row.horizon}>
          <th scope="row">{row.horizon?row.horizon+" dia(s)":"Total"}</th><td>{fmt(row.candidate?.mae)}</td><td>{fmt(row.baseline?.mae)}</td>
          <td>{fmt(row.candidate?.bias)}</td><td>{fmt(row.baseline?.bias)}</td></tr>)}</tbody></table></div>
      <p>Redução relativa do erro {evaluation.improvement===null?"indisponível":fmt(evaluation.improvement*100)+"%"}.</p>
      {!!evaluation.skipped.length&&<details><summary>Janelas excluídas ({evaluation.skipped.length})</summary><ul>{evaluation.skipped.map(r=>
        <li key={r.originDay}>{date(r.originDay)} · {r.reason==="insufficient_data"?"Histórico incompleto na origem":"Alvo indisponível ou incomparável"}</li>)}</ul></details>}
      <details><summary>Proveniência e versões da série</summary>
        <p className="forecast-identifier">Base {data.scope.basis==="unavailable"?"indisponível":data.scope.basis}</p>
        <ul>{[...history].reverse().filter(d=>d.source).map(row=><li key={row.day} className="forecast-identifier">
          {date(row.day)} · {row.source?.source} · revisão {row.revision} · {row.source?.expectedSources} fontes configuradas ·
          {row.source?.successfulJobs} coletas concluídas · {row.source?.failedJobs} falhas registradas
        </li>)}</ul>
        {data.manifests.map(fold=><details key={fold.originDay}>
          <summary>Manifesto da origem {date(fold.originDay)}</summary><p>Corte em {time(fold.asOfMs)}</p>
          <ul>{[...fold.history,...fold.actuals].map(row=><li key={row.day} className="forecast-identifier">
            {date(row.day)} · {row.sourceRef} · revisão {row.revision} · {time(row.availableAtMs)}
          </li>)}</ul>
        </details>)}
      </details>
    </section>}
  </>;
}

function Chart({history,points}:{history:Observation[];points:Point[]}){
  const last=history.length-1, max=Math.max(1,...history.map(r=>r.value??0),...points.map(p=>p.upperScenario??p.baseline));
  const x=(i:number)=>24+i*552/(history.length+points.length-1);
  const y=(n:number)=>137-n/max*117;
  const paths=(values:(number|null|undefined)[],start:number)=>values
    .map((v,i)=>v==null?"":(i===0||values[i-1]==null?"M":"L")+x(start+i)+" "+y(v)).join(" ");
  return <figure className="forecast-chart" aria-label="Gráfico com alternativa em tabelas">
    <svg viewBox="0 0 600 158" aria-hidden="true" focusable="false">
      <path d="M24 18 V137 H576" className="forecast-axis" />
      {!!points.length&&<line x1={x(last)+7} y1="18" x2={x(last)+7} y2="137" className="forecast-axis" />}
      <path d={paths(history.map(r=>r.quality==="comparable"?r.value:null),0)} className="forecast-observed" />
      {history.map((r,i)=>r.value!==null?<circle key={r.day} cx={x(i)} cy={y(r.value)} r="2.6"
        className={r.quality==="comparable"?"forecast-dot":"forecast-partial"} />:null)}
      <path d={paths(points.map(p=>p.baseline),last+1)} className="forecast-baseline" />
      <path d={paths(points.map(p=>p.central),last+1)} className="forecast-central" />
      <path d={paths(points.map(p=>p.lowerScenario),last+1)} className="forecast-scenario" />
      <path d={paths(points.map(p=>p.upperScenario),last+1)} className="forecast-scenario" />
    </svg>
    <figcaption>Observações em linha contínua, pontos vazados para registros parciais e referência sazonal tracejada.
      {points.some(p=>p.central!==undefined)&&" Projeção central em roxo e cenários alternativos pontilhados."}</figcaption>
  </figure>;
}
