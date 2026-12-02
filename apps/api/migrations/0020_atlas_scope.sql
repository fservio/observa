CREATE TABLE atlas_service_grants (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  actor_id TEXT NOT NULL REFERENCES users(id),
  municipality_code TEXT NOT NULL REFERENCES municipalities(ibge_code),
  valid_from_ms INTEGER NOT NULL CHECK(valid_from_ms>=0),
  expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms>valid_from_ms),
  history_from_ms INTEGER NOT NULL CHECK(history_from_ms>=0),
  authorization_ref TEXT NOT NULL CHECK(length(trim(authorization_ref)) BETWEEN 1 AND 200),
  PRIMARY KEY(tenant_id,actor_id,municipality_code)
);

CREATE TRIGGER atlas_grant_same_tenant_insert BEFORE INSERT ON atlas_service_grants
 WHEN NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.actor_id AND u.tenant_id=NEW.tenant_id)
 BEGIN SELECT RAISE(ABORT,'atlas_grant_tenant_mismatch'); END;
CREATE TRIGGER atlas_grant_same_tenant_update BEFORE UPDATE OF actor_id,tenant_id ON atlas_service_grants
 WHEN NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.actor_id AND u.tenant_id=NEW.tenant_id)
 BEGIN SELECT RAISE(ABORT,'atlas_grant_tenant_mismatch'); END;

CREATE TABLE atlas_memory_links (
  tenant_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  municipality_code TEXT NOT NULL REFERENCES municipalities(ibge_code),
  reviewed_by TEXT NOT NULL REFERENCES users(id),
  reviewed_at_ms INTEGER NOT NULL CHECK(reviewed_at_ms>=0),
  reference TEXT NOT NULL CHECK(length(trim(reference)) BETWEEN 1 AND 200),
  PRIMARY KEY(tenant_id,municipality_code,version_id),
  FOREIGN KEY(tenant_id,document_id) REFERENCES memory_documents(tenant_id,id),
  FOREIGN KEY(tenant_id,version_id) REFERENCES memory_versions(tenant_id,id)
);

CREATE INDEX idx_atlas_mentions_window ON mentions(tenant_id,municipality_code,julianday(captured_at))
  WHERE status<>'dismissed' AND classification_status='completed';
CREATE INDEX idx_atlas_cases_window ON cases(tenant_id,municipality_code,julianday(created_at))
  WHERE merged_into IS NULL AND status<>'dismissed';
CREATE INDEX idx_atlas_incidents_window ON operational_incidents(tenant_id,municipality_code,julianday(created_at));
