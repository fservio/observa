CREATE TABLE managed_web_program (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1))
);
CREATE TABLE managed_capture_evidence (
  mention_id TEXT PRIMARY KEY REFERENCES mentions(id),
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  source_id TEXT NOT NULL REFERENCES sources(id),
  job_id TEXT NOT NULL REFERENCES work_jobs(id)
);
