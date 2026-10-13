CREATE TABLE work_jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  kind TEXT NOT NULL CHECK (kind IN ('collect_source', 'classify_mention')),
  run_id TEXT REFERENCES collection_runs(id),
  source_id TEXT REFERENCES sources(id),
  mention_id TEXT REFERENCES mentions(id),
  trigger_type TEXT NOT NULL DEFAULT 'manual',
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'dispatched', 'processing', 'completed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  total_attempts INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_until TEXT,
  last_error TEXT,
  found INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, run_id, source_id),
  UNIQUE (tenant_id, mention_id)
);
CREATE INDEX idx_jobs_dispatch ON work_jobs(tenant_id, state, lease_until);
CREATE TABLE work_job_attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES work_jobs(id),
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  attempt INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE mentions ADD COLUMN classification_token TEXT;
ALTER TABLE mentions ADD COLUMN classification_lease_until TEXT;
ALTER TABLE cases ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
CREATE TABLE case_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  case_id TEXT NOT NULL REFERENCES cases(id),
  actor_id TEXT NOT NULL REFERENCES users(id),
  event_type TEXT NOT NULL,
  note TEXT NOT NULL,
  before_json TEXT NOT NULL DEFAULT '{}',
  after_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_case_events_case ON case_events(tenant_id, case_id, created_at);
