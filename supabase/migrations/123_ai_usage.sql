-- 123: AI usage log for the admin Costs and System pages.
-- Run in the Supabase SQL Editor. Idempotent. Needs nothing newer than 100.
--
-- Why: every AI feature (reply reading, drafts, sequences, first lines,
-- signals) calls a model, and until now nothing recorded those calls. The
-- owners could not see how many calls were made a day against the free
-- tier's allowance, which features use the most, which accounts drive it,
-- or how often the model fails and the app falls back to rules.
--
-- ai_usage: one row per AI call - the account it was for (when known), the
-- feature, provider and model, tokens in and out, what it cost at the
-- AI_USD_PER_MTOK_IN / AI_USD_PER_MTOK_OUT rates (zero on a free model),
-- how long it took, and whether it worked. Server only.

CREATE TABLE IF NOT EXISTS ai_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid,
  feature text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL DEFAULT '',
  ok boolean NOT NULL DEFAULT true,
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  cost_usd numeric(12,6) NOT NULL DEFAULT 0,
  duration_ms integer NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage(created_at);
CREATE INDEX IF NOT EXISTS idx_ai_usage_user_created ON ai_usage(user_id, created_at);
ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY;

-- Server only: RLS on with no policies, and no grants to the client roles.
DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format('REVOKE ALL ON TABLE ai_usage FROM %I', v_role);
    END IF;
  END LOOP;
END $$;
