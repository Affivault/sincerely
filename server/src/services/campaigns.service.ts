import { REPLY_CHECK_CAMPAIGN_NAME, normalizeSendLights, DEFAULT_SEND_LIGHTS, emptyCampaignLaunchMessage } from '@lemlist/shared';
import { supabaseAdmin } from '../config/supabase.js';
import { AppError } from '../middleware/error.middleware.js';
import { getPagination, formatPaginatedResponse } from '../utils/pagination.js';
import { fireEvent } from './webhook.service.js';
import { processDueSteps } from './sequence.service.js';
import { closeChannelTasksForCampaign } from './channel-tasks.service.js';
import { settingsService } from './settings.service.js';
import { readinessService } from './readiness.service.js';
import { getCampaignPool, setCampaignPool } from './sse.service.js';
import { extractTags, TAG_LABELS, TAG_SOURCE_FIELD, SENDER_TAGS, LINK_TAGS, launchGate, normalizeBlackoutDates } from '@lemlist/shared';
import type { PersonalizationAudit, PersonalizationTag, TimezoneCoverage } from '@lemlist/shared';
import { fetchAllPages } from '../utils/batch.js';

/**
 * Columns a client may write to a campaign.
 *
 * `create` and `update` used to forward the request body straight to
 * Postgres. `user_id` is a column on this table, so a crafted PUT could set
 * it to somebody else's id and hand them the campaign — mailbox binding,
 * audience and all — while removing it from the owner's account. Same shape
 * of hole as the one closed on contacts and campaign steps. Anything not
 * named here is dropped: id, user_id, timestamps, computed counters.
 */
export const UPDATABLE_CAMPAIGN_FIELDS = new Set([
  'name', 'smtp_account_id', 'scheduled_at', 'timezone',
  'send_window_start', 'send_window_end', 'send_days',
  'dcs_threshold', 'daily_limit',
  'delay_between_emails', 'delay_between_emails_min', 'delay_between_emails_max',
  'stop_on_reply', 'ab_auto_promote', 'send_in_recipient_timezone', 'track_opens', 'track_clicks', 'include_unsubscribe',
  'blackout_dates', 'send_lights',
]);

/*
 * `status` is lifecycle, driven by launch/pause/resume — never by a form
 * post. It used to be on the update list, which meant a PUT of
 * { status: 'running' } to a draft started it without a single launch
 * check: no steps, no contacts, no mailbox and no readiness gate.
 */
const CREATABLE_CAMPAIGN_FIELDS = UPDATABLE_CAMPAIGN_FIELDS;

function pickCampaignFields(input: any, allowed: Set<string>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(input || {})) {
    if (allowed.has(key)) out[key] = value;
  }
  // Stored clean, so the sequence engine never has to wonder what a
  // malformed entry meant (shared/blackout).
  if ('blackout_dates' in out) out.blackout_dates = normalizeBlackoutDates(out.blackout_dates);
  return out;
}

/**
 * A campaign write that may name blackout_dates against a database without
 * 091. The closed days are the one field a not-yet-migrated database can
 * live without - the account's list is the main one - so the write goes
 * through without them rather than failing the whole save.
 */
async function writeCampaign<T>(
  fields: Record<string, any>,
  run: (fields: Record<string, any>) => PromiseLike<{ data: T | null; error: { message: string } | null }>,
): Promise<{ data: T | null; error: { message: string } | null }> {
  if ('send_lights' in fields) {
    // Only the three lights, or null for "no gate"; anything else is dropped.
    const lights = normalizeSendLights(fields.send_lights);
    fields = { ...fields, send_lights: lights && lights.length ? lights : (fields.send_lights === null ? null : DEFAULT_SEND_LIGHTS) };
  }
  let first = await run(fields);
  // Columns from later migrations (091 blackout_dates, 110 send_lights):
  // a database without them still saves everything else.
  for (const col of ['send_lights', 'blackout_dates']) {
    if (first.error && col in fields && new RegExp(col).test(first.error.message)) {
      const { [col]: _dropped, ...rest } = fields;
      fields = rest;
      first = await run(fields);
    }
  }
  return first;
}

interface ListParams {
  page?: number;
  limit?: number;
  status?: string;
  search?: string;
}

/** The parts of a step that are read at send time and nothing else depends on. */
export const LIVE_EDITABLE_STEP_FIELDS = new Set(['subject', 'subject_b', 'body_html', 'body_html_b', 'body_text', 'linkedin_note',
  // When a follow-up goes out, and whether it replies in the thread. Both
  // are read at the moment a contact reaches the step - the wait when the
  // step before it is sent, the mode when it is sent - so a change reaches
  // everybody who has not got that far yet and nobody else.
  'delay_days', 'delay_hours', 'delay_minutes', 'thread_mode',
  // How long a message step waits for a connection: read each time the
  // step comes due, so a change applies to whoever is waiting on it.
  'linkedin_wait_days']);

export function sameValue(a: unknown, b: unknown): boolean {
  if ((a === null || a === undefined || a === '') && (b === null || b === undefined || b === '')) return true;
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  return JSON.stringify(a) === JSON.stringify(b);
}

/*
 * Rates over people, not messages.
 *
 * opened/clicked/replied/bounced from get_campaigns_stats (migration 085)
 * are distinct enrolments, so each rate is "of the people this campaign
 * reached, how many opened / clicked / replied" - someone who replies twice
 * is one reply, and no rate can pass 100%. Bounces are over everyone a send
 * was attempted to, so a refusal at send time (no 'sent' row) still counts.
 * The fallbacks keep the figures sane against a database without 085.
 */
const statRate = (v: number, t: number) => (t === 0 ? 0 : Math.round((v / t) * 100 * 10) / 10);
function withRates(row: any) {
  const n = (v: any) => Number(v) || 0;
  const reached = row.contacts_reached != null ? n(row.contacts_reached) : n(row.sent_count);
  const attempted = row.contacts_attempted != null ? n(row.contacts_attempted) : reached;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(row)) out[k] = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
  return {
    ...out,
    contacts_reached: reached,
    contacts_attempted: attempted,
    paused_contacts: n(row.paused_contacts),
    open_rate: statRate(n(row.opened_count), reached),
    click_rate: statRate(n(row.clicked_count), reached),
    reply_rate: statRate(n(row.replied_count), reached),
    bounce_rate: statRate(n(row.bounced_count), attempted),
  };
}

