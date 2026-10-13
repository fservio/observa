CREATE TABLE instagram_backlog (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  source_id TEXT NOT NULL REFERENCES sources(id),
  external_id TEXT NOT NULL,
  canonical_url TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','ready','processed','filtered','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  term_fingerprint TEXT,
  item_json TEXT,
  last_error TEXT,
  discovered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, source_id, external_id)
);
CREATE INDEX idx_instagram_backlog_pending ON instagram_backlog(tenant_id, source_id, state, id);
CREATE TABLE instagram_collection_locks (
  source_id TEXT PRIMARY KEY REFERENCES sources(id),
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  token TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
