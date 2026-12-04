-- Preserve draft identities and revision history while allowing review assignment after authoring.

DROP VIEW editor_current;

CREATE TABLE editor_drafts_obs0041 AS SELECT * FROM editor_drafts;

CREATE TABLE editor_revisions_obs0041 AS SELECT * FROM editor_revisions;

CREATE TABLE editor_decisions_obs0041 AS SELECT * FROM editor_decisions;

CREATE TABLE editor_seals_obs0041 AS SELECT * FROM editor_seals;

DROP TRIGGER editor_revision_sequence;

DROP TRIGGER editor_review_guard;

DROP TRIGGER editor_revision_immutable;

DROP TRIGGER editor_decision_immutable;

DROP TRIGGER editor_draft_immutable;

DROP TRIGGER editor_revision_no_delete;

DROP TRIGGER editor_decision_no_delete;

DROP TRIGGER editor_seal_immutable;

DROP TRIGGER editor_seal_no_delete;

DROP TRIGGER editor_draft_no_delete;

DROP TABLE editor_seals;

DROP TABLE editor_decisions;

DROP TABLE editor_revisions;

DROP TABLE editor_drafts;

CREATE TABLE editor_drafts (
 tenant_id TEXT NOT NULL, id TEXT NOT NULL, creator_id TEXT NOT NULL,
 format TEXT NOT NULL CHECK(format IN ('nota','release','servico','imprensa','qa','porta_voz','interno','crise')),
 title TEXT NOT NULL CHECK(length(CAST(title AS BLOB)) BETWEEN 1 AND 240),
 reviewer_id TEXT, create_nonce TEXT NOT NULL, created_at TEXT NOT NULL,
 expires_at TEXT NOT NULL DEFAULT (datetime('now','+180 days')),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,creator_id,create_nonce),
 FOREIGN KEY(tenant_id,creator_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY(tenant_id,reviewer_id) REFERENCES users(tenant_id,id),
 CHECK(reviewer_id IS NULL OR reviewer_id<>creator_id)
);

CREATE TABLE editor_revisions (
 tenant_id TEXT NOT NULL, draft_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>=1),
 author_id TEXT NOT NULL, body TEXT NOT NULL CHECK(length(CAST(body AS BLOB)) BETWEEN 1 AND 12000),
 refs_json TEXT NOT NULL CHECK(json_valid(refs_json) AND json_type(refs_json)='array'),
 context_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(context_json) AND json_type(context_json)='array'),
 origin TEXT NOT NULL CHECK(origin IN ('human','ai')), created_at TEXT NOT NULL,
 PRIMARY KEY(tenant_id,draft_id,revision),
 FOREIGN KEY(tenant_id,author_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY(tenant_id,draft_id) REFERENCES editor_drafts(tenant_id,id)
);

CREATE TABLE editor_decisions (
 tenant_id TEXT NOT NULL, draft_id TEXT NOT NULL, revision INTEGER NOT NULL,
 reviewer_id TEXT NOT NULL, decision TEXT NOT NULL CHECK(decision IN ('approved','rejected')),
 reason TEXT NOT NULL CHECK(length(trim(reason))>0), checklist_json TEXT NOT NULL CHECK(json_valid(checklist_json) AND json_type(checklist_json)='object'),
 created_at TEXT NOT NULL,
 PRIMARY KEY(tenant_id,draft_id,revision),
 FOREIGN KEY(tenant_id,reviewer_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY(tenant_id,draft_id,revision) REFERENCES editor_revisions(tenant_id,draft_id,revision),
 CHECK(decision='rejected' OR (
  json_type(checklist_json,'$.claimsChecked') IS 'true' AND
  json_type(checklist_json,'$.operationalFactsChecked') IS 'true' AND
  json_type(checklist_json,'$.privacyChecked') IS 'true' AND
  json_type(checklist_json,'$.channelChecked') IS 'true' AND
  json_type(checklist_json,'$.uncertaintyChecked') IS 'true'))
);

CREATE TABLE editor_seals (
 tenant_id TEXT NOT NULL, draft_id TEXT NOT NULL, actor_id TEXT NOT NULL,
 reason TEXT NOT NULL CHECK(reason IN ('withdrawn','expired','privacy_request')),
 sealed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,draft_id),
 FOREIGN KEY(tenant_id,draft_id) REFERENCES editor_drafts(tenant_id,id),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES users(tenant_id,id)
);

INSERT INTO editor_drafts SELECT * FROM editor_drafts_obs0041;

