-- Migration 033: Staff Round-Robin lead assignment for WaCRM

-- 1. Account Round-Robin state
ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS round_robin_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS last_round_robin_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL;

-- 2. Staff eligibility for Round-Robin
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS round_robin_eligible BOOLEAN NOT NULL DEFAULT TRUE;

-- 3. Index for "Assigned to Me" / Staff inbox filtering
CREATE INDEX IF NOT EXISTS idx_conversations_account_assigned
  ON public.conversations (account_id, assigned_agent_id);

-- 4. Atomic Round-Robin RPC: locks the account row, picks the next eligible agent, updates pointer
CREATE OR REPLACE FUNCTION public.claim_next_round_robin_agent(p_account_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_enabled BOOLEAN;
  v_last_user_id UUID;
  v_agents UUID[];
  v_idx INT;
  v_next_user_id UUID;
BEGIN
  SELECT round_robin_enabled, last_round_robin_user_id
  INTO v_enabled, v_last_user_id
  FROM public.accounts
  WHERE id = p_account_id
  FOR UPDATE;

  IF NOT FOUND OR NOT v_enabled THEN
    RETURN NULL;
  END IF;

  SELECT ARRAY(
    SELECT p.user_id
    FROM public.profiles p
    WHERE p.account_id = p_account_id
      AND p.round_robin_eligible = TRUE
      AND p.account_role IN ('owner', 'admin', 'agent')
    ORDER BY p.created_at ASC, p.user_id ASC
  ) INTO v_agents;

  IF v_agents IS NULL OR array_length(v_agents, 1) IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_last_user_id IS NULL THEN
    v_next_user_id := v_agents[1];
  ELSE
    v_idx := array_position(v_agents, v_last_user_id);
    IF v_idx IS NULL OR v_idx >= array_length(v_agents, 1) THEN
      v_next_user_id := v_agents[1];
    ELSE
      v_next_user_id := v_agents[v_idx + 1];
    END IF;
  END IF;

  UPDATE public.accounts
  SET last_round_robin_user_id = v_next_user_id
  WHERE id = p_account_id;

  RETURN v_next_user_id;
END;
$$;

ALTER FUNCTION public.claim_next_round_robin_agent(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_next_round_robin_agent(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_next_round_robin_agent(UUID) FROM anon;
REVOKE ALL ON FUNCTION public.claim_next_round_robin_agent(UUID) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.claim_next_round_robin_agent(UUID) TO service_role;
