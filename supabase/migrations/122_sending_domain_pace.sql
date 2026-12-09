-- 122: Sending-domain pace. A gap and a daily cap shared by every mailbox
-- on one sending domain.
-- Run in the Supabase SQL Editor. Idempotent. Needs 089 (sending pace).
--
-- Why: each mailbox already waits a random gap between its own sends (089).
-- But three mailboxes on acme.com each sending every 2-5 minutes is still
-- acme.com sending roughly once a minute, and receiving providers judge
-- the domain as well as the address. A burst from one domain is flagged
-- however politely each mailbox behaves.
--
-- 1. user_settings gets four columns:
--      domain_pace_enabled     on by default
--      domain_gap_min_seconds  60   shortest wait between two campaign
--      domain_gap_max_seconds  180  emails from the same sending domain;
--                                   a random value in between each time
--      domain_daily_limit      150  most campaign emails per sending domain
--                                   per day (UTC); 0 means no cap
--
-- 2. sending_domain_pace: one row per account and sending domain, holding
--    when the domain may send next and how many it has sent today.
--
-- 3. reserve_warmup_send, the lock every campaign send already takes on
--    its mailbox, now also takes the domain's row and enforces both. Two
--    mailboxes on one domain racing each other cannot both get through
--    inside the gap. refund_warmup_send gives the domain's gap and count
--    back when the send did not happen.
--
-- Consumer domains (gmail.com, outlook.com and the like) are exempt: they
-- are not one sender, and their reputation is per address.
-- Warm-up network mail and replies from the inbox do not go through this
-- lock, so they are neither slowed nor counted.

ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS domain_pace_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS domain_gap_min_seconds integer NOT NULL DEFAULT 60;
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS domain_gap_max_seconds integer NOT NULL DEFAULT 180;
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS domain_daily_limit integer NOT NULL DEFAULT 150;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_settings_domain_gap_check') THEN
    ALTER TABLE user_settings
      ADD CONSTRAINT user_settings_domain_gap_check
      CHECK (domain_gap_min_seconds >= 0
             AND domain_gap_max_seconds >= domain_gap_min_seconds
             AND domain_gap_max_seconds <= 3600);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_settings_domain_daily_limit_check') THEN
    ALTER TABLE user_settings
      ADD CONSTRAINT user_settings_domain_daily_limit_check
      CHECK (domain_daily_limit >= 0 AND domain_daily_limit <= 100000);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS sending_domain_pace (
  user_id               uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  domain                text NOT NULL,
  next_send_allowed_at  timestamptz,
  day                   date NOT NULL DEFAULT ((now() AT TIME ZONE 'UTC')::date),
  sends_day             integer NOT NULL DEFAULT 0,
  last_account_id       uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, domain)
);

-- Server-only: the send path reads and writes it with the service role.
ALTER TABLE sending_domain_pace ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sending_domain_pace_owner_read ON sending_domain_pace;
CREATE POLICY sending_domain_pace_owner_read ON sending_domain_pace
  FOR SELECT USING (auth.uid() = user_id);

-- Consumer providers: not one sender, so not paced as one.
CREATE OR REPLACE FUNCTION sending_domain_is_consumer(p_domain text)
RETURNS boolean AS $$
  SELECT p_domain IN (
    'gmail.com', 'googlemail.com',
    'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
    'outlook.co.uk', 'hotmail.co.uk', 'live.co.uk',
    'yahoo.com', 'yahoo.co.uk', 'ymail.com',
    'icloud.com', 'me.com', 'mac.com',
    'aol.com', 'proton.me', 'protonmail.com', 'pm.me',
    'gmx.com', 'gmx.net', 'gmx.de', 'mail.com', 'zoho.com', 'yandex.com'
  );
$$ LANGUAGE sql IMMUTABLE;

