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
}
type EvidenceKind = "approved_fact" | "public_report";
export interface SourceEvidence {
  id: string;
  version: string;
  kind: EvidenceKind;
  text: string;
  validUntil: string;
}
export interface CoreResult {
  model: string;
  requestId: string;
  sources: Array<{ id: string; version: string; kind: EvidenceKind }>;
  usage: { input: number; output: number };
  estimatedMicroUsd: number;
  requiresHumanReview: true;
  answer: {
    claims: Array<{ kind: "reported" | "confirmed" | "hypothesis"; text: string; refs: Array<{ id: string; version: string; quote: string }> }>;
    nextSteps: string[];
    gaps: string[];
    draft: string;
  };
}
