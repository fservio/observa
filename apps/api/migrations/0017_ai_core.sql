CREATE TABLE ai_core_tenant_settings (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
  enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
  daily_micro_usd INTEGER NOT NULL CHECK(daily_micro_usd BETWEEN 1 AND 1000000000),
  routine_model TEXT NOT NULL,
  strategic_model TEXT NOT NULL,
  updated_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE ai_core_runs (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  request_id TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  day TEXT NOT NULL,
  reserved_micro_usd INTEGER NOT NULL CHECK(reserved_micro_usd >= 0),
  charged_micro_usd INTEGER NOT NULL CHECK(charged_micro_usd >= 0),
  model TEXT NOT NULL,
  task TEXT NOT NULL CHECK(task IN ('briefing', 'editorial')),
  price_version TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('reserved', 'unknown', 'settled', 'reconciled')),
  input_tokens INTEGER CHECK(input_tokens >= 0),
  output_tokens INTEGER CHECK(output_tokens >= 0),
  latency_ms INTEGER CHECK(latency_ms >= 0),
  provider_id TEXT,
  reason TEXT,
  reconciled_by TEXT REFERENCES users(id),
  provider_reference TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finalized_at TEXT,
  PRIMARY KEY (tenant_id, request_id)
);
CREATE INDEX ai_core_runs_budget ON ai_core_runs(tenant_id, day, charged_micro_usd);
CREATE UNIQUE INDEX ai_core_unique_provider_reference
  ON ai_core_runs(tenant_id, provider_reference) WHERE provider_reference IS NOT NULL;
