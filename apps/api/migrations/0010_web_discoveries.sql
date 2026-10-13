CREATE TABLE web_discoveries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  source_id TEXT NOT NULL REFERENCES sources(id),
  run_id TEXT NOT NULL REFERENCES collection_runs(id),
  canonical_url TEXT NOT NULL,
  title TEXT NOT NULL,
  query_terms_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'dismissed')),
  mention_id TEXT REFERENCES mentions(id),
  reviewed_by TEXT REFERENCES users(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, canonical_url)
);
CREATE INDEX idx_web_discoveries_review ON web_discoveries(tenant_id, status, created_at);
CREATE INDEX idx_usage_source_budget ON collection_usage(tenant_id, source_id, created_at);
