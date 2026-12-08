# Perfi PayPal one-time checkout (sandbox-first)

This adds server-side PayPal Orders v2 create/capture endpoints and an additive Supabase migration. It does NOT turn on checkout by default.

1. Create/verify a PayPal Business account and a REST API app in PayPal Developer Dashboard. Confirm PHP currency is supported for your account. Confirm the financial software use case is permitted.
2. Run `supabase/migrations/005_paypal_one_time.sql` in Supabase SQL editor AFTER migration 004, and test against a staging database first.
3. Add to Vercel: `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_ENVIRONMENT=sandbox`, `PAYPAL_CHECKOUT_ENABLED=true`, `APP_URL=https://perfi.asia`. Never use `NEXT_PUBLIC_` for PayPal secrets.
4. The authenticated client must POST `/api/paypal/create` with `{ "plan":"annual" }` or `{"plan":"lifetime"}` and a Supabase Bearer access token. Redirect to returned `approvalUrl` (if PayPal returns it). After approval, POST `/api/paypal/capture` with `{ "orderId":"..." }` and the same authenticated user token. Show a pending state until capture succeeds.
5. Test annual and lifetime purchases, double capture, unauthorized requests, amount mismatch, cancellations, access expiration, and founder capacity.

## IMPORTANT limitations before launch
- The existing site requires a purchased activation to create an account when `PERFI_ACCESS_ENABLED=true`. **New customers cannot yet self-register before checkout**. You must implement a safe free-registration or payment-first onboarding flow before enabling public checkout. Do not disable access enforcement as a shortcut.
- No checkout buttons were enabled on the public pricing page, because the onboarding dependency above is unresolved.
- No PayPal webhook, automatic refund/chargeback revocation, payment recovery, founder slot reservation, or email receipt reconciliation is implemented. Capture relies on an authenticated customer returning and calling the capture endpoint. A payment that completes without the browser returning requires manual reconciliation.
- Founder capacity is enforced during activation, not reserved before checkout. The 51st payment could succeed and require a refund; resolve this before launching the founder offer.
- The current SQL supports one active PayPal access record per user. Annual renewals and upgrade transitions need explicit business rules and tests.
- Verify PayPal API schema and supported payment methods in your sandbox account. Never deploy live until all issues above are resolved.
- The migration preserves complimentary lifetime entitlements. Refunds must revoke the corresponding PayPal entitlement only after independently verifying the refund.
