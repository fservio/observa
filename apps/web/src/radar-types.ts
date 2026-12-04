export type RadarTopic = "supply" | "billing" | "sewage" | "works" | "quality";
export interface RadarOverview {
  health?: {id:string;failures:number;closed:number;succeeded:number;backlog:number;
    newMentions:number|null;duplicates:number|null;averageMs:number|null;reportedMicroUsd:number|null}[];
  sources: { id:string; name:string; type:string; provider:string; status:string; last_collected_at:string|null; warning:number }[];
  candidates: { id:string; title:string; domain:string; url:string; provider:string; topic:RadarTopic; municipality:string; discovery_query:string; status:string; review_note:string|null }[];
  cities: { code:string; name:string }[];
  plans: { id:string; interval:number; reason:string; nextAt:number|null; blockedUntil:number|null }[];
  coverage: { municipalityCode:string; status:"unknown"|"blind_spot"|"partial"|"configured_sources_current"; expected:number|null; healthy:number|null }[];
  budget: { daily_micros:number; committed:number; requests:number; pending:number } | null;
  day:string;
  truncated:boolean;
  schedulingAvailable:boolean;
  discoveryAvailable:boolean;
  canReview:boolean;
}
