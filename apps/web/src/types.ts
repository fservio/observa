export type PageId = "institutional" | "response" | "forecast" | "radio" | "voice" | "editor" | "copilot" | "atlas" | "radar" | "aiCore" | "nexus" | "dashboard" | "monitoring" | "sources" | "terms" | "knowledge" | "reports" | "settings" | "cases" | "operations" | "incidents";
export interface Incident {
  id: string; version: number; title: string; incident_type: string; municipality: string; municipality_code: string;
  affected_areas_json: string; public_message: string; status: string; started_at: string;
  estimated_normalization_at: string | null; normalized_at: string | null; confirmation_source: string | null;
  confirmed_at: string | null; valid_until: string | null;
}
export interface IncidentDetail {
  item: Incident; events: Array<{ id: string; note: string; actor_name: string; created_at: string; before_json: string; after_json: string }>;
}
export interface MentionIncident {
  version: number; incident: Incident | null; usable: boolean;
  events: Array<{ note: string; actor_name: string; created_at: string }>;
}
export interface OperationalCase {
  category_code?: string; municipality_code?: string; grouping_mode?: string; merged_into?: string | null;
  id: string; title: string; summary?: string; category: string; severity: Severity;
  municipality?: string; territory?: string; status: string; assigned_to: string | null; assigned_name?: string;
  version: number; sla_due_at?: string; first_response_at?: string; resolved_at?: string;
  created_at?: string; updated_at?: string; mention_count: number;
}
export interface CaseDetail {
  item: OperationalCase;
  events: Array<{ id: string; event_type: string; note: string; actor_name: string; created_at: string; before_json: string; after_json: string }>;
  mentions: Array<{ id: string; title: string; content: string; channel: string; canonical_url?: string; published_at?: string }>;
}
export interface WorkJob {
  id: string; kind: string; metered?: number;
  state: string; attempts: number; total_attempts: number;
  last_error?: string; found: number; created: number; run_id?: string;
  created_at: string; updated_at: string; source_name?: string; mention_title?: string;
}
export interface JobHistory { attempt: number; outcome: string; error?: string; created_at: string }
export interface AISettings {
  model: string;
  enabled: boolean;
  configured: boolean;
  credentialSource: string;
  vaultReady: boolean;
  updatedAt: string | null;
}
export type Severity = "P1" | "P2" | "P3" | "P4";

export interface User {
  nexusAvailable?: boolean;
  aiCoreAvailable?: boolean;
  radarAvailable?: boolean;
  atlasAvailable?: boolean;
  memoryAvailable?: boolean;
  semanticAvailable?: boolean;
  copilotAvailable?: boolean;
  editorAvailable?: boolean;
  voiceAvailable?: boolean;
  radioAvailable?: boolean;
  forecastAvailable?: boolean;
  responseAvailable?: boolean;
  institutionalAvailable?: boolean;
  executiveDemo?: boolean;
  pilotAvailable?: boolean;
  finopsAvailable?: boolean;
  customerSuccessAvailable?: boolean;
  id: string;
  tenantId: string;
  tenantName: string;
  name: string;
  email: string;
  role: "platform_admin" | "tenant_admin" | "technician" | "director" | "operator";
  canApprove: boolean;
}

export interface DashboardFilters { channel?: string; territory?: string; category?: string }
export interface DashboardData {
  since?: string;
  filters?: DashboardFilters;
  filterOptions?: { channels: string[]; territories: string[]; categories: string[] };
  quality?: { pendingClassifications: number; lastCapturedAt: string | null };
  coverage?: { total: number; active: number; errors: number; lastCollection: string | null };
  periodDays: number;
  generatedAt: string;
  kpis: {
    mentions: number;
    relevantMentions: number;
    highRiskMentions: number;
    criticalOpen: number;
    averageResponseMinutes: number | null;
    slaPercentage: number | null;
    activeClusters: number;
    pressureAlerts: number;
  };
  channels: Array<{ label: string; value: number }>;
  categories: Array<{ label: string; value: number }>;
  severities: Array<{ label: string; value: number }>;
  territories: Array<{ label: string; value: number }>;
  timeline: Array<{ date: string; mentions: number; critical: number }>;
  pressureClusters: PressureCluster[];
  municipalities: MunicipalityPressure[];
}

