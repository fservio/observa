CREATE UNIQUE INDEX IF NOT EXISTS idx_editor_user_tenant ON users(tenant_id,id);

CREATE TABLE voice_sources (
 tenant_id TEXT NOT NULL, id TEXT NOT NULL, owner_id TEXT NOT NULL, reviewer_id TEXT NOT NULL,
 station TEXT NOT NULL, program TEXT NOT NULL, provenance TEXT NOT NULL,
 municipality TEXT NOT NULL REFERENCES municipalities(ibge_code), rights_ref TEXT NOT NULL, egress_ref TEXT,
 expires_ms INTEGER NOT NULL, retention_days INTEGER NOT NULL CHECK(retention_days BETWEEN 1 AND 90),
 created_ms INTEGER NOT NULL, revoked_ms INTEGER,
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,owner_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY(tenant_id,reviewer_id) REFERENCES users(tenant_id,id),
 CHECK(owner_id<>reviewer_id), CHECK(expires_ms>created_ms)
);
CREATE INDEX voice_sources_participants ON voice_sources(tenant_id,owner_id,reviewer_id);

CREATE TABLE voice_recordings (
 tenant_id TEXT NOT NULL,id TEXT NOT NULL,source_id TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE,
 hash TEXT NOT NULL CHECK(length(hash)=64), samples INTEGER NOT NULL CHECK(samples BETWEEN 1 AND 9600000),
 bytes INTEGER NOT NULL CHECK(bytes=44+samples*2), aired_at TEXT, origin_ref TEXT NOT NULL,
 created_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('uploading','ready','purging','purged')),
 processed_ms INTEGER, process_elapsed_ms INTEGER,
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,source_id) REFERENCES voice_sources(tenant_id,id)
);
CREATE UNIQUE INDEX voice_active_upload ON voice_recordings(tenant_id,source_id,hash) WHERE state IN ('uploading','ready');
CREATE INDEX voice_cleanup ON voice_recordings(state,expires_ms);

CREATE TABLE voice_segments (
 tenant_id TEXT NOT NULL, recording_id TEXT NOT NULL, start_sample INTEGER NOT NULL, end_sample INTEGER NOT NULL,
 hash TEXT NOT NULL CHECK(length(hash)=64), state TEXT NOT NULL CHECK(state IN ('local','queued','processing','transcribed','blocked','failed','unknown')),
 PRIMARY KEY(tenant_id,recording_id,start_sample),
 FOREIGN KEY(tenant_id,recording_id) REFERENCES voice_recordings(tenant_id,id),
 CHECK(start_sample>=0 AND end_sample>start_sample AND end_sample-start_sample<=1920000)
);
CREATE TABLE voice_transcripts (
 tenant_id TEXT NOT NULL, recording_id TEXT NOT NULL, start_sample INTEGER NOT NULL, version INTEGER NOT NULL,
 origin TEXT NOT NULL CHECK(origin IN ('machine','reviewer')), text TEXT NOT NULL CHECK(length(CAST(text AS BLOB))<=24000),
 text_hash TEXT NOT NULL CHECK(length(text_hash)=64), reviewer_id TEXT, created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,recording_id,start_sample,version),
 FOREIGN KEY(tenant_id,recording_id,start_sample) REFERENCES voice_segments(tenant_id,recording_id,start_sample),
 FOREIGN KEY(tenant_id,reviewer_id) REFERENCES users(tenant_id,id),
 CHECK((origin='reviewer')=(reviewer_id IS NOT NULL))
);
CREATE TRIGGER voice_transcript_sequence BEFORE INSERT ON voice_transcripts
 WHEN NEW.version<>COALESCE((SELECT MAX(version) FROM voice_transcripts WHERE tenant_id=NEW.tenant_id
 AND recording_id=NEW.recording_id AND start_sample=NEW.start_sample),0)+1
 OR (NEW.origin='machine' AND NEW.version<>1)
 BEGIN SELECT RAISE(ABORT,'voice_revision'); END;
CREATE TRIGGER voice_transcript_immutable BEFORE UPDATE ON voice_transcripts
 BEGIN SELECT RAISE(ABORT,'voice_immutable'); END;
CREATE TRIGGER voice_transcript_retention BEFORE DELETE ON voice_transcripts
 WHEN NOT EXISTS(SELECT 1 FROM voice_recordings r WHERE r.tenant_id=OLD.tenant_id AND r.id=OLD.recording_id AND r.state='purging')
 BEGIN SELECT RAISE(ABORT,'voice_retention'); END;

CREATE TABLE ai_audio_runs (
 tenant_id TEXT NOT NULL, request_id TEXT NOT NULL, day TEXT NOT NULL, recording_id TEXT NOT NULL, start_sample INTEGER NOT NULL,
 model TEXT NOT NULL, samples INTEGER NOT NULL CHECK(samples>0), price_version TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'USD' CHECK(currency='USD'),
 reserved_micro_usd INTEGER NOT NULL CHECK(reserved_micro_usd>0), charged_micro_usd INTEGER NOT NULL CHECK(charged_micro_usd>=0),
 state TEXT NOT NULL CHECK(state IN ('reserved','estimated','unknown','void','reconciled')),
 created_ms INTEGER NOT NULL, finalized_ms INTEGER, provider_reference TEXT, reconciled_by TEXT,
 PRIMARY KEY(tenant_id,request_id), UNIQUE(tenant_id,recording_id,start_sample), UNIQUE(tenant_id,provider_reference),
 FOREIGN KEY(tenant_id,recording_id,start_sample) REFERENCES voice_segments(tenant_id,recording_id,start_sample),
 FOREIGN KEY(tenant_id,reconciled_by) REFERENCES users(tenant_id,id)
);
CREATE INDEX ai_audio_budget ON ai_audio_runs(tenant_id,day,state);

CREATE VIEW ai_usage_charges AS
 SELECT tenant_id,day,charged_micro_usd,state FROM ai_core_runs
 UNION ALL SELECT tenant_id,day,charged_micro_usd,state FROM semantic_runs
 UNION ALL SELECT tenant_id,day,charged_micro_usd,state FROM ai_audio_runs;
