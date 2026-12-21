/* ═══════════════════════════════════════════════════════════════════════
   A follow-up never goes out from a mailbox the campaign does not use.

   Forex test 1: on 10 Dec an unticked personal Gmail sent part of the
   campaign through the old last-resort fallback (fixed in #672). The
   follow-up path still kept "same mailbox as the first email" above the
   campaign's ticked list, so those people's follow-ups would have come
   from the Gmail again. The rule is checked here, and the send path is
   checked to apply it before it reserves the old mailbox.

   Run: npx tsx scripts/follow-up-pool-check.mts
   ═══════════════════════════════════════════════════════════════════════ */

process.env.SUPABASE_URL ||= 'http://localhost:54321';
process.env.SUPABASE_ANON_KEY ||= 'check';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'check';
process.env.TRACKING_SECRET ||= 'check-secret-at-least-16';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);

import { readFileSync } from 'node:fs';
const { followUpMayUseMailbox } = await import('../src/services/email-sender.service.js');

let pass = 0, fail = 0;
function is(label: string, cond: boolean) {
  if (cond) { pass++; console.log(`  ok   ${label}`); } else { fail++; console.log(`  FAIL ${label}`); }
}

const pool = ['charlotte', 'james', 'oliver', 'sophie'];
console.log('which mailbox a follow-up may use');
is('the mailbox that started it, when it is ticked', followUpMayUseMailbox('james', pool));
is('not an unticked mailbox that started it', !followUpMayUseMailbox('gmail', pool));
is('any mailbox when the campaign has no ticked list', followUpMayUseMailbox('gmail', []));
is('none when there was no earlier email', !followUpMayUseMailbox(null, pool));

console.log('\nthe send path applies it before reserving the old mailbox');
const src = readFileSync(new URL('../src/services/email-sender.service.ts', import.meta.url), 'utf8');
const gate = src.indexOf('followUpMayUseMailbox(previousMailboxId');
const branch = src.indexOf('if (previousMailboxId && previousAllowed)');
const reserve = src.indexOf('sse.reserveWarmupSend(previous.id');
is('the rule is consulted', gate > 0);
is('and gates the same-mailbox branch', branch > gate && reserve > branch);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
