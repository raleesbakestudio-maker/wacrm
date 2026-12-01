-- Migration 030: Add resume_at to flow_runs for long (>15s) node delays (minutes / hours)
ALTER TABLE flow_runs
  ADD COLUMN IF NOT EXISTS resume_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_flow_runs_resume_at
  ON flow_runs (resume_at)
  WHERE status = 'active' AND resume_at IS NOT NULL;
