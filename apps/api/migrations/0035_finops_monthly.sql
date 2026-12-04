-- OBS-026D. This row is installed separately after release checks.
CREATE TABLE finops_monthly_policy (
  id TEXT PRIMARY KEY CHECK(id='observa'),
  cap_cents INTEGER NOT NULL CHECK(cap_cents BETWEEN 1 AND 5000000),
  activated_ms INTEGER NOT NULL,
  reference TEXT NOT NULL CHECK(length(trim(reference)) BETWEEN 1 AND 200)
);
CREATE TABLE finops_ptax (
  quote_day TEXT PRIMARY KEY,
  quoted_at_ms INTEGER NOT NULL,
  valid_until_ms INTEGER NOT NULL CHECK(valid_until_ms>quoted_at_ms),
  sale_brl_micros INTEGER NOT NULL CHECK(sale_brl_micros BETWEEN 1000000 AND 50000000),
  cents_per_usd INTEGER NOT NULL CHECK(cents_per_usd=(sale_brl_micros*115+999999)/1000000),
  source TEXT NOT NULL CHECK(source='BCB/PTAX/USD/venda'),
  fetched_ms INTEGER NOT NULL
);
CREATE TABLE finops_recurring (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  service TEXT NOT NULL CHECK(service IN ('storage','workers','queues','vps','external_api','other')),
  cents INTEGER NOT NULL CHECK(cents>0),
  starts_month TEXT NOT NULL,
  ends_before_month TEXT CHECK(ends_before_month>starts_month),
  evidence TEXT NOT NULL CHECK(length(trim(evidence)) BETWEEN 1 AND 200)
);
CREATE INDEX finops_events_obligation ON finops_events(obligation_id,seq);
CREATE VIEW finops_monthly_items AS
  SELECT o.id,o.tenant_id,o.service,o.cents,o.state,o.recorded_ms
  FROM finops_obligations o
  WHERE o.state IN ('reserved','uncertain')
    OR (o.state='realized' AND o.recorded_ms>=unixepoch('now','-3 hours','start of month','+3 hours')*1000)
  UNION ALL
  SELECT 'recurring:'||r.id,r.tenant_id,r.service,r.cents,'committed',0
  FROM finops_recurring r
  WHERE r.starts_month<=strftime('%Y-%m','now','-3 hours')
    AND (r.ends_before_month IS NULL OR r.ends_before_month>strftime('%Y-%m','now','-3 hours'))
    AND NOT EXISTS(SELECT 1 FROM finops_obligations o WHERE o.id='recurring:'||r.id||':'||strftime('%Y-%m','now','-3 hours')
      AND o.tenant_id=r.tenant_id AND o.service=r.service AND o.state IN ('realized','uncertain','reserved'));
CREATE VIEW finops_monthly_balance AS
  SELECT policy.cap_cents,policy.activated_ms,strftime('%Y-%m','now','-3 hours') AS month,
    COALESCE((SELECT SUM(cents) FROM finops_monthly_items),0) AS used_cents
  FROM finops_monthly_policy policy
  WHERE policy.activated_ms<=unixepoch('subsec')*1000;
CREATE VIEW finops_active_ptax AS
  SELECT * FROM finops_ptax
  WHERE quoted_at_ms<=unixepoch('subsec')*1000 AND valid_until_ms>unixepoch('subsec')*1000
  ORDER BY quote_day DESC LIMIT 1;

DROP TRIGGER finops_reserve_guard;
CREATE TRIGGER finops_reserve_guard BEFORE INSERT ON finops_obligations
BEGIN
  SELECT RAISE(ABORT,'finops_duplicate') WHERE EXISTS(SELECT 1 FROM finops_obligations WHERE id=NEW.id);
  SELECT RAISE(ABORT,'finops_invalid_initial_state') WHERE NEW.state NOT IN ('reserved','realized');
  SELECT RAISE(ABORT,'finops_budget_unavailable') WHERE NEW.state='reserved'
    AND EXISTS(SELECT 1 FROM finops_monthly_balance)
    AND NOT EXISTS(
      SELECT 1 FROM finops_monthly_balance b JOIN tenants t ON t.id=NEW.tenant_id AND t.status='active'
      WHERE abs(NEW.recorded_ms-unixepoch('subsec')*1000)<30000
        AND NEW.cents>0 AND NEW.cents+b.used_cents<=b.cap_cents
        AND ((NEW.cents+b.used_cents)*100<=b.cap_cents*90 OR NEW.service IN ('storage','workers','queues','vps')
          OR EXISTS(SELECT 1 FROM finops_meter_entries m JOIN ai_core_runs a
            ON a.tenant_id=m.tenant_id AND a.request_id=m.request_id
            WHERE NEW.id='meter:'||m.id AND m.service='openai' AND a.task='briefing')));
  SELECT RAISE(ABORT,'finops_budget_unavailable') WHERE NEW.state='reserved'
    AND NOT EXISTS(SELECT 1 FROM finops_monthly_balance)
    AND NOT EXISTS(
      SELECT 1 FROM finops_program p CROSS JOIN finops_exposure x
      JOIN finops_allocations a ON a.tenant_id=NEW.tenant_id
      JOIN tenants t ON t.id=a.tenant_id AND t.status='active'
      WHERE p.valid_from_ms<=NEW.recorded_ms AND p.expires_ms>NEW.recorded_ms AND a.expires_ms>NEW.recorded_ms
        AND abs(NEW.recorded_ms-unixepoch('subsec')*1000)<30000
        AND NEW.cents>0 AND x.total_cents+p.prior_global_cents+NEW.cents<=5000000
        AND (NEW.service='other' OR x.infrastructure_cents+p.prior_infrastructure_cents+NEW.cents<=250000)
        AND COALESCE((SELECT SUM(o.cents) FROM finops_obligations o
          WHERE o.tenant_id=NEW.tenant_id AND o.state<>'released'),0)+NEW.cents<=a.cap_cents);
