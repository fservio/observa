-- This policy is installed empty. Activating a metered service requires a
-- reconciled budget, a dated conservative FX quote and authorization by tenant.
CREATE TABLE finops_meter_policy (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  service TEXT NOT NULL CHECK(service IN ('openai','embedding','transcription','external_api')),
  cents_per_usd INTEGER NOT NULL CHECK(cents_per_usd BETWEEN 100 AND 100000),
  rate_reference TEXT NOT NULL CHECK(length(trim(rate_reference)) BETWEEN 1 AND 150),
  expires_ms INTEGER NOT NULL,
  PRIMARY KEY(tenant_id,service)
);
CREATE TABLE finops_meter_entries (
  id INTEGER PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  service TEXT NOT NULL,
  request_id TEXT NOT NULL,
  reserved_micro_usd INTEGER NOT NULL CHECK(reserved_micro_usd BETWEEN 1 AND 1000000000),
  cents_per_usd INTEGER NOT NULL,
  rate_reference TEXT NOT NULL,
  price_version TEXT NOT NULL,
  UNIQUE(tenant_id,service,request_id)
);
CREATE TRIGGER finops_meter_book AFTER INSERT ON finops_meter_entries
BEGIN
  INSERT INTO finops_obligations(id,tenant_id,service,cents,state,evidence,recorded_ms)
  VALUES('meter:'||NEW.id,NEW.tenant_id,NEW.service,
    (NEW.reserved_micro_usd*NEW.cents_per_usd+999999)/1000000,'reserved',
    substr(NEW.price_version||'/'||NEW.rate_reference,1,200),CAST(unixepoch('subsec')*1000 AS INTEGER));
END;
CREATE TRIGGER finops_meter_no_update BEFORE UPDATE ON finops_meter_entries
BEGIN SELECT RAISE(ABORT,'finops_meter_immutable'); END;
CREATE TRIGGER finops_meter_no_delete BEFORE DELETE ON finops_meter_entries
BEGIN SELECT RAISE(ABORT,'finops_meter_immutable'); END;

CREATE TRIGGER finops_reserve_openai AFTER INSERT ON ai_core_runs
WHEN NEW.state='reserved' AND EXISTS(SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='openai')
BEGIN
  SELECT RAISE(ABORT,'finops_rate_expired') WHERE NOT EXISTS(
    SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='openai'
      AND p.expires_ms>unixepoch('subsec')*1000);
  INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
  SELECT NEW.tenant_id,'openai',NEW.request_id,NEW.reserved_micro_usd,p.cents_per_usd,p.rate_reference,NEW.price_version
  FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='openai';
END;
CREATE TRIGGER finops_record_openai AFTER UPDATE OF state ON ai_core_runs
WHEN NEW.state IN ('unknown','settled','reconciled') AND NEW.state<>OLD.state
BEGIN
  UPDATE finops_obligations
  SET state=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL THEN 'realized' ELSE 'uncertain' END,
    cents=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL
      THEN (NEW.charged_micro_usd*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='openai' AND m.request_id=NEW.request_id)+999999)/1000000
      ELSE MAX(cents,(NEW.charged_micro_usd*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='openai' AND m.request_id=NEW.request_id)+999999)/1000000) END,
    evidence=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL
      THEN NEW.provider_reference ELSE NEW.state||':provider_record_pending_reconciliation' END,
    recorded_ms=CAST(unixepoch('subsec')*1000 AS INTEGER)
  WHERE id=(SELECT 'meter:'||m.id FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='openai' AND m.request_id=NEW.request_id)
    AND state IN ('reserved','uncertain');
END;

CREATE TRIGGER finops_reserve_embedding AFTER INSERT ON semantic_runs
WHEN NEW.state='reserved' AND EXISTS(SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='embedding')
BEGIN
  SELECT RAISE(ABORT,'finops_rate_expired') WHERE NOT EXISTS(
    SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='embedding'
      AND p.expires_ms>unixepoch('subsec')*1000);
  INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
  SELECT NEW.tenant_id,'embedding',NEW.request_id,NEW.reserved_micro_usd,p.cents_per_usd,p.rate_reference,NEW.price_version
  FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='embedding';
