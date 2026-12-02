CREATE TABLE radar_expected_sources (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  municipality_code TEXT NOT NULL REFERENCES municipalities(ibge_code),
  added_by TEXT NOT NULL REFERENCES users(id),
  added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, source_id, municipality_code)
);
CREATE INDEX radar_expected_city ON radar_expected_sources(tenant_id, municipality_code);

CREATE TABLE radar_candidates (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  domain TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  provider TEXT NOT NULL,
  topic TEXT NOT NULL,
  discovery_query TEXT NOT NULL,
  municipality_code TEXT NOT NULL REFERENCES municipalities(ibge_code),
  status TEXT NOT NULL DEFAULT 'pending_review' CHECK(status IN ('pending_review','approved','rejected')),
  review_note TEXT,
  reviewed_by TEXT REFERENCES users(id),
  reviewed_at TEXT,
  discovered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id, domain, municipality_code)
);

CREATE TABLE radar_budget (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
  daily_micros INTEGER NOT NULL CHECK(daily_micros BETWEEN 0 AND 1000000000)
);
-- Provisioning is separate from coverage/candidate review, with evidence of egress and access approval.
CREATE TABLE radar_source_policy (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  municipality_code TEXT NOT NULL REFERENCES municipalities(ibge_code),
  approved_host TEXT NOT NULL,
  approval_reference TEXT NOT NULL,
  base_minutes INTEGER NOT NULL CHECK(base_minutes BETWEEN 15 AND 1440),
  estimated_micros INTEGER NOT NULL CHECK(estimated_micros BETWEEN 0 AND 1000000000),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  failures INTEGER NOT NULL DEFAULT 0 CHECK(failures >= 0),
  last_attempt_ms INTEGER,
  last_success_ms INTEGER,
  blocked_until_ms INTEGER,
  PRIMARY KEY(tenant_id, source_id)
);
CREATE TABLE radar_reservations (
  run_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  source_id TEXT REFERENCES sources(id),
  domain TEXT NOT NULL,
  day TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('verified_rss','verified_search')),
  estimated_micros INTEGER NOT NULL CHECK(estimated_micros >= 0),
  charged_micros INTEGER NOT NULL CHECK(charged_micros >= 0),
  state TEXT NOT NULL CHECK(state IN ('reserved','running','settled','unknown','reconciled')),
  provider_reference TEXT,
  reconciled_by TEXT REFERENCES users(id),
  request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finalized_at TEXT,
  UNIQUE(tenant_id, idempotency_key)
);
CREATE INDEX radar_reservation_budget ON radar_reservations(tenant_id, day, charged_micros);
CREATE INDEX radar_reservation_host_limit ON radar_reservations(domain, bucket);
CREATE INDEX radar_reservation_provider_limit ON radar_reservations(provider, bucket);
CREATE TABLE radar_backoff (
  scope TEXT NOT NULL CHECK(scope IN ('domain','provider')),
  target TEXT NOT NULL,
  blocked_until_ms INTEGER NOT NULL,
  PRIMARY KEY(scope, target)
);
CREATE UNIQUE INDEX radar_reconciled_reference ON radar_reservations(tenant_id, provider_reference)
 WHERE state = 'reconciled' AND provider_reference IS NOT NULL;
