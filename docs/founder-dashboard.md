# Founder dashboard

Open `/founder` on Florrie. This workspace has its own auth entry at `/founder/login`, outside salon approval, onboarding and subscription gates. Those gates do not grant founder access.

## Access

Every API request verifies the bearer with Supabase Auth, checks its live session and an enabled `founder_operators` row, and records a minimal access audit before reading analytics. Operator grants are explicit Auth UUIDs. Editable metadata, email aliases, salon plans and internal-account labels cannot grant access. The migration creates no operators; bootstrap is an operator task after verifying the person's Auth identity.

Only Levi's verified personal account was enabled for the first release. Demo and app-review accounts have no founder grant. Disable or delete a grant to revoke the next request; no role cache is used.

`founder_operators`, `founder_account_labels` and `founder_access_events` have RLS and no browser-role table or RPC privileges. Analytics RPCs are service-only, use SECURITY INVOKER and a fixed empty search path. The service receives narrow Auth-column grants, not credential or session-tracking columns.

## Data

- **Overview:** approved artists, registrations, recorded business activity, setup and operational issues.
- **Accounts:** all retained Auth identities, split into approved artists, pending profiles and identities without a salon profile. Search, stable pagination, filtered CSV and account detail are available.
- **Activity:** daily operational counts, feature use, stored connection status and activity cohorts.
- **Revenue:** provider-verified Florrie billing, separate from reconciled salon-ledger receipts.
- **Operations:** recorded job outcomes and queues needing attention. This is not a real-time infrastructure health probe.

Dates are inclusive UTC dates, limited to 366 days. A range ending today stops at the current check. Its comparison covers the same elapsed duration immediately beforehand. Current configuration, approval and subscription labels are snapshots, even when a historical reporting range is selected.

Activity may come from a client booking or an automation. It does not prove an artist opened the app. App opens, time spent and human DAU are unavailable. Optional product analytics remains disabled. Deleted records are absent from historical aggregates. Internal accounts are excluded only through explicit private labels; names and email patterns are never used as guesses.

SQL aggregates read the complete matching records. They do not inherit a 1,000-row API sample limit. A missing or failed source is shown as unavailable, not a measured zero. Stripe totals are withheld when their scope or payment evidence cannot be verified. Salon receipts follow the existing ledger reconciliation rules and remain separate from Florrie's revenue.

The browser receives platform-account metadata and aggregate counts. Auth identities without a salon profile may belong to booking customers; their account email is included in the private directory. The dashboard does not read salon client contact records, message contents, consultation answers, AI prose, media, credentials or Stripe account identifiers. The CSV is limited to the same account fields, escapes formulas and fails explicitly above 10,000 matching accounts.

## API and privacy

The frontend uses authenticated, bodyless POST reads on `/api/founder/access`, `/dashboard`, `/accounts`, `/accounts/:authId` and `/accounts-export`. GET is available for trusted tooling. The POST form prevents old installed service workers from caching founder data. New workers also use NetworkOnly for founder paths. Responses use no-store, Authorization variance and no-index headers. Session changes, permission errors and sign-out clear displayed data; old requests cannot restore it.

Access audits retain actor/session UUID, a fixed endpoint/action and an optional account UUID. They contain no queries, search terms, email, IP, user agent or response data. A daily job removes entries older than 90 days. Actor deletion cascades grants, labels and access events.

## Checks

Backend tests cover authenticated route boundaries, live grant/session revocation, SQL privileges, audit failures, export injection, complete pagination, date arithmetic, financial reconciliation and Stripe verification. `npm run check:founder --workspace frontend` covers the dashboard interactions, mobile layout, identity changes, exports and real App/Login routing. The frontend build renders the new page with every other page before bundling.
