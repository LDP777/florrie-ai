# SMS Works connection

The provider account is shared by Florrie. Salons do not create provider accounts.
Keep the JWT in backend secrets only, including its `JWT ` prefix from the provider dashboard.

## Controlled test

Apply the `sms_provider_deliveries` migration before sending. The table is backend-only and records references and a recipient hash, not message bodies or raw numbers. Receipts expire locally after 14 days.

Set `SMS_WORKS_JWT`, `SMS_WORKS_SENDER=Florrie`, `SMS_WORKS_LIVE_ENABLED=false`,
`SMS_WORKS_TEST_SALONS=<demo salon UUID>` and `SMS_WORKS_TEST_PHONES=<approved E.164 number>`.
Leave `SMS_PROVIDER` unset or `bird`. Only `connection_test` requests matching both exact allowlists use SMS Works; other traffic retains its current route.

Use the demo salon's SMS settings to send the approved text. A positive POST means accepted, not delivered. Use **Check delivery**, and confirm the text is visible on the handset. No automatic retry follows an uncertain send. A zero credit balance needs resolving before this test can prove delivery.

## Customer rollout

After provider platform-use requirements are settled, sender/credits are ready, and the controlled test has reached the handset, set `SMS_PROVIDER=smsworks` and `SMS_WORKS_LIVE_ENABLED=true`. Test a fictional appointment reminder before allowing customer traffic. The current implementation supports UK mobiles and a one-way named sender; it does not port or replace a salon's WhatsApp number. Marketing SMS is blocked on this route because it cannot accept STOP replies.

The existing two-minute reminder job polls the provider using an authenticated GET. A matching provider reference, local correlation ID and recipient hash are required before updating the owning salon's messages and diary activity. Accepted, delivered, failed and uncertain sends stay distinct. Missing tracking storage stops a send before the provider is contacted. Unknown sends are never replayed automatically.

The alpha sender cannot receive replies. Every non-test SMS names the salon and includes a notice directing clients to their booking link or the salon. Provider-side AI rewriting is disabled in each request. Messages over 1,280 characters are rejected, never silently truncated. Provider costs are per SMS segment; Florrie's current logical-message allowance remains unchanged.

## Rollback

Set `SMS_PROVIDER=bird` to restore the old send route. Keep the SMS Works JWT temporarily so outstanding delivery checks can finish. Setting `SMS_WORKS_LIVE_ENABLED=false` blocks live SMS Works sends immediately while retaining the allowlisted test. Neither change alters WhatsApp or Instagram.

## References

- [Official SMS Works API documentation](https://thesmsworks.co.uk/developers)
- [Official API reference](https://api.thesmsworks.co.uk/docs/api-reference.html)

The account token and any test recipient details must not be committed to this repository.
