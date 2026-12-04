CREATE TABLE finops_program (
  id TEXT PRIMARY KEY CHECK(id='observa'),
  valid_from_ms INTEGER NOT NULL,
  expires_ms INTEGER NOT NULL CHECK(expires_ms>valid_from_ms),
  prior_infrastructure_cents INTEGER NOT NULL CHECK(prior_infrastructure_cents BETWEEN 0 AND 250000),
  prior_global_cents INTEGER NOT NULL CHECK(prior_global_cents BETWEEN prior_infrastructure_cents AND 5000000),
  reconciliation_ref TEXT NOT NULL CHECK(length(trim(reconciliation_ref)) BETWEEN 1 AND 200),
  approval_ref TEXT NOT NULL CHECK(length(trim(approval_ref)) BETWEEN 1 AND 200)
);
CREATE TABLE finops_allocations (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
  cap_cents INTEGER NOT NULL CHECK(cap_cents BETWEEN 0 AND 5000000),
  expires_ms INTEGER NOT NULL,
  approval_ref TEXT NOT NULL CHECK(length(trim(approval_ref)) BETWEEN 1 AND 200)
);
CREATE TABLE finops_obligations (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 150),
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  service TEXT NOT NULL CHECK(service IN ('openai','embedding','transcription','storage','workers','queues','vps','external_api','other')),
  cents INTEGER NOT NULL CHECK(cents BETWEEN 0 AND 5000000),
  state TEXT NOT NULL CHECK(state IN ('reserved','uncertain','realized','released')),
  evidence TEXT NOT NULL CHECK(length(trim(evidence)) BETWEEN 1 AND 200),
  recorded_ms INTEGER NOT NULL
);
CREATE INDEX finops_obligations_scope ON finops_obligations(tenant_id,state,service);
CREATE TABLE finops_events (
  seq INTEGER PRIMARY KEY,
  obligation_id TEXT NOT NULL REFERENCES finops_obligations(id),
  state TEXT NOT NULL,
  cents INTEGER NOT NULL,
  evidence TEXT NOT NULL,
  at_ms INTEGER NOT NULL
);
CREATE VIEW finops_exposure AS
  SELECT COALESCE(SUM(CASE WHEN state<>'released' THEN cents END),0) AS total_cents,
    COALESCE(SUM(CASE WHEN state<>'released' AND service<>'other' THEN cents END),0) AS infrastructure_cents
  FROM finops_obligations;
CREATE TRIGGER finops_reserve_guard BEFORE INSERT ON finops_obligations
BEGIN
  SELECT RAISE(ABORT,'finops_duplicate') WHERE EXISTS(SELECT 1 FROM finops_obligations WHERE id=NEW.id);
  SELECT RAISE(ABORT,'finops_budget_unavailable') WHERE NEW.state='reserved' AND NOT EXISTS(
    SELECT 1 FROM finops_program p CROSS JOIN finops_exposure x
    JOIN finops_allocations a ON a.tenant_id=NEW.tenant_id
    JOIN tenants t ON t.id=a.tenant_id AND t.status='active'
    WHERE p.valid_from_ms<=NEW.recorded_ms AND p.expires_ms>NEW.recorded_ms AND a.expires_ms>NEW.recorded_ms
      AND abs(NEW.recorded_ms-unixepoch('subsec')*1000)<30000
      AND NEW.cents>0 AND x.total_cents+p.prior_global_cents+NEW.cents<=5000000
      AND (NEW.service='other' OR x.infrastructure_cents+p.prior_infrastructure_cents+NEW.cents<=250000)
      AND COALESCE((SELECT SUM(o.cents) FROM finops_obligations o
        WHERE o.tenant_id=NEW.tenant_id AND o.state<>'released'),0)+NEW.cents<=a.cap_cents);
  SELECT RAISE(ABORT,'finops_invalid_initial_state') WHERE NEW.state NOT IN ('reserved','realized');
END;
CREATE TRIGGER finops_transition_guard BEFORE UPDATE ON finops_obligations
WHEN NEW.id<>OLD.id OR NEW.tenant_id<>OLD.tenant_id OR NEW.service<>OLD.service OR NEW.recorded_ms<OLD.recorded_ms
  OR OLD.state IN ('released','realized') OR NEW.state='reserved'
  OR (NEW.state='uncertain' AND NEW.cents<OLD.cents) OR (NEW.state='released' AND NEW.cents<>0)
BEGIN SELECT RAISE(ABORT,'finops_invalid_transition'); END;
CREATE TRIGGER finops_insert_history AFTER INSERT ON finops_obligations
BEGIN INSERT INTO finops_events(obligation_id,state,cents,evidence,at_ms)
 VALUES(NEW.id,NEW.state,NEW.cents,NEW.evidence,NEW.recorded_ms); END;
CREATE TRIGGER finops_update_history AFTER UPDATE ON finops_obligations
BEGIN INSERT INTO finops_events(obligation_id,state,cents,evidence,at_ms)
 VALUES(NEW.id,NEW.state,NEW.cents,NEW.evidence,NEW.recorded_ms); END;
CREATE TRIGGER finops_no_delete BEFORE DELETE ON finops_obligations
BEGIN SELECT RAISE(ABORT,'finops_immutable'); END;
CREATE TRIGGER finops_event_no_update BEFORE UPDATE ON finops_events
BEGIN SELECT RAISE(ABORT,'finops_immutable'); END;
CREATE TRIGGER finops_event_no_delete BEFORE DELETE ON finops_events
BEGIN SELECT RAISE(ABORT,'finops_immutable'); END;
