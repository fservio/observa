CREATE TABLE IF NOT EXISTS shield_rate_windows (
  scope_key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL CHECK(attempts >= 1),
  PRIMARY KEY(scope_key, window_start)
);
CREATE INDEX IF NOT EXISTS shield_rate_expiry_idx ON shield_rate_windows(expires_at);
-- Scheduled retention: DELETE FROM shield_rate_windows WHERE expires_at < ?;
-- Bind epoch seconds; run with bounded batches and separately from collection cron.


CREATE TABLE shield_bootstrap_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  initialized_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO shield_bootstrap_state (singleton) SELECT 1 WHERE EXISTS (SELECT 1 FROM users);
