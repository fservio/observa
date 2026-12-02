CREATE TABLE sentinel_alerts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('severity_p1','severity_p2','sla_due','sla_breached','pressure_recorded_alert','pressure_recorded_crisis')),
  priority INTEGER NOT NULL CHECK(priority BETWEEN 1 AND 4),
  opened_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_at TEXT,
  evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
  UNIQUE(tenant_id,id)
);
CREATE UNIQUE INDEX sentinel_one_active_episode ON sentinel_alerts(tenant_id,case_id,kind) WHERE closed_at IS NULL;
CREATE INDEX sentinel_inbox ON sentinel_alerts(tenant_id,closed_at,priority,opened_at,id);
CREATE TABLE sentinel_receipts (
  tenant_id TEXT NOT NULL,
  alert_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  acknowledged_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(tenant_id,alert_id,user_id),
  FOREIGN KEY(tenant_id,alert_id) REFERENCES sentinel_alerts(tenant_id,id)
);
CREATE TABLE sentinel_scan_state (
  tenant_id TEXT PRIMARY KEY,
  completed_at TEXT NOT NULL
);
-- A single case scan avoids a compound SELECT that exceeds D1's local limit.
-- Stored pressure is a staging-only candidate, never an operational confirmation.
CREATE VIEW sentinel_candidates AS
WITH rules(kind,priority) AS (VALUES
  ('severity_p1',1), ('severity_p2',2),
  ('sla_due',2), ('sla_breached',1),
  ('pressure_recorded_alert',2), ('pressure_recorded_crisis',1)
)
SELECT c.tenant_id,c.id AS case_id,r.kind,r.priority,
  CASE
    WHEN r.kind IN ('severity_p1','severity_p2')
      THEN json_object('severity',c.severity,'caseVersion',c.version)
    WHEN r.kind IN ('sla_due','sla_breached')
      THEN json_object('slaDueAt',c.sla_due_at,'caseVersion',c.version)
    ELSE json_object('pressureLevel',c.pressure_level,'pressureScore',c.pressure_score,
                     'lastMentionAt',c.last_mention_at,'caseVersion',c.version)
  END AS evidence_json
FROM cases c
JOIN tenants t ON t.id=c.tenant_id
CROSS JOIN rules r
WHERE t.status='active' AND c.merged_into IS NULL
  AND c.status IN ('open','monitoring','awaiting_information','responded')
  AND CASE r.kind
    WHEN 'severity_p1' THEN c.severity='P1'
    WHEN 'severity_p2' THEN c.severity='P2'
    WHEN 'sla_due' THEN c.first_response_at IS NULL AND c.status<>'responded'
      AND datetime(c.sla_due_at)>datetime('now') AND datetime(c.sla_due_at)<=datetime('now','+30 minutes')
    WHEN 'sla_breached' THEN c.first_response_at IS NULL AND c.status<>'responded'
      AND datetime(c.sla_due_at)<=datetime('now')
    WHEN 'pressure_recorded_alert' THEN c.pressure_level='alert'
      AND datetime(c.last_mention_at) BETWEEN datetime('now','-6 hours') AND datetime('now')
    WHEN 'pressure_recorded_crisis' THEN c.pressure_level='crisis'
      AND datetime(c.last_mention_at) BETWEEN datetime('now','-6 hours') AND datetime('now')
  END;