export type PressureLevel = "normal" | "watch" | "alert" | "crisis";

export interface PressureCluster {
  id: string;
  title: string;
  category: string;
  severity: Severity;
  municipality?: string;
  territory?: string;
  pressure_level: PressureLevel;
  pressure_observed?: boolean;
  pressure_score: number;
  mention_count: number;
  unique_author_count: number;
  source_count: number;
  velocity_6h: number;
  baseline_ratio: number;
  last_mention_at?: string;
  status: string;
}

export interface MunicipalityPressure {
  label: string;
  ibgeCode?: string;
  mentions: number;
  complaints: number;
  highRisk: number;
  activeConnections: number | null;
  complaintsPer10kConnections: number | null;
  pressureScore: number;
  pressureLevel: PressureLevel;
  hasPressureSignal?: boolean;
  geographicScope?: "municipal" | "statewide" | "unresolved";
  pendingClassifications?: number;
}

export type MonitoringView = "intelligence" | "triage";

export interface Mention {
  id: string;
  title: string;
  content: string | null;
  channel: string;
  source_name: string;
  author_name?: string;
  author_handle?: string;
  published_at: string;
  municipality?: string;
  territory?: string;
  development_territory?: string | null;
  category?: string;
  sentiment?: string;
  severity?: Severity;
  confidence?: number;
  status: string;
  canonical_url?: string;
  category_code?: string;
  municipality_code?: string;
  classification_kind?: string;
  classification_status?: "pending" | "processing" | "completed" | "failed";
  classification_policy_version?: string;
  classification_evidence_json?: string;
  risk_flags_json?: string;
  classification_error?: string;
  processing_stage?: "completed"|"dismissed"|"ineligible"|"evidence"|"failed"|"pending";
  classification_review_reason?: string | null;
  classification_suggested_category?: string | null;
  classification_analysis?: { summary: string; evidence: string[]; state?: string | null } | null;
  case_id?: string;
  pressure_level?: PressureLevel;
  pressure_score?: number;
  case_mention_count?: number;
  unique_author_count?: number;
  source_count?: number;
  velocity_6h?: number;
  baseline_ratio?: number;
}

export interface ClassificationPolicy {
  version: string;
  name: string;
  severities: Array<{ code: Severity; label: string; description: string; slaMinutes: number }>;
  pressureThresholds: Record<"watch" | "alert" | "crisis", string>;
  categories: Array<{ code: string; label: string }>;
}

export interface MunicipalityReference {
  ibgeCode: string;
  name: string;
  territory: string | null;
  activeConnections: number | null;
}

export interface Source {
  ig_links?:number|null; ig_reads7?:number; ig_mentions7?:number; ig_classified7?:number;
  pending_posts?: number;
  failed_posts?: number;
  collector_mode?: string;
  catalog_evidence?: string | null;
  id: string;
  type: string;
  provider: "meta" | "scrapfly" | "rss" | "google" | "native" | "openai" | "direct";
  name: string;
  base_url?: string;
  municipality?: string;
  territory?: string;
  scope: string;
  priority: string;
  schedule: string;
  status: string;
  last_collected_at?: string;
  last_error?: string;
}

export interface MonitoringTerm {
  id: string;
  term: string;
  action: "include" | "exclude";
  match_type: "contains" | "phrase";
  channels_json: string;
  municipality?: string;
  territory?: string;
  priority: "critical" | "high" | "normal" | "low";
  status: "active" | "paused";
}

export interface CollectionUsageSummary {
  openai?: { requests: number; inputTokens: number; outputTokens: number; toolCalls: number; unknownUsage: number };
  days: number;
  totals: { requestCount: number; providerCredits: number; itemsFound: number; itemsCreated: number };
  providers: Array<{ provider: string; request_count: number; provider_credits: number; items_found: number; items_created: number }>;
}
