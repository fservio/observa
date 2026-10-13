ALTER TABLE operational_incidents ADD COLUMN municipality_code TEXT REFERENCES municipalities(ibge_code);
ALTER TABLE operational_incidents ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE operational_incidents ADD COLUMN confirmation_source TEXT;
ALTER TABLE operational_incidents ADD COLUMN confirmed_by TEXT REFERENCES users(id);
ALTER TABLE operational_incidents ADD COLUMN confirmed_at TEXT;
ALTER TABLE operational_incidents ADD COLUMN valid_until TEXT;
CREATE TABLE incident_events (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
  incident_id TEXT NOT NULL REFERENCES operational_incidents(id), actor_id TEXT NOT NULL REFERENCES users(id),
  note TEXT NOT NULL, before_json TEXT NOT NULL, after_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_incident_events_history ON incident_events(tenant_id, incident_id, created_at);
CREATE TABLE mention_incident_links (
  mention_id TEXT PRIMARY KEY REFERENCES mentions(id), tenant_id TEXT NOT NULL REFERENCES tenants(id),
  incident_id TEXT REFERENCES operational_incidents(id), version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL REFERENCES users(id), updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE incident_link_events (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), mention_id TEXT NOT NULL REFERENCES mentions(id),
  actor_id TEXT NOT NULL REFERENCES users(id), note TEXT NOT NULL,
  before_json TEXT NOT NULL, after_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_incident_link_events_history ON incident_link_events(tenant_id, mention_id, created_at);
ALTER TABLE mention_response_drafts ADD COLUMN operational_context_json TEXT NOT NULL DEFAULT '[]';
