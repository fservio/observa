import type {
  ClassificationCategoryCode,
  ComplaintClassification,
  PressureLevel,
  PressureStats,
} from "./types";

export const CLASSIFICATION_POLICY_VERSION = "complaint-v1";

export const CATEGORY_LABELS: Record<ClassificationCategoryCode, string> = {
  water_outage: "Falta de água",
  leak: "Vazamento",
  low_pressure: "Baixa pressão",
  water_quality: "Qualidade da água",
  sewage: "Esgoto",
  billing: "Cobrança",
  social_tariff: "Tarifa social",
  customer_service: "Atendimento",
  works: "Obras e manutenção",
  property_damage: "Danos materiais",
  other: "Outros",
};

export const CLASSIFICATION_POLICY = {
  version: CLASSIFICATION_POLICY_VERSION,
  name: "Norma de classificação de manifestações v1",
  severities: [
    { code: "P1", label: "Crítico", description: "Risco à saúde, ao meio ambiente ou a serviço essencial.", slaMinutes: 30 },
    { code: "P2", label: "Alto", description: "Impacto coletivo, interrupção relevante ou forte concentração.", slaMinutes: 120 },
    { code: "P3", label: "Médio", description: "Problema localizado, recorrente ou com impacto moderado.", slaMinutes: 480 },
    { code: "P4", label: "Baixo", description: "Baixo impacto, dúvida ou manifestação individual.", slaMinutes: 1440 },
  ],
  pressureThresholds: {
    watch: "3 autores distintos em até 2 horas",
    alert: "5 autores em 2 horas ou 10 manifestações em 6 horas",
    crisis: "10 autores em 1 hora, 20 em 6 horas ou 10 manifestações em 3 fontes",
  },
  categories: Object.entries(CATEGORY_LABELS).map(([code, label]) => ({ code, label })),
} as const;

const CATEGORY_TERMS: Array<[ClassificationCategoryCode, string[]]> = [
  ["water_outage", ["falta de agua", "sem agua", "desabastecimento", "interrupcao", "abastecimento"]],
  ["leak", ["vazamento", "cano quebrado", "tubulacao rompida", "adutora rompida", "rompimento"]],
  ["low_pressure", ["baixa pressao", "pouca pressao", "pressao fraca"]],
  ["water_quality", ["agua suja", "agua escura", "agua turva", "mau cheiro na agua", "contaminacao"]],
  ["sewage", ["esgoto", "extravasamento", "bueiro", "mau cheiro", "efluente"]],
  ["social_tariff", ["tarifa social"]],
  ["billing", ["cobranca", "fatura", "conta de agua", "segunda via", "valor da conta"]],
  ["customer_service", ["atendimento", "protocolo", "telefone", "agencia"]],
  ["works", ["obra", "manutencao", "reparo", "equipe na rua"]],
  ["property_damage", ["dano material", "prejuizo", "indenizacao", "ressarcimento"]],
];

const CRITICAL_RISK_FLAGS = new Set([
  "public_health",
  "environmental_risk",
  "contamination",
  "critical_infrastructure",
  "school_or_hospital",
  "sewage_overflow",
  "multiple_municipalities",
]);

export function normalizeComparable(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLocaleLowerCase("pt-BR")
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
}

export function normalizeCategory(value: string): {
  code: ClassificationCategoryCode;
  label: string;
} {
  const comparable = normalizeComparable(value);
  for (const [code, label] of Object.entries(CATEGORY_LABELS)) {
    if (comparable === normalizeComparable(code) || comparable === normalizeComparable(label)) {
      return { code: code as ClassificationCategoryCode, label };
    }
  }
  for (const [code, terms] of CATEGORY_TERMS) {
    if (terms.some((term) => comparable.includes(term))) return { code, label: CATEGORY_LABELS[code] };
  }
  return { code: "other", label: CATEGORY_LABELS.other };
}

