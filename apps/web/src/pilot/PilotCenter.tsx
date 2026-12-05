import {useEffect,useState} from "react";
import {ApiError,request} from "../api";
import {EmptyState,ErrorState,LoadingState,MetricCard,PageHeader,StatusChip} from "../design-system";
import "./pilot.css";

type Area={id:string;city:string;name:string;scope:"ADT"|"ADP";boundary:string;digitalLimit:number;radioLimit:number};
type Definition={label:string;unit:"ratio"|"minutes";target:number;min:number;maximum?:boolean};
type Stats={n:number;value:number|null;numerator:number|null;denominator:number|null;eligible:number|null;median:number|null;p95:number|null};
type Item={metric:string;station:string;version:number;method:string;evidence:string;recordedAt:number;
  result:Stats|null;baseline:(Stats&{period:string;ref:string})|null;status:"pass"|"fail"|"insufficient";exclusions:{reason:string;count:number}[]};
type Weekly={area:Area;week:number;window:{from:number;to:number};historicalAccess:boolean;definitions:Record<string,Definition>;
  items:Item[];sources:{id:string;kind:"digital"|"radio";name:string|null;authorization:string;expires:number;eligible:number;windows:number}[];
  cases:{status:string;count:number}[]|null;finance:{cap:number;preliminary:number;reconciled:number;control:string;
    realized:number|null;committed:number|null;uncertain:number|null}|null};
const endpoint="/api/pilot/";
const time=new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeZone:"America/Fortaleza"});
const amount=new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"});
const money=(cents:number|null)=>cents===null?"Sem registro":amount.format(cents/100);
const fmt=(value:number|null|undefined,unit:Definition["unit"])=>value==null?"Sem medição":
  value.toLocaleString("pt-BR",{style:unit==="ratio"?"percent":"decimal",maximumFractionDigits:2});
const key=(a:Area)=>a.id+":"+a.city;
const statuses={pass:"Atingiu a meta na amostra",fail:"Abaixo do critério da amostra",insufficient:"Informações insuficientes"};
const failText=(e:unknown)=>e instanceof ApiError?e.message:"Não foi possível consultar o piloto.";

export function PilotCenter(){
  const [areas,setAreas]=useState<Area[]|null>(null),[active,setActive]=useState(""),[partial,setPartial]=useState(false);
  const [synthetic,setSynthetic]=useState<boolean|null>(null);
  const [week,setWeek]=useState(1),[retry,setRetry]=useState(0),[error,setError]=useState("");
  useEffect(()=>{
    const controller=new AbortController();
    void request<{areas:Area[];partial:boolean;synthetic:boolean}>(endpoint+"areas",{signal:controller.signal})
      .then(({areas,partial,synthetic})=>{if(!controller.signal.aborted){setSynthetic(synthetic);setAreas(areas);setPartial(partial);setActive(areas[0]?key(areas[0]):"");setError("");}})
      .catch(e=>{if(!controller.signal.aborted)setError(failText(e));});
    return ()=>controller.abort();
  },[retry]);
  const area=areas?.find(a=>key(a)===active);
  return <div className="pilot-center">
    <PageHeader eyebrow={synthetic===true?"Prévia local · dados sintéticos":"Acompanhamento do piloto"} title="Painel do piloto" description="Acompanhamento proposto para 30 dias. Operação pendente de RC2 e aceite formal." />
    {error&&<ErrorState description={error} onRetry={()=>setRetry(n=>n+1)} />}
    {!areas&&!error&&<LoadingState label="Consultando escopos autorizados…" />}
    {areas?.length===0&&<EmptyState title="Nenhuma área autorizada" description="Esta conta precisa de um plano com área autorizada. O início da operação depende de RC2 e do aceite do cliente." />}
    {partial&&<p role="status">Lista parcial de planos e áreas.</p>}
    {!!areas?.length&&<section className="obs-card pilot-card pilot-controls" aria-label="Filtros do piloto">
      <label>Área autorizada<select value={active} onChange={e=>{setActive(e.target.value);setWeek(1);}}>
        {areas.map(a=><option key={key(a)} value={key(a)}>{a.scope} · {a.scope==="ADT"?a.name+" urbana":a.name} · {a.id}</option>)}
      </select></label>
      <label>Relatório semanal<select value={week} onChange={e=>setWeek(Number(e.target.value))}>
        {[1,2,3,4,5].map(n=><option value={n} key={n}>{n===5?"Fechamento · dias 29–30":"Semana "+n}</option>)}
      </select></label>
    </section>}
    {area&&<WeeklyReport key={key(area)+":"+week} area={area} week={week} />}
  </div>;
}