INSERT INTO editor_revisions SELECT * FROM editor_revisions_obs0041;

INSERT INTO editor_decisions SELECT * FROM editor_decisions_obs0041;

INSERT INTO editor_seals SELECT * FROM editor_seals_obs0041;

CREATE TRIGGER editor_revision_sequence BEFORE INSERT ON editor_revisions
WHEN NEW.revision != COALESCE((SELECT MAX(revision) FROM editor_revisions WHERE tenant_id=NEW.tenant_id AND draft_id=NEW.draft_id),0)+1
BEGIN SELECT RAISE(ABORT,'revision_conflict'); END;

CREATE TRIGGER editor_review_guard BEFORE INSERT ON editor_decisions
WHEN NOT EXISTS (
 SELECT 1 FROM editor_revisions r JOIN editor_drafts d ON d.tenant_id=r.tenant_id AND d.id=r.draft_id
 WHERE r.tenant_id=NEW.tenant_id AND r.draft_id=NEW.draft_id AND r.revision=NEW.revision
 AND d.reviewer_id=NEW.reviewer_id AND r.author_id<>NEW.reviewer_id AND d.creator_id<>NEW.reviewer_id
 AND r.revision=(SELECT MAX(revision) FROM editor_revisions WHERE tenant_id=r.tenant_id AND draft_id=r.draft_id)
 AND (NEW.decision='rejected' OR (r.origin='human' AND json_array_length(r.refs_json)>0))
)
BEGIN SELECT RAISE(ABORT,'review_conflict'); END;

CREATE TRIGGER editor_revision_immutable BEFORE UPDATE ON editor_revisions BEGIN SELECT RAISE(ABORT,'immutable_revision'); END;

CREATE TRIGGER editor_decision_immutable BEFORE UPDATE ON editor_decisions BEGIN SELECT RAISE(ABORT,'immutable_decision'); END;

CREATE TRIGGER editor_draft_immutable BEFORE UPDATE ON editor_drafts
WHEN OLD.reviewer_id IS NOT NULL OR NEW.reviewer_id IS NULL
 OR NEW.tenant_id IS NOT OLD.tenant_id OR NEW.id IS NOT OLD.id
 OR NEW.creator_id IS NOT OLD.creator_id OR NEW.format IS NOT OLD.format OR NEW.title IS NOT OLD.title
 OR NEW.create_nonce IS NOT OLD.create_nonce OR NEW.created_at IS NOT OLD.created_at OR NEW.expires_at IS NOT OLD.expires_at
BEGIN SELECT RAISE(ABORT,'immutable_draft'); END;

CREATE TRIGGER editor_revision_no_delete BEFORE DELETE ON editor_revisions BEGIN SELECT RAISE(ABORT,'retention_workflow_required'); END;

CREATE TRIGGER editor_decision_no_delete BEFORE DELETE ON editor_decisions BEGIN SELECT RAISE(ABORT,'retention_workflow_required'); END;

CREATE TRIGGER editor_seal_immutable BEFORE UPDATE ON editor_seals BEGIN SELECT RAISE(ABORT,'immutable_seal'); END;

CREATE TRIGGER editor_seal_no_delete BEFORE DELETE ON editor_seals BEGIN SELECT RAISE(ABORT,'retention_workflow_required'); END;

CREATE TRIGGER editor_draft_no_delete BEFORE DELETE ON editor_drafts BEGIN SELECT RAISE(ABORT,'retention_workflow_required'); END;

CREATE VIEW editor_current AS
SELECT d.tenant_id,d.id AS draft_id,d.creator_id,d.format,d.title,d.reviewer_id AS assigned_reviewer,d.created_at,d.expires_at,
 r.revision,r.author_id,r.body,r.refs_json,r.context_json,r.origin,r.created_at AS revised_at,
 COALESCE(a.decision,'draft') AS status,a.reviewer_id,a.created_at AS reviewed_at,a.reason,a.checklist_json
FROM editor_drafts d
LEFT JOIN editor_revisions r ON r.tenant_id=d.tenant_id AND r.draft_id=d.id
 AND r.revision=(SELECT MAX(x.revision) FROM editor_revisions x WHERE x.tenant_id=d.tenant_id AND x.draft_id=d.id)
LEFT JOIN editor_decisions a ON a.tenant_id=r.tenant_id AND a.draft_id=r.draft_id AND a.revision=r.revision;

DROP TABLE editor_seals_obs0041;

DROP TABLE editor_decisions_obs0041;

DROP TABLE editor_revisions_obs0041;

DROP TABLE editor_drafts_obs0041;
