/* ═══════════════════════════════════════════════════════════════════════
   Flow: one ranked queue of everything that needs a decision today.

   Built from the services that already know each piece - the reply queue
   (who is waiting on an answer), deal health (which deals are going
   quiet), the calendar (what is coming up, what just ended) and tasks
   (what is due) - so the ordering rules stay where they were written and
   Flow only decides which comes first. See shared/flow.types.ts.
   ═══════════════════════════════════════════════════════════════════════ */

import { supabaseAdmin } from '../config/supabase.js';
import { AppError } from '../middleware/error.middleware.js';
import {
  meetingRank, replyRank, dealRank, taskRank, momentRank, sortFlow, startOfDayInTimezone,
  type FlowItem, type FlowSummary, type FlowKind, type FlowReply,
} from '@lemlist/shared';
import { replyQueueService } from './reply-queue.service.js';
import { healthForDeals } from './deal-health.service.js';
import { settingsService } from './settings.service.js';
import { chunk } from '../utils/batch.js';
import { stripQuoted } from '../utils/mail-kind.js';

/** Enough to clear in a sitting; anything below is tomorrow's problem. */
const MAX_ITEMS = 60;
/** Deal actions Flow will surface. The rest are shown on the deal itself. */
const DEAL_ACTIONS = new Set(['reply', 'follow_up', 'book_meeting', 'update_close_date', 'add_stakeholder']);

function snippet(text: string | null | undefined): string {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > 220 ? `${t.slice(0, 217)}...` : t;
}

/** The start of our own email, as quoted under their reply, without the "On ... wrote:" line or the ">" marks. */
function quotedSnippet(quoted: string): string | null {
  const lines = String(quoted || '').split('\n')
    .map((l) => l.replace(/^\s*>+\s?/, '').trim())
    .filter((l) => l && !/^(on .+ wrote:|-{2,}\s*original message|from:|sent:|to:|subject:|date:)/i.test(l));
  const t = lines.join(' ').replace(/\s+/g, ' ').trim();
  if (t.length < 15) return null;
  return t.length > 200 ? `${t.slice(0, 197)}...` : t;
}

function fullName(c: any): string | null {
  const n = [c?.first_name, c?.last_name].filter(Boolean).join(' ').trim();
  return n || null;
}

/**
 * Today's open tasks. LinkedIn steps are left out while the agent is on:
 * it is doing them, and a to-do list full of chores somebody else is
 * already handling is how the real ones get lost. With the agent off they
 * are the user's to do, and they show.
 */
async function tasksForToday(userId: string, dayEnd: Date) {
  const { data: agent } = await supabaseAdmin
    .from('linkedin_settings')
    .select('enabled')
    .eq('user_id', userId)
    .maybeSingle()
    .then((r) => r, () => ({ data: null }));
  let q = supabaseAdmin.from('crm_tasks')
    .select('id, title, due_date, priority, deal_id, contact_name')
    .eq('user_id', userId)
    .eq('is_done', false)
    .lt('due_date', dayEnd.toISOString());
  if (agent?.enabled) q = q.is('channel', null);
  return q.order('due_date', { ascending: true }).limit(100);
}

