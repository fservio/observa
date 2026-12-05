-- Observations contain counts and timings only. No URL, text, actor, IP or browser identifier.
CREATE TABLE runtime_monitoring_epoch (id INTEGER PRIMARY KEY CHECK(id=1), started_ms INTEGER NOT NULL);
INSERT INTO runtime_monitoring_epoch VALUES(1, CAST(unixepoch('subsec')*1000 AS INTEGER));
CREATE TABLE scheduler_observations (
  tenant_id TEXT NOT NULL REFERENCES tenants(id), tick_ms INTEGER NOT NULL, success INTEGER NOT NULL CHECK(success IN (0,1)),
  elapsed_ms INTEGER NOT NULL CHECK(elapsed_ms>=0), failed_steps TEXT NOT NULL,
  PRIMARY KEY(tenant_id,tick_ms)
);
CREATE INDEX scheduler_observation_retention ON scheduler_observations(tick_ms);
CREATE TABLE runtime_histograms (
  tenant_id TEXT NOT NULL REFERENCES tenants(id), hour_ms INTEGER NOT NULL,
  metric TEXT NOT NULL CHECK(metric IN ('api_read','api_read_5xx','lcp')), bucket_ms INTEGER NOT NULL,
  samples INTEGER NOT NULL CHECK(samples>0), PRIMARY KEY(tenant_id,hour_ms,metric,bucket_ms)
);
CREATE INDEX runtime_histogram_retention ON runtime_histograms(hour_ms);
CREATE INDEX instagram_cached_pending ON instagram_backlog(tenant_id,id) WHERE state='pending' AND item_json IS NOT NULL;
