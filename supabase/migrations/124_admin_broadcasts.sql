-- 124: Admin broadcasts - email every account (or a group of them) from the
-- admin backend - and the account's switch to turn product updates off.
-- Run in the Supabase SQL Editor. Idempotent. Needs nothing newer than 123.
--
-- admin_broadcasts: one row per broadcast the owners send: what it said,
-- who it went to (everyone, paying, trialing, free, or lapsed accounts),
-- whether it is a product update (people can turn those off) or a service
-- notice (always sent), and how far the sending got. Server only.
--
-- user_settings.product_updates: on by default. Off, the account gets no
-- product-update broadcasts; service notices still reach it.

CREATE TABLE IF NOT EXISTS admin_broadcasts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject text NOT NULL,
  body text NOT NULL,
  audience text NOT NULL DEFAULT 'everyone',
  kind text NOT NULL DEFAULT 'update',
  status text NOT NULL DEFAULT 'sending',
  recipients integer NOT NULL DEFAULT 0,
  sent integer NOT NULL DEFAULT 0,
  failed integer NOT NULL DEFAULT 0,
  skipped integer NOT NULL DEFAULT 0,
  sent_by text NOT NULL,
  from_address text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_admin_broadcasts_created ON admin_broadcasts(created_at DESC);
ALTER TABLE admin_broadcasts ENABLE ROW LEVEL SECURITY;

-- Server only: RLS on with no policies, and no grants to the client roles.
DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format('REVOKE ALL ON TABLE admin_broadcasts FROM %I', v_role);
    END IF;
  END LOOP;
END $$;

ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS product_updates boolean NOT NULL DEFAULT true;