END;

-- Monetary holds use the FX snapshot present when the producer reserves.
CREATE TRIGGER finops_monthly_reserve_openai AFTER INSERT ON ai_core_runs
WHEN NEW.state='reserved' AND EXISTS(SELECT 1 FROM finops_monthly_balance)
BEGIN
  SELECT RAISE(ABORT,'finops_rate_unavailable') WHERE NOT EXISTS(SELECT 1 FROM finops_active_ptax);
  INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
  SELECT NEW.tenant_id,'openai',NEW.request_id,NEW.reserved_micro_usd,cents_per_usd,'PTAX:'||quote_day,NEW.price_version FROM finops_active_ptax;
END;

CREATE TRIGGER finops_monthly_reserve_embedding AFTER INSERT ON semantic_runs
WHEN NEW.state='reserved' AND EXISTS(SELECT 1 FROM finops_monthly_balance)
BEGIN
  SELECT RAISE(ABORT,'finops_rate_unavailable') WHERE NOT EXISTS(SELECT 1 FROM finops_active_ptax);
  INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
  SELECT NEW.tenant_id,'embedding',NEW.request_id,NEW.reserved_micro_usd,cents_per_usd,'PTAX:'||quote_day,NEW.price_version FROM finops_active_ptax;
END;

CREATE TRIGGER finops_monthly_reserve_transcription AFTER INSERT ON ai_audio_runs
WHEN NEW.state='reserved' AND EXISTS(SELECT 1 FROM finops_monthly_balance)
BEGIN
  SELECT RAISE(ABORT,'finops_rate_unavailable') WHERE NOT EXISTS(SELECT 1 FROM finops_active_ptax);
  INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
  SELECT NEW.tenant_id,'transcription',NEW.request_id,NEW.reserved_micro_usd,cents_per_usd,'PTAX:'||quote_day,NEW.price_version FROM finops_active_ptax;
END;

CREATE TRIGGER finops_monthly_reserve_external_api AFTER INSERT ON radar_reservations
WHEN NEW.state='reserved' AND EXISTS(SELECT 1 FROM finops_monthly_balance)
BEGIN
  SELECT RAISE(ABORT,'finops_rate_unavailable') WHERE NOT EXISTS(SELECT 1 FROM finops_active_ptax);
  INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
  SELECT NEW.tenant_id,'external_api',NEW.job_id,NEW.estimated_micros,cents_per_usd,'PTAX:'||quote_day,'radar-provider-v1' FROM finops_active_ptax;
END;

-- Preserve the prior policy for rollback. A provider USD settlement is not verified BRL.
DROP TRIGGER finops_reserve_openai;
CREATE TRIGGER finops_reserve_openai AFTER INSERT ON ai_core_runs
WHEN NEW.state='reserved' AND NOT EXISTS(SELECT 1 FROM finops_monthly_balance) AND EXISTS(SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='openai')
BEGIN
  SELECT RAISE(ABORT,'finops_rate_expired') WHERE NOT EXISTS(
    SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='openai'
      AND p.expires_ms>unixepoch('subsec')*1000);
  INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
  SELECT NEW.tenant_id,'openai',NEW.request_id,NEW.reserved_micro_usd,p.cents_per_usd,p.rate_reference,NEW.price_version
  FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='openai';
END;

