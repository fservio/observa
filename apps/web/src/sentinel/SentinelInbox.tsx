import type { SentinelFeed } from "./types";
import { Button, LoadingState } from "../design-system";

const labels: Record<string,string> = {
  severity_p1:'Caso classificado P1',severity_p2:'Caso classificado P2',
  sla_due:'Prazo de primeira resposta próximo',sla_breached:'Prazo de primeira resposta vencido',
  pressure_recorded_alert:'Pressão registrada: alerta',pressure_recorded_crisis:'Pressão registrada: crise',
};
function timestamp(value:string|null) {
  if (!value) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value.replace(' ','T')+'Z' : value;
  const n=Date.parse(normalized);return Number.isFinite(n)?n:null;
}
function display(value:string|null) {
  const n=timestamp(value);return n===null?'Não disponível':new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short',timeZone:'America/Fortaleza'}).format(n);
}
type Props = {
  feed: SentinelFeed | null;
  state: "loading" | "ready" | "failed" | "expired" | "disabled" | "demo";
  updating: boolean;
  stale: boolean;
  busy: string | null;
  ackError: boolean;
  onRefresh: () => void;
  onAcknowledge: (id: string) => void;
};

export function SentinelInbox({ feed, state, updating, stale, busy, ackError, onRefresh, onAcknowledge }: Props) {
  const available = state !== "demo" && state !== "disabled" && state !== "expired";
  return <section className="obs-sentinel" aria-label="Alertas ativos">
    {state === "demo" && <p>Alertas indisponíveis na demonstração.</p>}
    {state === "disabled" && <p>Sentinel desativado neste ambiente.</p>}
    {state === "expired" && <p role="alert">A sessão mudou ou expirou. Reabra o Observa para continuar.</p>}
    {available && <>
      <div className="obs-sentinel-actions">
        {feed && <p role="status">{feed.unread} sem reconhecimento · Última varredura: {display(feed.lastScanAt)}</p>}
        <Button variant="secondary" disabled={busy !== null} busy={updating} onClick={onRefresh}>Atualizar alertas</Button>
      </div>
      {state === "failed" && <p role="alert">Não foi possível consultar os alertas. Tente novamente.</p>}
      {state === "loading" && !feed && <LoadingState label="Consultando alertas…" />}
      {feed && <>
        {stale && <p className="obs-sentinel-warning">Leitura desatualizada ou sem varredura. A ausência de alertas não indica normalidade.</p>}
        {feed.items.length ? <ul>
          {feed.items.map(alert => <li key={alert.id}>
            <div><strong>{labels[alert.kind] ?? "Alerta registrado"}</strong><span className="obs-sentinel-priority">P{alert.priority}</span></div>
            <p>{alert.title}</p>
            <small>{alert.municipality ?? "Local não identificado"} · Aberto em {display(alert.opened_at)}</small>
            {alert.sla_due_at && <p>Prazo de primeira resposta: {display(alert.sla_due_at)}</p>}
            {alert.kind.startsWith("pressure_recorded_") && <p className="obs-sentinel-warning">
              Pressão registrada junto ao caso. Última menção: {display(alert.signal_at)}. Sinal preliminar, sem confirmação de incidente.
            </p>}
            <div className="obs-sentinel-actions">
              {alert.acknowledged_at ? <small>Reconhecido em {display(alert.acknowledged_at)}</small> :
                <Button variant="secondary" disabled={busy !== null || state !== "ready"} busy={busy === alert.id}
                  onClick={() => onAcknowledge(alert.id)}>Reconhecer alerta</Button>}
            </div>
          </li>)}
        </ul> : <p>Nenhum alerta ativo retornado.</p>}
        <small>Até 50 alertas ativos. O reconhecimento é individual e o caso permanece aberto.</small>
      </>}
      {ackError && <p role="alert">Não foi possível confirmar o reconhecimento. Atualize e tente novamente.</p>}
    </>}
  </section>;
}
