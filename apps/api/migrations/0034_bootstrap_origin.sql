CREATE TABLE bootstrap_origin (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  origin_system TEXT NOT NULL,
  origin_tenant TEXT NOT NULL,
  entity TEXT NOT NULL CHECK(entity IN ('sources','monitoring_terms','mentions','cases','case_mentions')),
  origin_id TEXT NOT NULL,
  destination_id TEXT NOT NULL,
  batch_hash TEXT NOT NULL CHECK(length(batch_hash)=64),
  authorization_ref TEXT NOT NULL,
  imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(tenant_id,origin_system,origin_tenant,entity,origin_id),
  UNIQUE(tenant_id,entity,destination_id)
);
