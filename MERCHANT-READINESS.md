# Perfi — Merchant-readiness update (November 2026)

## Changes implemented in this revision
- Rebuilt the public homepage presentation with feature highlights, an explicitly labeled illustrative preview, trust messaging, and navigation.
- Added a public Features page and included it in the production static build list.
- Replaced stale ₱299 lifetime sales messaging on the homepage and About page with accurate descriptions and links to proposed plans.
- Removed the broken About video placeholder and outdated Raket PH offer.
- Kept checkout disabled while no approved merchant and verified payment integration exist.
- Preserved existing Supabase authentication, account activation, and lifetime entitlement behavior.
- Kept proposed pricing at Free, ₱299 for 12 months, and ₱499 founder lifetime for the first 50 customers.

## Still required before merchant application / live launch
1. **Verified support contact:** Provide a monitored support email and truthful business/operator identity. No email was invented.
2. **Legal review:** Privacy, Terms, and Refund pages remain drafts. Replace with complete and accurate policies after legal review, including data processing, retention, deletion, billing and refunds.
3. **Real product proof:** Add real redacted dashboard screenshots or a reviewer demo account. Current homepage preview is explicitly illustrative.
4. **Payment provider approval:** Obtain written approval for personal finance tracking software. Do not enable checkout before approval.
5. **Checkout integration:** Choose approved provider, obtain sandbox/live credentials, implement server-generated checkout, signed webhook verification, idempotent payment ledger, refunds and disputes.
6. **Access migration:** Existing database gates lifetime access. Implement 12-month annual expiry and a transactionally enforced 50-founder cap, without revoking pre-existing complimentary lifetime users. Do not publish paid annual access until this works.
7. **Tests:** `npm ci`, `npm run check`, `npm test`, `npm run build` and browser tests on a staging deployment. Current environment had missing dependencies and could not run build or full tests.

## Checkout contract to implement after approval
- Authenticated customer chooses `annual` or `founder_lifetime`.
- Server maps that choice to fixed approved provider product IDs and price; client cannot choose amount.
- Server reserves founder inventory transactionally before initiating checkout, with reservation expiry and payment completion reconciliation.
- Signed webhook verifies provider signature, event ID, amount, currency, product and user; store events idempotently.
- Grant annual access for 12 calendar months after confirmed payment or founder lifetime access after confirmed payment; preserve existing lifetime users.
- Handle refund, dispute, cancellation, pending payments and failed webhook retries.
- Never grant access from success-page redirect alone.

## Project stack
Vanilla HTML/JS + Supabase + Vercel serverless functions, not Next.js/Prisma.

## Run
`npm ci && npm run check && npm test && npm run build`