/**
 * Settings that may change while a campaign is live (scheduled, running or
 * paused).
 *
 * Every one of them is read from the campaign row at the moment an email
 * is sent - the window and days by isWithinSendWindow, the limits and gaps
 * by the reservation calls, the mailbox and tracking by the sender - so a
 * change reaches the next send and nothing already sent. The one setting
 * left out is scheduled_at: a scheduled launch has already stamped its
 * start time on every enrolment.
 */
export const LIVE_CAMPAIGN_FIELDS = new Set([...UPDATABLE_CAMPAIGN_FIELDS].filter((k) => k !== 'scheduled_at'));

/** Fields a finished campaign may still change: labels, nothing that sends. */
const FINISHED_CAMPAIGN_FIELDS = new Set(['name', 'send_lights']);

function sameInstant(a: unknown, b: unknown): boolean {
  if (!a && !b) return true;
  const ta = Date.parse(String(a ?? ''));
  const tb = Date.parse(String(b ?? ''));
  return Number.isFinite(ta) && Number.isFinite(tb) ? ta === tb : sameValue(a, b);
}

/**
 * The part of a campaign form post that may be written at this campaign's
 * stage.
 *
 * Drafts take everything. A live campaign takes LIVE_CAMPAIGN_FIELDS; a
 * finished one only its name and lights. A field outside the allowed set
 * that is sent back unchanged (the builder posts the whole form) is dropped
 * quietly, and one that would really change is refused by name, so nobody
 * believes a change landed when it did not.
 */
export function liveCampaignPatch(existing: Record<string, any>, input: any): Record<string, any> {
  if (!input || typeof input !== 'object') return {};
  if (existing.status === 'draft') return input;
  const allowed = ['scheduled', 'running', 'paused'].includes(existing.status) ? LIVE_CAMPAIGN_FIELDS : FINISHED_CAMPAIGN_FIELDS;
  const out: Record<string, any> = {};
  const refused: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || !UPDATABLE_CAMPAIGN_FIELDS.has(key)) continue;
    if (allowed.has(key)) { out[key] = value; continue; }
    const same = key === 'scheduled_at' ? sameInstant(existing[key], value) : sameValue(existing[key], value);
    if (!same) refused.push(key === 'scheduled_at' ? 'the start time' : key);
  }
  if (refused.length > 0) {
    throw new AppError(
      existing.status === 'completed' || existing.status === 'cancelled'
        ? `This campaign has finished, so only its name can change - not ${refused.join(', ')}.`
        : `A launched campaign cannot change ${refused.join(', ')}. Everything else can be edited while it runs.`,
      400,
    );
  }
  if ('name' in out) {
    const name = String(out.name ?? '').trim();
    if (!name) throw new AppError('A campaign needs a name', 400);
    out.name = name.slice(0, 200);
  }
  if ('send_lights' in out) {
    const lights = normalizeSendLights(out.send_lights);
    if (!lights || lights.length === 0) throw new AppError('Choose at least one light to send to', 400);
    out.send_lights = lights;
  }
  return out;
}

