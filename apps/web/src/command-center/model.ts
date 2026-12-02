import type { DashboardData, PressureCluster, MunicipalityPressure } from "../types";

export const PRESSURE_LABEL = {
  normal: "Normal", watch: "Observação", alert: "Alerta", crisis: "Crise potencial",
} as const;
export function municipalityLevel(row?: MunicipalityPressure): MunicipalityPressure["pressureLevel"] | undefined {
  if (!row || !Object.hasOwn(PRESSURE_LABEL, row.pressureLevel)) return undefined;
  if (row.hasPressureSignal === false) return undefined;
  // Older snapshots and the demo lack this flag: normal/0 alone is ambiguous.
  if (row.hasPressureSignal !== true && row.pressureLevel === "normal" && !(row.pressureScore > 0)) return undefined;
  return row.pressureLevel;
}

const pressureOrder = { normal: 0, watch: 1, alert: 2, crisis: 3 } as const;
const severityOrder = { P1: 4, P2: 3, P3: 2, P4: 1 } as const;
export const number = (value: number | null | undefined, digits = 0): string =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value.toLocaleString("pt-BR", { maximumFractionDigits: digits }) : "—";
export const countLabel = (value: number, singular: string, plural: string): string =>
  `${number(value)} ${value === 1 ? singular : plural}`;

export function timestamp(value?: string | null): number | null {
  if (!value) return null;
  // API SQL timestamps are UTC; reject ambiguous timezone-less ISO dates.
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value)
    ? value.replace(" ", "T") + "Z" : value;
  if (!/(Z|[+-]\d{2}:\d{2})$/i.test(normalized)) return null;
  const result = Date.parse(normalized);
  return Number.isFinite(result) ? result : null;
}
export function dateLabel(value?: string | null): string {
  const t = timestamp(value);
  return t === null ? "Não informado" : new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short", timeStyle: "short", timeZone: "America/Fortaleza"
  }).format(t);
}
export function rankCases(rows: readonly PressureCluster[]): PressureCluster[] {
  return [...rows].sort((a,b) =>
    severityOrder[b.severity] - severityOrder[a.severity] ||
    pressureOrder[b.pressure_level] - pressureOrder[a.pressure_level] ||
    b.pressure_score - a.pressure_score ||
    (timestamp(b.last_mention_at) ?? -1) - (timestamp(a.last_mention_at) ?? -1) ||
    a.id.localeCompare(b.id));
}
export function rankMunicipalities(rows: readonly MunicipalityPressure[]): MunicipalityPressure[] {
  return [...rows].sort((a,b) =>
    (pressureOrder[municipalityLevel(b) ?? "normal"] + (municipalityLevel(b) ? 1 : 0)) -
    (pressureOrder[municipalityLevel(a) ?? "normal"] + (municipalityLevel(a) ? 1 : 0)) ||
    b.pressureScore - a.pressureScore || b.highRisk - a.highRisk ||
    a.label.localeCompare(b.label, "pt-BR"));
}
export function sourceRatio(data: DashboardData): number | null {
  const c = data.coverage;
  return c && Number.isFinite(c.total) && Number.isFinite(c.active) &&
    c.total > 0 && c.active >= 0 && c.active <= c.total ? 100 * c.active / c.total : null;
}
export type Insight = { title: string; evidence: string; action: string; tone: "urgent" | "attention" | "neutral" };
export function buildInsights(data: DashboardData): Insight[] {
  const out: Insight[] = [];
  if (data.kpis.criticalOpen > 0) out.push({
    title: "Casos de alta criticidade abertos",
    evidence: `${countLabel(data.kpis.criticalOpen, "caso P1/P2 criado no período e ainda aberto", "casos P1/P2 criados no período e ainda abertos")}.`,
    action: "Verificar responsáveis, evidências e prazos no módulo de casos.",
    tone: "urgent"
  });
  const top = rankCases(data.pressureClusters).find(c => c.pressure_observed !== false && (c.pressure_level === "crisis" || c.pressure_level === "alert"));
  if (top) out.push({
    title: "Concentração de manifestações",
    evidence: `${top.title} · ${PRESSURE_LABEL[top.pressure_level]} · ${number(top.pressure_score)}/100 · ${countLabel(top.source_count, "fonte", "fontes")}.`,
    action: "Validar o contexto com a operação. O indicador não confirma interrupção do serviço.",
    tone: "attention"
  });
  if (!data.coverage || !data.quality) out.push({
    title: "Visibilidade parcial",
    evidence: "A API não informou todos os indicadores de qualidade e cobertura.",
    action: "Conferir a disponibilidade dos indicadores antes de concluir sobre a situação.",
    tone: "attention"
  });
  if (data.coverage && data.coverage.errors > 0) out.push({
    title: "Fontes com erro registrado",
    evidence: `${countLabel(data.coverage.errors, "fonte", "fontes")} com erro na cobertura geral.`,
    action: "Verificar a coleta; falhas podem limitar a leitura do território.",
    tone: "attention"
  });
  if (data.quality && data.quality.pendingClassifications > 0) out.push({
    title: "Classificações pendentes",
    evidence: `${countLabel(data.quality.pendingClassifications, "pendência ou falha", "pendências ou falhas")} no recorte.`,
    action: "Revisar o processamento antes de interpretar os totais.",
    tone: "attention"
  });
  if (data.kpis.mentions === 0) out.push({
    title: "Nenhuma menção capturada",
    evidence: "O recorte retornou zero menções.",
    action: "Verificar fontes e canais; isso não comprova ausência de ocorrências.",
    tone: "neutral"
  });
  if (!out.length) out.push({
    title: "Nenhum destaque pelas regras atuais",
    evidence: "As regras deste resumo não identificaram condição adicional de atenção.",
    action: "Consultar a fila de casos e a cobertura antes de concluir.",
    tone: "neutral"
  });
  return out;
}
