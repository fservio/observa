// All SQL is static. Never interpolate user input into a query.
export const CLOSE = `UPDATE sentinel_alerts AS a SET closed_at=CURRENT_TIMESTAMP
 WHERE a.tenant_id=? AND a.closed_at IS NULL AND NOT EXISTS (
 SELECT 1 FROM sentinel_candidates c WHERE c.tenant_id=a.tenant_id AND c.case_id=a.case_id AND c.kind=a.kind
 AND (?2=1 OR c.kind NOT LIKE 'pressure_recorded_%'))`;
export const OPEN = `INSERT INTO sentinel_alerts(id,tenant_id,case_id,kind,priority,evidence_json)
 SELECT lower(hex(randomblob(16))),c.tenant_id,c.case_id,c.kind,c.priority,c.evidence_json
 FROM sentinel_candidates c WHERE c.tenant_id=? AND (?2=1 OR c.kind NOT LIKE 'pressure_recorded_%')
 AND NOT EXISTS (SELECT 1 FROM bootstrap_origin b JOIN cases h ON h.id=b.destination_id AND h.tenant_id=b.tenant_id
   WHERE b.tenant_id=c.tenant_id AND b.entity='cases' AND b.destination_id=c.case_id
     AND datetime(h.updated_at)<=datetime(b.imported_at))
 AND NOT EXISTS (
 SELECT 1 FROM sentinel_alerts a WHERE a.tenant_id=c.tenant_id AND a.case_id=c.case_id AND a.kind=c.kind AND a.closed_at IS NULL)
 ON CONFLICT(tenant_id,case_id,kind) WHERE closed_at IS NULL DO NOTHING`;
export const SCAN = `INSERT INTO sentinel_scan_state(tenant_id,completed_at)
 VALUES (?,CURRENT_TIMESTAMP) ON CONFLICT(tenant_id) DO UPDATE SET completed_at=excluded.completed_at`;
// Current role and assignment are read from the database, not supplied by the browser.
// Admins and directors see tenant alerts; operators/technicians see assigned cases only.
export const VISIBLE = `FROM sentinel_alerts a JOIN cases c ON c.id=a.case_id AND c.tenant_id=a.tenant_id
 JOIN users u ON u.tenant_id=a.tenant_id AND u.id=? AND u.status='active'
 JOIN tenants t ON t.id=a.tenant_id AND t.status='active'
 LEFT JOIN sentinel_receipts r ON r.tenant_id=a.tenant_id AND r.alert_id=a.id AND r.user_id=u.id
 WHERE a.tenant_id=? AND a.closed_at IS NULL
 AND (u.role IN ('platform_admin','tenant_admin','director')
      OR (u.role IN ('operator','technician') AND c.assigned_to=u.id))`;
export const LIST = `SELECT a.id,a.case_id,a.kind,a.priority,a.opened_at,
 json_extract(a.evidence_json, '$.slaDueAt') AS sla_due_at,
 json_extract(a.evidence_json, '$.lastMentionAt') AS signal_at,
 c.title,c.municipality,r.acknowledged_at ${VISIBLE}
 ORDER BY (r.acknowledged_at IS NOT NULL),a.priority,a.opened_at DESC,a.id LIMIT 50`;
export const COUNT = `SELECT COUNT(*) AS total ${VISIBLE} AND r.acknowledged_at IS NULL`;
export const ACK = `INSERT INTO sentinel_receipts(tenant_id,alert_id,user_id)
 SELECT a.tenant_id,a.id,u.id ${VISIBLE} AND a.id=?
 ON CONFLICT(tenant_id,alert_id,user_id) DO NOTHING`;
export const RECEIPT = `SELECT r.acknowledged_at ${VISIBLE} AND a.id=?`;