DROP TRIGGER finops_record_openai;
CREATE TRIGGER finops_record_openai AFTER UPDATE OF state ON ai_core_runs
WHEN NEW.state IN ('unknown','settled','reconciled') AND NEW.state<>OLD.state
BEGIN
  UPDATE finops_obligations
  SET state=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL AND NOT EXISTS(SELECT 1 FROM finops_meter_entries fx WHERE fx.tenant_id=NEW.tenant_id AND fx.service='openai' AND fx.request_id=NEW.request_id AND fx.rate_reference LIKE 'PTAX:%') THEN 'realized' ELSE 'uncertain' END,
    cents=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL AND NOT EXISTS(SELECT 1 FROM finops_meter_entries fx WHERE fx.tenant_id=NEW.tenant_id AND fx.service='openai' AND fx.request_id=NEW.request_id AND fx.rate_reference LIKE 'PTAX:%')
      THEN (NEW.charged_micro_usd*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='openai' AND m.request_id=NEW.request_id)+999999)/1000000
      ELSE MAX(cents,(NEW.charged_micro_usd*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='openai' AND m.request_id=NEW.request_id)+999999)/1000000) END,
    evidence=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL AND NOT EXISTS(SELECT 1 FROM finops_meter_entries fx WHERE fx.tenant_id=NEW.tenant_id AND fx.service='openai' AND fx.request_id=NEW.request_id AND fx.rate_reference LIKE 'PTAX:%')
      THEN NEW.provider_reference ELSE NEW.state||':provider_record_pending_reconciliation' END,
    recorded_ms=CAST(unixepoch('subsec')*1000 AS INTEGER)
  WHERE id=(SELECT 'meter:'||m.id FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='openai' AND m.request_id=NEW.request_id)
    AND state IN ('reserved','uncertain');
END;

DROP TRIGGER finops_reserve_embedding;
CREATE TRIGGER finops_reserve_embedding AFTER INSERT ON semantic_runs
WHEN NEW.state='reserved' AND NOT EXISTS(SELECT 1 FROM finops_monthly_balance) AND EXISTS(SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='embedding')
BEGIN
  SELECT RAISE(ABORT,'finops_rate_expired') WHERE NOT EXISTS(
    SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='embedding'
      AND p.expires_ms>unixepoch('subsec')*1000);
  INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
  SELECT NEW.tenant_id,'embedding',NEW.request_id,NEW.reserved_micro_usd,p.cents_per_usd,p.rate_reference,NEW.price_version
  FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='embedding';
END;

DROP TRIGGER finops_record_embedding;
CREATE TRIGGER finops_record_embedding AFTER UPDATE OF state ON semantic_runs
WHEN NEW.state IN ('unknown','settled','reconciled') AND NEW.state<>OLD.state
BEGIN
  UPDATE finops_obligations
  SET state=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL AND NOT EXISTS(SELECT 1 FROM finops_meter_entries fx WHERE fx.tenant_id=NEW.tenant_id AND fx.service='embedding' AND fx.request_id=NEW.request_id AND fx.rate_reference LIKE 'PTAX:%') THEN 'realized' ELSE 'uncertain' END,
    cents=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL AND NOT EXISTS(SELECT 1 FROM finops_meter_entries fx WHERE fx.tenant_id=NEW.tenant_id AND fx.service='embedding' AND fx.request_id=NEW.request_id AND fx.rate_reference LIKE 'PTAX:%')
      THEN (NEW.charged_micro_usd*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='embedding' AND m.request_id=NEW.request_id)+999999)/1000000
      ELSE MAX(cents,(NEW.charged_micro_usd*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='embedding' AND m.request_id=NEW.request_id)+999999)/1000000) END,
    evidence=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL AND NOT EXISTS(SELECT 1 FROM finops_meter_entries fx WHERE fx.tenant_id=NEW.tenant_id AND fx.service='embedding' AND fx.request_id=NEW.request_id AND fx.rate_reference LIKE 'PTAX:%')
      THEN NEW.provider_reference ELSE NEW.state||':provider_record_pending_reconciliation' END,
    recorded_ms=CAST(unixepoch('subsec')*1000 AS INTEGER)
  WHERE id=(SELECT 'meter:'||m.id FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='embedding' AND m.request_id=NEW.request_id)
    AND state IN ('reserved','uncertain');
END;

DROP TRIGGER finops_reserve_transcription;
CREATE TRIGGER finops_reserve_transcription AFTER INSERT ON ai_audio_runs
WHEN NEW.state='reserved' AND NOT EXISTS(SELECT 1 FROM finops_monthly_balance) AND EXISTS(SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='transcription')
BEGIN
  SELECT RAISE(ABORT,'finops_rate_expired') WHERE NOT EXISTS(
    SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='transcription'
      AND p.expires_ms>unixepoch('subsec')*1000);
  INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
  SELECT NEW.tenant_id,'transcription',NEW.request_id,NEW.reserved_micro_usd,p.cents_per_usd,p.rate_reference,NEW.price_version
  FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='transcription';
END;

