CREATE TABLE managed_instagram_program (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
  mode TEXT NOT NULL CHECK(mode IN ('pilot','running','paused')),
  pilot_source_id TEXT REFERENCES sources(id)
);
