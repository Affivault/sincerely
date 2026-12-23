/* ═══════════════════════════════════════════════════════════════════════
   The bugs a full-repo audit found, held shut.

   Each of these failed silently in production: nothing threw, a page
   simply showed the wrong thing or a job simply never ran. That is the
   kind of bug that comes back without anyone noticing, so each gets an
   assertion here - behavioural where the code can be driven without a
   database, and against the source where the bug was a wiring mistake.

   Run: npx tsx scripts/audit-regressions-check.mts
   ═══════════════════════════════════════════════════════════════════════ */

import { readFileSync } from 'node:fs';
import { launchGate } from '@lemlist/shared';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Some checks load real server modules, which refuse to start unconfigured.
process.env.SUPABASE_URL ||= 'https://stub.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'stub';
process.env.SUPABASE_ANON_KEY ||= 'stub';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
process.env.TRACKING_SECRET ||= 'audit-secret-at-least-16';

let pass = 0, fail = 0;
const is = (label: string, cond: boolean, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${detail ? `\n         ${detail}` : ''}`); }
};

const here = dirname(fileURLToPath(import.meta.url));
const srv = (p: string) => readFileSync(join(here, '../src', p), 'utf8');
const cli = (p: string) => readFileSync(join(here, '../../client/src', p), 'utf8');

console.log('one router per path');
{
  // Two routers on one path answer GET / in mount order, so the second is
  // unreachable. That is how the segment revenue report received the list
  // of saved segments instead of a report.
  const index = srv('routes/index.ts');
  const mounts = [...index.matchAll(/routes\.use\('([^']+)'/g)].map((m) => m[1]);
  const dupes = mounts.filter((p, i) => mounts.indexOf(p) !== i);
  is('no path is mounted twice', dupes.length === 0, dupes.join(', '));
  is('the revenue report has its own path', mounts.includes('/segment-revenue'));
  is('and the client asks it there', /'\/segment-revenue'/.test(cli('api/segments.api.ts')));
}

console.log('\nscheduled campaigns start');
{
  const seq = srv('services/sequence.service.ts');
  const worker = srv('jobs/workers/sequence.worker.ts');
  is('something promotes a due scheduled campaign to running',
     /export async function promoteDueScheduledCampaigns/.test(seq)
     && /\.eq\('status', 'scheduled'\)/.test(seq.slice(seq.indexOf('promoteDueScheduledCampaigns'))));
  is('and the worker runs it', /promoteDueScheduledCampaigns/.test(worker));
  is('a failing stage cannot starve the others',
     (worker.match(/await stage\(/g) || []).length >= 4);

  const campaigns = srv('services/campaigns.service.ts');
  const pause = campaigns.slice(campaigns.indexOf('async pause('), campaigns.indexOf('async resume('));
  is('a scheduled campaign can be held', /'scheduled'/.test(pause));
  const cancel = campaigns.slice(campaigns.indexOf('async cancel('), campaigns.indexOf('async clone('));
  is('and called off', /'scheduled'/.test(cancel));
}

console.log('\nlaunch is the only way to start a campaign');
{
  const campaigns = srv('services/campaigns.service.ts');
  const list = campaigns.slice(
    campaigns.indexOf('const UPDATABLE_CAMPAIGN_FIELDS'),
    campaigns.indexOf(']);', campaigns.indexOf('const UPDATABLE_CAMPAIGN_FIELDS')),
  );
  is('status is not a writable field', !/'status'/.test(list), list);
  is('the launch gate is the shared rule', /launchGate\(report\)/.test(campaigns));
  const failing = (id: string) => ({
    verdict: 'blocked' as const,
    checks: [{ id, group: 'reputation' as const, label: id, status: 'fail' as const, headline: '', detail: null, fix: null, facts: [] }],
  });
  is('a lifetime bounce rate does not wall off every future launch', launchGate(failing('bounce_rate')).gate === 'risky');
  is('nor does a used-up daily allowance', launchGate(failing('capacity')).gate === 'risky');
  is('an unauthenticated domain still does', launchGate(failing('domain_auth')).gate === 'blocked');
}

console.log('\na restart does not hand out a second day of sending');
{
  const sse = srv('services/sse.service.ts');
  const reset = sse.slice(sse.indexOf('export async function resetDailySendCounts'));
  is('the daily reset is guarded by the row, not by process memory',
     /last_send_reset_at\.lt\./.test(reset.slice(0, 1200)));
  is('and both counters move together',
     /sends_today: 0/.test(reset.slice(0, 1200)) && /warmup_sent_today: 0/.test(reset.slice(0, 1200)));
}

console.log('\nevery lifecycle written is one the database accepts');
{
  // CHECK (lifecycle IN ('prospect', 'contact', 'customer')) - anything else
  // fails the write, and every caller here swallows the failure.
  const booking = srv('services/booking.service.ts');
  const written = [...booking.matchAll(/lifecycle: '([a-z_]+)'/g)].map((m) => m[1]);
  is('the booking page only writes real lifecycles',
     written.every((v) => ['prospect', 'contact', 'customer'].includes(v)), written.join(', '));
}

console.log('\nreplies go to the other person');
{
  const inbox = srv('services/inbox.service.ts');
  is('a reply is addressed by direction',
     /function replyRecipient/.test(inbox) && /original\.direction === 'outbound' \? original\.to_email : original\.from_email/.test(inbox));
  is('and never straight to from_email', !/to: original\.from_email/.test(inbox));
  is('archive reaches the server the sync reads', /imapHostFor\(account\)/.test(inbox));
  is('a failed scheduled send is kept, not passed off as sent',
     /\.update\(isTransient\s*\? \{ sara_status: 'scheduled'[^}]*\}\s*: \{ sara_status: 'failed' \}\)/.test(inbox));
}

console.log('\nlong id lists are asked in slices');
{
  const { chunk, selectInChunks, fetchAllPages, IN_CHUNK } = await import('../src/utils/batch.js');
  const ids = Array.from({ length: 450 }, (_, i) => `id-${i}`);
  is('four hundred and fifty ids make three slices', chunk(ids).length === 3 && IN_CHUNK === 200);

  const seen: number[] = [];
  const rows = await selectInChunks(ids, async (slice) => {
    seen.push(slice.length);
    return { data: slice.map((id) => ({ id })), error: null };
  });
  is('every slice is asked, and every row comes back',
     rows.length === 450 && seen.join(',') === '200,200,50', seen.join(','));

  let threw = false;
  await selectInChunks(ids, async () => ({ data: null, error: { message: 'too long' } })).catch(() => { threw = true; });
  is('a refused slice is an error, not an empty answer', threw);

  let calls = 0;
  const paged = await fetchAllPages(async (from, to) => {
    calls++;
    const total = 2350;
    const n = Math.max(0, Math.min(to, total - 1) - from + 1);
    return { data: Array.from({ length: n }, (_, i) => from + i), error: null };
  });
  is('paging reads past the first thousand', paged.length === 2350 && calls === 3, `${paged.length} in ${calls}`);

  const contacts = srv('services/contacts.service.ts');
  is('a list filter is a join, not an id list',
     /in_list:list_contacts!inner\(list_id\)/.test(contacts)
     && !/\.from\('list_contacts'\)\s*\.select\('contact_id'\)\s*\.eq\('list_id', params\.list_id\)/.test(contacts));
  const exp = contacts.slice(contacts.indexOf('async export('), contacts.indexOf('async verificationBreakdown('));
  is('an export pages rather than stopping at 1,000', /fetchAllPages/.test(exp));
}

console.log('\nsigning in returns you to where you were going');
{
  const { safeReturnPath } = await import('../../client/src/lib/returnTo.ts');
  is('an in-app path is kept, with its query', safeReturnPath('/inbox?message=abc') === '/inbox?message=abc');
  is('another site is not', safeReturnPath('https://evil.example/') === null);
  is('nor a protocol-relative one', safeReturnPath('//evil.example') === null);
  is('nor a backslash trick', safeReturnPath('/\\evil.example') === null);
  is('nor the sign-in page itself', safeReturnPath('/login?x=1') === null);
  is('the guard remembers the way back', /rememberReturnTo\(/.test(cli('App.tsx')));
}

console.log('\na calendar day is the day it says, west of Greenwich too');
{
  // Where the bug showed: UTC midnight on the 30th is the 29th here.
  const previous = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  const { parseDay, formatDate } = await import('@lemlist/shared');
  const d = parseDay('2026-09-30');
  is('a bare date is that day, locally', !!d && d.getDate() === 30 && d.getMonth() === 8, String(d));
  is('and formats as that day', /30/.test(formatDate('2026-09-30')), formatDate('2026-09-30'));
  const instant = parseDay('2026-09-30T00:00:00Z');
  is('an instant still means the instant', !!instant && instant.getTime() === Date.UTC(2026, 8, 30));
  if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous;

  const triage = srv('services/triage.service.ts');
  is('a follow-up is stored as an instant, not a bare date',
     !/due_date: due\.toISOString\(\)\.slice\(0, 10\)/.test(triage));
}

console.log('\nsecond pass: what else failed quietly');
{
  const schedules = srv('services/sending-schedules.service.ts');
  is('deleting the default schedule names a new default', /set_default_sending_schedule/.test(schedules.slice(schedules.indexOf('delete('))));
  const team = srv('services/team.service.ts');
  const accept = team.slice(team.indexOf('acceptInvite'));
  is('an invite is only used up once the membership is written',
     // Two ways in - joining, and moving over from an empty team of one - each checked before its delete.
     (() => {
       const [move, join, ...rest] = accept.split(".from('team_invites').delete()");
       return rest.length === 1 && /if \(moveError\) throw/.test(move) && /if \(joinError\) throw/.test(join);
     })());
  is('a template keeps its plain-text body', /body_text/.test(srv('services/template.service.ts')));
  const mail = srv('services/booking-mail.service.ts');
  is('a booking confirmation is sent from a verified mailbox, never a seed',
     /is_verified/.test(mail) && /is_seed/.test(mail));
  const finder = srv('services/email-finder.service.ts');
  is('the email finder resolves over HTTPS, where port 53 is blocked',
     /resolveDoh\(/.test(finder) && !/from 'node:dns'|from 'dns'/.test(finder));
  const analytics = srv('services/analytics.service.ts');
  is('analytics joins on the owner instead of listing every campaign id',
     /campaigns!inner\(user_id\)/.test(analytics) && !/\.in\('campaign_id', campaignIds\)/.test(analytics));
  const verification = srv('services/verification.service.ts');
  const batch = verification.slice(verification.indexOf('export async function batchVerify'));
  is('a failed batch lookup is an error, not "nothing to verify"', /selectErr/.test(batch.slice(0, 1500)));
}

console.log('\nthird pass: the council audit');
{
  // imapflow waits for each row to be taken: a `break` inside its fetch loop
  // hangs every later command on that connection.
  for (const file of ['services/inbox-sync.service.ts', 'services/warmup.service.ts']) {
    const loops = srv(file).split(/for await \(const \w+ of client\.fetch\(/).slice(1);
    is(`${file} never leaves a mail fetch early`,
       loops.length > 0 && loops.every((l) => !/\bbreak;/.test(l.slice(0, l.search(/\n {2,8}\}\n/)))));
  }
  const sync = srv('services/inbox-sync.service.ts');
  is('mail that was not saved is asked for again', /if \(back\.retry\) break;/.test(sync) && /lowestFailed - 1/.test(sync));
  is('only an email sent before they wrote can be what they answer', /\.lte\('occurred_at', before\)/.test(sync));

  const sse = srv('services/sse.service.ts');
  is('a mailbox list that could not be read never means "any mailbox"',
     /if \(poolError\) throw retryLater/.test(sse) && /if \(error\) throw retryLater/.test(sse.slice(sse.indexOf('export async function getCampaignPool'))));

  const seq = srv('services/sequence.service.ts');
  is('a condition that could not be read is tried again, not answered no',
     /if \(error\) throw new TransientSequenceError\(`could not check for/.test(seq));

  // The unsubscribe link outlives the enrolment it was sent for.
  const { generateUnsubscribeId } = await import('../src/services/email-sender.service.js');
  const { parseTrackingId } = await import('../src/routes/tracking.routes.js');
  const link = generateUnsubscribeId('cc-1', 'step-1', 'user-1', 'Ana+news@Example.com');
  const read = parseTrackingId(link);
  is('an unsubscribe link says who asked',
     read?.campaignContactId === 'cc-1' && read?.userId === 'user-1' && read?.email === 'ana+news@example.com');
  const forged = Buffer.from(Buffer.from(link, 'base64url').toString('utf8').replace('user-1', 'user-2')).toString('base64url');
  is('and cannot be pointed at somebody else', parseTrackingId(forged) === null);

  const { htmlFor } = await import('../src/services/notify.service.js');
  const mixed = htmlFor('- one\nA line that is not a bullet\n- two', null, '');
  is('a line between bullets is not dropped from the email', mixed.includes('A line that is not a bullet'));
  is('a list under a heading still is one', /<ul/.test(htmlFor('Heading\n- one\n- two', null, '')));

  const settings = srv('services/settings.service.ts');
  const wipe = settings.slice(settings.indexOf('const tables = ['));
  is('deleting an account deletes its backup sign-ins, before its contacts',
     wipe.indexOf("'backup_connections'") > 0 && wipe.indexOf("'backup_connections'") < wipe.indexOf("'contacts'"));
  is('and the mailbox sign-ins', wipe.includes("'mailbox_oauth'"));

  const inboxPage = cli('pages/inbox/InboxPage.tsx');
  is('a reply draft belongs to one message', /`\$\{replyMode\}:\$\{selectedId\}`/.test(inboxPage) && /key=\{composerKey\}/.test(inboxPage));
  const builder = cli('pages/campaigns/CampaignCreatePage.tsx');
  is('saving a new campaign twice updates the first', (builder.match(/campaignsApi\.create\(/g) || []).length === 1 && /w\.campaignId = campaignId/.test(builder));
}

