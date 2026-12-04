import {OnboardingChecklist} from "./OnboardingChecklist";
import {useEffect,useState} from "react";
import {ApiError,request} from "../api";
import {ErrorState,LoadingState,MetricCard,PageHeader} from "../design-system";
import "../pilot/pilot.css";
type Summary={
  window:{from:string;to:string};
  metrics:{loginEvents:number;signedInUsers:number;sources:number;activeSources:number;collectionRuns:number;
    collectionExceptions:number;lastCollection:string|null;openCases:number};
  collectionEnabled:boolean;
};
const date=new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeZone:"America/Fortaleza"});
export function CustomerSuccessPage(){
  const [report,setReport]=useState<Summary|null>(null),[error,setError]=useState("");
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setError("");
    void request<Summary>("/api/customer-success/overview",{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted)setReport(data);})
      .catch(cause=>{if(!controller.signal.aborted)setError(cause instanceof ApiError?cause.message:"Consulta indisponível.");});
    return ()=>controller.abort();
  },[retry]);
  const counts=report?.metrics;
  return <div className="pilot-center">
    <PageHeader title="Customer Success" description="Adoção e situação operacional da organização."/>
    {error?<ErrorState description={error} onRetry={()=>setRetry(n=>n+1)}/>:!report||!counts?<LoadingState label="Consultando indicadores…"/>:<>
      <section className="obs-card pilot-card">
        <h2>Atividade registrada</h2>
        <p>{date.format(new Date(report.window.from))} a {date.format(new Date(report.window.to))} · janela móvel de 30 dias</p>
        <div className="pilot-metrics">
          <MetricCard label="Usuários que acessaram" value={counts.signedInUsers} detail="Logins registrados na auditoria"/>
          <MetricCard label="Acessos autenticados" value={counts.loginEvents} detail="Eventos de login registrados"/>
          <MetricCard label="Execuções de coleta" value={counts.collectionRuns} detail={counts.collectionExceptions+" parciais ou com falha"}/>
        </div>
        <p>{report.collectionEnabled?"Coletas automáticas habilitadas.":"Coletas automáticas pausadas."} {counts.lastCollection?
          "Última execução finalizada em "+date.format(new Date(counts.lastCollection.replace(" ","T").replace(/(?<!Z)$/,"Z")))+".":"Sem execução finalizada no período."}</p>
      </section>
      <section className="obs-card pilot-card">
        <h2>Situação atual</h2>
        <div className="pilot-metrics">
          <MetricCard label="Fontes ativas no cadastro" value={counts.activeSources} detail={counts.sources+" fontes cadastradas"}/>
          <MetricCard label="Casos em acompanhamento" value={counts.openCases}/>
        </div>
      </section>
      <OnboardingChecklist/>
    </>}
  </div>;
}
