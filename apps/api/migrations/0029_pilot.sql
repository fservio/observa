-- Planning and evidence only. No producer or activation is provisioned here.
CREATE TABLE pilot_plans (
 id TEXT PRIMARY KEY, start_ms INTEGER NOT NULL, synthetic INTEGER NOT NULL CHECK(synthetic IN(0,1)),
 digital_limit INTEGER NOT NULL CHECK(digital_limit BETWEEN 0 AND 30),
 radio_limit INTEGER NOT NULL CHECK(radio_limit BETWEEN 0 AND 3),
 monthly_cents INTEGER NOT NULL CHECK(monthly_cents BETWEEN 0 AND 40000),
 prior_cents INTEGER CHECK(prior_cents BETWEEN 0 AND 1000000000),
 reconciliation_ref TEXT, budget_ref TEXT,
 CHECK((prior_cents IS NULL)=(reconciliation_ref IS NULL)),
 CHECK(reconciliation_ref IS NULL OR length(trim(reconciliation_ref)) BETWEEN 1 AND 200),
 CHECK(budget_ref IS NULL OR length(trim(budget_ref)) BETWEEN 1 AND 200)
);
CREATE TABLE pilot_tenants (
 plan_id TEXT NOT NULL REFERENCES pilot_plans(id), tenant_id TEXT NOT NULL REFERENCES tenants(id),
 scope TEXT NOT NULL CHECK(scope IN ('ADT','ADP')), budget_cents INTEGER NOT NULL CHECK(budget_cents BETWEEN 0 AND 40000),
 PRIMARY KEY(plan_id,tenant_id), UNIQUE(plan_id,scope), UNIQUE(plan_id,tenant_id,scope)
);
CREATE TABLE pilot_areas (
 plan_id TEXT NOT NULL, tenant_id TEXT NOT NULL, scope TEXT NOT NULL,
 city TEXT NOT NULL REFERENCES municipalities(ibge_code), boundary_ref TEXT NOT NULL,
 PRIMARY KEY(plan_id,tenant_id,city),
 FOREIGN KEY(plan_id,tenant_id,scope) REFERENCES pilot_tenants(plan_id,tenant_id,scope),
 CHECK((scope='ADT' AND city='2211001') OR (scope='ADP' AND city IN ('2208007','2207702'))),
 CHECK(length(trim(boundary_ref)) BETWEEN 1 AND 200)
);
CREATE TABLE pilot_sources (
 plan_id TEXT NOT NULL, tenant_id TEXT NOT NULL, city TEXT NOT NULL, source_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('digital','radio')), authorization_ref TEXT NOT NULL CHECK(length(trim(authorization_ref)) BETWEEN 1 AND 200),
 valid_from INTEGER NOT NULL, expires_at INTEGER NOT NULL CHECK(expires_at>valid_from),
 PRIMARY KEY(plan_id,tenant_id,source_id),
 FOREIGN KEY(plan_id,tenant_id,city) REFERENCES pilot_areas(plan_id,tenant_id,city)
);
CREATE TRIGGER pilot_source_limit BEFORE INSERT ON pilot_sources
WHEN (SELECT COUNT(*) FROM pilot_sources WHERE plan_id=NEW.plan_id AND kind=NEW.kind)>=
 (SELECT CASE WHEN NEW.kind='digital' THEN digital_limit ELSE radio_limit END FROM pilot_plans WHERE id=NEW.plan_id)
 OR (NEW.kind='radio' AND
 (SELECT COUNT(*) FROM pilot_sources WHERE plan_id=NEW.plan_id AND tenant_id=NEW.tenant_id AND kind='radio')>=
 (SELECT CASE scope WHEN 'ADT' THEN 1 ELSE 2 END FROM pilot_tenants WHERE plan_id=NEW.plan_id AND tenant_id=NEW.tenant_id))
