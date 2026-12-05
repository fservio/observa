export interface PilotSettings {
  enabled: boolean;
  dailyMicroUsd: number;
  routineModel: string;
  strategicModel: string;
}
export interface PilotConfig {
  settings: PilotSettings;
  models: Array<{ id: string; inputUsdPerMillion: number; outputUsdPerMillion: number; maxOutput: number }>;
  canManage: boolean;
  memoryEgress?: boolean;
  semanticEgress?: boolean;
}
type EvidenceKind = "approved_fact" | "public_report" | "institutional_reference" | "observed_record";
export interface SourceEvidence {
  id: string;
  version: string;
  kind: EvidenceKind;
  text: string;
  validUntil: string | null;
  title?: string;
  locator?: string;
  url?: string;
}
export interface CoreResult {
  model: string;
  requestId: string;
  sources: Array<{ id: string; version: string; kind: EvidenceKind }>;
  usage: { input: number; output: number };
  estimatedMicroUsd: number;
  requiresHumanReview: true;
  answer: {
    claims: Array<{ kind: "reported" | "confirmed" | "hypothesis" | "institutional_reference" | "observed_record"; text: string; refs: Array<{ id: string; version: string; quote: string }> }>;
    nextSteps: string[];
    gaps: string[];
    draft: string;
  };
}