DROP TRIGGER finops_record_transcription;
CREATE TRIGGER finops_record_transcription AFTER UPDATE OF state ON ai_audio_runs
WHEN NEW.state IN ('unknown','estimated','void','reconciled') AND NEW.state<>OLD.state
BEGIN
  UPDATE finops_obligations
  SET state=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL AND NOT EXISTS(SELECT 1 FROM finops_meter_entries fx WHERE fx.tenant_id=NEW.tenant_id AND fx.service='transcription' AND fx.request_id=NEW.request_id AND fx.rate_reference LIKE 'PTAX:%') THEN 'realized' ELSE 'uncertain' END,
    cents=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL AND NOT EXISTS(SELECT 1 FROM finops_meter_entries fx WHERE fx.tenant_id=NEW.tenant_id AND fx.service='transcription' AND fx.request_id=NEW.request_id AND fx.rate_reference LIKE 'PTAX:%')
      THEN (NEW.charged_micro_usd*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='transcription' AND m.request_id=NEW.request_id)+999999)/1000000
      ELSE MAX(cents,(NEW.charged_micro_usd*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='transcription' AND m.request_id=NEW.request_id)+999999)/1000000) END,
    evidence=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL AND NOT EXISTS(SELECT 1 FROM finops_meter_entries fx WHERE fx.tenant_id=NEW.tenant_id AND fx.service='transcription' AND fx.request_id=NEW.request_id AND fx.rate_reference LIKE 'PTAX:%')
      THEN NEW.provider_reference ELSE NEW.state||':provider_record_pending_reconciliation' END,
    recorded_ms=CAST(unixepoch('subsec')*1000 AS INTEGER)
  WHERE id=(SELECT 'meter:'||m.id FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='transcription' AND m.request_id=NEW.request_id)
    AND state IN ('reserved','uncertain');
END;

DROP TRIGGER finops_reserve_external_api;
CREATE TRIGGER finops_reserve_external_api AFTER INSERT ON radar_reservations
WHEN NEW.state='reserved' AND NOT EXISTS(SELECT 1 FROM finops_monthly_balance) AND EXISTS(SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='external_api')
BEGIN
  SELECT RAISE(ABORT,'finops_rate_expired') WHERE NOT EXISTS(
    SELECT 1 FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='external_api'
      AND p.expires_ms>unixepoch('subsec')*1000);
  INSERT INTO finops_meter_entries(tenant_id,service,request_id,reserved_micro_usd,cents_per_usd,rate_reference,price_version)
  SELECT NEW.tenant_id,'external_api',NEW.job_id,NEW.estimated_micros,p.cents_per_usd,p.rate_reference,'radar-provider-v1'
  FROM finops_meter_policy p WHERE p.tenant_id=NEW.tenant_id AND p.service='external_api';
END;

DROP TRIGGER finops_record_external_api;
CREATE TRIGGER finops_record_external_api AFTER UPDATE OF state ON radar_reservations
WHEN NEW.state IN ('unknown','settled','reconciled') AND NEW.state<>OLD.state
BEGIN
  UPDATE finops_obligations
  SET state=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL AND NOT EXISTS(SELECT 1 FROM finops_meter_entries fx WHERE fx.tenant_id=NEW.tenant_id AND fx.service='external_api' AND fx.request_id=NEW.job_id AND fx.rate_reference LIKE 'PTAX:%') THEN 'realized' ELSE 'uncertain' END,
    cents=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL AND NOT EXISTS(SELECT 1 FROM finops_meter_entries fx WHERE fx.tenant_id=NEW.tenant_id AND fx.service='external_api' AND fx.request_id=NEW.job_id AND fx.rate_reference LIKE 'PTAX:%')
      THEN (NEW.charged_micros*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='external_api' AND m.request_id=NEW.job_id)+999999)/1000000
      ELSE MAX(cents,(NEW.charged_micros*(SELECT m.cents_per_usd FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='external_api' AND m.request_id=NEW.job_id)+999999)/1000000) END,
    evidence=CASE WHEN NEW.state='reconciled' AND NEW.provider_reference IS NOT NULL AND NOT EXISTS(SELECT 1 FROM finops_meter_entries fx WHERE fx.tenant_id=NEW.tenant_id AND fx.service='external_api' AND fx.request_id=NEW.job_id AND fx.rate_reference LIKE 'PTAX:%')
      THEN NEW.provider_reference ELSE NEW.state||':provider_record_pending_reconciliation' END,
    recorded_ms=CAST(unixepoch('subsec')*1000 AS INTEGER)
  WHERE id=(SELECT 'meter:'||m.id FROM finops_meter_entries m WHERE m.tenant_id=NEW.tenant_id AND m.service='external_api' AND m.request_id=NEW.job_id)
    AND state IN ('reserved','uncertain');
END;