BEGIN SELECT RAISE(ABORT,'pilot_source_limit'); END;
CREATE TRIGGER pilot_source_identity BEFORE UPDATE OF plan_id,tenant_id,city,source_id,kind ON pilot_sources
BEGIN SELECT RAISE(ABORT,'pilot_source_identity'); END;
CREATE TABLE pilot_radio_windows (
 plan_id TEXT NOT NULL, tenant_id TEXT NOT NULL, source_id TEXT NOT NULL,
 day INTEGER NOT NULL CHECK(day BETWEEN 1 AND 30), minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 60),
 PRIMARY KEY(plan_id,tenant_id,source_id,day),
 FOREIGN KEY(plan_id,tenant_id,source_id) REFERENCES pilot_sources(plan_id,tenant_id,source_id)
);
CREATE TRIGGER pilot_radio_window_limit BEFORE INSERT ON pilot_radio_windows
WHEN NOT EXISTS(SELECT 1 FROM pilot_sources s JOIN pilot_plans p ON p.id=s.plan_id WHERE s.plan_id=NEW.plan_id AND s.tenant_id=NEW.tenant_id AND s.source_id=NEW.source_id
  AND s.kind='radio' AND s.valid_from<=p.start_ms+(NEW.day-1)*86400000 AND s.expires_at>=p.start_ms+NEW.day*86400000)
 OR (SELECT COUNT(*) FROM pilot_radio_windows WHERE plan_id=NEW.plan_id AND tenant_id=NEW.tenant_id AND source_id=NEW.source_id)>=22
BEGIN SELECT RAISE(ABORT,'pilot_radio_window_limit'); END;
CREATE TRIGGER pilot_radio_window_identity BEFORE UPDATE ON pilot_radio_windows
BEGIN SELECT RAISE(ABORT,'pilot_radio_window_identity'); END;

-- Aggregate inputs derived offline from authorized, independently reviewed records.
CREATE TABLE pilot_measurements (
 plan_id TEXT NOT NULL, tenant_id TEXT NOT NULL, city TEXT NOT NULL, week INTEGER NOT NULL CHECK(week BETWEEN 1 AND 5),
 metric TEXT NOT NULL CHECK(metric IN ('coverage','precision','recall','digital_detection','acknowledgement','assignment',
   'critical_traceability','editorial_review','commitments_on_time','radio_latency','radio_coverage','radio_wer')),
 station TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 1000),
 method TEXT NOT NULL CHECK(length(trim(method)) BETWEEN 1 AND 120),
 evidence TEXT NOT NULL CHECK(length(trim(evidence)) BETWEEN 1 AND 200),
 executor TEXT NOT NULL, reviewer TEXT NOT NULL CHECK(reviewer<>executor),
 recorded_ms INTEGER NOT NULL,
 payload TEXT NOT NULL CHECK(json_valid(payload) AND json_type(payload)='object' AND length(CAST(payload AS BLOB))<=200000),
 PRIMARY KEY(plan_id,tenant_id,city,week,metric,station,version),
 FOREIGN KEY(plan_id,tenant_id,city) REFERENCES pilot_areas(plan_id,tenant_id,city),
 FOREIGN KEY(tenant_id,executor) REFERENCES users(tenant_id,id), FOREIGN KEY(tenant_id,reviewer) REFERENCES users(tenant_id,id),
 CHECK((metric='radio_coverage')=(station<>''))
);
CREATE TRIGGER pilot_measurement_append BEFORE INSERT ON pilot_measurements
WHEN NEW.version<>1+COALESCE((SELECT MAX(v.version) FROM pilot_measurements v WHERE v.plan_id=NEW.plan_id AND v.tenant_id=NEW.tenant_id
  AND v.city=NEW.city AND v.week=NEW.week AND v.metric=NEW.metric AND v.station=NEW.station),0)
 OR (NEW.station<>'' AND NOT EXISTS(SELECT 1 FROM pilot_sources s WHERE s.plan_id=NEW.plan_id AND s.tenant_id=NEW.tenant_id
  AND s.city=NEW.city AND s.source_id=NEW.station AND s.kind='radio'))
BEGIN SELECT RAISE(ABORT,'pilot_measurement_revision'); END;
CREATE TRIGGER pilot_measurement_immutable BEFORE UPDATE ON pilot_measurements BEGIN SELECT RAISE(ABORT,'pilot_measurement_immutable'); END;
CREATE TRIGGER pilot_measurement_no_delete BEFORE DELETE ON pilot_measurements BEGIN SELECT RAISE(ABORT,'pilot_measurement_immutable'); END;

