CREATE TABLE mention_response_drafts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  mention_id TEXT NOT NULL REFERENCES mentions(id),
  ai_run_id TEXT NOT NULL REFERENCES ai_runs(id),
  format TEXT NOT NULL CHECK (format IN ('instagram_comment', 'press_note', 'release')),
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  created_by TEXT NOT NULL REFERENCES users(id),
  approved_by TEXT REFERENCES users(id),
  approved_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_mention_drafts_tenant_mention ON mention_response_drafts(tenant_id, mention_id, created_at);