END;
CREATE TRIGGER finops_record_embedding AFTER UPDATE OF state ON semantic_runs
WHEN NEW.state IN ('unknown','settled','reconciled') AND NEW.state<>OLD.state
BEGIN
  UPDATE finops_obligations
  SET state=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL THEN 'realized' ELSE 'uncertain' END,
    cents=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL
      THEN (NEW.charged_micro_usd*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='embedding' AND m.request_id=NEW.request_id)+999999)/1000000
      ELSE MAX(cents,(NEW.charged_micro_usd*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='embedding' AND m.request_id=NEW.request_id)+999999)/1000000) END,
    evidence=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL
      THEN NEW.provider_reference ELSE NEW.state||':provider_record_pending_reconciliation' END,
    recorded_ms=CAST(unixepoch('subsec')*1000 AS INTEGER)
  WHERE id=(SELECT 'meter:'||m.id FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='embedding' AND m.request_id=NEW.request_id)
    AND state IN ('reserved','uncertain');
END;

CREATE TRIGGER finops_reserve_transcription AFTER INSERT ON ai_audio_runs
WHEN NEW.state='reserved' AND EXISTS(SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='transcription')
BEGIN
  SELECT RAISE(ABORT,'finops_rate_expired') WHERE NOT EXISTS(
    SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='transcription'
      AND p.expires_ms>unixepoch('subsec')*1000);
  INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
  SELECT NEW.tenant_id,'transcription',NEW.request_id,NEW.reserved_micro_usd,p.cents_per_usd,p.rate_reference,NEW.price_version
  FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='transcription';
END;
CREATE TRIGGER finops_record_transcription AFTER UPDATE OF state ON ai_audio_runs
WHEN NEW.state IN ('unknown','estimated','void','reconciled') AND NEW.state<>OLD.state
BEGIN
  UPDATE finops_obligations
  SET state=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL THEN 'realized' ELSE 'uncertain' END,
    cents=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL
      THEN (NEW.charged_micro_usd*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='transcription' AND m.request_id=NEW.request_id)+999999)/1000000
      ELSE MAX(cents,(NEW.charged_micro_usd*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='transcription' AND m.request_id=NEW.request_id)+999999)/1000000) END,
    evidence=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL
      THEN NEW.provider_reference ELSE NEW.state||':provider_record_pending_reconciliation' END,
    recorded_ms=CAST(unixepoch('subsec')*1000 AS INTEGER)
  WHERE id=(SELECT 'meter:'||m.id FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='transcription' AND m.request_id=NEW.request_id)
    AND state IN ('reserved','uncertain');
END;

CREATE TRIGGER finops_reserve_external_api AFTER INSERT ON radar_reservations
WHEN NEW.state='reserved' AND EXISTS(SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='external_api')
BEGIN
  SELECT RAISE(ABORT,'finops_rate_expired') WHERE NOT EXISTS(
    SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='external_api'
      AND p.expires_ms>unixepoch('subsec')*1000);
  INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
  SELECT NEW.tenant_id,'external_api',NEW.job_id,NEW.estimated_micros,p.cents_per_usd,p.rate_reference,'radar-provider-v1'
  FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='external_api';
END;
CREATE TRIGGER finops_record_external_api AFTER UPDATE OF state ON radar_reservations
WHEN NEW.state IN ('unknown','settled','reconciled') AND NEW.state<>OLD.state
BEGIN
  UPDATE finops_obligations
  SET state=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL THEN 'realized' ELSE 'uncertain' END,
    cents=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL
      THEN (NEW.charged_micros*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='external_api' AND m.request_id=NEW.job_id)+999999)/1000000
      ELSE MAX(cents,(NEW.charged_micros*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='external_api' AND m.request_id=NEW.job_id)+999999)/1000000) END,
    evidence=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL
      THEN NEW.provider_reference ELSE NEW.state||':provider_record_pending_reconciliation' END,
    recorded_ms=CAST(unixepoch('subsec')*1000 AS INTEGER)
  WHERE id=(SELECT 'meter:'||m.id FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='external_api' AND m.request_id=NEW.job_id)
    AND state IN ('reserved','uncertain');
END;