console.log('\nfourth pass: checking the day\'s own work');
{
  const { supabaseAdmin } = await import('../src/config/supabase.js');
  const tables: Record<string, any[]> = {};
  const realFrom = supabaseAdmin.from;
  (supabaseAdmin as any).from = (name: string) => {
    const all = (tables[name] ||= []);
    const tests: Array<(r: any) => boolean> = [];
    let patch: any = null, one = false;
    const chain: any = new Proxy({}, { get: (_t, k: string) => {
      if (k === 'then') return (res: any, rej: any) => {
        const rows = all.filter((r) => tests.every((t) => t(r)));
        // inbox_messages.sara_status is NOT NULL (migration 002).
        const bad = name === 'inbox_messages' && patch && patch.sara_status === null;
        if (patch && !bad) rows.forEach((r) => Object.assign(r, patch));
        return Promise.resolve({ data: bad ? null : one ? rows[0] ?? null : rows, count: rows.length, error: bad ? { message: 'null value in column "sara_status"' } : null }).then(res, rej);
      };
      return (...a: any[]) => {
        if (k === 'eq') tests.push((r) => r[a[0]] === a[1]);
        if (k === 'not' && a[1] === 'is') tests.push((r) => r[a[0]] != null);
        if (k === 'update') patch = a[0];
        if (k === 'single' || k === 'maybeSingle') one = true;
        return chain;
      };
    } });
    return chain;
  };

  // A tracked link only goes where we pointed it.
  const { clickIsOurs } = await import('../src/routes/tracking.routes.js');
  const { signClickUrl } = await import('../src/services/email-sender.service.js');
  const who = { campaignContactId: 'cc', stepId: 'st' };
  const sig = signClickUrl('tid', 'https://ours.example/a?b=1&c=2');
  is('a click link goes where it was sent to', await clickIsOurs('tid', 'https://ours.example/a?b=1&c=2', sig, who));
  is('and nowhere else', !(await clickIsOurs('tid', 'https://evil.example', sig, who)) && !(await clickIsOurs('other', 'https://ours.example/a?b=1&c=2', sig, who)));
  tables.campaign_activities = [{ campaign_contact_id: 'cc', step_id: 'st', activity_type: 'sent', occurred_at: '2026-12-01T00:00:00Z' }];
  is('links in emails from before signing still work', await clickIsOurs('tid', 'https://ours.example', undefined, who));
  tables.campaign_activities[0].occurred_at = '2027-01-10T00:00:00Z';
  is('leaving the signature off a newer one does not', !(await clickIsOurs('tid', 'https://evil.example', undefined, who)));

  // A scheduled email that went is recorded as sent, not left to be marked failed.
  const inbox = srv('services/inbox.service.ts');
  const sent = inbox.slice(inbox.indexOf('export async function processScheduledEmails'));
  is('a scheduled email that went is not written as null, which the table refuses',
     /sara_status: SaraStatus\.PendingReview, sara_action: null/.test(sent) && !/sara_status: null/.test(inbox));

  // A review card left open must not answer someone twice.
  const { approveReply, getQueueStats } = await import('../src/services/sara.service.js');
  tables.inbox_messages = [
    { id: 'm1', user_id: 'u', sara_status: 'approved', sara_draft_reply: 'Hi', sara_intent: 'interested' },
    { id: 'm2', user_id: 'u', sara_status: 'pending_review', sara_intent: null },
    { id: 'm3', user_id: 'u', sara_status: 'pending_review', sara_intent: 'interested' },
  ];
  const again = await approveReply('m1', 'u').then(() => null, (e: any) => e);
  is('a reply already scheduled cannot be approved as well', again?.statusCode === 409, String(again));
  is('mail Relay never read is not "waiting for review"', (await getQueueStats('u')).pending_review === 1);
  (supabaseAdmin as any).from = realFrom;

  const sender = srv('services/email-sender.service.ts');
  is('a mailbox is not reserved before the campaign\'s list is read',
     sender.indexOf('await sse.getCampaignPool(campaignId)') < sender.indexOf('await sse.selectBestSender(campaign.user_id'));
  const clone = srv('services/campaigns.service.ts');
  const body = clone.slice(clone.indexOf('async clone('));
  is('a copy is only made once its mailboxes are known', body.indexOf('getCampaignPool(id)') < body.indexOf('.insert('));

  const builder = cli('pages/campaigns/CampaignCreatePage.tsx');
  is('mailboxes that have not loaded are never saved as "any mailbox"',
     (builder.match(/campaignsApi\.setSenderPool\(/g) || []).length === 1 && /existingSenderPool === undefined && senderPoolIds\.length === 0\) return;/.test(builder));
  const page = cli('pages/inbox/InboxPage.tsx');
  is('a sent reply only closes its own composer', (page.match(/closeComposer\(`/g) || []).length === 3 && /composerNow\.current !== key/.test(page));
  is('unsent replies are wiped on sign-out', (cli('context/AuthContext.tsx').match(/clearReplyDrafts\(\)/g) || []).length === 2);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