export function normalizeRiskFlags(values: string[]): string[] {
  const normalized = new Set<string>();
  for (const value of values) {
    const comparable = normalizeComparable(value).replaceAll(" ", "_");
    if (/saude|health/u.test(comparable)) normalized.add("public_health");
    else if (/ambient|environment/u.test(comparable)) normalized.add("environmental_risk");
    else if (/contamin/u.test(comparable)) normalized.add("contamination");
    else if (/hospital|escola|creche|school/u.test(comparable)) normalized.add("school_or_hospital");
    else if (/infraestrutura_critica|critical_infrastructure/u.test(comparable)) normalized.add("critical_infrastructure");
    else if (/extravas|sewage_overflow/u.test(comparable)) normalized.add("sewage_overflow");
    else if (/multipl.*municip|multiple_municip/u.test(comparable)) normalized.add("multiple_municipalities");
    else if (/dano_material|property_damage/u.test(comparable)) normalized.add("property_damage");
    else if (comparable) normalized.add(comparable.slice(0, 80));
  }
  return [...normalized];
}

export function calculatePressure(stats: PressureStats): {
  level: PressureLevel;
  score: number;
  velocity6h: number;
  baselineRatio: number;
} {
  const projectedDailyVolume = stats.mentions6h * 4;
  const baselineRatio = stats.baselineDailyAverage > 0
    ? projectedDailyVolume / stats.baselineDailyAverage
    : stats.mentions6h > 0 ? 1 : 0;
  let level: PressureLevel = "normal";
  if (
    stats.uniqueAuthors1h >= 10 ||
    stats.uniqueAuthors6h >= 20 ||
    (stats.sources6h >= 3 && stats.mentions6h >= 10)
  ) {
    level = "crisis";
  } else if (
    stats.uniqueAuthors2h >= 5 ||
    stats.mentions6h >= 10 ||
    (baselineRatio >= 3 && stats.mentions6h >= 5)
  ) {
    level = "alert";
  } else if (stats.uniqueAuthors2h >= 3 || stats.mentions6h >= 5 || baselineRatio >= 2) {
    level = "watch";
  }

  const score = Math.min(100, Math.round(
    stats.mentions6h * 2 +
    stats.uniqueAuthors6h * 3 +
    Math.min(stats.sources6h, 5) * 5 +
    Math.min(baselineRatio, 5) * 5,
  ));
  return {
    level,
    score,
    velocity6h: Number((stats.mentions6h / 6).toFixed(2)),
    baselineRatio: Number(baselineRatio.toFixed(2)),
  };
}

const severityRank = { P1: 4, P2: 3, P3: 2, P4: 1 } as const;

function atLeast(current: ComplaintClassification["severity"], target: ComplaintClassification["severity"]) {
  return severityRank[current] >= severityRank[target] ? current : target;
}

export function applyClassificationPolicy(classification: ComplaintClassification, stats: PressureStats) {
  const category = normalizeCategory(classification.category);
  const riskFlags = normalizeRiskFlags(classification.riskFlags);
  const pressure = calculatePressure(stats);
  // P1 requires an explicit critical-risk flag, not only the model's rank.
  let severity: ComplaintClassification["severity"] = classification.severity === "P1" ? "P2" : classification.severity;

  if (riskFlags.some((flag) => CRITICAL_RISK_FLAGS.has(flag))) severity = "P1";
  else if (pressure.level === "alert" || pressure.level === "crisis") severity = atLeast(severity, "P2");
  else if (pressure.level === "watch") severity = atLeast(severity, "P3");

  if (!classification.relevant || classification.kind === "irrelevant" || classification.kind === "praise") {
    severity = riskFlags.some((flag) => CRITICAL_RISK_FLAGS.has(flag)) ? "P1" : "P4";
  }

  const slaMinutes = CLASSIFICATION_POLICY.severities.find((item) => item.code === severity)?.slaMinutes ?? 1440;
  return {
    ...classification,
    category: category.label,
    categoryCode: category.code,
    severity,
    riskFlags,
    requiresHumanReview: classification.requiresHumanReview || severity === "P1" || severity === "P2",
    pressureLevel: pressure.level,
    pressureScore: pressure.score,
    velocity6h: pressure.velocity6h,
    baselineRatio: pressure.baselineRatio,
    slaMinutes,
    policyVersion: CLASSIFICATION_POLICY_VERSION,
  };
}
