-- 125: Change the steps of a campaign while it runs.
-- Run in the Supabase SQL Editor. Idempotent. Needs 089 (thread_mode) and
-- 095 (linkedin_wait_days) on campaign_steps.
--
-- Why: people part-way through a campaign keep their place as a step
-- number (campaign_contacts.current_step_order). Adding, removing or
-- moving a step changes what every number means, so until now the steps
-- of a launched campaign were frozen.
--
-- apply_live_sequence() rewrites the steps and moves everyone's place in
-- one transaction, while holding the campaign row, so the sender never
-- sees new steps with old places or the other way round. The server works
-- out the moves (old place -> new place) and passes them in:
--   p_idle_map      for people waiting for their next step
--   p_inflight_map  for people whose current step is being sent right now
--                   (active, no next_send_at, not waiting on a task or
--                   webhook): that step counts as already received.
-- p_expected_step_ids is the step list the server read before working out
-- the moves. If the steps changed in between, nothing is written and the
-- function raises sequence_changed, so the editor can reload.
--
-- Returns how many people were moved.

CREATE OR REPLACE FUNCTION apply_live_sequence(
  p_campaign_id       uuid,
  p_expected_step_ids uuid[],
  p_steps             jsonb,
  p_idle_map          jsonb,
  p_inflight_map      jsonb
) RETURNS integer AS $$
DECLARE
  v_current uuid[];
  v_keep    uuid[];
  v_elem    jsonb;
  v_moved   integer := 0;
BEGIN
  PERFORM 1 FROM campaigns WHERE id = p_campaign_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'campaign_not_found';
  END IF;

  SELECT coalesce(array_agg(id ORDER BY step_order, id), '{}')
    INTO v_current
    FROM campaign_steps
   WHERE campaign_id = p_campaign_id;

  IF v_current IS DISTINCT FROM coalesce(p_expected_step_ids, '{}') THEN
    RAISE EXCEPTION 'sequence_changed';
  END IF;

  v_keep := ARRAY(
    SELECT (e->>'id')::uuid
      FROM jsonb_array_elements(p_steps) e
     WHERE coalesce(e->>'id', '') <> ''
  );

  IF EXISTS (SELECT 1 FROM unnest(v_keep) k WHERE NOT (k = ANY (v_current))) THEN
    RAISE EXCEPTION 'unknown_step';
  END IF;

  DELETE FROM campaign_steps
   WHERE campaign_id = p_campaign_id
     AND NOT (id = ANY (v_keep));

  FOR v_elem IN SELECT e FROM jsonb_array_elements(p_steps) e LOOP
    IF coalesce(v_elem->>'id', '') <> '' THEN
      UPDATE campaign_steps s
         SET (step_order, step_type, subject, subject_b, body_html, body_html_b, body_text,
              delay_days, delay_hours, delay_minutes, skip_if_replied,
              condition_field, condition_operator, condition_value,
              true_branch_step, false_branch_step, webhook_event, webhook_timeout_hours,
              linkedin_note, thread_mode, linkedin_wait_days, updated_at)
           = (SELECT r.step_order, r.step_type, r.subject, r.subject_b, r.body_html, r.body_html_b, r.body_text,
                     r.delay_days, r.delay_hours, r.delay_minutes, r.skip_if_replied,
                     r.condition_field, r.condition_operator, r.condition_value,
                     r.true_branch_step, r.false_branch_step, r.webhook_event, r.webhook_timeout_hours,
                     r.linkedin_note, r.thread_mode, r.linkedin_wait_days, now()
                FROM jsonb_populate_record(s, v_elem - 'id' - 'campaign_id') r)
       WHERE s.id = (v_elem->>'id')::uuid
         AND s.campaign_id = p_campaign_id;
    ELSE
      INSERT INTO campaign_steps (
        campaign_id, step_order, step_type, subject, subject_b, body_html, body_html_b, body_text,
        delay_days, delay_hours, delay_minutes, skip_if_replied,
        condition_field, condition_operator, condition_value,
        true_branch_step, false_branch_step, webhook_event, webhook_timeout_hours,
        linkedin_note, thread_mode, linkedin_wait_days
      )
      SELECT p_campaign_id, r.step_order, coalesce(r.step_type, 'email'), r.subject, r.subject_b,
             r.body_html, r.body_html_b, r.body_text,
             coalesce(r.delay_days, 0), coalesce(r.delay_hours, 0), coalesce(r.delay_minutes, 0),
             coalesce(r.skip_if_replied, true),
             r.condition_field, r.condition_operator, r.condition_value,
             r.true_branch_step, r.false_branch_step, r.webhook_event, coalesce(r.webhook_timeout_hours, 72),
             r.linkedin_note, r.thread_mode, r.linkedin_wait_days
        FROM jsonb_populate_record(NULL::campaign_steps, v_elem - 'id' - 'campaign_id') r;
    END IF;
  END LOOP;

  -- One statement, evaluated on each row as it is locked, so a send that
  -- claims a person while this runs is seen as in flight, not as waiting.
  WITH moved AS (
    UPDATE campaign_contacts cc
       SET current_step_order = CASE
             WHEN cc.status = 'active'
              AND cc.next_send_at IS NULL
              AND cc.waiting_for_webhook IS NULL
              AND cc.waiting_for_task_id IS NULL
             THEN coalesce((p_inflight_map->>cc.current_step_order::text)::integer, cc.current_step_order)
             ELSE coalesce((p_idle_map->>cc.current_step_order::text)::integer, cc.current_step_order)
           END
     WHERE cc.campaign_id = p_campaign_id
       AND cc.status IN ('pending', 'active', 'paused', 'error')
       AND cc.current_step_order IS DISTINCT FROM CASE
             WHEN cc.status = 'active'
              AND cc.next_send_at IS NULL
              AND cc.waiting_for_webhook IS NULL
              AND cc.waiting_for_task_id IS NULL
             THEN coalesce((p_inflight_map->>cc.current_step_order::text)::integer, cc.current_step_order)
             ELSE coalesce((p_idle_map->>cc.current_step_order::text)::integer, cc.current_step_order)
           END
    RETURNING 1
  )
  SELECT count(*) INTO v_moved FROM moved;

  RETURN v_moved;
END;
$$ LANGUAGE plpgsql;

-- Server-only, as every function since 084.
DO $$
DECLARE
  v_sig  text := 'apply_live_sequence(uuid, uuid[], jsonb, jsonb, jsonb)';
  v_role text;
BEGIN
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', v_sig);
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', v_sig, v_role);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);
  END IF;
END $$;
