export type Severity = "P1" | "P2" | "P3" | "P4" | "pending";
export type EvidenceStatus = "verified" | "reported" | "hypothesis" | "unavailable";
export type Tone = "danger" | "high" | "warning" | "success" | "info" | "neutral";
export type SemanticLabel = Readonly<{ label: string; tone: Tone }>;

export const severityLabels: Readonly<Record<Severity, SemanticLabel>> = {
  P1: { label: "P1 · Crítico", tone: "danger" },
  P2: { label: "P2 · Elevado", tone: "high" },
  P3: { label: "P3 · Atenção", tone: "warning" },
  P4: { label: "P4 · Baixo", tone: "success" },
  pending: { label: "Não classificado", tone: "neutral" },
};
export const evidenceLabels: Readonly<Record<EvidenceStatus, SemanticLabel>> = {
  verified: { label: "Verificado", tone: "success" },
  reported: { label: "Relato não confirmado", tone: "warning" },
  hypothesis: { label: "Hipótese de IA", tone: "info" },
  unavailable: { label: "Informação indisponível", tone: "neutral" },
};
export function getSeverity(value: unknown): SemanticLabel {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(severityLabels, value)
    ? severityLabels[value as Severity] : severityLabels.pending;
}
export function getEvidenceStatus(value: unknown): SemanticLabel {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(evidenceLabels, value)
    ? evidenceLabels[value as EvidenceStatus] : evidenceLabels.unavailable;
}
