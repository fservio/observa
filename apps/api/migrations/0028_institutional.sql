CREATE TABLE institutional_records (
 tenant_id TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 250),
 municipality_code TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('institution','act','meeting','relation')),
 parent_id TEXT, actor_id TEXT NOT NULL,
 recorded_ms INTEGER NOT NULL CHECK(recorded_ms>=0), archived INTEGER NOT NULL CHECK(archived IN(0,1)),
 ref_id TEXT NOT NULL, ref_version TEXT NOT NULL, nonce TEXT NOT NULL, digest TEXT NOT NULL CHECK(length(digest)=64),
 payload TEXT NOT NULL CHECK(json_valid(payload) AND json_type(payload)='object' AND length(CAST(payload AS BLOB))<=16000),
 PRIMARY KEY(tenant_id,id,revision), UNIQUE(tenant_id,actor_id,nonce),
 CHECK((kind='institution')=(parent_id IS NULL)),
 CHECK(json_extract(payload,'$.kind') IS kind AND json_extract(payload,'$.ref.id') IS ref_id
   AND json_extract(payload,'$.ref.version') IS ref_version AND json_extract(payload,'$.institutionId') IS parent_id),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY(municipality_code) REFERENCES municipalities(ibge_code)
);
CREATE UNIQUE INDEX institutional_act_identity ON institutional_records(tenant_id,parent_id,
 json_extract(payload,'$.actKind'),json_extract(payload,'$.number') COLLATE NOCASE) WHERE kind='act' AND revision=1;
CREATE INDEX institutional_area_records ON institutional_records(tenant_id,municipality_code,id,revision);
CREATE TRIGGER institutional_record_guard BEFORE INSERT ON institutional_records
BEGIN
 SELECT CASE WHEN NEW.revision<>1+COALESCE((SELECT MAX(revision) FROM institutional_records WHERE tenant_id=NEW.tenant_id AND id=NEW.id),0)
  OR EXISTS(SELECT 1 FROM institutional_records WHERE tenant_id=NEW.tenant_id AND actor_id=NEW.actor_id AND nonce=NEW.nonce)
  THEN RAISE(ABORT,'institutional_record_conflict') END;
 SELECT CASE WHEN NEW.revision>1 AND NOT EXISTS(SELECT 1 FROM institutional_records r
   WHERE r.tenant_id=NEW.tenant_id AND r.id=NEW.id AND r.revision=NEW.revision-1 AND r.kind=NEW.kind
   AND r.municipality_code=NEW.municipality_code AND r.parent_id IS NEW.parent_id AND r.recorded_ms<=NEW.recorded_ms
   AND (NEW.kind<>'act' OR (json_extract(r.payload,'$.actKind')=json_extract(NEW.payload,'$.actKind')
     AND json_extract(r.payload,'$.number')=json_extract(NEW.payload,'$.number'))))
   THEN RAISE(ABORT,'institutional_identity_conflict') END;
END;
CREATE TRIGGER institutional_record_no_update BEFORE UPDATE ON institutional_records BEGIN SELECT RAISE(ABORT,'institutional_immutable'); END;
CREATE TRIGGER institutional_record_no_delete BEFORE DELETE ON institutional_records BEGIN SELECT RAISE(ABORT,'institutional_immutable'); END;

CREATE TABLE institutional_events (
 tenant_id TEXT NOT NULL, commitment_id TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq BETWEEN 1 AND 1000),
 municipality_code TEXT NOT NULL, institution_id TEXT NOT NULL, meeting_id TEXT, owner_id TEXT NOT NULL,
 actor_id TEXT NOT NULL, occurred_ms INTEGER NOT NULL CHECK(occurred_ms>=0),
 kind TEXT NOT NULL CHECK(kind IN ('create','complete','cancel','reopen')),
 payload TEXT NOT NULL CHECK(json_valid(payload) AND json_type(payload)='object' AND length(CAST(payload AS BLOB))<=12000),
 ref_id TEXT NOT NULL, ref_version TEXT NOT NULL, nonce TEXT NOT NULL, digest TEXT NOT NULL CHECK(length(digest)=64),
 PRIMARY KEY(tenant_id,commitment_id,seq), UNIQUE(tenant_id,actor_id,nonce),
 CHECK((seq=1)=(kind='create')), CHECK(json_extract(payload,'$.kind') IS kind),
 CHECK(CASE WHEN kind='create' THEN json_extract(payload,'$.record.tenantId') IS tenant_id
   AND json_extract(payload,'$.record.id') IS commitment_id
   AND json_extract(payload,'$.record.institutionId') IS institution_id
   AND json_extract(payload,'$.record.meetingId') IS meeting_id AND json_extract(payload,'$.record.ownerId') IS owner_id
   AND json_extract(payload,'$.record.origin.id') IS ref_id AND json_extract(payload,'$.record.origin.version') IS ref_version
   ELSE json_extract(payload,'$.ref.id') IS ref_id AND json_extract(payload,'$.ref.version') IS ref_version END),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY(tenant_id,owner_id) REFERENCES users(tenant_id,id),
 FOREIGN KEY(municipality_code) REFERENCES municipalities(ibge_code)
);
CREATE INDEX institutional_area_events ON institutional_events(tenant_id,municipality_code,commitment_id,seq);
CREATE TRIGGER institutional_event_guard BEFORE INSERT ON institutional_events
BEGIN
 SELECT CASE WHEN NEW.seq<>1+COALESCE((SELECT MAX(seq) FROM institutional_events WHERE tenant_id=NEW.tenant_id AND commitment_id=NEW.commitment_id),0)
   OR EXISTS(SELECT 1 FROM institutional_events WHERE tenant_id=NEW.tenant_id AND actor_id=NEW.actor_id AND nonce=NEW.nonce)
   THEN RAISE(ABORT,'institutional_event_conflict') END;
 SELECT CASE WHEN NEW.seq>1 AND NOT EXISTS(SELECT 1 FROM institutional_events e WHERE e.tenant_id=NEW.tenant_id
   AND e.commitment_id=NEW.commitment_id AND e.seq=NEW.seq-1 AND e.occurred_ms<=NEW.occurred_ms
   AND e.institution_id=NEW.institution_id AND e.meeting_id IS NEW.meeting_id AND e.owner_id=NEW.owner_id
   AND e.municipality_code=NEW.municipality_code
   AND ((NEW.kind='reopen')=(e.kind IN ('complete','cancel'))))
   THEN RAISE(ABORT,'institutional_event_transition') END;
END;
CREATE TRIGGER institutional_event_no_update BEFORE UPDATE ON institutional_events BEGIN SELECT RAISE(ABORT,'institutional_immutable'); END;
CREATE TRIGGER institutional_event_no_delete BEFORE DELETE ON institutional_events BEGIN SELECT RAISE(ABORT,'institutional_immutable'); END;

CREATE VIEW institutional_commitment_state AS
 SELECT root.tenant_id,root.commitment_id,root.municipality_code,root.institution_id,root.meeting_id,
   root.owner_id,root.occurred_ms AS created_ms,root.ref_id,root.ref_version,root.payload,
   last.seq,last.kind,last.occurred_ms AS last_ms
 FROM institutional_events root JOIN institutional_events last
 ON last.tenant_id=root.tenant_id AND last.commitment_id=root.commitment_id
 AND last.seq=(SELECT MAX(e.seq) FROM institutional_events e WHERE e.tenant_id=root.tenant_id AND e.commitment_id=root.commitment_id)
 WHERE root.seq=1;
