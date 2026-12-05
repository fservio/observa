-- Keep the recovery cap cumulative across the model change.
DROP VIEW historical_recovery_exposure;
CREATE VIEW historical_recovery_exposure AS
  SELECT COALESCE(SUM(i.cents),0) AS cents FROM finops_monthly_items i
  JOIN finops_meter_entries m ON i.id='meter:'||m.id AND i.tenant_id=m.tenant_id
  WHERE m.price_version IN ('obs027b-gpt54mini-standard','obs027b-openai-terra-standard-2026-12-04');

UPDATE ai_core_tenant_settings
SET routine_model='gpt-6.1-terra', strategic_model='gpt-6.1-terra', updated_at=CURRENT_TIMESTAMP
WHERE routine_model<>'gpt-6.1-terra' OR strategic_model<>'gpt-6.1-terra';

UPDATE tenant_ai_settings SET model='gpt-6.1-terra', updated_at=CURRENT_TIMESTAMP
WHERE model<>'gpt-6.1-terra';
