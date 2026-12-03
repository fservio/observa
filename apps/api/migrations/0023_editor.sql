CREATE UNIQUE INDEX idx_editor_user_tenant ON users(tenant_id,id);
CREATE TABLE editor_drafts (
 tenant_id TEXT NOT NULL, id TEXT NOT NULL, creator_id TEXT NOT NULL,
 format TEXT NOT NULL CHECK(format IN ('nota','release','servico','imprensa','qa','porta_voz','interno','crise')),
 title TEXT NOT NULL CHECK(length(CAST(title AS BLOB)) BETWEEN 1 AND 240),
 reviewer_id TEXT NOT NULL, create_nonce TEXT NOT NULL, created_at TEXT NOT NULL,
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
CREATE TRIGGER editor_draft_immutable BEFORE UPDATE ON editor_drafts BEGIN SELECT RAISE(ABORT,'immutable_draft'); END;
CREATE TRIGGER editor_revision_no_delete BEFORE DELETE ON editor_revisions BEGIN SELECT RAISE(ABORT,'retention_workflow_required'); END;
CREATE TRIGGER editor_decision_no_delete BEFORE DELETE ON editor_decisions BEGIN SELECT RAISE(ABORT,'retention_workflow_required'); END;

CREATE TABLE editor_seals (
 tenant_id TEXT NOT NULL, draft_id TEXT NOT NULL, actor_id TEXT NOT NULL,
 reason TEXT NOT NULL CHECK(reason IN ('withdrawn','expired','privacy_request')),
 sealed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,draft_id),
 FOREIGN KEY(tenant_id,draft_id) REFERENCES editor_drafts(tenant_id,id),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES users(tenant_id,id)
);
CREATE TRIGGER editor_seal_immutable BEFORE UPDATE ON editor_seals BEGIN SELECT RAISE(ABORT,'immutable_seal'); END;
CREATE TRIGGER editor_seal_no_delete BEFORE DELETE ON editor_seals BEGIN SELECT RAISE(ABORT,'retention_workflow_required'); END;
CREATE TRIGGER editor_draft_no_delete BEFORE DELETE ON editor_drafts BEGIN SELECT RAISE(ABORT,'retention_workflow_required'); END;

-- One row per actor and evidence version; time and ACL are evaluated by SQLite.
CREATE VIEW editor_evidence AS
SELECT g.actor_id,c.tenant_id,'memory:'||c.id AS id,v.id AS version,c.text AS text,
 'institutional_reference' AS kind,d.title AS title,c.locator AS locator,v.valid_until AS valid_until_ms
FROM memory_chunks c
JOIN memory_versions v ON v.tenant_id=c.tenant_id AND v.id=c.version_id
JOIN memory_documents d ON d.tenant_id=v.tenant_id AND d.id=v.document_id
JOIN memory_grants g ON g.tenant_id=d.tenant_id AND g.document_id=d.id
WHERE v.state='approved' AND v.kind='institutional_reference' AND v.approved_at<=unixepoch('subsec')*1000
  AND v.valid_from<=unixepoch('subsec')*1000 AND (v.valid_until IS NULL OR v.valid_until>unixepoch('subsec')*1000)
  AND (g.expires_at IS NULL OR g.expires_at>unixepoch('subsec')*1000)
UNION ALL
SELECT g.actor_id,i.tenant_id,'incident:'||i.id,CAST(i.version AS TEXT),i.public_message,
 'approved_fact',i.title,i.municipality_code,unixepoch(i.valid_until,'subsec')*1000
FROM operational_incidents i
JOIN atlas_service_grants g ON g.tenant_id=i.tenant_id AND g.municipality_code=i.municipality_code
JOIN users confirmer ON confirmer.id=i.confirmed_by AND confirmer.tenant_id=i.tenant_id
WHERE i.status IN ('confirmed','in_progress','normalized') AND trim(i.public_message)<>''
 AND julianday(i.valid_until)>julianday('now') AND julianday(i.confirmed_at)<=julianday('now')
 AND unixepoch(i.confirmed_at,'subsec')*1000>=g.history_from_ms
 AND g.valid_from_ms<=unixepoch('subsec')*1000 AND g.expires_at_ms>unixepoch('subsec')*1000;

-- Internal read model only. ALWAYS filter by tenant and enforce object ACL.
-- Approval is historical; it does not authorize publication or imply evidence is still current.
CREATE VIEW editor_current AS
SELECT d.tenant_id,d.id AS draft_id,d.creator_id,d.format,d.title,d.reviewer_id AS assigned_reviewer,d.created_at,d.expires_at,
 r.revision,r.author_id,r.body,r.refs_json,r.context_json,r.origin,r.created_at AS revised_at,
 COALESCE(a.decision,'draft') AS status,a.reviewer_id,a.created_at AS reviewed_at,a.reason,a.checklist_json
FROM editor_drafts d
LEFT JOIN editor_revisions r ON r.tenant_id=d.tenant_id AND r.draft_id=d.id
 AND r.revision=(SELECT MAX(x.revision) FROM editor_revisions x WHERE x.tenant_id=d.tenant_id AND x.draft_id=d.id)
LEFT JOIN editor_decisions a ON a.tenant_id=r.tenant_id AND a.draft_id=r.draft_id AND a.revision=r.revision;
