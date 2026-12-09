import { supabaseAdmin } from '../config/supabase.js';
import {
  domainPaceBlock, domainPaceFromSettings,
  type DomainPaceBlock, type DomainPaceRow, type DomainPaceSettings,
} from '@lemlist/shared';

/* ═══════════════════════════════════════════════════════════════════════
   The sending-domain pace, as the send path needs to read it (122).

   The database decides: reserve_warmup_send refuses a mailbox whose domain
   is inside its gap or over its daily cap. This read only lets the server
   tell those refusals apart from a mailbox that is out of sends, so a
   contact waits a couple of minutes for the domain instead of an hour for
   "capacity". It never grants a send, so failing here costs an
   explanation, not a burst: it falls back to "no domain wait known".
   ═══════════════════════════════════════════════════════════════════════ */

export interface DomainPaceView {
  settings: DomainPaceSettings;
  rows: Map<string, DomainPaceRow>;
  block(email: string | null | undefined, now?: Date): DomainPaceBlock;
}

export async function loadDomainPace(userId: string): Promise<DomainPaceView> {
  let settings = domainPaceFromSettings(null);
  const rows = new Map<string, DomainPaceRow>();
  try {
    const { data } = await supabaseAdmin
      .from('user_settings')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();
    settings = domainPaceFromSettings(data as any);
    if (settings.enabled) {
      const { data: paced, error } = await supabaseAdmin
        .from('sending_domain_pace')
        .select('domain, next_send_allowed_at, day, sends_day')
        .eq('user_id', userId);
      // Before 122 runs the table is missing and nothing is paced by domain.
      if (error) settings = { ...settings, enabled: false };
      for (const r of (paced || []) as DomainPaceRow[]) rows.set(r.domain, r);
    }
  } catch {
    settings = { ...settings, enabled: false };
  }
  return {
    settings,
    rows,
    block: (email, now) => domainPaceBlock(email, settings, rows, now),
  };
}
