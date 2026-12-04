export type UserRole =
  | "platform_admin"
  | "tenant_admin"
  | "technician"
  | "director"
  | "operator";

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  COLLECTION_QUEUE: Queue<CollectionMessage | HistoricalRecoveryMessage>;
  HISTORICAL_RECOVERY_ENABLED?: string;
  APP_ENV: string;
  PRODUCTION_INTERNAL_ENABLED?: string;
  FINOPS_METERED_EGRESS_ENABLED?: string;
  INSTITUTIONAL_RELEASE_APPROVED?: string;
  COLLECTION_ENABLED?: string;
  SHIELD_RATE_SECRET?: string;
  SHIELD_CLOUDFLARE_INGRESS?: string;
  SHIELD_BOOTSTRAP_ENABLED?: string;
  SENTINEL_ENABLED?: string;
  NEXUS_ENABLED?: string;
  ATLAS_ENABLED?: string;
  ATLAS_RELEASE_APPROVED?: string;
  ATLAS_PREVIEW_ENABLED?: string;
  PILOT_PREVIEW_ENABLED?: string;
  ENTERPRISE_DEMO?: string;
  INSTITUTIONAL_ENABLED?: string;
  INSTITUTIONAL_WRITE_ENABLED?: string;
  INSTITUTIONAL_COLLECTION_ENABLED?: string;
  INSTITUTIONAL_AI_EGRESS_ENABLED?: string;
  RESPONSE_ENABLED?: string;
  RESPONSE_PREVIEW_ENABLED?: string;
  RESPONSE_RELEASE_APPROVED?: string;
  RESPONSE_WRITE_ENABLED?: string;
  FORECAST_ENABLED?: string;
  FORECAST_SHADOW_ENABLED?: string;
  FORECAST_PREVIEW_ENABLED?: string;
  RADIO_CAPTURE_ENABLED?: string;
  RADIO_INGEST_ENABLED?: string;
  RADIO_PREVIEW_ENABLED?: string;
  RADIO_RELEASE_APPROVED?: string;
  VOICE_ENABLED?: string;
  VOICE_PREVIEW_ENABLED?: string;
  VOICE_RELEASE_APPROVED?: string;
  VOICE_AI_EGRESS_ENABLED?: string;
  VOICE_MODEL?: string;
  VOICE_AUDIO?: R2Bucket;
  VOICE_QUEUE?: Queue<import("./voice/worker").VoiceJob>;
  EDITOR_ENABLED?: string;
  EDITOR_PREVIEW_ENABLED?: string;
  EDITOR_RELEASE_APPROVED?: string;
  EDITOR_AI_EGRESS_ENABLED?: string;
  COPILOT_ENABLED?: string;
  COPILOT_AI_EGRESS_ENABLED?: string;
  COPILOT_RELEASE_APPROVED?: string;
  COPILOT_PREVIEW_ENABLED?: string;
  SEMANTIC_ENABLED?: string;
  SEMANTIC_AI_EGRESS_ENABLED?: string;
  SEMANTIC_RELEASE_APPROVED?: string;
  SEMANTIC_PREVIEW_ENABLED?: string;
  SEMANTIC_MODEL?: string;
  SEMANTIC_MODEL_REVISION?: string;
  SEMANTIC_DIMENSIONS?: string;
  MEMORY_ENABLED?: string;
  MEMORY_RELEASE_APPROVED?: string;
  MEMORY_AI_EGRESS_ENABLED?: string;
  MEMORY_PREVIEW_ENABLED?: string;
  RADAR_ENABLED?: string;
  RADAR_DISCOVERY_ENABLED?: string;
  RADAR_PREVIEW_ENABLED?: string;
  RADAR_RELEASE_APPROVED?: string;
  RADAR_DISCOVERY_RESERVE_MICROS?: string;
  RADAR_EGRESS?: Fetcher;
  RADAR_LIVE_RSS_ENABLED?: string;
  AI_CORE_ENABLED?: string;
  SENTINEL_RECORDED_PRESSURE_ENABLED?: string;
  WEB_ORIGIN: string;
  OPENAI_MODEL: string;
  OPENAI_API_KEY?: string;
  BOOTSTRAP_TOKEN?: string;
  CREDENTIALS_ENCRYPTION_KEY?: string;
}

export interface CollectionJobMessage {
  jobId?: string;
  kind: "collect_source";
  tenantId: string;
  runId: string;
  sourceId: string;
  triggerType: "scheduled" | "manual" | "webhook";
}

export interface ClassificationJobMessage {
  jobId?: string;
  kind: "classify_mention";
  tenantId: string;
  mentionId: string;
}

export type CollectionMessage = CollectionJobMessage | ClassificationJobMessage;

export interface HistoricalRecoveryMessage {
  kind: "historical_recovery";
  tenantId: string;
  mentionId: string;
  token: string;
}

export type CollectionProvider = "meta" | "scrapfly" | "rss" | "google" | "native" | "openai" | "direct";

export interface CollectionSource {
  id: string;
  tenant_id: string;
  type: string;
  provider: CollectionProvider;
  name: string;
  base_url: string | null;
  municipality: string | null;
  territory: string | null;
  config_json: string;
}

export interface MonitoringTerm {
  id: string;
  term: string;
  action: "include" | "exclude";
  match_type: "contains" | "phrase";
  channels_json: string;
  municipality: string | null;
  territory: string | null;
  priority: "critical" | "high" | "normal" | "low";
  status: "active" | "paused";
}

export interface CollectedItem {
  externalId: string;
  canonicalUrl: string;
  title: string;
  content: string;
  channel: string;
  authorName?: string;
  authorHandle?: string;
  publishedAt?: string;
  municipality?: string;
  territory?: string;
  matchedTerms: string[];
}

export interface CollectionResult {
  items: CollectedItem[];
  requestCount: number;
  providerCredits: number;
  metadata?: Record<string, unknown>;
}

export interface AuthUser {
  id: string;
  tenantId: string;
  tenantName: string;
  name: string;
  email: string;
  role: UserRole;
  canApprove: boolean;
}

export interface ComplaintClassification {
  relevant: boolean;
  kind: "complaint" | "question" | "praise" | "news" | "irrelevant";
  category: string;
  severity: "P1" | "P2" | "P3" | "P4";
  confidence: number;
  municipality: string | null;
  territory: string | null;
  sentiment: "positive" | "neutral" | "negative" | "mixed";
  summary: string;
  evidence: string[];
  riskFlags: string[];
  requiresHumanReview: boolean;
}

export type ClassificationCategoryCode =
  | "water_outage"
  | "leak"
  | "low_pressure"
  | "water_quality"
  | "sewage"
  | "billing"
  | "social_tariff"
  | "customer_service"
  | "works"
  | "property_damage"
  | "other";

export type PressureLevel = "normal" | "watch" | "alert" | "crisis";

export interface PressureStats {
  mentions1h: number;
  mentions2h: number;
  mentions6h: number;
  uniqueAuthors1h: number;
  uniqueAuthors2h: number;
  uniqueAuthors6h: number;
  sources6h: number;
  baselineDailyAverage: number;
}

export interface DraftedResponse {
  response: string;
  confirmedFacts: string[];
  unconfirmedPoints: string[];
  warnings: string[];
  sourcesUsed: string[];
}
