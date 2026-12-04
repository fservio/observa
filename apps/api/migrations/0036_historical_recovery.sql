CREATE TABLE historical_recovery_program (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
  phase TEXT NOT NULL CHECK(phase IN ('pilot','running','paused')),
  authorization TEXT NOT NULL,
  activated_ms INTEGER NOT NULL
);
CREATE TABLE historical_recovery_items (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  mention_id TEXT NOT NULL REFERENCES mentions(id),
  position INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending'
    CHECK(state IN ('pending','dispatched','processing','completed','review','ineligible','failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
  retry_ms INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_ms INTEGER,
  outcome TEXT,
  PRIMARY KEY(tenant_id,mention_id),
  UNIQUE(tenant_id,position)
);
CREATE INDEX historical_recovery_dispatch ON historical_recovery_items(tenant_id,state,position);
CREATE TABLE historical_recovery_attempts (
  tenant_id TEXT NOT NULL,
  mention_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  request_id TEXT NOT NULL,
  model TEXT NOT NULL,
  outcome TEXT NOT NULL,
  provider_status INTEGER,
  latency_ms INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  estimated_micro_usd INTEGER,
  finished_ms INTEGER,
  PRIMARY KEY(tenant_id,mention_id,attempt),
  UNIQUE(tenant_id,request_id),
  FOREIGN KEY(tenant_id,mention_id) REFERENCES historical_recovery_items(tenant_id,mention_id)
);
CREATE VIEW historical_recovery_exposure AS
  SELECT COALESCE(SUM(i.cents),0) AS cents FROM finops_monthly_items i
  JOIN finops_meter_entries m ON i.id='meter:'||m.id AND i.tenant_id=m.tenant_id
  WHERE m.price_version='obs027b-gpt54mini-standard';
