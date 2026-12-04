import {useEffect,useState} from "react";
import {ApiError,request} from "../api";
import {EmptyState,ErrorState,LoadingState,PageHeader} from "../design-system";
import "../pilot/pilot.css";

const serviceNames:Record<string,string>={
  openai:"OpenAI · texto",embedding:"Embeddings",transcription:"Transcrição",
  storage:"Armazenamento",workers:"Workers",queues:"Filas",vps:"VPS",external_api:"APIs externas",other:"Outros",
};
type Overview={
  services:{service:string;realized:number|null;reserved:number|null;uncertain:number|null;committed?:number|null}[];
  monthly?:{cap:number;used:number;available:number;percent:number;month:string;
    rate:{day:string;saleMicros:number;reserveCents:number;validUntil:number}|null};
  allocation:{cap:number;expires:number}|null;
  infrastructureCap:number;programCap:number;admission:"reconciliation_required"|"blocked"|"budget_registered";
  externalProcessingConnected:boolean;
};
const format=new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"});
const money=(cents:number|null)=>cents===null?"Sem registro":format.format(cents/100);

export function FinOpsPage(){
  const [summary,setSummary]=useState<Overview|null>(null);
  const [error,setError]=useState("");
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setError("");
    void request<Overview>("/api/finops/overview",{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted)setSummary(data);})
      .catch(cause=>{if(!controller.signal.aborted)setError(cause instanceof ApiError?cause.message:"Consulta indisponível.");});
    return ()=>controller.abort();
  },[retry]);
  return <div className="pilot-center">
    <PageHeader title="Controle financeiro" description="Custos e reservas da organização por serviço." />
    {error?<ErrorState description={error} onRetry={()=>setRetry(n=>n+1)}/>:!summary?<LoadingState label="Consultando o livro financeiro…"/>:<>
      <section className="obs-card pilot-card">
        {summary.monthly?<><h2>Orçamento mensal compartilhado</h2>
          <p>{summary.monthly.month} · {money(summary.monthly.used)} comprometidos de {money(summary.monthly.cap)} · {money(summary.monthly.available)} disponíveis.</p>
          <p role="status">{summary.monthly.percent>=100?"Limite mensal atingido. Novas despesas suspensas."
            :summary.monthly.percent>=90?"Somente operações essenciais podem iniciar novas reservas."
            :summary.monthly.percent>=75?"Atenção: o consumo atingiu 75% do orçamento.":"Operação automática dentro do saldo."}</p>
          <p>{summary.monthly.rate?`PTAX venda de ${summary.monthly.rate.day}: ${(summary.monthly.rate.saleMicros/1_000_000).toFixed(4).replace(".",",")} BRL/USD. Reserva com margem de 15%.`
            :"Cotação indisponível. Novas despesas em USD estão suspensas."}</p>
          <p>Histórico pendente de conciliação. Referências de acompanhamento: {money(summary.infrastructureCap)} em infraestrutura e {money(summary.programCap)} no programa.</p>
        </>:<><h2>Limites e conciliação</h2>
        <p>Infraestrutura {money(summary.infrastructureCap)} nos primeiros seis meses · Programa {money(summary.programCap)}.</p>
        <p>Limite da organização {summary.allocation?money(summary.allocation.cap):"sem alocação aprovada"}.</p>
        <p role="status">{summary.admission==="reconciliation_required"?"Reconciliação de despesas pendente. Novas reservas bloqueadas.":
          summary.admission==="blocked"?"Novas reservas bloqueadas. Consulte a vigência e os limites registrados.":"Orçamento registrado. Reservas sujeitas à verificação de saldo."}</p>
        {!summary.externalProcessingConnected&&<p>Processamento pago aguardando integração com o controle financeiro.</p>}</>}
      </section>
      {summary.services.length?<section className="obs-card pilot-card">
        <h2>Custos por serviço</h2>
        <div className="pilot-indicators">{summary.services.map(row=><section className="pilot-indicator" key={row.service}>
          <h3>{serviceNames[row.service]??row.service}</h3>
          <dl>
            <dt>Realizado</dt><dd>{money(row.realized)}</dd>
            <dt>Reservado</dt><dd>{money(row.reserved)}</dd>
            <dt>Incerto</dt><dd>{money(row.uncertain)}</dd>
            {row.committed!=null&&<><dt>Recorrente</dt><dd>{money(row.committed)}</dd></>}
          </dl>
        </section>)}</div>
      </section>:<EmptyState title="Nenhum lançamento no livro" description="Os custos dos provedores existentes aguardam conciliação."/>}
    </>}
  </div>;
}