CREATE TABLE pilot_case_scope (
 plan_id TEXT NOT NULL, tenant_id TEXT NOT NULL, case_id TEXT NOT NULL, city TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('verified','quarantine')), verified_ref TEXT,
 CHECK((status='verified')=(verified_ref IS NOT NULL)),
 CHECK(verified_ref IS NULL OR length(trim(verified_ref)) BETWEEN 1 AND 200),
 PRIMARY KEY(plan_id,tenant_id,case_id),
 FOREIGN KEY(plan_id,tenant_id,city) REFERENCES pilot_areas(plan_id,tenant_id,city)
);
-- Each invoice, commitment or uncertain reservation occupies one ledger position.
CREATE TABLE pilot_costs (
 plan_id TEXT NOT NULL, tenant_id TEXT NOT NULL, obligation TEXT NOT NULL CHECK(length(trim(obligation)) BETWEEN 1 AND 180),
 state TEXT NOT NULL CHECK(state IN ('realized','committed','unknown','released')),
 cents INTEGER NOT NULL CHECK(cents BETWEEN 0 AND 1000000000), evidence TEXT NOT NULL CHECK(length(trim(evidence)) BETWEEN 1 AND 200),
 PRIMARY KEY(plan_id,tenant_id,obligation),
 FOREIGN KEY(plan_id,tenant_id) REFERENCES pilot_tenants(plan_id,tenant_id)
);
CREATE VIEW pilot_cost_totals AS
 SELECT p.id,p.prior_cents,p.monthly_cents,p.budget_ref,
 COALESCE((SELECT SUM(c.cents) FROM pilot_costs c WHERE c.plan_id=p.id AND c.state<>'released'),0) AS exposure
 FROM pilot_plans p;
CREATE TRIGGER pilot_commit_budget BEFORE INSERT ON pilot_costs
WHEN NEW.state IN ('committed','unknown') AND NOT EXISTS(SELECT 1 FROM pilot_cost_totals p JOIN pilot_tenants t ON t.plan_id=p.id
 WHERE p.id=NEW.plan_id AND t.tenant_id=NEW.tenant_id AND p.prior_cents IS NOT NULL AND p.budget_ref IS NOT NULL
 AND p.exposure+NEW.cents<=p.monthly_cents AND p.prior_cents+p.exposure+NEW.cents<=250000
 AND NEW.cents+COALESCE((SELECT SUM(c.cents) FROM pilot_costs c WHERE c.plan_id=NEW.plan_id AND c.tenant_id=NEW.tenant_id AND c.state<>'released'),0)<=t.budget_cents)
BEGIN SELECT RAISE(ABORT,'pilot_budget_unavailable'); END;
CREATE TRIGGER pilot_cost_guard BEFORE UPDATE ON pilot_costs
WHEN NEW.plan_id<>OLD.plan_id OR NEW.tenant_id<>OLD.tenant_id OR NEW.obligation<>OLD.obligation
 OR OLD.state IN ('realized','released') OR (NEW.state IN ('committed','unknown') AND NEW.cents>OLD.cents)
BEGIN SELECT RAISE(ABORT,'pilot_cost_transition'); END;
CREATE TRIGGER pilot_cost_no_replace BEFORE INSERT ON pilot_costs
WHEN EXISTS(SELECT 1 FROM pilot_costs c WHERE c.plan_id=NEW.plan_id AND c.tenant_id=NEW.tenant_id AND c.obligation=NEW.obligation)
BEGIN SELECT RAISE(ABORT,'pilot_cost_duplicate'); END;
CREATE TRIGGER pilot_cost_no_delete BEFORE DELETE ON pilot_costs BEGIN SELECT RAISE(ABORT,'pilot_cost_immutable'); END;

CREATE TRIGGER pilot_measurement_audit AFTER INSERT ON pilot_measurements
BEGIN
 INSERT INTO audit_logs(id,tenant_id,user_id,action,entity_type,entity_id,metadata_json)
 VALUES(lower(hex(randomblob(16))),NEW.tenant_id,NEW.reviewer,'pilot.measurement_recorded','pilot',NEW.plan_id,
   json_object('city',NEW.city,'week',NEW.week,'metric',NEW.metric,'version',NEW.version));
END;
CREATE TRIGGER pilot_cost_record_audit AFTER INSERT ON pilot_costs
BEGIN
 INSERT INTO audit_logs(id,tenant_id,action,entity_type,entity_id,metadata_json)
 VALUES(lower(hex(randomblob(16))),NEW.tenant_id,'pilot.cost_recorded','pilot',NEW.plan_id,json_object('state',NEW.state,'cents',NEW.cents));
END;
CREATE TRIGGER pilot_cost_update_audit AFTER UPDATE ON pilot_costs
BEGIN
 INSERT INTO audit_logs(id,tenant_id,action,entity_type,entity_id,metadata_json)
 VALUES(lower(hex(randomblob(16))),NEW.tenant_id,'pilot.cost_updated','pilot',NEW.plan_id,
  json_object('previous_state',OLD.state,'previous_cents',OLD.cents,'state',NEW.state,'cents',NEW.cents));
END;
