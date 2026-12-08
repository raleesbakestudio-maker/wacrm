-- Migration 032: Atomic recipient claiming ('sending' status) and unique (broadcast_id, contact_id)
-- Guarantees that even if browser + cron or multiple workers overlap on a large broadcast,
-- each recipient row can only be claimed once ('pending' -> 'sending') before calling Meta API.

-- 1. Replace the status CHECK constraint to allow 'sending'
DO $$
DECLARE
  cname TEXT;
BEGIN
  SELECT con.conname INTO cname
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'broadcast_recipients'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) LIKE '%status%';

  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.broadcast_recipients DROP CONSTRAINT %I', cname);
  END IF;
END $$;

ALTER TABLE public.broadcast_recipients
  ADD CONSTRAINT broadcast_recipients_status_check
  CHECK (status IN ('pending', 'sending', 'sent', 'delivered', 'read', 'replied', 'failed'));

-- 2. Remove any historical duplicate (broadcast_id, contact_id) rows (keep the most progressed / latest)
DELETE FROM public.broadcast_recipients a
USING public.broadcast_recipients b
WHERE a.broadcast_id = b.broadcast_id
  AND a.contact_id = b.contact_id
  AND a.id <> b.id
  AND (
    (CASE a.status WHEN 'replied' THEN 5 WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'sent' THEN 2 WHEN 'sending' THEN 1 ELSE 0 END)
    <
    (CASE b.status WHEN 'replied' THEN 5 WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'sent' THEN 2 WHEN 'sending' THEN 1 ELSE 0 END)
    OR (
      (CASE a.status WHEN 'replied' THEN 5 WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'sent' THEN 2 WHEN 'sending' THEN 1 ELSE 0 END)
      =
      (CASE b.status WHEN 'replied' THEN 5 WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'sent' THEN 2 WHEN 'sending' THEN 1 ELSE 0 END)
      AND a.ctid < b.ctid
    )
  );

-- 3. Enforce unique (broadcast_id, contact_id) at the DB level
CREATE UNIQUE INDEX IF NOT EXISTS idx_broadcast_recipients_unique_contact
  ON public.broadcast_recipients (broadcast_id, contact_id);
