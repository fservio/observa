CREATE TABLE semantic_policy (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
  query_egress INTEGER NOT NULL DEFAULT 0 CHECK(query_egress IN (0,1)),
  document_egress INTEGER NOT NULL DEFAULT 0 CHECK(document_egress IN (0,1)),
  approval_ref TEXT NOT NULL CHECK(length(trim(approval_ref)) BETWEEN 8 AND 200)
);
CREATE TABLE semantic_vectors (
  tenant_id TEXT NOT NULL,
  chunk_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  space_model TEXT NOT NULL,
  space_revision TEXT NOT NULL,
  dimensions INTEGER NOT NULL CHECK(dimensions BETWEEN 2 AND 3072),
  cache_key TEXT NOT NULL CHECK(length(cache_key)=64 AND cache_key NOT GLOB '*[^0-9a-f]*'),
  vector_json TEXT NOT NULL CHECK(json_valid(vector_json) AND json_type(vector_json)='array' AND json_array_length(vector_json)=dimensions),
  stored_at INTEGER NOT NULL,
  PRIMARY KEY(tenant_id,chunk_id,space_model,space_revision,dimensions),
  UNIQUE(tenant_id,cache_key),
  FOREIGN KEY(tenant_id,chunk_id) REFERENCES memory_chunks(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY(tenant_id,version_id) REFERENCES memory_versions(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX semantic_vectors_version ON semantic_vectors(tenant_id,version_id);
CREATE TRIGGER semantic_invalidate_version AFTER UPDATE OF state,egress ON memory_versions
 WHEN OLD.state='approved' AND (NEW.state<>'approved' OR NEW.egress=0) BEGIN
  DELETE FROM semantic_vectors WHERE tenant_id=OLD.tenant_id AND version_id=OLD.id;
END;
CREATE TRIGGER semantic_disable_policy AFTER UPDATE OF document_egress ON semantic_policy
 WHEN OLD.document_egress=1 AND NEW.document_egress=0 BEGIN
  DELETE FROM semantic_vectors WHERE tenant_id=OLD.tenant_id;
END;
CREATE TRIGGER semantic_delete_policy AFTER DELETE ON semantic_policy BEGIN
  DELETE FROM semantic_vectors WHERE tenant_id=OLD.tenant_id;
END;

CREATE TABLE semantic_runs (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  request_id TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  day TEXT NOT NULL,
  model TEXT NOT NULL,
  revision TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  task TEXT NOT NULL CHECK(task IN ('embedding_query','embedding_index')),
  reserved_micro_usd INTEGER NOT NULL CHECK(reserved_micro_usd>=0),
  charged_micro_usd INTEGER NOT NULL CHECK(charged_micro_usd>=0),
  price_version TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('reserved','unknown','settled','reconciled')),
  input_tokens INTEGER CHECK(input_tokens>=0),
  reason TEXT,
  provider_id TEXT,
  provider_reference TEXT,
  reconciled_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finalized_at TEXT,
  PRIMARY KEY(tenant_id,request_id)
);
CREATE INDEX semantic_runs_budget ON semantic_runs(tenant_id,day,charged_micro_usd);
CREATE UNIQUE INDEX semantic_run_reference ON semantic_runs(tenant_id,provider_reference) WHERE provider_reference IS NOT NULL;
