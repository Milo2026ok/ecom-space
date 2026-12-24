-- 0013: Scoped AI assistant tokens (patrol / proposer / executor) and two-phase approval execution metadata.
-- Stage 1 backend upgrade.
-- Note: SQLite ALTER TABLE ADD COLUMN runs once per database (D1 applies each migration once), matching 0011.

-- 1) Three independent scoped AI tokens (isolated from legacy AI_OPS_TOKEN / store_settings.ai_ops_token)
CREATE TABLE IF NOT EXISTS ai_scoped_tokens (
  scope TEXT PRIMARY KEY CHECK (scope IN ('patrol', 'proposer', 'executor')),
  token_prefix TEXT NOT NULL,
  salt TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_at TEXT
);

-- 2) Execution tracking columns on store_ai_approvals (non-destructive; atomic claim uses executed_by)
ALTER TABLE store_ai_approvals ADD COLUMN executed_by TEXT;
ALTER TABLE store_ai_approvals ADD COLUMN executed_at TEXT;

CREATE INDEX IF NOT EXISTS idx_store_ai_approvals_exec_status
  ON store_ai_approvals(status, executed_by, updated_at DESC);
