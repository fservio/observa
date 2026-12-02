import type { ButtonHTMLAttributes, ReactNode } from "react";
import { getEvidenceStatus, getSeverity } from "./semantics";
import type { EvidenceStatus, Severity, Tone } from "./semantics";

export function StatusChip({ label, tone = "neutral" }: { label: string; tone?: Tone }) {
  return <span className="obs-chip" data-tone={tone}>{label}</span>;
}
export function SeverityChip({ severity }: { severity: Severity }) {
  const { label, tone } = getSeverity(severity);
  return <StatusChip label={label} tone={tone} />;
}
export function EvidenceChip({ status }: { status: EvidenceStatus }) {
  const { label, tone } = getEvidenceStatus(status);
  return <StatusChip label={label} tone={tone} />;
}
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "quiet"; busy?: boolean;
};
export function Button({ variant = "primary", busy = false, disabled, type = "button", className, children, ...props }: ButtonProps) {
  return <button {...props} type={type} className={["obs-button", className].filter(Boolean).join(" ")}
    data-variant={variant} disabled={disabled || busy} aria-busy={busy || undefined}>
    {busy && <span className="obs-spinner" aria-hidden="true" />}
    {children}{busy && <span className="obs-sr-only"> (processando)</span>}
  </button>;
}
export function MetricCard({ label, value, detail, tone }: { label: string; value: ReactNode; detail?: string; tone?: Tone }) {
  return <div className="obs-card obs-metric" data-tone={tone ?? "neutral"}>
    <div className="obs-caption">{label}</div>
    <div className="obs-metric-value">{value}</div>
    {detail && <div className="obs-caption">{detail}</div>}
  </div>;
}
export function PageHeader({ eyebrow, title, description, actions }: { eyebrow?: string; title: string; description?: string; actions?: ReactNode }) {
  return <header className="obs-page-header">
    <div>{eyebrow && <p className="obs-eyebrow">{eyebrow}</p>}<h1>{title}</h1>
      {description && <p className="obs-caption">{description}</p>}</div>
    {actions && <div className="obs-actions">{actions}</div>}
  </header>;
}
export function EmptyState({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <section className="obs-card obs-empty"><h2>{title}</h2><p>{description}</p>{action}</section>;
}
export function EvidenceCard({ title, children, status, source, timestamp }: {
  title: string; children: ReactNode; status: EvidenceStatus; source: string; timestamp?: string;
}) {
  return <article className="obs-card obs-evidence">
    <div className="obs-evidence-head"><h2>{title}</h2><EvidenceChip status={status} /></div>
    <div>{children}</div>
    <dl className="obs-provenance"><div><dt>Origem</dt><dd>{source}</dd></div>
      {timestamp && <div><dt>Referência temporal</dt><dd>{timestamp}</dd></div>}</dl>
  </article>;
}
export function LoadingState({ label = "Carregando informações…" }: { label?: string }) {
  return <div className="obs-loading" role="status"><span className="obs-spinner" aria-hidden="true" />{label}</div>;
}
export function ErrorState({ title = "Não foi possível carregar", description, onRetry }: {
  title?: string; description: string; onRetry?: () => void;
}) {
  return <section className="obs-card obs-empty"><div role="alert"><h2>{title}</h2><p>{description}</p></div>
    {onRetry && <Button variant="secondary" onClick={onRetry}>Tentar novamente</Button>}</section>;
}
