ALTER TABLE historical_recovery_items ADD COLUMN source_mode TEXT NOT NULL DEFAULT 'historical'
  CHECK(source_mode IN ('historical','radar'));
CREATE INDEX historical_recovery_mode ON historical_recovery_items(tenant_id,source_mode,state,position);
