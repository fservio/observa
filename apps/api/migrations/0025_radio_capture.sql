ALTER TABLE voice_recordings ADD COLUMN radio_capture INTEGER NOT NULL DEFAULT 0 CHECK(radio_capture IN (0,1));
DROP INDEX voice_active_upload;
CREATE UNIQUE INDEX voice_active_upload ON voice_recordings(tenant_id,source_id,hash)
 WHERE state IN ('uploading','ready') AND radio_capture=0;
CREATE TABLE radio_workers (
 tenant_id TEXT NOT NULL REFERENCES tenants(id), id TEXT NOT NULL,
 token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64), expires_ms INTEGER NOT NULL,
 revoked_ms INTEGER, owner_id TEXT NOT NULL, updated_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,owner_id) REFERENCES users(tenant_id,id)
);
CREATE TABLE radio_directory (
 tenant_id TEXT NOT NULL, source_id TEXT NOT NULL, worker_id TEXT NOT NULL,
 stream_url TEXT NOT NULL, format TEXT NOT NULL CHECK(format IN ('mp3','aac')),
 authorization_id TEXT NOT NULL, transfer_ref TEXT NOT NULL, ai_ref TEXT,
 policy_version TEXT NOT NULL, windows_json TEXT NOT NULL CHECK(json_valid(windows_json)),
 expires_ms INTEGER NOT NULL, max_bytes INTEGER NOT NULL CHECK(max_bytes BETWEEN 4000000 AND 4294967296),
 created_ms INTEGER NOT NULL, revoked_ms INTEGER,
 PRIMARY KEY(tenant_id,source_id),
 FOREIGN KEY(tenant_id,source_id) REFERENCES voice_sources(tenant_id,id),
 FOREIGN KEY(tenant_id,worker_id) REFERENCES radio_workers(tenant_id,id)
);
CREATE TRIGGER radio_directory_immutable BEFORE UPDATE ON radio_directory
 WHEN OLD.tenant_id IS NOT NEW.tenant_id OR OLD.source_id IS NOT NEW.source_id OR OLD.worker_id IS NOT NEW.worker_id
 OR OLD.stream_url IS NOT NEW.stream_url OR OLD.format IS NOT NEW.format OR OLD.authorization_id IS NOT NEW.authorization_id
 OR OLD.transfer_ref IS NOT NEW.transfer_ref OR OLD.ai_ref IS NOT NEW.ai_ref OR OLD.policy_version IS NOT NEW.policy_version
 OR OLD.windows_json IS NOT NEW.windows_json OR OLD.expires_ms IS NOT NEW.expires_ms OR OLD.max_bytes IS NOT NEW.max_bytes
 OR OLD.created_ms IS NOT NEW.created_ms OR OLD.revoked_ms IS NOT NULL
 BEGIN SELECT RAISE(ABORT,'immutable_radio_policy'); END;
CREATE TABLE radio_intake (
 tenant_id TEXT NOT NULL, id TEXT NOT NULL, recording_id TEXT NOT NULL, source_id TEXT NOT NULL,
 manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)), fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64),
 capture_session TEXT NOT NULL, clip_index INTEGER NOT NULL, received_ms INTEGER NOT NULL, created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,recording_id),
 UNIQUE(tenant_id,source_id,capture_session,clip_index),
 FOREIGN KEY(tenant_id,recording_id) REFERENCES voice_recordings(tenant_id,id),
 FOREIGN KEY(tenant_id,source_id) REFERENCES radio_directory(tenant_id,source_id)
);
CREATE INDEX radio_intake_date ON radio_intake(tenant_id,source_id,created_ms);
CREATE TRIGGER radio_intake_immutable BEFORE UPDATE ON radio_intake BEGIN SELECT RAISE(ABORT,'immutable_radio_manifest'); END;
CREATE TABLE radio_outbox (
 tenant_id TEXT NOT NULL, recording_id TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL CHECK(status IN ('pending','sent','expired')), created_ms INTEGER NOT NULL, sent_ms INTEGER,
 PRIMARY KEY(tenant_id,recording_id),
 FOREIGN KEY(tenant_id,recording_id) REFERENCES voice_recordings(tenant_id,id)
);
CREATE INDEX radio_outbox_pending ON radio_outbox(status,created_ms);
CREATE TABLE radio_disposals (
 tenant_id TEXT NOT NULL, recording_id TEXT NOT NULL, discarded_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,recording_id),
 FOREIGN KEY(tenant_id,recording_id) REFERENCES voice_recordings(tenant_id,id)
);
