/* ═══════════════════════════════════════════════════════════════════════
   What Relay reads before it answers anyone.

   Relay used to see the person's new message and up to six earlier inbox
   messages. Campaign emails are not inbox messages - they are recorded as
   campaign activity - so the email that started the conversation, the one
   the person is actually answering, was the one thing Relay never saw. Its
   drafts answered a reply without knowing what had been said to provoke it.

   This builds the whole conversation, oldest first:
     - every campaign email sent to this person in the campaign the reply
       belongs to, rebuilt from the step it was sent from,
     - every message in the inbox to or from them, quotes removed,
     - and, as a last resort when neither is known, the email quoted at the
       bottom of their reply, which is exactly what they had in front of them.

   Every source is optional and every failure is swallowed: Relay with less
   context is still Relay, and an inbox sync must never stop on this.
   ═══════════════════════════════════════════════════════════════════════ */

import { supabaseAdmin } from '../config/supabase.js';
import { renderMergeTags } from '@lemlist/shared';
import { stripQuoted, htmlToText } from '../utils/mail-kind.js';

interface Turn { at: string; who: 'us' | 'them'; label: string; text: string }

/** Pick the first wording of every {a|b} spintax group. */
export function firstWording(text: string): string {
  let out = text || '';
  for (let i = 0; i < 20; i++) {
    const next = out.replace(/\{([^{}]*\|[^{}]*)\}/g, (_m, inner: string) => inner.split('|')[0]);
    if (next === out) break;
    out = next;
  }
  return out;
}

function clip(text: string, max: number): string {
  const t = (text || '').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > max ? `${t.slice(0, max)}...` : t;
}

/** The campaign emails this person was sent, rebuilt from their steps. */
async function campaignTurns(message: any): Promise<Turn[]> {
  if (!message.campaign_id) return [];
  let ccId: string | null = message.campaign_contact_id || null;
  if (!ccId && message.contact_id) {
    const { data } = await supabaseAdmin
      .from('campaign_contacts')
      .select('id')
      .eq('campaign_id', message.campaign_id)
      .eq('contact_id', message.contact_id)
      .limit(1)
      .maybeSingle();
    ccId = data?.id ?? null;
  }
  if (!ccId) return [];

  const { data: sent } = await supabaseAdmin
    .from('campaign_activities')
    .select('step_id, occurred_at, metadata')
    .eq('campaign_contact_id', ccId)
    .eq('activity_type', 'sent')
    .order('occurred_at', { ascending: true })
    .limit(8);
  const stepIds = [...new Set((sent || []).map((s: any) => s.step_id).filter(Boolean))] as string[];
  if (stepIds.length === 0) return [];

  const [{ data: steps }, { data: contact }] = await Promise.all([
    supabaseAdmin.from('campaign_steps').select('id, step_order, subject, body_text, body_html').in('id', stepIds),
    message.contact_id
      ? supabaseAdmin.from('contacts').select('*').eq('id', message.contact_id).maybeSingle()
      : Promise.resolve({ data: null } as { data: any }),
  ]);
  const byId = new Map((steps || []).map((s: any) => [s.id, s]));

  return (sent || []).flatMap((s: any) => {
    const step = byId.get(s.step_id);
    if (!step) return [];
    const raw = step.body_text || htmlToText(step.body_html || '');
    const body = firstWording(renderMergeTags(raw, { contact: contact || {}, defer: [] }));
    const subject = firstWording(renderMergeTags(String(s.metadata?.subject || step.subject || ''), { contact: contact || {}, defer: [] }));
    if (!body.trim()) return [];
    return [{
      at: s.occurred_at,
      who: 'us' as const,
      label: `We sent (campaign email ${Number(step.step_order ?? 0) + 1}${subject ? `, subject "${subject}"` : ''})`,
      text: clip(body, 1500),
    }];
  });
}

/** Every inbox message to or from this person before the one being answered. */
async function inboxTurns(message: any): Promise<Turn[]> {
  const other = String(message.direction === 'outbound' ? message.to_email : message.from_email || '').toLowerCase();
  if (!other || !message.user_id) return [];
  // Wildcards escaped: ILIKE is a case-blind equals here, and the "_" in
  // jo_smith@ otherwise matches any character, pulling in other people's mail.
  const safe = other.replace(/([%_\\])/g, '\\$1').replace(/"/g, '');
  const { data } = await supabaseAdmin
    .from('inbox_messages')
    .select('id, direction, subject, body_text, body_html, received_at')
    .eq('user_id', message.user_id)
    .or(`from_email.ilike."${safe}",to_email.ilike."${safe}"`)
    .lt('received_at', message.received_at || new Date().toISOString())
    .order('received_at', { ascending: false })
    .limit(10);
  return (data || []).filter((m: any) => m.id !== message.id).map((m: any) => ({
    at: m.received_at,
    who: m.direction === 'outbound' ? 'us' as const : 'them' as const,
    label: m.direction === 'outbound' ? 'We wrote' : 'They wrote',
    text: clip(stripQuoted(m.body_text || htmlToText(m.body_html || '')).text, 1200),
  })).filter((t) => t.text);
}

export interface RelayConversation {
  /** The conversation before the new message, oldest first, as plain text. */
  transcript: string;
  /** True when the email that started it all is in the transcript. */
  hasOurOutreach: boolean;
}

/**
 * The conversation before `message`, oldest first, with our side included.
 * Kept to roughly `maxChars` by dropping the oldest middle turns first: the
 * opening email and the latest exchanges are what a reply depends on.
 */
export async function relayConversation(message: any, maxChars = 7000): Promise<RelayConversation> {
  const [campaign, inbox] = await Promise.all([
    campaignTurns(message).catch(() => [] as Turn[]),
    inboxTurns(message).catch(() => [] as Turn[]),
  ]);
  let turns = [...campaign, ...inbox].sort((a, b) => String(a.at).localeCompare(String(b.at)));

  let hasOurOutreach = turns.some((t) => t.who === 'us');
  if (!hasOurOutreach && message.direction !== 'outbound') {
    // Nothing on record from our side: the email quoted under their reply
    // is what they were looking at when they wrote it.
    const quoted = stripQuoted(message.body_text || htmlToText(message.body_html || '')).quoted;
    const cleaned = quoted.split('\n').map((l) => l.replace(/^\s*>+\s?/, '')).join('\n').trim();
    if (cleaned.length > 20) {
      turns = [{ at: '', who: 'us', label: 'Our email, as quoted in their reply', text: clip(cleaned, 1500) }, ...turns];
      hasOurOutreach = true;
    }
  }

  const render = (list: Turn[]) => list
    .map((t) => `${t.label}${t.at ? ` (${String(t.at).slice(0, 10)})` : ''}:\n${t.text}`)
    .join('\n\n---\n\n');

  // Keep the first turn and as many of the latest as fit.
  let text = render(turns);
  while (text.length > maxChars && turns.length > 2) {
    turns = [turns[0], ...turns.slice(2)];
    text = render(turns);
  }
  return { transcript: text.slice(0, maxChars), hasOurOutreach };
}