export const campaignsService = {
  /**
   * Verify the campaign belongs to this user before delegating to a sub-resource
   * service (steps/contacts/sender pool) that only filters by campaign_id.
   * Without this, any authenticated user could read/mutate another tenant's
   * campaign data by guessing/enumerating a campaign UUID.
   */
  async assertOwnership(userId: string, campaignId: string): Promise<void> {
    const { data, error } = await supabaseAdmin
      .from('campaigns')
      .select('id')
      .eq('id', campaignId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error && error.code !== '22P02') throw new AppError(error.message, 500);
    if (!data) throw new AppError('Campaign not found', 404);
  },

  /**
   * Like assertOwnership, but also blocks mutating a campaign's step sequence
   * once it's left draft. Contacts mid-sequence track their position via
   * campaign_contacts.current_step_order, a plain array index into the steps
   * list — adding/removing/reordering steps on a running campaign shifts that
   * index out from under in-flight contacts and sends them the wrong step.
   */
  async assertEditableSteps(userId: string, campaignId: string): Promise<void> {
    const { data, error } = await supabaseAdmin
      .from('campaigns')
      .select('id, status')
      .eq('id', campaignId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error && error.code !== '22P02') throw new AppError(error.message, 500);
    if (!data) throw new AppError('Campaign not found', 404);
    if (data.status !== 'draft') {
      throw new AppError('Can only edit steps while the campaign is in draft status', 400);
    }
  },

  /**
   * What may change on a step of a campaign that has already launched.
   *
   * The wording, and nothing else. Everything assertEditableSteps protects -
   * which steps exist, their order, their delays and branches - is what the
   * contacts part-way through the sequence are standing on. The words are
   * not: a step's copy is read at the moment it is sent, so fixing a typo in
   * step 3 changes what the people who have not reached step 3 will get, and
   * nothing else. Every tool people move from lets them do this; being unable
   * to correct a live campaign's spelling without cancelling it was the
   * single worst thing about running one here.
   *
   * Returns the patch to apply. Draft campaigns get the whole input back.
   * Launched ones get only the wording, and a structural field that is sent
   * but unchanged is let through silently so a client may send the whole
   * step back; one that would actually change is refused, by name.
   */
  async editableStepPatch(userId: string, campaignId: string, stepId: string, input: Record<string, any>): Promise<Record<string, any>> {
    const { data: campaign, error } = await supabaseAdmin
      .from('campaigns')
      .select('id, status')
      .eq('id', campaignId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw new AppError(error.message, 500);
    if (!campaign) throw new AppError('Campaign not found', 404);
    if (campaign.status === 'draft') return input;
    if (campaign.status === 'completed' || campaign.status === 'cancelled') {
      throw new AppError('This campaign has finished, so there is nothing left to send with new wording.', 400);
    }

    const { data: step, error: stepErr } = await supabaseAdmin
      .from('campaign_steps')
      .select('*')
      .eq('id', stepId)
      .eq('campaign_id', campaignId)
      .maybeSingle();
    if (stepErr) throw new AppError(stepErr.message, 500);
    if (!step) throw new AppError('Step not found', 404);

    const patch: Record<string, any> = {};
    const refused: string[] = [];
    for (const [key, value] of Object.entries(input || {})) {
      if (value === undefined) continue;
      if (LIVE_EDITABLE_STEP_FIELDS.has(key)) { patch[key] = value; continue; }
      if (key in step && !sameValue(step[key], value)) refused.push(key);
    }
    if (refused.length > 0) {
      throw new AppError(
        `Only the wording and timing of a step can change once a campaign has launched - not ${refused.join(', ')}. ` +
        'People are part-way through this sequence. Duplicate the campaign to change its shape.',
        400,
      );
    }
    return patch;
  },

  /**
   * Verify a smtp_account_id belongs to this user before it can be attached to
   * a campaign. Without this, a user could point their campaign's smtp_account_id
   * at another tenant's account and send real email through their mailbox.
   */
  async assertSmtpAccountOwnership(userId: string, smtpAccountId: string): Promise<void> {
    const { data, error } = await supabaseAdmin
      .from('smtp_accounts')
      .select('id')
      .eq('id', smtpAccountId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw new AppError(error.message, 500);
    if (!data) throw new AppError('SMTP account not found', 404);
  },

  async list(userId: string, params: ListParams) {
    // Higher cap than the default 100: campaign counts per workspace stay
    // small (unlike contacts), and the campaigns list page and the
    // "add to campaign" picker both request up to 500 expecting one page.
    const { page, limit, from, to } = getPagination(params, 500);

    let query = supabaseAdmin
      .from('campaigns')
      .select('*', { count: 'exact' })
      .eq('user_id', userId)
      // A running reply check's placeholder (shared/reply-check).
      .neq('name', REPLY_CHECK_CAMPAIGN_NAME);

    if (params.status) {
      query = query.eq('status', params.status);
    }

    if (params.search) {
      query = query.ilike('name', `%${params.search}%`);
    }

    query = query.order('created_at', { ascending: false }).range(from, to);

    const { data: campaigns, count, error } = await query;
    if (error) throw new AppError(error.message, 500);

    // Batch-fetch stats for the whole page in one round-trip instead of the
    // old per-campaign getStats() fan-out (13 count queries x page size -
    // up to 325 queries for a full page). Isolate failure so a stats outage
    // doesn't break the list itself - but say so, rather than rendering
    // every campaign as 0 sent / 0% as if that were the truth.
    let statsById = new Map<string, any>();
    let statsUnavailable = false;
    if (campaigns && campaigns.length > 0) {
      try {
        const { data: statsRows, error: statsError } = await supabaseAdmin.rpc('get_campaigns_stats', {
          p_campaign_ids: campaigns.map((c: any) => c.id),
        });
        if (statsError) throw statsError;
        statsById = new Map((statsRows || []).map((row: any) => [row.campaign_id, row]));
      } catch (err: any) {
        statsUnavailable = true;
        console.error('[Campaigns] Stats lookup failed; listing without stats:', err?.message ?? String(err));
      }
    }

    // The outcomes worth leading with: people who said yes, and people who
    // asked to meet, per campaign. Opens are inflated by Apple Mail's
    // prefetch, so the list leads with these. Each person once per campaign
    // (someone who replies twice is one interested lead). Isolated like the
    // stats: without it the list still shows, just without these two.
    const outcomes = new Map<string, { interested: Set<string>; meeting: Set<string> }>();
    if (campaigns && campaigns.length > 0) {
      try {
        // Paged: PostgREST caps one response at 1,000 rows whatever .limit()
        // says, so a busy account's counts quietly stopped growing there.
        const rows = await fetchAllPages((from, to) => supabaseAdmin
          .from('inbox_messages')
          .select('campaign_id, contact_id, from_email, sara_intent')
          .eq('user_id', userId)
          .in('campaign_id', campaigns.map((c: any) => c.id))
          .in('sara_intent', ['interested', 'meeting'])
          .order('id', { ascending: true })
          .range(from, to));
        for (const r of (rows || []) as Array<{ campaign_id: string; contact_id: string | null; from_email: string | null; sara_intent: string }>) {
          const o = outcomes.get(r.campaign_id) || { interested: new Set<string>(), meeting: new Set<string>() };
          const who = r.contact_id || r.from_email || '';
          if (!who) continue;
          // A meeting is also a yes: count it in both, so Interested is never
          // smaller than Meetings.
          o.interested.add(who);
          if (r.sara_intent === 'meeting') o.meeting.add(who);
          outcomes.set(r.campaign_id, o);
        }
      } catch (err: any) {
        console.error('[Campaigns] Outcome lookup failed; listing without it:', err?.message ?? String(err));
      }
    }

    const withStats = (campaigns || []).map((campaign: any) => {
      const o = outcomes.get(campaign.id);
      const outcome = { interested_count: o?.interested.size ?? 0, meeting_count: o?.meeting.size ?? 0 };
      const stats = statsById.get(campaign.id);
      if (!stats) return statsUnavailable ? { ...campaign, ...outcome, stats_unavailable: true } : { ...campaign, ...outcome };
      const { campaign_id, ...rest } = stats;
      return { ...campaign, ...withRates(rest), ...outcome };
    });

    return formatPaginatedResponse(withStats, count || 0, page, limit);
  },

  async get(userId: string, id: string) {
    const { data, error } = await supabaseAdmin
      .from('campaigns')
      .select('*')
      .eq('id', id)
      .eq('user_id', userId)
      .maybeSingle();

    if (error && error.code !== '22P02') throw new AppError(error.message, 500);
    if (!data) throw new AppError('Campaign not found', 404);

    const { data: steps } = await supabaseAdmin
      .from('campaign_steps')
      .select('*')
      .eq('campaign_id', id)
      .order('step_order');

    const stats = await this.getStats(id);

    return { ...data, ...stats, steps: steps || [] };
  },

  async create(userId: string, input: any) {
    if (input.smtp_account_id) {
      await this.assertSmtpAccountOwnership(userId, input.smtp_account_id);
    }

    const { data, error } = await writeCampaign(
      // Verified addresses only unless the person chose otherwise: what
      // protects a sending domain should be the default, not an option.
      { send_lights: DEFAULT_SEND_LIGHTS, ...pickCampaignFields(input, CREATABLE_CAMPAIGN_FIELDS), user_id: userId, status: 'draft' },
      (row) => supabaseAdmin.from('campaigns').insert(row).select().single(),
    );

    if (error) throw new AppError(error.message, 500);
    fireEvent(userId, 'campaign.created', { campaign: data }).catch((err: any) => console.error('[Campaign] Webhook error:', err?.message ?? String(err)));
    return data;
  },

  async update(userId: string, id: string, input: any) {
    const existing = await this.get(userId, id);
    input = liveCampaignPatch(existing, input);
    // The builder posts its whole form; on a live campaign that can leave
    // nothing to write, which is a successful save of no changes.
    if (Object.keys(pickCampaignFields(input, UPDATABLE_CAMPAIGN_FIELDS)).length === 0) return existing;

    if (input.smtp_account_id) {
      await this.assertSmtpAccountOwnership(userId, input.smtp_account_id);
    }

    const { data, error } = await writeCampaign(
      pickCampaignFields(input, UPDATABLE_CAMPAIGN_FIELDS),
      (patch) => supabaseAdmin.from('campaigns').update(patch).eq('id', id).eq('user_id', userId).select().single(),
    );

    if (error) throw new AppError(error.message, 500);
    fireEvent(userId, 'campaign.updated', { campaign: data }).catch((err: any) => console.error('[Campaign] Webhook error:', err?.message ?? String(err)));
    return data;
  },

  async delete(userId: string, id: string) {
    // Its LinkedIn tasks outlive it otherwise: crm_tasks has no foreign key
    // to the enrolments, so they stayed in the queue and the agent kept
    // sending invites for a campaign that no longer exists. Closed first,
    // and only for a campaign this user owns.
    const { data: owned } = await supabaseAdmin
      .from('campaigns').select('id').eq('id', id).eq('user_id', userId).maybeSingle();
    if (owned) await closeChannelTasksForCampaign(id, 'Closed: the campaign was deleted');

    const { error } = await supabaseAdmin
      .from('campaigns')
      .delete()
      .eq('id', id)
      .eq('user_id', userId);

    if (error) throw new AppError(error.message, 500);
    fireEvent(userId, 'campaign.deleted', { campaign_id: id }).catch((err: any) => console.error('[Campaign] Webhook error:', err?.message ?? String(err)));
  },

  /**
   * What this campaign's copy asks for, and how much of it the audience can
   * actually answer.
   *
   * A merge tag with no value behind it used to be invisible until a prospect
   * replied to point it out. This counts, before a single email goes out, how
   * many of the contacts about to receive the sequence are missing each field
   * it references — so "142 of 800 have no company" is something you find out
   * while you can still fix it.
   *
   * Tags carrying a fallback are reported but never counted as gaps: they
   * degrade to readable copy by design, which is the whole point of writing
   * one.
   */
  async personalizationAudit(userId: string, id: string): Promise<PersonalizationAudit> {
    await this.assertOwnership(userId, id);

    const { data: steps } = await supabaseAdmin
      .from('campaign_steps')
      .select('subject, subject_b, body_html, body_html_b, body_text, linkedin_note')
      .eq('campaign_id', id);

    // Every distinct tag across every step, in both A and B variants.
    const used = new Map<string, boolean>();
    for (const step of steps || []) {
      const copy = [step.subject, step.subject_b, step.body_html, step.body_html_b, step.body_text, step.linkedin_note];
      for (const text of copy) {
        for (const { name, hasFallback } of extractTags(text || '')) {
          used.set(name, (used.get(name) ?? true) && hasFallback);
        }
      }
    }
    if (used.size === 0) {
      const { count } = await supabaseAdmin
        .from('campaign_contacts')
        .select('*', { count: 'exact', head: true })
        .eq('campaign_id', id);
      return {
        total_contacts: count || 0,
        tags: [],
        timezone_coverage: await this.timezoneCoverage(id, count || 0),
      };
    }

    // Sender tags are answered by the account, not the audience — one check
    // for the whole campaign rather than a count across contacts.
    const sender = await settingsService.senderIdentity(userId);
    const senderValue: Record<string, string> = {
      sender_name: sender.name || '',
      sender_first_name: (sender.name || '').split(/\s+/)[0] || '',
      sender_company: sender.company || '',
      sender_email: 'set per mailbox',
      // Per mailbox too; a mailbox without one leaves the spot empty, which
      // the editor says about the mailbox rather than counting it as a gap.
      signature: 'set per mailbox',
    };

    // The contact columns this campaign's copy actually reads. Only these are
    // fetched — several tags can share one column (city and country both come
    // from `location`), so the set is usually smaller than the tag list.
    // full_name renders from *either* first or last name (see the `full_name`
    // builder above), so it needs both columns even though TAG_SOURCE_FIELD
    // maps it to just one — a single-field blank count would over-report
    // contacts that have a last name but no first name.
    const needsFullName = used.has('full_name');
    const neededFields = [...new Set(
      [...used.keys()].map((name) => TAG_SOURCE_FIELD[name])
        .concat(needsFullName ? ['last_name'] : [])
        .filter(Boolean),
    )];

    // One walk through the audience tallying blanks per column, rather than a
    // count query per tag. Paged because PostgREST caps a response at 1000
    // rows and a silent truncation here would under-report the gaps — the one
    // thing this audit exists to get right.
    const blanks: Record<string, number> = Object.fromEntries(neededFields.map((f) => [f, 0]));
    let fullNameBlanks = 0;
    let totalContacts = 0;
    if (neededFields.length > 0) {
      const PAGE = 1000;
      for (let from = 0; ; from += PAGE) {
        // Company tags (companies.size ...) read through the contact's company.
        const contactCols = neededFields.filter((f) => !f.startsWith('companies.'));
        const companyCols = neededFields.filter((f) => f.startsWith('companies.')).map((f) => f.slice('companies.'.length));
        if (companyCols.length > 0 && !contactCols.includes('website')) contactCols.push('website');
        const embed = [...contactCols, companyCols.length ? `companies(${companyCols.join(', ')})` : null].filter(Boolean).join(', ');
        const { data: rows, error } = await supabaseAdmin
          .from('campaign_contacts')
          .select(`contacts!inner(${embed})`)
          .eq('campaign_id', id)
          .range(from, from + PAGE - 1);
        if (error) throw new AppError(error.message, 500);
        const page = rows || [];
        for (const row of page) {
          totalContacts++;
          const contact = (row as any).contacts || {};
          for (const field of neededFields) {
            let v = field.startsWith('companies.') ? contact.companies?.[field.slice('companies.'.length)] : contact[field];
            // {{company_website}} falls back to the contact's own website.
            if (field === 'companies.website' && (v == null || String(v).trim() === '')) v = contact.website;
            if (v === null || v === undefined || String(v).trim() === '') blanks[field]++;
          }
          if (needsFullName) {
            const first = String(contact.first_name ?? '').trim();
            const last = String(contact.last_name ?? '').trim();
            if (!first && !last) fullNameBlanks++;
          }
        }
        if (page.length < PAGE) break;
      }
    } else {
      const { count } = await supabaseAdmin
        .from('campaign_contacts')
        .select('*', { count: 'exact', head: true })
        .eq('campaign_id', id);
      totalContacts = count || 0;
    }

    const tags: PersonalizationTag[] = [];
    for (const [name, hasFallback] of used) {
      const label = TAG_LABELS[name] || name.replace(/_/g, ' ');

      if (LINK_TAGS.includes(name)) {
        tags.push({ name, label, scope: 'link', has_fallback: hasFallback, missing: 0, total: totalContacts });
        continue;
      }

      if (SENDER_TAGS.includes(name)) {
        tags.push({
          name, label, scope: 'sender', has_fallback: hasFallback,
          missing: senderValue[name] ? 0 : 1, total: 1,
        });
        continue;
      }

      if (name === 'full_name') {
        tags.push({ name, label, scope: 'contact', has_fallback: hasFallback, missing: fullNameBlanks, total: totalContacts });
        continue;
      }

      const field = TAG_SOURCE_FIELD[name];
      if (!field) {
        // A tag nothing can fill — usually a leftover placeholder from a
        // template. Without a fallback it renders as a hole in the sentence.
        tags.push({ name, label, scope: 'unknown', has_fallback: hasFallback, missing: hasFallback ? 0 : totalContacts, total: totalContacts });
        continue;
      }

      tags.push({ name, label, scope: 'contact', has_fallback: hasFallback, missing: blanks[field] || 0, total: totalContacts });
    }

    // Worst gaps first — that's the order someone wants to read them in.
    tags.sort((a, b) => (b.missing / Math.max(b.total, 1)) - (a.missing / Math.max(a.total, 1)));
    return {
      total_contacts: totalContacts,
      tags,
      timezone_coverage: await this.timezoneCoverage(id, totalContacts),
    };
  },

  /**
   * How many of a campaign's contacts we could place on a clock.
   *
   * Only meaningful once the campaign opts into local-time sending, but
   * computed either way so the toggle can say what turning it on would buy
   * — "612 of 800 placed" is the difference between a useful feature and one
   * that quietly does nothing for three quarters of the list.
   */
  async timezoneCoverage(campaignId: string, totalContacts?: number): Promise<TimezoneCoverage | null> {
    const { count: placed, error } = await supabaseAdmin
      .from('campaign_contacts')
      .select('*', { count: 'exact', head: true })
      .eq('campaign_id', campaignId)
      .not('contact_timezone', 'is', null);
    // No column yet (pre-042) — report nothing rather than a misleading zero.
    if (error) return null;

    let total = totalContacts;
    if (total === undefined) {
      const { count } = await supabaseAdmin
        .from('campaign_contacts')
        .select('*', { count: 'exact', head: true })
        .eq('campaign_id', campaignId);
      total = count || 0;
    }
    return { placed: placed || 0, total };
  },

  /**
   * Make a variant the only variant.
   *
   * The analytics service has computed a winner since the day A/B testing
   * shipped, and nothing has ever been able to act on it — the test told you
   * which subject line was better and then kept sending both. This ends the
   * test: the winning copy moves into the live slot, the B columns are
   * cleared, and every send from here uses it.
   *
   * Deliberately allowed on a *running* campaign, which is the only time it
   * is any use. That is safe in a way that editing steps is not: no step is
   * added, removed or reordered, so `current_step_order` still points where
   * it did for every contact mid-sequence. Contacts already sent the losing
   * variant keep it in their history — this changes what happens next, not
   * what happened.
   */
  async promoteAbVariant(userId: string, campaignId: string, stepId: string, variant: 'a' | 'b') {
    if (variant !== 'a' && variant !== 'b') {
      throw new AppError('Variant must be "a" or "b"', 400);
    }
    await this.assertOwnership(userId, campaignId);

    const { data: step, error: stepError } = await supabaseAdmin
      .from('campaign_steps')
      .select('id, subject, subject_b, body_html, body_html_b, ab_promoted_variant')
      .eq('id', stepId)
      .eq('campaign_id', campaignId)
      .maybeSingle();
    if (stepError) throw new AppError(stepError.message, 500);
    if (!step) throw new AppError('Step not found', 404);
    if (!step.subject_b && !step.body_html_b) {
      throw new AppError('This step has no B variant to decide', 400);
    }

    const update: Record<string, any> = {
      subject_b: null,
      body_html_b: null,
      ab_promoted_variant: variant,
      ab_promoted_at: new Date().toISOString(),
    };
    if (variant === 'b') {
      // Only move across the halves that were actually being tested. A step
      // testing subjects alone has body_html_b null, and copying that over
      // the live body would blank the email.
      if (step.subject_b) update.subject = step.subject_b;
      if (step.body_html_b) update.body_html = step.body_html_b;
    }

    const { data, error } = await supabaseAdmin
      .from('campaign_steps')
      .update(update)
      .eq('id', stepId)
      .eq('campaign_id', campaignId)
      .select()
      .single();
    if (error) throw new AppError(error.message, 500);

    fireEvent(userId, 'campaign.updated', { campaign_id: campaignId, ab_promoted: { step_id: stepId, variant } })
      .catch((err: any) => console.error('[Campaign] Webhook error:', err?.message ?? String(err)));
    return data;
  },

  /**
   * Start a campaign, but not before checking it can safely start.
   *
   * The readiness report has existed for a while and lived on a settings
   * page, which is the one place nobody looks in the second before pressing
   * Launch. There are three ways to launch — the builder, the detail page,
   * and one click from the campaigns list — and only the first of them ever
   * showed the report. So the check moved here, where all three arrive.
   *
   * `blocked` cannot be overridden, because blocked means the send cannot
   * succeed: no mailbox, no verified mailbox, a tripped bounce guard. There
   * is nothing to consent to. `risky` can be, because "you have no DMARC
   * record" is a real cost that is also a legitimate choice — but it has to
   * be an actual choice, made once, in front of the reasons.
   */
  async launch(userId: string, id: string, opts: { acknowledgeWarnings?: boolean } = {}) {
    const campaign = await this.get(userId, id);
    if (!['draft', 'scheduled', 'running', 'paused'].includes(campaign.status)) {
      throw new AppError('Campaign cannot be launched from its current status (' + campaign.status + ')', 400);
    }

    // Validate steps exist
    const { count: stepsExist } = await supabaseAdmin
      .from('campaign_steps')
      .select('*', { count: 'exact', head: true })
      .eq('campaign_id', id);

    if (!stepsExist || stepsExist === 0) {
      throw new AppError('Campaign must have at least one step', 400);
    }

    // Count contacts
    const { count } = await supabaseAdmin
      .from('campaign_contacts')
      .select('*', { count: 'exact', head: true })
      .eq('campaign_id', id);

    if (!count || count === 0) {
      // Not "you picked nobody": usually they did, and every one of them was
      // turned away at enrolment (most often by the campaign's email lights).
      throw new AppError(emptyCampaignLaunchMessage(normalizeSendLights((campaign as any).send_lights)), 400, 'NO_ENROLLED_CONTACTS');
    }

    // Validate SMTP account
    if (campaign.smtp_account_id) {
      const { data: smtp } = await supabaseAdmin
        .from('smtp_accounts')
        .select('id, label, is_active')
        .eq('id', campaign.smtp_account_id)
        .eq('user_id', userId)
        .single();
      if (!smtp || !smtp.is_active) {
        throw new AppError('Campaign SMTP account is inactive or missing. Check your email account settings.', 400);
      }
    } else {
      // Check if user has ANY active SMTP account
      const { data: anySMTP } = await supabaseAdmin
        .from('smtp_accounts')
        .select('id')
        .eq('user_id', userId)
        .eq('is_active', true)
        .limit(1);
      if (!anySMTP || anySMTP.length === 0) {
        throw new AppError('No active email account found. Add and connect an email account first.', 400);
      }
    }

    /*
     * The readiness gate. Deliberately last of the checks: the cheap
     * structural ones above ("no steps", "no contacts") should answer first
     * rather than making someone read a DNS report to be told their
     * campaign is empty.
     *
     * A readiness check that itself fails is not a verdict on the account,
     * so it never blocks a launch — it would otherwise turn one failing
     * DNS lookup into "nobody can send today".
     */
    const report = await readinessService.report(userId, { campaignId: id }).catch(() => null);
    if (report && report.verdict !== 'ready') {
      /*
       * Two failures are reported as failures and still may not wall off a
       * launch, because the wall would never come down.
       *
       * The account's lifetime bounce rate only falls by sending more, so
       * blocking every launch on it is a deadlock - one bad list and the
       * account can never send again. And "today's allowance is used up"
       * is true of a launch meant for tomorrow, or of one that will simply
       * queue until the counters reset, which the check says itself. Both
       * are serious enough to stop and read; neither is unfixable by the
       * person pressing the button, so they are asked to acknowledge them.
       */
      // The rule itself lives in shared, so the preflight dialog re-reading
      // the report after an inline fix reaches the same answer.
      const { blocking, warning } = launchGate(report);

      if (blocking.length > 0) {
        throw new AppError(
          report.summary,
          422,
          'NOT_READY_TO_SEND',
          { readiness: report, blocking: blocking.map((c) => c.id) },
        );
      }
      if (warning.length > 0 && !opts.acknowledgeWarnings) {
        // The report's own summary says "not safe to send" when one of the
        // acknowledgeable checks failed, which reads wrongly above a button
        // offering to launch anyway.
        const softened = warning.filter((c) => c.status === 'fail').map((c) => c.label.toLowerCase());
        const summary = softened.length > 0
          ? `You can launch, but look at your ${softened.join(' and ')} first.`
          : report.summary;
        throw new AppError(
          summary,
          409,
          'LAUNCH_NEEDS_ACKNOWLEDGEMENT',
          { readiness: { ...report, summary }, warnings: warning.map((c) => c.id) },
        );
      }
    }

    // Honor a future scheduled start: the first send waits until scheduled_at
    // instead of firing the moment Launch is clicked. This is what stops a
    // campaign from blasting immediately unless the user chose "Send now".
    const scheduledAt = campaign.scheduled_at ? new Date(campaign.scheduled_at) : null;
    const isScheduled = !!scheduledAt && scheduledAt.getTime() > Date.now() + 30_000;
    const firstSendAt = isScheduled ? scheduledAt!.toISOString() : new Date().toISOString();

    const { data, error } = await supabaseAdmin
      .from('campaigns')
      .update({
        status: isScheduled ? 'scheduled' : 'running',
        started_at: isScheduled ? null : new Date().toISOString(),
        total_contacts: count,
      })
      .eq('id', id)
      .select()
      .single();

    if (error) throw new AppError(error.message, 500);

    // Activate ALL contacts that aren't completed/bounced/unsubscribed, with
    // next_send_at set to the scheduled start (or now). This handles both
    // fresh launches (pending → active) and re-launches (stale next_send_at).
    console.log(`[Campaign] Activating contacts for campaign ${id} (start: ${firstSendAt})`);

    const { data: activatedPending, error: pendErr } = await supabaseAdmin
      .from('campaign_contacts')
      .update({ status: 'active', next_send_at: firstSendAt })
      .eq('campaign_id', id)
      .eq('status', 'pending')
      .select('id');
    if (pendErr) console.error('[Campaign] Error activating pending contacts:', pendErr.message);

    // Also reset any stuck 'active' contacts (from failed previous launches) —
    // scoped to contacts with no next_send_at at all. launch() is reachable on
    // an already-running/paused campaign (e.g. via the API), and without this
    // scope it would force-reset every contact's next_send_at to "now",
    // including ones correctly waiting out a legitimate multi-day delay step,
    // firing their next step immediately and blowing up the send cadence.
    // Contacts parked in a webhook_wait step also have next_send_at null while
    // waiting (by design — see processWebhookWaitStep), so they're excluded
    // here too: resetting next_send_at would re-run that same webhook_wait
    // step and restart its timeout window from scratch on every relaunch.
    //
    // A contact parked on a LinkedIn task is the same situation: it has no
    // next_send_at while a human or the agent works the task. Waking it would
    // re-run the step and raise a SECOND invite for the same person, leaving
    // the first task orphaned in the queue.
    const { data: resetActive, error: actErr } = await supabaseAdmin
      .from('campaign_contacts')
      .update({ next_send_at: firstSendAt, error_message: null })
      .eq('campaign_id', id)
      .eq('status', 'active')
      .is('next_send_at', null)
      .is('waiting_for_webhook', null)
      .is('waiting_for_task_id', null)
      .select('id');
    if (actErr) console.error('[Campaign] Error resetting active contacts:', actErr.message);

    const totalActivated = (activatedPending?.length || 0) + (resetActive?.length || 0);
    console.log(`[Campaign] Activated ${activatedPending?.length || 0} pending + reset ${resetActive?.length || 0} active = ${totalActivated} total contacts`);

    fireEvent(userId, 'campaign.launched', { campaign: data }).catch((err: any) => console.error('[Campaign] Webhook error:', err?.message ?? String(err)));

    // Only kick immediate processing for "send now". Scheduled campaigns are
    // picked up by the sequence worker once next_send_at arrives.
    if (!isScheduled) {
      console.log(`[Campaign] Launched campaign ${id} — triggering immediate processing`);
      // Fire-and-forget: sending up to a batch of emails takes far longer than
      // the client's request timeout, and the launch itself has already succeeded.
      processDueSteps()
        .then((processed) => console.log(`[Campaign] Immediate processing: ${processed} contact(s) processed`))
        .catch((err: any) => console.error('[Campaign] Immediate processing error:', err?.message ?? String(err)));
    } else {
      console.log(`[Campaign] Scheduled campaign ${id} to start at ${firstSendAt}`);
    }

    return data;
  },

  async pause(userId: string, id: string) {
    const campaign = await this.get(userId, id);
    // A scheduled campaign can be held too - otherwise the only way to stop
    // one from starting was to delete it.
    if (campaign.status !== 'running' && campaign.status !== 'scheduled') {
      throw new AppError('Campaign must be running or scheduled to pause', 400);
    }

    // A hand pause has no automatic reason behind it, and leaving a stale one
    // would have the page still blaming a bounce rate the user has since
    // fixed. Retried without the columns for a database that predates 045.
    let { data, error } = await supabaseAdmin
      .from('campaigns')
      .update({ status: 'paused', paused_reason: null, paused_signal: null, paused_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .single();
    if (error && /paused_signal/.test(error.message)) {
      ({ data, error } = await supabaseAdmin
        .from('campaigns').update({ status: 'paused', paused_reason: null, paused_at: new Date().toISOString() }).eq('id', id).select().single());
    }
    if (error && /paused_reason|paused_at/.test(error.message)) {
      ({ data, error } = await supabaseAdmin
        .from('campaigns').update({ status: 'paused' }).eq('id', id).select().single());
    }

    if (error) throw new AppError(error.message, 500);
    fireEvent(userId, 'campaign.paused', { campaign: data }).catch((err: any) => console.error('[Campaign] Webhook error:', err?.message ?? String(err)));
    return data;
  },

  async resume(userId: string, id: string) {
    const campaign = await this.get(userId, id);
    if (campaign.status !== 'paused') {
      throw new AppError('Campaign must be paused to resume', 400);
    }

    // Resuming is the user saying the problem is dealt with, so clear both the
    // reason it was stopped and any stall recorded before that. Whatever is
    // still wrong will be recorded again on the next failed send.
    //
    // When a guard paused it (bounces, spam complaints or the open rate),
    // the guards also start counting afresh from now (guard_since, 091): the
    // evidence that paused it is what the user just dealt with, and judging
    // it again on that would pause it again on the next tick. The bounce
    // guard was left out of this, so a bounce-paused campaign sent one or
    // two emails after every resume and paused again on the next bounce.
    const signal = (campaign as any).paused_signal as string | null | undefined;
    const freshStart = signal === 'bounce_rate' || signal === 'complaint_rate' || signal === 'open_collapse'
      ? { guard_since: new Date().toISOString() } : {};
    let { data, error } = await supabaseAdmin
      .from('campaigns')
      .update({ status: 'running', paused_reason: null, paused_signal: null, stall_reason: null, stall_since: null, ...freshStart })
      .eq('id', id)
      .select()
      .single();
    if (error && /paused_signal|guard_since/.test(error.message)) {
      ({ data, error } = await supabaseAdmin
        .from('campaigns').update({ status: 'running', paused_reason: null, stall_reason: null, stall_since: null }).eq('id', id).select().single());
    }
    if (error && /paused_reason|stall_reason|stall_since/.test(error.message)) {
      ({ data, error } = await supabaseAdmin
        .from('campaigns').update({ status: 'running' }).eq('id', id).select().single());
    }

    if (error) throw new AppError(error.message, 500);
    fireEvent(userId, 'campaign.resumed', { campaign: data }).catch((err: any) => console.error('[Campaign] Webhook error:', err?.message ?? String(err)));
    return data;
  },

  async retryErrors(userId: string, id: string) {
    const campaign = await this.get(userId, id); // ownership check
    // A cancelled campaign stays cancelled: resuming it here would also restart
    // sending to every other contact still sitting 'active' on it.
    if (campaign.status === 'cancelled') throw new AppError('Cancelled campaigns cannot be retried', 400);
    const now = new Date().toISOString();
    const { data, error } = await supabaseAdmin
      .from('campaign_contacts')
      .update({ status: 'active', next_send_at: now, error_message: null })
      .eq('campaign_id', id)
      .eq('status', 'error')
      .select('id');
    if (error) throw new AppError(error.message, 500);

    // checkAndAutoCompleteCampaign() treats 'error' as a terminal contact status,
    // so a campaign whose last outstanding contacts all errored out has already
    // flipped to 'completed' — and a campaign can also be 'cancelled' while it
    // still has 'error' contacts sitting on it. processDueSteps()/processNextStep()
    // only ever pick up contacts whose campaign is still 'running' — without
    // resuming it here, the contacts just reactivated above would sit as 'active'
    // forever and never actually get retried.
    if ((data?.length || 0) > 0 && campaign.status === 'completed') {
      const { error: resumeErr } = await supabaseAdmin
        .from('campaigns')
        .update({ status: 'running', completed_at: null })
        .eq('id', id)
        .eq('status', 'completed');
      if (resumeErr) console.error(`[Campaign] Failed to resume ${id} after retrying errors:`, resumeErr.message);
    }

    return { retried: data?.length || 0 };
  },

  async cancel(userId: string, id: string) {
    const campaign = await this.get(userId, id);
    if (!['running', 'paused', 'scheduled'].includes(campaign.status)) {
      throw new AppError('Campaign must be running, paused or scheduled to cancel', 400);
    }

    const { data, error } = await supabaseAdmin
      .from('campaigns')
      .update({ status: 'cancelled', completed_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .single();

    if (error) throw new AppError(error.message, 500);
    // A cancelled campaign never runs again, so its queued LinkedIn touches
    // are work nobody wants done.
    await closeChannelTasksForCampaign(id, 'Closed: the campaign was cancelled');
    fireEvent(userId, 'campaign.cancelled', { campaign: data }).catch((err: any) => console.error('[Campaign] Webhook error:', err?.message ?? String(err)));
    return data;
  },

  async clone(userId: string, id: string) {
    const original = await this.get(userId, id);
    // Read before anything is made: failing after would leave a copy with no
    // mailboxes ticked, which may send from any of them.
    const pool = await getCampaignPool(id);

    const { data: cloned, error } = await supabaseAdmin
      .from('campaigns')
      .insert({
        user_id: userId,
        name: `${original.name} (Copy)`,
        from_name: original.from_name,
        smtp_account_id: original.smtp_account_id,
        status: 'draft',
        settings: original.settings,
        timezone: original.timezone,
        send_days: original.send_days,
        send_window_start: original.send_window_start,
        send_window_end: original.send_window_end,
        daily_limit: original.daily_limit,
        delay_between_emails: original.delay_between_emails,
        delay_between_emails_min: original.delay_between_emails_min,
        delay_between_emails_max: original.delay_between_emails_max,
        track_opens: original.track_opens,
        track_clicks: original.track_clicks,
        include_unsubscribe: original.include_unsubscribe,
        stop_on_reply: original.stop_on_reply,
        dcs_threshold: original.dcs_threshold,
        ...(original.send_lights !== undefined ? { send_lights: original.send_lights } : {}),
        ab_auto_promote: original.ab_auto_promote,
        send_in_recipient_timezone: original.send_in_recipient_timezone,
        // Only when the original has the column (091): naming it against a
        // database without it would fail the whole copy.
        ...(original.blackout_dates !== undefined ? { blackout_dates: original.blackout_dates } : {}),
      })
      .select()
      .single();
    if (error) throw new AppError(error.message, 500);

    if (original.steps?.length) {
      const stepRows = original.steps.map((s: any) => ({
        campaign_id: cloned.id,
        step_type: s.step_type,
        step_order: s.step_order,
        subject: s.subject,
        subject_b: s.subject_b,
        body_html: s.body_html,
        body_html_b: s.body_html_b,
        body_text: s.body_text,
        delay_days: s.delay_days,
        delay_hours: s.delay_hours,
        delay_minutes: s.delay_minutes,
        skip_if_replied: s.skip_if_replied,
        condition_field: s.condition_field,
        condition_operator: s.condition_operator,
        condition_value: s.condition_value,
        true_branch_step: s.true_branch_step,
        false_branch_step: s.false_branch_step,
        webhook_event: s.webhook_event,
        webhook_timeout_hours: s.webhook_timeout_hours,
        linkedin_note: s.linkedin_note,
        ...(s.thread_mode !== undefined ? { thread_mode: s.thread_mode } : {}),
        ...(s.linkedin_wait_days !== undefined ? { linkedin_wait_days: s.linkedin_wait_days } : {}),
      }));
      const { error: stepsError } = await supabaseAdmin.from('campaign_steps').insert(stepRows);
      if (stepsError) throw new AppError(`Failed to clone campaign steps: ${stepsError.message}`, 500);
    }

    // The same mailboxes too: with none ticked, a copy may send from any of them.
    if (pool.length) await setCampaignPool(cloned.id, pool);

    fireEvent(userId, 'campaign.created', { campaign: cloned }).catch(() => {});
    return cloned;
  },

  /**
   * One campaign's figures, from the same function the list uses, so the
   * campaign page and its row in the list can never disagree. A failed
   * lookup is reported as unavailable rather than as a campaign of zeros.
   */
  async getStats(campaignId: string) {
    const { data, error } = await supabaseAdmin.rpc('get_campaigns_stats', { p_campaign_ids: [campaignId] });
    const row = Array.isArray(data) ? data[0] : null;
    if (error || !row) {
      console.error(`[Campaigns] Stats lookup failed for ${campaignId}:`, error?.message ?? 'no row returned');
      return { stats_unavailable: true };
    }
    const { campaign_id, ...rest } = row;
    return withRates(rest);
  },
};
