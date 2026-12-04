export interface NexusMention {
  id: string;
  title: string | null;
  publishedAt: string | null;
  municipality: string | null;
  municipalityCode: string | null;
  category: string | null;
  categoryCode: string | null;
  source: string | null;
  channel: string;
  url: string | null;
  caseId: string | null;
  sourceHealth: { state: string | null; lastCollectionAt: string | null; warning: boolean };
}

export interface NexusAnalysis {
  semanticReview?: {complete:boolean;suggestions:{from:string;to:string;requiresReview:true}[]};
  version: string;
  complete: boolean;
  scanTruncated: boolean;
  sampleTruncated: boolean;
  weakPublicationTitles?: number;
  textTruncated: number;
  invalidTimeIds: string[];
  omittedEdges: number;
  processed: number;
  limits: { signals: number; edges: number; candidates: number; maxHours: number; text: number };
  window: { since: string; until: string };
  mentions: NexusMention[];
  edges: Array<{
    from: string;
    to: string;
    kind: "same_document" | "possible_republication" | "possible_related";
    similarity: number;
    hours: number;
    reasons: string[];
  }>;
  territorialCoverage: Array<{
    name: string;
    municipalityCode: string;
    signals: number;
    status: "unknown" | "blind_spot" | "partial" | "configured_sources_current";
  }>;
  anomaly: { date: string; status: string; sample: number };
}
