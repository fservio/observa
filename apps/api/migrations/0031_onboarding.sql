CREATE TABLE onboarding_evidence (
  tenant_id TEXT NOT NULL,
  checkpoint TEXT NOT NULL CHECK(checkpoint IN (
    'scope','roles','access_tests','data_authorization','retention','sources',
    'training','support','stop_drill','baseline_plan','signed_pilot'
  )),
  revision INTEGER NOT NULL CHECK(revision>=1),
  state TEXT NOT NULL CHECK(state IN ('submitted','accepted','returned')),
  reference TEXT NOT NULL CHECK(length(reference) BETWEEN 1 AND 150),
  author_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(tenant_id,checkpoint,revision),
  FOREIGN KEY(tenant_id,author_id) REFERENCES users(tenant_id,id),
  FOREIGN KEY(tenant_id,actor_id) REFERENCES users(tenant_id,id),
  CHECK((state='submitted' AND actor_id=author_id) OR (state<>'submitted' AND actor_id<>author_id))
);
CREATE TRIGGER onboarding_no_update BEFORE UPDATE ON onboarding_evidence
BEGIN SELECT RAISE(ABORT,'onboarding_append_only'); END;
CREATE TRIGGER onboarding_no_delete BEFORE DELETE ON onboarding_evidence
BEGIN SELECT RAISE(ABORT,'onboarding_append_only'); END;
CREATE TRIGGER onboarding_no_replace BEFORE INSERT ON onboarding_evidence
WHEN EXISTS(SELECT 1 FROM onboarding_evidence WHERE tenant_id=NEW.tenant_id AND checkpoint=NEW.checkpoint AND revision=NEW.revision)
BEGIN SELECT RAISE(ABORT,'onboarding_duplicate'); END;
CREATE TRIGGER onboarding_audit AFTER INSERT ON onboarding_evidence
BEGIN
 INSERT INTO audit_logs(id,tenant_id,user_id,action,entity_type,entity_id,metadata_json)
 VALUES(lower(hex(randomblob(16))),NEW.tenant_id,NEW.actor_id,'onboarding.'||NEW.state,'onboarding',NEW.checkpoint,
   json_object('revision',NEW.revision));
END;
