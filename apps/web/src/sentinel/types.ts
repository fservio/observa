export type SentinelAlert = {
  id: string;
  case_id: string;
  kind: string;
  priority: number;
  opened_at: string;
  title: string;
  municipality: string | null;
  sla_due_at: string | null;
  signal_at: string | null;
  acknowledged_at: string | null;
};

export type SentinelFeed = {
  items: SentinelAlert[];
  unread: number;
  lastScanAt: string | null;
  generatedAt: string;
};