export async function buildFlow(userId: string): Promise<FlowSummary> {
  const now = Date.now();
  let tz = 'UTC';
  try { tz = (await settingsService.get(userId)).timezone || 'UTC'; } catch { /* default */ }
  const dayStart = startOfDayInTimezone(tz);
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);
  const items: FlowItem[] = [];

  // Each source is isolated: one failing must not blank the whole queue.
  const [replies, health, events, tasks] = await Promise.all([
    replyQueueService.queue(userId).catch((e) => { console.error('[Flow] replies:', e?.message); return null; }),
    healthForDeals(userId).catch((e) => { console.error('[Flow] deal health:', e?.message); return {} as Awaited<ReturnType<typeof healthForDeals>>; }),
    supabaseAdmin.from('crm_events')
      .select('id, title, starts_at, ends_at, contact_id, contact_name, contact_email, deal_id, conferencing_url, location, outcome, status')
      .eq('user_id', userId)
      // Yesterday's too: a meeting that ended last night still wants its outcome.
      .gte('starts_at', new Date(dayStart.getTime() - 86_400_000).toISOString())
      .lt('starts_at', dayEnd.toISOString())
      .order('starts_at', { ascending: true }),
    tasksForToday(userId, dayEnd),
  ]);

  /* ─── Replies ─────────────────────────────────────────────────────── */
  const replyContacts = new Set<string>();
  const replyEmails = new Set<string>();
  if (replies) {
    const top = replies.items.slice(0, 40);
    const ids = top.map((r: any) => r.id as string);
    const drafts = new Map<string, any>();
    for (const slice of chunk(ids)) {
      let { data, error } = await supabaseAdmin
        .from('inbox_messages')
        .select('id, sara_draft_reply, sara_status, smtp_account_id, campaign_id, to_email, relay_summary, relay_next_step, contacts(first_name, last_name, company)')
        .eq('user_id', userId)
        .in('id', slice);
      // Relay's summary columns arrive with migration 076; without them the
      // rest of the row still matters.
      if (error && /relay_/.test(error.message)) {
        ({ data, error } = await supabaseAdmin.from('inbox_messages').select('id, sara_draft_reply, sara_status, smtp_account_id, campaign_id, to_email, contacts(first_name, last_name, company)').eq('user_id', userId).in('id', slice) as any);
      }
      for (const d of (data || []) as any[]) drafts.set(d.id, d);
    }

    // Which campaign each reply belongs to, and which of our mailboxes a
    // reply would go from - so a draft is never approved blind.
    const campaignIds = [...new Set([...drafts.values()].map((d) => d.campaign_id).filter(Boolean))] as string[];
    const [campaignRows, mailboxRows] = await Promise.all([
      campaignIds.length
        ? supabaseAdmin.from('campaigns').select('id, name').eq('user_id', userId).in('id', campaignIds).then((r) => r.data || [])
        : Promise.resolve([] as any[]),
      supabaseAdmin.from('smtp_accounts').select('id, email_address, label, is_active, created_at').eq('user_id', userId)
        .order('created_at', { ascending: true }).then((r) => r.data || []),
    ]);
    const campaignName = new Map((campaignRows as any[]).map((c) => [c.id, c.name as string]));
    const mailboxes = mailboxRows as any[];
    const pickMailbox = (extra: any): FlowReply['mailbox'] => {
      const shape = (m: any, guessed: boolean) => (m ? { id: m.id, email: m.email_address, label: m.label || null, guessed } : null);
      // The same order inboxService.reply uses: the message's own mailbox,
      // the one they wrote to, then the oldest active one.
      const own = extra?.smtp_account_id ? mailboxes.find((m) => m.id === extra.smtp_account_id) : null;
      if (own) return shape(own, false);
      const to = String(extra?.to_email || '').trim().toLowerCase();
      const addressed = to ? mailboxes.find((m) => String(m.email_address || '').toLowerCase() === to) : null;
      if (addressed) return shape(addressed, true);
      return shape(mailboxes.find((m) => m.is_active), true);
    };

    for (const r of top as any[]) {
      const extra = drafts.get(r.id);
      if (r.contact_id) replyContacts.add(r.contact_id);
      if (r.from_email) replyEmails.add(String(r.from_email).toLowerCase());
      const draft = extra?.sara_status === 'pending_review' ? extra?.sara_draft_reply || null : null;
      const { text: fresh, quoted } = stripQuoted(r.body_text || '');
      const campaignId = extra?.campaign_id || r.campaign_id || null;
      items.push({
        key: `reply:${r.id}`,
        kind: 'reply',
        rank: replyRank(r.state.urgency, r.sara_intent, r.deal_value),
        why: r.state.urgency === 'overdue' ? 'Waiting too long for an answer'
          : r.sara_intent === 'meeting' ? 'Wants to meet'
            : r.sara_intent === 'interested' ? 'Interested' : 'Waiting on your reply',
        reply: {
          message_id: r.id,
          from_email: r.from_email,
          contact_id: r.contact_id,
          contact_name: fullName(extra?.contacts),
          company: extra?.contacts?.company || null,
          subject: r.subject,
          // What they wrote, not our own email quoted underneath it.
          snippet: snippet(fresh || r.body_text),
          intent: r.sara_intent,
          urgency: r.state.urgency,
          waited_ms: r.state.waitedMs,
          draft,
          deal_value: r.deal_value,
          campaign: campaignId && campaignName.has(campaignId) ? { id: campaignId, name: campaignName.get(campaignId)! } : null,
          to_email: extra?.to_email || r.to_email || null,
          mailbox: pickMailbox({ ...extra, to_email: extra?.to_email || r.to_email }),
          replied_to: quotedSnippet(quoted),
          summary: extra?.relay_summary || null,
          next_step: extra?.relay_next_step || null,
        },
      });
    }
  }

  /* ─── Deals going quiet ───────────────────────────────────────────── */
  const dealIds = Object.entries(health)
    .filter(([, h]) => h.grade !== 'healthy' && DEAL_ACTIONS.has(h.next_action))
    .map(([id]) => id);
  if (dealIds.length > 0) {
    const rows: any[] = [];
    for (const slice of chunk(dealIds)) {
      const { data, error } = await supabaseAdmin
        .from('deals')
        .select('id, title, company, value, currency, stage, contact_id, contact_email, contact_name')
        .eq('user_id', userId)
        .in('id', slice);
      if (error) throw new AppError(error.message, 500);
      rows.push(...(data || []));
    }
    for (const d of rows) {
      const h = health[d.id];
      // Already in the queue as a reply: answering it is the deal action.
      if (h.next_action === 'reply' && ((d.contact_id && replyContacts.has(d.contact_id))
        || (d.contact_email && replyEmails.has(String(d.contact_email).toLowerCase())))) continue;
      items.push({
        key: `deal:${d.id}`,
        kind: 'deal',
        rank: dealRank(h),
        why: h.reasons.find((x) => x.impact < 0)?.text || h.summary,
        deal: {
          deal_id: d.id,
          title: d.title,
          company: d.company,
          value: Number(d.value) || 0,
          currency: d.currency || 'USD',
          stage: d.stage,
          contact_email: d.contact_email,
          contact_name: d.contact_name,
          health: h,
        },
      });
    }
  }

  /* ─── Meetings ────────────────────────────────────────────────────── */
  if (events.error) console.error('[Flow] events:', events.error.message);
  for (const e of (events.data || []) as any[]) {
    if (e.status === 'cancelled') continue;
    const end = new Date(e.ends_at || e.starts_at).getTime() + (e.ends_at ? 0 : 30 * 60_000);
    const ended = end < now;
    const needsOutcome = ended && !e.outcome;
    // Finished and written up, or earlier than today and already handled.
    if (ended && !needsOutcome) continue;
    if (!ended && new Date(e.starts_at).getTime() < dayStart.getTime()) continue;
    items.push({
      key: `meeting:${e.id}`,
      kind: 'meeting',
      rank: meetingRank(e.starts_at, now, needsOutcome),
      why: needsOutcome ? 'How did it go?' : 'Coming up',
      meeting: {
        event_id: e.id,
        title: e.title,
        starts_at: e.starts_at,
        ends_at: e.ends_at,
        contact_id: e.contact_id,
        contact_email: e.contact_email,
        contact_name: e.contact_name,
        deal_id: e.deal_id,
        conferencing_url: e.conferencing_url,
        location: e.location,
        needs_outcome: needsOutcome,
      },
    });
  }

  /* ─── Tasks ───────────────────────────────────────────────────────── */
  if (tasks.error) console.error('[Flow] tasks:', tasks.error.message);
  for (const t of (tasks.data || []) as any[]) {
    const overdue = !!t.due_date && new Date(t.due_date).getTime() < dayStart.getTime();
    items.push({
      key: `task:${t.id}`,
      kind: 'task',
      rank: taskRank(overdue, t.priority),
      why: overdue ? 'Overdue' : 'Due today',
      task: {
        task_id: t.id,
        title: t.title,
        due_date: t.due_date,
        priority: t.priority,
        deal_id: t.deal_id,
        contact_name: t.contact_name,
        overdue,
      },
    });
  }

  /* ─── Mailboxes that stopped ─────────────────────────────────────── */
  // select('*') so an install without migration 075 still answers.
  const { data: boxes, error: boxErr } = await supabaseAdmin
    .from('smtp_accounts').select('*').eq('user_id', userId).eq('is_active', true).eq('is_seed', false);
  if (boxErr) console.error('[Flow] mailboxes:', boxErr.message);
  for (const b of (boxes || []) as any[]) {
    const sendErr = !b.is_verified && b.last_send_error ? String(b.last_send_error) : '';
    const syncErr = b.last_inbox_sync_error && !String(b.last_inbox_sync_error).startsWith('Fixed automatically:')
      ? String(b.last_inbox_sync_error) : '';
    if (!sendErr && !syncErr) continue;
    items.push({
      key: `mailbox:${b.id}`,
      kind: 'mailbox',
      // Sending refused stops campaigns; nothing else on the list matters more.
      rank: sendErr ? 97 : 74,
      why: sendErr ? 'Sign-in refused - campaigns are sending from your other mailboxes' : 'Replies are not reaching Sincerely',
      mailbox: { account_id: b.id, email_address: b.email_address, broken: sendErr ? 'sending' : 'receiving', reason: sendErr || syncErr },
    });
  }

  /* ─── Moments ─────────────────────────────────────────────────────── */
  // Reasons to write to someone now (services/signals). Optional: an
  // install without migration 083 simply has none.
  const { data: moments, error: momentErr } = await supabaseAdmin
    .from('signals')
    .select('id, kind, headline, detail, strength, occurred_at, opener, contact_id, contact:contacts(first_name, last_name, email, is_unsubscribed, is_bounced), company:companies(name)')
    .eq('user_id', userId).eq('status', 'new')
    .gte('occurred_at', new Date(now - 30 * 86_400_000).toISOString())
    .order('occurred_at', { ascending: false })
    .limit(60);
  if (momentErr && !/does not exist|schema cache/i.test(momentErr.message)) console.error('[Flow] moments:', momentErr.message);
  const momentItems: FlowItem[] = [];
  for (const m of (moments || []) as any[]) {
    const c = m.contact;
    // Someone already waiting on a reply is in the list as that reply.
    if (m.contact_id && replyContacts.has(m.contact_id)) continue;
    const reachable = c && !c.is_unsubscribed && !c.is_bounced && m.kind !== 'left_company';
    momentItems.push({
      key: `moment:${m.id}`,
      kind: 'moment',
      rank: momentRank(m.strength, m.occurred_at, now),
      why: m.detail || 'A reason to write now',
      moment: {
        signal_id: m.id,
        kind: m.kind,
        headline: m.headline,
        detail: m.detail,
        strength: m.strength,
        occurred_at: m.occurred_at,
        contact_id: reachable ? m.contact_id : null,
        contact_name: reachable ? fullName(c) : null,
        contact_email: reachable ? c.email : null,
        company: m.company?.name || null,
        opener: m.opener || null,
      },
    });
  }
  // A handful at a time: the rest wait on the Moments page.
  items.push(...sortFlow(momentItems).slice(0, 8));

  const sorted = sortFlow(items).slice(0, MAX_ITEMS);
  const counts: Record<FlowKind, number> = { mailbox: 0, meeting: 0, reply: 0, deal: 0, task: 0, moment: 0 };
  for (const i of items) counts[i.kind]++;
  return { items: sorted, counts, generated_at: new Date(now).toISOString() };
}
