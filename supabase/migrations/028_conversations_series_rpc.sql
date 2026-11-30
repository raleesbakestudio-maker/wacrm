-- Migration 028: Fast SQL aggregation for Conversations Over Time chart
-- Avoids PostgREST's 1,000-row default limit that truncated recent days' messages.
CREATE OR REPLACE FUNCTION get_conversations_series(
  p_start TIMESTAMPTZ,
  p_tz TEXT DEFAULT 'Asia/Kolkata'
)
RETURNS TABLE(day TEXT, incoming BIGINT, outgoing BIGINT)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT
    to_char(created_at AT TIME ZONE p_tz, 'YYYY-MM-DD') AS day,
    COUNT(*) FILTER (WHERE sender_type = 'customer') AS incoming,
    COUNT(*) FILTER (WHERE sender_type <> 'customer') AS outgoing
  FROM messages
  WHERE created_at >= p_start
  GROUP BY 1
  ORDER BY 1 ASC;
$$;
