-- OBS-011. Apply only in authorized local/staging environments.
CREATE TABLE memory_documents (
 tenant_id TEXT NOT NULL REFERENCES tenants(id), id TEXT NOT NULL, title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 400),
 created_at INTEGER NOT NULL CHECK(created_at>=0), revision INTEGER NOT NULL DEFAULT 0, next_version INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(tenant_id,id)
);
CREATE TABLE memory_versions (
 tenant_id TEXT NOT NULL, document_id TEXT NOT NULL, id TEXT NOT NULL,
 version_no INTEGER NOT NULL CHECK(version_no>0),
 kind TEXT NOT NULL CHECK(kind IN ('institutional_reference','public_report','approved_fact')),
 state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','approved','superseded','revoked')),
 valid_from INTEGER NOT NULL CHECK(valid_from>=0),
 valid_until INTEGER CHECK(valid_until IS NULL OR valid_until>valid_from),
 egress INTEGER NOT NULL DEFAULT 0 CHECK(egress IN (0,1)),
 content_sha256 TEXT NOT NULL CHECK(length(content_sha256)=64 AND content_sha256 NOT GLOB '*[^0-9a-f]*'),
 source_locator TEXT NOT NULL CHECK(length(source_locator)>0),
 created_by TEXT NOT NULL REFERENCES users(id), approved_by TEXT REFERENCES users(id), approved_at INTEGER,
 original_bytes INTEGER NOT NULL CHECK(original_bytes BETWEEN 1 AND 24000),
 manifest_sha256 TEXT NOT NULL CHECK(length(manifest_sha256)=64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,document_id,version_no),
 FOREIGN KEY(tenant_id,document_id) REFERENCES memory_documents(tenant_id,id),
 CHECK((state='draft' AND approved_by IS NULL AND approved_at IS NULL) OR
       (state!='draft' AND approved_by IS NOT NULL AND approved_by!=created_by AND approved_at IS NOT NULL AND approved_at>=0))
);
CREATE UNIQUE INDEX memory_one_approved ON memory_versions(tenant_id,document_id) WHERE state='approved';
CREATE TABLE memory_chunks (
 tenant_id TEXT NOT NULL, version_id TEXT NOT NULL, id TEXT NOT NULL,
 ordinal INTEGER NOT NULL CHECK(ordinal>=0), locator TEXT NOT NULL CHECK(length(locator) BETWEEN 1 AND 200),
 text TEXT NOT NULL CHECK(length(CAST(text AS BLOB)) BETWEEN 1 AND 3000),
 search_text TEXT NOT NULL,
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,version_id,ordinal),
 FOREIGN KEY(tenant_id,version_id) REFERENCES memory_versions(tenant_id,id)
);
CREATE TABLE memory_grants (
 tenant_id TEXT NOT NULL, document_id TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id),
 expires_at INTEGER CHECK(expires_at IS NULL OR expires_at>=0),
 PRIMARY KEY(tenant_id,document_id,actor_id),
 FOREIGN KEY(tenant_id,document_id) REFERENCES memory_documents(tenant_id,id)
);
CREATE INDEX memory_grants_actor ON memory_grants(tenant_id,actor_id,document_id);
CREATE INDEX memory_chunks_version ON memory_chunks(tenant_id,version_id,ordinal);
-- Creation only as draft; publishing requires a separate reviewed transaction.
CREATE TRIGGER memory_version_insert_draft BEFORE INSERT ON memory_versions
 WHEN NEW.state!='draft' BEGIN SELECT RAISE(ABORT,'initial_state_must_be_draft'); END;
CREATE TRIGGER memory_version_state BEFORE UPDATE ON memory_versions
 WHEN NOT ((OLD.state='draft' AND NEW.state IN ('draft','approved')) OR
 (OLD.state='approved' AND NEW.state IN ('approved','superseded','revoked')) OR
 (OLD.state=NEW.state))
 BEGIN SELECT RAISE(ABORT,'invalid_state_transition'); END;
CREATE TRIGGER memory_version_identity BEFORE UPDATE ON memory_versions
 WHEN OLD.tenant_id IS NOT NEW.tenant_id OR OLD.id IS NOT NEW.id OR
 OLD.document_id IS NOT NEW.document_id OR OLD.version_no IS NOT NEW.version_no OR OLD.created_by IS NOT NEW.created_by
 BEGIN SELECT RAISE(ABORT,'immutable_identity'); END;
