# Signup through first send

## Running the isolated check

Run from the repository root after installing workspace dependencies. No customer credentials or Stripe account required.

```sh
export QA_DEPS="$(mktemp -d)"
npm install --prefix "$QA_DEPS" --ignore-scripts --no-save @electric-sql/pglite smtp-server
node --import tsx server/scripts/journey-check.mts
```

The test uses an in-memory database, signed webhook fixtures, the application controllers and a loopback SMTP listener. It substitutes Auth, Stripe network calls, mailbox persistence and campaign scheduling. It inserts send activity after SMTP acceptance. Test the actual worker, provider login, Stripe hosted page and final delivery separately.

## Before releasing

1. Apply signup-counts.sql and activation.sql once per database. Both are already installed on the main Sincerely project. Check that the Supabase confirmation redirect allowlist includes the exact client origin with /start. Deploy the API and client together with the campaign worker running.
2. On staging, follow a hero signup with a new controlled address. Verify confirmation, /start, and one verified registration under hero in conversion-report.sql. Anonymous counts are requests and can include repeat visits. OAuth and older registrations may have unknown source.
3. Cancel Stripe test checkout. Expect checkout_started only. Complete it with a test card and confirm the signed webhook. A trial should increment checkout_completed without ever_paid. Verify a positive subscription invoice separately.
4. Connect a controlled inbox. Test failed credentials and retry. Check that a connection test leaves first_send unchanged. Import only an approved test recipient, schedule one message, then check campaign_launched. Wait for the worker and confirm the recipient received the message. Compare the report before and after. Replay a webhook and refresh the page to check deduplication.
5. Inspect logs for Conversion write failures. Counters are best effort. The SQL counts distinct account milestones independently because Free skips checkout. First send reflects recorded send activity, not inbox placement. Historical counts can change when campaigns or accounts are deleted. Use the seven-day rate only for accounts at least seven days old.