-- The daily cap, the mailbox gap and the domain gap, taken under row locks.
-- p_limit <= 0 means no daily cap on the mailbox, as before.
-- Lock order is always mailbox, then domain, so two sends cannot deadlock.
CREATE OR REPLACE FUNCTION reserve_warmup_send(p_account_id uuid, p_limit integer)
RETURNS boolean AS $$
DECLARE
  v_current  integer;
  v_min      integer;
  v_max      integer;
  v_next     timestamptz;
  v_gap      integer;
  v_user     uuid;
  v_email    text;
  v_domain   text;
  v_enabled  boolean;
  v_dmin     integer;
  v_dmax     integer;
  v_dcap     integer;
  v_dnext    timestamptz;
  v_dday     date;
  v_dsends   integer;
  v_dgap     integer;
  v_today    date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  SELECT sends_today,
         GREATEST(COALESCE(send_gap_min_seconds, 0), 0),
         GREATEST(COALESCE(send_gap_max_seconds, 0), 0),
         next_send_allowed_at,
         user_id,
         email_address
    INTO v_current, v_min, v_max, v_next, v_user, v_email
  FROM smtp_accounts
  WHERE id = p_account_id
  FOR UPDATE;

  IF v_current IS NULL THEN
    RETURN false;
  END IF;

  IF p_limit > 0 AND v_current + 1 > p_limit THEN
    RETURN false;
  END IF;

  IF v_next IS NOT NULL AND v_next > now() THEN
    RETURN false;
  END IF;

  -- The sending domain's pace, unless it is switched off or consumer mail.
  v_domain := lower(split_part(COALESCE(v_email, ''), '@', 2));
  SELECT domain_pace_enabled,
         GREATEST(COALESCE(domain_gap_min_seconds, 0), 0),
         GREATEST(COALESCE(domain_gap_max_seconds, 0), 0),
         GREATEST(COALESCE(domain_daily_limit, 0), 0)
    INTO v_enabled, v_dmin, v_dmax, v_dcap
  FROM user_settings
  WHERE user_id = v_user;
  -- No settings row yet means the defaults, which are on.
  IF NOT FOUND THEN
    v_enabled := true; v_dmin := 60; v_dmax := 180; v_dcap := 150;
  END IF;

  IF COALESCE(v_enabled, true) AND v_domain <> '' AND NOT sending_domain_is_consumer(v_domain) THEN
    INSERT INTO sending_domain_pace (user_id, domain)
    VALUES (v_user, v_domain)
    ON CONFLICT (user_id, domain) DO NOTHING;

    SELECT next_send_allowed_at, day, sends_day
      INTO v_dnext, v_dday, v_dsends
    FROM sending_domain_pace
    WHERE user_id = v_user AND domain = v_domain
    FOR UPDATE;

    IF v_dday IS DISTINCT FROM v_today THEN
      v_dsends := 0;
    END IF;

    IF v_dnext IS NOT NULL AND v_dnext > now() THEN
      RETURN false;
    END IF;

    IF v_dcap > 0 AND v_dsends + 1 > v_dcap THEN
      RETURN false;
    END IF;

    IF v_dmax < v_dmin THEN
      v_dmax := v_dmin;
    END IF;
    v_dgap := v_dmin + floor(random() * (v_dmax - v_dmin + 1))::integer;

    UPDATE sending_domain_pace
    SET next_send_allowed_at = CASE WHEN v_dgap > 0
                                    THEN now() + make_interval(secs => v_dgap)
                                    ELSE NULL END,
        day = v_today,
        sends_day = v_dsends + 1,
        last_account_id = p_account_id,
        updated_at = now()
    WHERE user_id = v_user AND domain = v_domain;
  END IF;

  IF v_max < v_min THEN
    v_max := v_min;
  END IF;
  v_gap := v_min + floor(random() * (v_max - v_min + 1))::integer;

  UPDATE smtp_accounts
  SET sends_today = sends_today + 1,
      next_send_allowed_at = CASE WHEN v_gap > 0
                                  THEN now() + make_interval(secs => v_gap)
                                  ELSE NULL END
  WHERE id = p_account_id;

  RETURN true;
END;
$$ LANGUAGE plpgsql;

-- A reserved send that did not happen gives back its slot and its gap,
-- on the mailbox and, when this mailbox took it last, on its domain.
CREATE OR REPLACE FUNCTION refund_warmup_send(p_account_id uuid)
RETURNS void AS $$
DECLARE
  v_user   uuid;
  v_domain text;
BEGIN
  UPDATE smtp_accounts
  SET sends_today = GREATEST(sends_today - 1, 0),
      next_send_allowed_at = NULL
  WHERE id = p_account_id
  RETURNING user_id, lower(split_part(COALESCE(email_address, ''), '@', 2))
    INTO v_user, v_domain;

  IF v_user IS NULL OR v_domain = '' THEN
    RETURN;
  END IF;

  UPDATE sending_domain_pace
  SET sends_day = GREATEST(sends_day - 1, 0),
      next_send_allowed_at = NULL,
      updated_at = now()
  WHERE user_id = v_user
    AND domain = v_domain
    AND last_account_id = p_account_id
    AND day = (now() AT TIME ZONE 'UTC')::date;
END;
$$ LANGUAGE plpgsql;

-- Server-only, as every function since 084.
DO $$
DECLARE
  v_sig  text;
  v_role text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'reserve_warmup_send(uuid, integer)',
    'refund_warmup_send(uuid)',
    'sending_domain_is_consumer(text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', v_sig);
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', v_sig, v_role);
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);
    END IF;
  END LOOP;
END $$;
