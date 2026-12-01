-- Migration 031: Default flow fallback policy to 'ignore' so voice/text replies
-- do not repeatedly re-send button messages.
UPDATE flows
SET fallback_policy = jsonb_set(
  COALESCE(fallback_policy, '{}'::jsonb),
  '{on_unknown_reply}',
  '"ignore"'::jsonb
);
