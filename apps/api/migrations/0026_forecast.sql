CREATE TABLE forecast_scopes (
 tenant_id TEXT NOT NULL REFERENCES tenants(id), municipality_code TEXT NOT NULL REFERENCES municipalities(ibge_code),
 metric TEXT NOT NULL CHECK(metric IN ('signals','cases','confirmed_incidents','radio_reviews')),
 starts_ms INTEGER NOT NULL, approval_ref TEXT NOT NULL CHECK(length(approval_ref) BETWEEN 1 AND 180),
 revoked_ms INTEGER, PRIMARY KEY(tenant_id,municipality_code,metric)
);
-- Signed data-quality handoff by trusted operators outside the application. No API writes.
-- A certificate must identify the method/source basis and the civil day actually covered.
CREATE TABLE forecast_closures (
 tenant_id TEXT NOT NULL, municipality_code TEXT NOT NULL, metric TEXT NOT NULL,
 day TEXT NOT NULL, basis TEXT NOT NULL CHECK(length(basis)=64),
 proof TEXT NOT NULL CHECK(length(proof) BETWEEN 1 AND 180),
 signed_by TEXT NOT NULL, recorded_ms INTEGER NOT NULL DEFAULT (unixepoch('subsec')*1000),
 PRIMARY KEY(tenant_id,municipality_code,metric,day,basis,recorded_ms),
 FOREIGN KEY(tenant_id,municipality_code,metric) REFERENCES forecast_scopes(tenant_id,municipality_code,metric),
 FOREIGN KEY(tenant_id,signed_by) REFERENCES users(tenant_id,id)
);
CREATE TRIGGER forecast_closure_date BEFORE INSERT ON forecast_closures
 WHEN NEW.recorded_ms < unixepoch(NEW.day||'T00:00:00-03:00','+1 day')*1000
  OR abs(NEW.recorded_ms-unixepoch('subsec')*1000)>5000
  OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.signed_by AND u.tenant_id=NEW.tenant_id
    AND u.status='active' AND u.can_approve=1 AND u.role IN ('tenant_admin','platform_admin'))
 BEGIN SELECT RAISE(ABORT,'forecast_closure_not_current'); END;
CREATE TRIGGER forecast_closure_updated BEFORE UPDATE ON forecast_closures BEGIN SELECT RAISE(ABORT,'forecast_immutable'); END;
CREATE TRIGGER forecast_closure_deleted BEFORE DELETE ON forecast_closures BEGIN SELECT RAISE(ABORT,'forecast_immutable'); END;

CREATE TABLE forecast_snapshots (
 tenant_id TEXT NOT NULL, municipality_code TEXT NOT NULL, metric TEXT NOT NULL, day TEXT NOT NULL,
 published_ms INTEGER NOT NULL, revision TEXT NOT NULL UNIQUE, basis TEXT NOT NULL CHECK(length(basis)=64),
 observed_count INTEGER CHECK(observed_count BETWEEN 0 AND 1000000000),
 comparable INTEGER NOT NULL CHECK(comparable IN (0,1)),
 source_json TEXT NOT NULL CHECK(json_valid(source_json)),
 provenance TEXT NOT NULL DEFAULT 'shadow' CHECK(provenance IN ('shadow','synthetic')),
 CHECK(comparable=0 OR observed_count IS NOT NULL), CHECK(observed_count IS NULL OR observed_count<>0 OR comparable=1),
 CHECK(date(day) IS day), CHECK(published_ms>=unixepoch(day||'T00:00:00-03:00','+1 day')*1000),
 PRIMARY KEY(tenant_id,municipality_code,metric,day,published_ms),
 FOREIGN KEY(tenant_id,municipality_code,metric) REFERENCES forecast_scopes(tenant_id,municipality_code,metric)
);
CREATE INDEX forecast_snapshot_asof ON forecast_snapshots(tenant_id,municipality_code,metric,provenance,day,published_ms DESC);
CREATE TRIGGER forecast_snapshot_time BEFORE INSERT ON forecast_snapshots
 WHEN NEW.provenance='shadow' AND abs(NEW.published_ms-unixepoch('subsec')*1000)>5000
 BEGIN SELECT RAISE(ABORT,'forecast_backdating_forbidden'); END;
CREATE TRIGGER forecast_snapshot_updated BEFORE UPDATE ON forecast_snapshots BEGIN SELECT RAISE(ABORT,'forecast_immutable'); END;
CREATE TRIGGER forecast_snapshot_deleted BEFORE DELETE ON forecast_snapshots BEGIN SELECT RAISE(ABORT,'forecast_immutable'); END;
