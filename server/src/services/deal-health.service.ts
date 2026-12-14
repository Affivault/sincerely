/* ═══════════════════════════════════════════════════════════════════════
   Gathers what the deal-health score reads, for every open deal at once.

   Four questions per deal, answered in bulk rather than per card so the
   board costs a handful of queries however many deals it shows:
     - who is on it (primary contact + participants, with roles)
     - the email back and forth with those people
     - the next meeting booked against it
     - tasks against it that are already overdue
   The scoring itself lives in @lemlist/shared (deal-health.ts), pure.
   ═══════════════════════════════════════════════════════════════════════ */

import { supabaseAdmin } from '../config/supabase.js';
import { AppError } from '../middleware/error.middleware.js';
import { scoreDeal, dealContactActivity, OPEN_STAGES, type DealHealth, type DealSignals, type DealPersonInput, type DealTouchInput } from '@lemlist/shared';
import { chunk } from '../utils/batch.js';

/** How far back the email read goes. Older than this says nothing about now. */
const WINDOW_DAYS = 120;
/** Open deals scored per call. A board with more than this is paged anyway. */
const MAX_DEALS = 500;

/** What can sit in a PostgREST in-list unquoted. `_` and `%` are fine there: it is not a LIKE. */
const ENCODABLE = /^[^\s,()"'\\]+@[^\s,()"'\\]+$/;

interface Mail { from_email: string | null; to_email: string | null; direction: string | null; received_at: string; auto_reply_kind?: string | null; relay_next_step?: string | null }

/** Hours they took to answer each of our emails, oldest first. */
export function responseHours(mail: Mail[], addresses: Set<string>): number[] {
  const sorted = [...mail].sort((a, b) => a.received_at.localeCompare(b.received_at));
  const out: number[] = [];
  let pendingOut: number | null = null;
  for (const m of sorted) {
    const t = new Date(m.received_at).getTime();
    const inbound = m.direction === 'inbound' || addresses.has(String(m.from_email || '').toLowerCase());
    if (!inbound) {
      if (pendingOut === null) pendingOut = t;
    } else if (pendingOut !== null) {
      out.push((t - pendingOut) / 3_600_000);
      pendingOut = null;
    }
  }
  return out;
}

export async function healthForDeals(userId: string, dealIds?: string[]): Promise<Record<string, DealHealth>> {
  let q = supabaseAdmin
    .from('deals')
    .select('id, stage, created_at, stage_changed_at, expected_close_date, contact_id, contact_name, contact_email, contact:contacts(id, email, first_name, last_name)')
    .eq('user_id', userId)
    .in('stage', OPEN_STAGES);
  if (dealIds && dealIds.length > 0) q = q.in('id', dealIds.slice(0, 200));
  const { data: deals, error } = await q.order('updated_at', { ascending: false }).limit(MAX_DEALS);
  if (error) throw new AppError(error.message, 500);
  if (!deals || deals.length === 0) return {};

  const ids = deals.map((d: any) => d.id as string);
  const people = new Map<string, Set<string>>();
  const roles = new Map<string, string[]>();
  /** Everybody on each deal with a name, for "last spoke to Sarah 3 days ago". */
  const roster = new Map<string, DealPersonInput[]>();
  const nameOf = (c: any): string | null => [c?.first_name, c?.last_name].filter(Boolean).join(' ') || null;
  for (const d of deals as any[]) {
    const set = new Set<string>();
    const list: DealPersonInput[] = [];
    for (const e of [d.contact?.email, d.contact_email]) {
      if (!e) continue;
      const email = String(e).trim().toLowerCase();
      set.add(email);
      list.push({ email, name: nameOf(d.contact) || d.contact_name || null, contact_id: d.contact?.id ?? d.contact_id ?? null, primary: true });
    }
    people.set(d.id, set);
    roles.set(d.id, []);
    roster.set(d.id, list);
  }

  const participants = await Promise.all(chunk(ids).map(async (slice) => {
    const { data, error: pErr } = await supabaseAdmin
      .from('deal_participants')
      .select('deal_id, role, contact_id, contact:contacts(email, first_name, last_name)')
      .eq('user_id', userId)
      .in('deal_id', slice);
    if (pErr) throw new AppError(pErr.message, 500);
    return data || [];
  }));
  for (const p of participants.flat() as any[]) {
    if (p.contact?.email) {
      const email = String(p.contact.email).trim().toLowerCase();
      people.get(p.deal_id)?.add(email);
      roster.get(p.deal_id)?.push({ email, name: nameOf(p.contact), contact_id: p.contact_id ?? null, role: p.role ?? null });
    }
    if (p.role) roles.get(p.deal_id)?.push(String(p.role));
  }

  // Every address on every deal, read in one sweep of the window.
  const addressToDeals = new Map<string, string[]>();
  for (const [dealId, set] of people) {
    for (const a of set) {
      if (!ENCODABLE.test(a)) continue;
      addressToDeals.set(a, [...(addressToDeals.get(a) || []), dealId]);
    }
  }
  const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000).toISOString();
  const mailByDeal = new Map<string, Mail[]>();
  for (const slice of chunk([...addressToDeals.keys()], 60)) {
    const list = `(${slice.join(',')})`;
    const { data, error: mErr } = await supabaseAdmin
      .from('inbox_messages')
      .select('from_email, to_email, direction, received_at, auto_reply_kind, relay_next_step')
      .eq('user_id', userId)
      .gte('received_at', since)
      .or(`from_email.in.${list},to_email.in.${list}`)
      .order('received_at', { ascending: false })
      .limit(2000);
    if (mErr) throw new AppError(mErr.message, 500);
    for (const m of (data || []) as Mail[]) {
      // An out-of-office is not the buyer writing back. Counted, it would
      // flag the deal "waiting on you" over a robot.
      if (m.auto_reply_kind) continue;
      const touched = new Set<string>();
      for (const a of [m.from_email, m.to_email]) {
        for (const dealId of addressToDeals.get(String(a || '').toLowerCase()) || []) touched.add(dealId);
      }
      for (const dealId of touched) mailByDeal.set(dealId, [...(mailByDeal.get(dealId) || []), m]);
    }
  }

  const nowIso = new Date().toISOString();
  const nextMeeting = new Map<string, string>();
  const overdue = new Map<string, number>();
  /** Meetings and calls already held on each deal, inside the window. */
  const held = new Map<string, DealTouchInput[]>();
  await Promise.all(chunk(ids).map(async (slice) => {
    const [ev, tk, past] = await Promise.all([
      supabaseAdmin.from('crm_events').select('deal_id, starts_at')
        .eq('user_id', userId).in('deal_id', slice).gte('starts_at', nowIso)
        .order('starts_at', { ascending: true }),
      supabaseAdmin.from('crm_tasks').select('deal_id')
        .eq('user_id', userId).in('deal_id', slice).eq('is_done', false).lt('due_date', nowIso),
      supabaseAdmin.from('crm_events').select('deal_id, starts_at, type, status, contact_email')
        .eq('user_id', userId).in('deal_id', slice).gte('starts_at', since).lt('starts_at', nowIso),
    ]);
    if (ev.error) throw new AppError(ev.error.message, 500);
    if (tk.error) throw new AppError(tk.error.message, 500);
    if (past.error) throw new AppError(past.error.message, 500);
    for (const e of past.data || []) {
      // A meeting that was cancelled or that they did not turn up to is not a conversation.
      if (!e.deal_id || e.status === 'cancelled' || e.status === 'no_show') continue;
      held.set(e.deal_id, [...(held.get(e.deal_id) || []), {
        at: e.starts_at, kind: e.type === 'call' ? 'call' : 'meeting', email: e.contact_email || null,
      }]);
    }
    for (const e of ev.data || []) if (e.deal_id && !nextMeeting.has(e.deal_id)) nextMeeting.set(e.deal_id, e.starts_at);
    for (const t of tk.data || []) if (t.deal_id) overdue.set(t.deal_id, (overdue.get(t.deal_id) || 0) + 1);
  }));

  const out: Record<string, DealHealth> = {};
  for (const d of deals as any[]) {
    const addrs = people.get(d.id) || new Set<string>();
    const mail = mailByDeal.get(d.id) || [];
    let lastIn: string | null = null;
    let lastOut: string | null = null;
    const engaged = new Set<string>();
    for (const m of mail) {
      const from = String(m.from_email || '').toLowerCase();
      const inbound = m.direction === 'inbound' || addrs.has(from);
      if (inbound) {
        engaged.add(from);
        if (!lastIn || m.received_at > lastIn) lastIn = m.received_at;
      } else if (!lastOut || m.received_at > lastOut) {
        lastOut = m.received_at;
      }
    }
    const dealRoles = roles.get(d.id) || [];
    const signals: DealSignals = {
      stage: d.stage,
      created_at: d.created_at,
      stage_changed_at: d.stage_changed_at,
      expected_close_date: d.expected_close_date,
      last_inbound_at: lastIn,
      last_outbound_at: lastOut,
      response_hours: responseHours(mail, addrs),
      engaged_people: engaged.size,
      people: addrs.size,
      has_decision_maker: dealRoles.some((r) => /decision/i.test(r)),
      roles_recorded: dealRoles.length > 0,
      next_meeting_at: nextMeeting.get(d.id) || null,
      overdue_tasks: overdue.get(d.id) || 0,
    };
    const touches: DealTouchInput[] = mail.map((m) => {
      const from = String(m.from_email || '').toLowerCase();
      const inbound = m.direction === 'inbound' || addrs.has(from);
      return { at: m.received_at, kind: inbound ? 'email_in' : 'email_out', email: inbound ? from : String(m.to_email || '').toLowerCase() || null };
    });
    out[d.id] = {
      ...scoreDeal(signals),
      activity: dealContactActivity({ people: roster.get(d.id) || [], touches: [...touches, ...(held.get(d.id) || [])], windowDays: WINDOW_DAYS }),
    };
    // While they are waiting on us, Relay's read of their latest email says
    // what to do next. Mail is newest first.
    const activity = out[d.id].activity;
    if (activity?.ball === 'you') {
      const latestIn = mail.find((m, i) => touches[i]?.kind === 'email_in');
      activity.next_step = latestIn?.relay_next_step?.trim() || null;
    }
  }
  return out;
}
