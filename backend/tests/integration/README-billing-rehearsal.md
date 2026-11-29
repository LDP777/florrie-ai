# Billing provider rehearsal

This opt-in test uses a real Stripe **sandbox**, signed Stripe CLI events and an isolated in-memory PostgreSQL database. It never connects to the production database or sends email. Messages are captured for a separately authorised delivery test.

It verifies the upcoming amount, a declined renewal, one grace period, payment recovery, reordered and duplicate events, and cancellation through the next billing date. Temporary Stripe fixtures remain in the sandbox; test clocks expire automatically. The test creates no live charge.

Supply these environment variables before running it:

- `FLORRIE_BILLING_REHEARSAL=test-only`
- `BILLING_REHEARSAL_KEY_FILE`: absolute path to a privately stored `sk_test_` secret
- `BILLING_REHEARSAL_ACCOUNT`: the expected sandbox account ID
- `BILLING_REHEARSAL_STRIPE_CLI`: absolute path to the official Stripe CLI
- `BILLING_REHEARSAL_OUTPUT`: private directory outside the repository for evidence
- `BILLING_REHEARSAL_EMAIL`: controlled mailbox address used in captured messages only

From the repository root, run:

```sh
npx vitest run --config backend/vitest.billing-rehearsal.config.js
```

The evidence JSON explicitly separates provider state checks from inbox delivery. Captured message bodies are written under the private output directory with mode 0600. Keep those files out of Git.
