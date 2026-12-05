// A recovery decision applies only to the captured content version it evaluated.
export const recoveryJoin = ` LEFT JOIN historical_recovery_items recovery ON recovery.tenant_id=m.tenant_id
  AND recovery.mention_id=m.id AND recovery.content_hash=m.content_hash `;
export const processingStage = `CASE WHEN m.status='dismissed' THEN 'dismissed'
  WHEN m.classification_status='completed' THEN 'completed'
  WHEN recovery.state='ineligible' THEN 'ineligible'
  WHEN recovery.state='review' THEN 'evidence'
  WHEN recovery.state='failed' OR (recovery.state IS NULL AND m.classification_status='failed') THEN 'failed'
  ELSE 'pending' END `;
