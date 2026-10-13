ALTER TABLE sources ADD COLUMN deleted_at TEXT;
CREATE INDEX idx_sources_catalog ON sources(tenant_id, deleted_at, status);
CREATE TRIGGER sources_keep_deleted_paused
BEFORE UPDATE OF status ON sources
WHEN OLD.deleted_at IS NOT NULL AND NEW.status <> 'paused'
BEGIN SELECT RAISE(ABORT, 'Fonte excluída não pode ser reativada.'); END;
