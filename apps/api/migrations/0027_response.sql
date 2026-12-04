-- Apply using next migration ID after reviewing existing incident schema.
-- Store references only; authoritative incident/member/evidence guards belong to atomic adapter.
CREATE UNIQUE INDEX response_incident_scope ON operational_incidents(tenant_id,id);
CREATE TABLE response_events (
 tenant_id TEXT NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 128),
 room_id TEXT NOT NULL CHECK(length(room_id) BETWEEN 1 AND 128),
 seq INTEGER NOT NULL CHECK(typeof(seq)='integer' AND seq BETWEEN 1 AND 2000),
 actor_id TEXT NOT NULL CHECK(length(actor_id) BETWEEN 1 AND 128),
 nonce TEXT NOT NULL CHECK(length(nonce)=36),
 digest TEXT NOT NULL CHECK(length(digest)=64),
 result_status TEXT NOT NULL CHECK(result_status IN ('draft','active','closing','closed')),
 municipality_code TEXT REFERENCES municipalities(ibge_code),
 occurred_at TEXT NOT NULL CHECK(length(occurred_at)=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',occurred_at) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',occurred_at)=occurred_at),
 kind TEXT NOT NULL CHECK(kind IN ('create','activate','task','complete','reassign','cancel_task','decision','request_close','close','reopen','review')),
 incident_id TEXT,
 payload_json TEXT NOT NULL CHECK(length(CAST(payload_json AS BLOB))<=16000 AND json_valid(payload_json) AND json_type(payload_json)='object' AND json_type(payload_json,'$.kind') IS 'text' AND json_extract(payload_json,'$.kind')=kind),
 CHECK((seq=1 AND kind='create' AND incident_id IS NOT NULL AND length(incident_id) BETWEEN 1 AND 128 AND json_type(payload_json,'$.incidentId') IS 'text' AND json_extract(payload_json,'$.incidentId')=incident_id) OR (seq>1 AND kind<>'create' AND incident_id IS NULL)),
 CHECK((seq=1 AND municipality_code IS NOT NULL AND incident_id=room_id) OR (seq>1 AND municipality_code IS NULL)),
 PRIMARY KEY(tenant_id,room_id,seq),
 UNIQUE(tenant_id,actor_id,nonce),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY(tenant_id,incident_id) REFERENCES operational_incidents(tenant_id,id)
);
CREATE UNIQUE INDEX response_one_room_per_incident ON response_events(tenant_id,incident_id) WHERE seq=1;
CREATE TRIGGER response_append_guard BEFORE INSERT ON response_events
BEGIN
 SELECT CASE WHEN NEW.seq<>COALESCE((SELECT MAX(seq)+1 FROM response_events WHERE tenant_id=NEW.tenant_id AND room_id=NEW.room_id),1) THEN RAISE(ABORT,'response_sequence_conflict') END;
 SELECT CASE WHEN NEW.seq=1 AND EXISTS(SELECT 1 FROM response_events WHERE tenant_id=NEW.tenant_id AND incident_id=NEW.incident_id AND seq=1) THEN RAISE(ABORT,'response_incident_conflict') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM response_events WHERE tenant_id=NEW.tenant_id AND room_id=NEW.room_id AND seq=NEW.seq-1 AND occurred_at>NEW.occurred_at) THEN RAISE(ABORT,'response_clock_conflict') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM response_events WHERE tenant_id=NEW.tenant_id AND actor_id=NEW.actor_id AND nonce=NEW.nonce)
   THEN RAISE(ABORT,'response_nonce_conflict') END;
END;
CREATE TRIGGER response_no_update BEFORE UPDATE ON response_events BEGIN SELECT RAISE(ABORT,'response_append_only'); END;
CREATE TRIGGER response_no_delete BEFORE DELETE ON response_events BEGIN SELECT RAISE(ABORT,'response_append_only'); END;
-- No direct client writes. All state transitions must use validated command service.

CREATE VIEW response_room_state AS
 SELECT root.tenant_id,root.room_id,root.municipality_code,tail.seq,tail.occurred_at,tail.result_status,
 json_extract(root.payload_json,'$.title') AS title
 FROM response_events root JOIN response_events tail ON tail.tenant_id=root.tenant_id AND tail.room_id=root.room_id
 AND tail.seq=(SELECT MAX(seq) FROM response_events WHERE tenant_id=root.tenant_id AND room_id=root.room_id)
 WHERE root.seq=1;

-- Classification of existing approved Memory versions. This table never stores procedure text.
CREATE TABLE response_playbooks (
 tenant_id TEXT NOT NULL, version_id TEXT NOT NULL,
 category TEXT NOT NULL CHECK(category IN ('water','quality','sewage','billing','works','communication')),
 approval_ref TEXT NOT NULL CHECK(length(trim(approval_ref)) BETWEEN 1 AND 180),
 PRIMARY KEY(tenant_id,version_id,category),
 FOREIGN KEY(tenant_id,version_id) REFERENCES memory_versions(tenant_id,id)
);