CREATE TRIGGER memory_version_sealed BEFORE UPDATE ON memory_versions
 WHEN OLD.state!='draft' AND (
 OLD.manifest_sha256 IS NOT NEW.manifest_sha256 OR OLD.original_bytes IS NOT NEW.original_bytes OR OLD.kind IS NOT NEW.kind OR OLD.valid_from IS NOT NEW.valid_from OR OLD.valid_until IS NOT NEW.valid_until OR
 OLD.content_sha256 IS NOT NEW.content_sha256 OR OLD.source_locator IS NOT NEW.source_locator OR
 OLD.approved_by IS NOT NEW.approved_by OR OLD.approved_at IS NOT NEW.approved_at OR NEW.egress>OLD.egress)
 BEGIN SELECT RAISE(ABORT,'immutable_approved_version'); END;
CREATE TRIGGER memory_version_publish BEFORE UPDATE ON memory_versions
 WHEN OLD.state='draft' AND NEW.state='approved' AND
 (NOT EXISTS(SELECT 1 FROM memory_chunks c WHERE c.tenant_id=NEW.tenant_id AND c.version_id=NEW.id)
 OR NEW.manifest_sha256 IS NOT OLD.manifest_sha256 OR NEW.original_bytes IS NOT OLD.original_bytes OR NEW.kind IS NOT OLD.kind OR NEW.content_sha256 IS NOT OLD.content_sha256 OR NEW.source_locator IS NOT OLD.source_locator
 OR NEW.valid_from IS NOT OLD.valid_from OR NEW.valid_until IS NOT OLD.valid_until OR NEW.egress IS NOT OLD.egress)
 BEGIN SELECT RAISE(ABORT,'approval_requires_reviewed_content'); END;
CREATE TRIGGER memory_chunk_insert BEFORE INSERT ON memory_chunks
 WHEN NOT EXISTS(SELECT 1 FROM memory_versions v WHERE v.tenant_id=NEW.tenant_id AND v.id=NEW.version_id AND v.state='draft')
 BEGIN SELECT RAISE(ABORT,'version_not_draft'); END;
CREATE TRIGGER memory_chunk_update BEFORE UPDATE ON memory_chunks
 BEGIN SELECT RAISE(ABORT,'immutable_chunk'); END;
CREATE TRIGGER memory_chunk_delete BEFORE DELETE ON memory_chunks
 WHEN NOT EXISTS(SELECT 1 FROM memory_versions v WHERE v.tenant_id=OLD.tenant_id AND v.id=OLD.version_id AND v.state='draft')
 BEGIN SELECT RAISE(ABORT,'version_not_draft'); END;
-- Retention / legal deletion must use a separately authorized, audited purge procedure.
CREATE TRIGGER memory_version_delete BEFORE DELETE ON memory_versions
 WHEN OLD.state!='draft' BEGIN SELECT RAISE(ABORT,'sealed_version'); END;

-- Reject REPLACE/UPSERT on immutable keys; use explicitly authorized UPDATEs instead.
CREATE TRIGGER memory_version_no_replace BEFORE INSERT ON memory_versions
 WHEN EXISTS(SELECT 1 FROM memory_versions v WHERE v.tenant_id=NEW.tenant_id
 AND (v.id=NEW.id OR (v.document_id=NEW.document_id AND v.version_no=NEW.version_no)))
 BEGIN SELECT RAISE(ABORT,'version_already_exists'); END;
CREATE TRIGGER memory_chunk_no_replace BEFORE INSERT ON memory_chunks
 WHEN EXISTS(SELECT 1 FROM memory_chunks c WHERE c.tenant_id=NEW.tenant_id
 AND (c.id=NEW.id OR (c.version_id=NEW.version_id AND c.ordinal=NEW.ordinal)))
 BEGIN SELECT RAISE(ABORT,'chunk_already_exists'); END;

-- The supersession and publish happen in the same SQLite statement. Any constraint
-- error rolls back both changes, including the audit entry.
CREATE TRIGGER memory_supersede_live BEFORE UPDATE OF state ON memory_versions
 WHEN OLD.state='draft' AND NEW.state='approved' BEGIN
 UPDATE memory_versions SET state='superseded', egress=0
 WHERE tenant_id=NEW.tenant_id AND document_id=NEW.document_id AND id<>NEW.id AND state='approved';
END;
CREATE TRIGGER memory_publish_revision AFTER UPDATE OF state ON memory_versions
 WHEN OLD.state='draft' AND NEW.state='approved' BEGIN
 UPDATE memory_documents SET revision=revision+1 WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id;
 INSERT INTO audit_logs(id,tenant_id,user_id,action,entity_type,entity_id,metadata_json)
 VALUES(lower(hex(randomblob(16))),NEW.tenant_id,NEW.approved_by,'memory.approved','memory_version',NEW.id,
   json_object('documentId',NEW.document_id,'version',NEW.version_no,'manifest',NEW.manifest_sha256));
END;

CREATE TRIGGER memory_revision_on_revocation AFTER UPDATE OF state ON memory_versions
 WHEN OLD.state='approved' AND NEW.state='revoked' BEGIN
 UPDATE memory_documents SET revision=revision+1 WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id;
END;
