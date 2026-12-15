-- Migration 034: Low-token Gemini AI Agent settings + conversation pause window

CREATE TABLE IF NOT EXISTS public.ai_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL UNIQUE REFERENCES public.accounts(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  gemini_api_key TEXT,
  model TEXT NOT NULL DEFAULT 'gemini-2.5-flash-lite',
  system_prompt TEXT NOT NULL DEFAULT '',
  max_output_tokens INTEGER NOT NULL DEFAULT 200,
  auto_pause_on_agent_reply BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS ai_paused_until TIMESTAMPTZ;

ALTER TABLE public.ai_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_settings_select ON public.ai_settings;
CREATE POLICY ai_settings_select ON public.ai_settings
  FOR SELECT USING (public.is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS ai_settings_insert ON public.ai_settings;
CREATE POLICY ai_settings_insert ON public.ai_settings
  FOR INSERT WITH CHECK (public.is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS ai_settings_update ON public.ai_settings;
CREATE POLICY ai_settings_update ON public.ai_settings
  FOR UPDATE USING (public.is_account_member(account_id, 'admin'))
  WITH CHECK (public.is_account_member(account_id, 'admin'));
