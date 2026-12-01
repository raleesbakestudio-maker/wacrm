-- Migration 029: Dedicated cron_locked_at column on broadcasts
-- Prevents delivery/read webhook count triggers (which bump updated_at) from starving
-- multi-chunk scheduled broadcasts, and allows immediate lock release after a 45s chunk.
ALTER TABLE broadcasts
  ADD COLUMN IF NOT EXISTS cron_locked_at TIMESTAMPTZ;
