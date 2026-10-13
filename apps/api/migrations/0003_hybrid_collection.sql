ALTER TABLE sources ADD COLUMN provider TEXT NOT NULL DEFAULT 'native';
ALTER TABLE collection_runs ADD COLUMN sources_processed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mentions ADD COLUMN matched_terms_json TEXT NOT NULL DEFAULT '[]';

UPDATE sources SET provider = 'rss' WHERE type = 'rss';
UPDATE sources SET provider = 'scrapfly' WHERE type = 'instagram';

CREATE TABLE monitoring_terms (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  term TEXT NOT NULL COLLATE NOCASE,
  action TEXT NOT NULL DEFAULT 'include' CHECK (action IN ('include', 'exclude')),
  match_type TEXT NOT NULL DEFAULT 'contains' CHECK (match_type IN ('contains', 'phrase')),
  channels_json TEXT NOT NULL DEFAULT '["all"]',
  municipality TEXT,
  territory TEXT,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('critical', 'high', 'normal', 'low')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, term, action)
);

CREATE TABLE collection_usage (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES collection_runs(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  provider_credits INTEGER NOT NULL DEFAULT 0,
  items_found INTEGER NOT NULL DEFAULT 0,
  items_created INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_monitoring_terms_tenant_status
  ON monitoring_terms(tenant_id, status, action, priority);
CREATE INDEX idx_collection_usage_tenant_created
  ON collection_usage(tenant_id, created_at DESC);
CREATE INDEX idx_collection_usage_run
  ON collection_usage(run_id, source_id);
