CREATE TABLE copilot_mode_policy (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  mode TEXT NOT NULL CHECK(mode IN ('executive','crisis','territory','knowledge','editorial')),
  allow_egress INTEGER NOT NULL DEFAULT 0 CHECK(allow_egress IN (0,1)),
  approval_reference TEXT NOT NULL CHECK(length(trim(approval_reference)) BETWEEN 8 AND 200),
  PRIMARY KEY(tenant_id,mode)
);
ALTER TABLE ai_core_runs ADD COLUMN copilot_mode TEXT
  CHECK(copilot_mode IN ('executive','crisis','territory','knowledge','editorial'));
CREATE INDEX copilot_actor_in_flight ON ai_core_runs(tenant_id,actor_id,state,created_at)
  WHERE copilot_mode IS NOT NULL;

CREATE TABLE copilot_operations (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  request_id TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  expires_ms INTEGER NOT NULL,
  PRIMARY KEY(tenant_id,request_id)
);
CREATE INDEX copilot_operations_active ON copilot_operations(tenant_id,active,expires_ms,actor_id);