function WeeklyReport({area,week}:{area:Area;week:number}){
  const [data,setData]=useState<Weekly|null>(null),[error,setError]=useState(""),[retry,setRetry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    const query=new URLSearchParams({plan:area.id,city:area.city,week:String(week)});
    const load=()=>void request<Weekly>(endpoint+"weekly?"+query,{signal:controller.signal}).then(result=>{
      if(!controller.signal.aborted){setData(result);setError("");}
    }).catch(e=>{if(!controller.signal.aborted){setData(null);setError(failText(e));}});
    load();
    window.addEventListener("focus",load);
    return ()=>{controller.abort();window.removeEventListener("focus",load);};
  },[area,week,retry]);
  if(!data)return error?<ErrorState description={error} onRetry={()=>setRetry(n=>n+1)} />:<LoadingState label="Preparando relatório do recorte…" />;
  const digital=data.sources.filter(s=>s.kind==="digital"),radio=data.sources.filter(s=>s.kind==="radio");
  const kpis=Object.entries(data.definitions);
  const download=()=>{
    const href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}));
    const link=document.createElement("a");
    link.href=href;
    link.download="piloto-"+area.city+"-semana-"+week+".json";
    link.click();
    window.setTimeout(()=>URL.revokeObjectURL(href),1000);
  };
  return <>
    <section className="obs-card pilot-card" aria-label="Cobertura e escopo">
      <h2>Escopo e cobertura</h2>
      <p>{area.name}{area.scope==="ADT"?" urbana":""} · {time.format(data.window.from)} a {time.format(data.window.to-1)} · horário de Fortaleza</p>
      <p>Referência territorial {area.boundary}. {area.scope==="ADT"?"Zona rural e ocorrências sem validação territorial permanecem em quarentena.":""}</p>
      {!data.historicalAccess&&<p role="status">O período precede a concessão histórica da sessão.</p>}
      <div className="pilot-metrics">
        <MetricCard label="Fontes digitais previstas" value={digital.length} detail={"Limite compartilhado do plano "+area.digitalLimit} />
        <MetricCard label="Fontes ativas e vigentes" value={digital.filter(s=>s.eligible).length} detail="Estado cadastral da amostra" />
        <MetricCard label="Emissoras no recorte" value={radio.length} detail={"Limite compartilhado do plano "+area.radioLimit} />
      </div>
      {data.sources.length?<ul>{data.sources.map(s=><li key={s.id}>{s.name??"Cadastro indisponível"} · {s.eligible?"Elegível no cadastro":"Indisponível ou fora da vigência"} · {s.authorization} · até {time.format(s.expires)}
        {s.kind==="radio"?" · "+s.windows+" janela(s) previstas na semana":""}</li>)}</ul>:<p>Nenhuma fonte cadastrada no recorte.</p>}
      <p>Captação de rádio desativada. Planejamento limitado a 60 minutos por dia e 22 dias por emissora.</p>
    </section>
    <section className="obs-card pilot-card" aria-label="Indicadores do piloto">
      <h2>Indicadores e critérios de aceitação</h2>
      <p>Metas propostas. Os resultados deste relatório se referem à amostra sintética autorizada.</p>
      <div className="pilot-indicators">{kpis.map(([id,def])=>{
        const items=data.items.filter(row=>row.metric===id);
        return <section key={id} className="pilot-indicator"><h3>{def.label}</h3>
          <p>Meta {def.unit==="minutes"||def.maximum?"≤":"≥"} {fmt(def.target,def.unit)}{def.unit==="minutes"?" min":""} · mínimo {def.min}</p>
          {!items.length&&<StatusChip label={statuses.insufficient} />}
          {items.map(row=><div className="pilot-row" key={row.station}>
            <StatusChip label={statuses[row.status]} tone={row.status==="pass"?"success":row.status==="fail"?"warning":"neutral"} />
            {row.station&&<p>{data.sources.find(s=>s.id===row.station)?.name??"Estação da amostra"}</p>}
            <p>Resultado {fmt(row.result?.value,def.unit)} · N {row.result?.n??"—"}</p>
            {row.result?.denominator!=null&&<p>Numerador {row.result.numerator} · denominador {row.result.denominator}</p>}
            {row.result?.eligible!=null&&<p>Elegíveis {row.result.eligible} · mediana {fmt(row.result.median,"minutes")} min · p95 {fmt(row.result.p95,"minutes")} min</p>}
            <p>Referência comparável {row.baseline?fmt(row.baseline.value,def.unit)+" · N "+row.baseline.n+" · "+row.baseline.period:"indisponível"}</p>
            {row.baseline&&<p>Fonte da comparação {row.baseline.ref}{def.unit==="minutes"&&
              " · mediana "+fmt(row.baseline.median,"minutes")+" min · p95 "+fmt(row.baseline.p95,"minutes")+" min"}</p>}
            <p>Evidência {row.evidence} · método {row.method} · revisão {row.version} · registro {time.format(row.recordedAt)}</p>
            {row.exclusions.length>0&&<ul>{row.exclusions.map((e,i)=><li key={i}>Exclusão {e.reason} · {e.count}</li>)}</ul>}
          </div>)}
        </section>;
      })}</div>
    </section>
    <section className="obs-card pilot-card" aria-label="Providências e operação">
      <h2>Ocorrências e acompanhamento institucional</h2>
      <p>Casos com escopo documentado nesta semana {data.cases?data.cases.find(x=>x.status==="verified")?.count??0:"indisponível"}.
        {" "}Em quarentena {data.cases?data.cases.find(x=>x.status==="quarantine")?.count??0:"indisponível"}.</p>
      <p>Compromissos e prazos aparecem no indicador de acompanhamento quando a amostra foi revisada.</p>
      <p>Forecast restrito à avaliação em shadow mode. Acionamentos e publicação permanecem bloqueados.</p>
    </section>
    {data.finance&&<section className="obs-card pilot-card" aria-label="Controle financeiro">
      <h2>Controle financeiro do tenant</h2>
      <div className="pilot-metrics">
        <MetricCard label="Realizado" value={money(data.finance.realized)} />
        <MetricCard label="Comprometido" value={money(data.finance.committed)} />
        <MetricCard label="Cobrança incerta" value={money(data.finance.uncertain)} />
      </div>
      <p>Teto preliminar do plano {money(data.finance.preliminary)} · limite do tenant {money(data.finance.cap)} · trava de seis meses R$ 2.500,00.</p>
      <p>{data.finance.reconciled?"Reconciliação registrada na amostra.":"Reconciliação anterior pendente."} {data.finance.control==="within"?"Limites da amostra atendidos.":"Novas reservas bloqueadas."} A prévia não autoriza despesas.</p>
    </section>}
    <section className="obs-card pilot-card">
      <h2>Relatório semanal</h2>
      <p>O relatório segue o tenant, o território e o intervalo exibidos. O aceite depende de revisão independente.</p>
      <button className="secondary-button" type="button" onClick={download}>Baixar relatório JSON</button>
    </section>
  </>;
}
