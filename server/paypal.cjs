// PayPal Orders v2 integration. Never trust browser-provided amounts or order IDs.
const { HttpError } = require('./validation.cjs');
const PLANS = Object.freeze({ annual: { amount: '299.00', currency: 'PHP' }, lifetime: { amount: '499.00', currency: 'PHP' } });
function configured(env) { return Boolean(env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET && env.PAYPAL_CHECKOUT_ENABLED === 'true' && env.PAYPAL_ENVIRONMENT === 'sandbox' && env.VERCEL_ENV !== 'production'); }
function base(env) { return env.PAYPAL_ENVIRONMENT === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com'; }
function createPayPal({ env, fetcher, database }) {
  async function call(path, options = {}) {
    const credentials = Buffer.from(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`).toString('base64');
    const tokenResponse = await fetcher(`${base(env)}/v1/oauth2/token`, { method: 'POST', headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' });
    if (!tokenResponse.ok) throw new HttpError(502, 'Payment service authentication failed.');
    const token = (await tokenResponse.json()).access_token;
    const response = await fetcher(`${base(env)}${path}`, { ...options, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'PayPal-Request-Id': options.requestId || '', ...(options.headers || {}) } });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new HttpError(502, `PayPal could not process this request (${response.status}).`);
    return payload;
  }
  async function create(user, plan) {
    if (!configured(env)) throw new HttpError(503, 'PayPal checkout is not enabled.');
    if (!Object.hasOwn(PLANS, plan)) throw new HttpError(400, 'Invalid plan.');
    // Sandbox only; live checkout remains disabled until reservation and refund handling are implemented.
    const pricing = PLANS[plan];
    const order = await call('/v2/checkout/orders', { method: 'POST', body: JSON.stringify({ intent: 'CAPTURE', purchase_units: [{ custom_id: user.id, reference_id: plan, amount: { currency_code: pricing.currency, value: pricing.amount }, description: `Perfi ${plan} access` }], payment_source: { paypal: { experience_context: { return_url: `${env.APP_URL}/pricing.html?payment=return`, cancel_url: `${env.APP_URL}/pricing.html?payment=cancel`, user_action: 'PAY_NOW' } } } }) });
    if (!order.id) throw new HttpError(502, 'PayPal did not return an order.');
    const { error } = await database().from('perfi_paypal_orders').insert({ paypal_order_id: order.id, user_id: user.id, plan, expected_amount: pricing.amount, currency: pricing.currency, status: 'created', payment_environment: 'sandbox' });
    if (error) throw new HttpError(503, 'Unable to store checkout. No payment was activated.');
    return { orderId: order.id, approvalUrl: order.links?.find(link => link.rel === 'approve' || link.rel === 'payer-action')?.href || null };
  }
  async function capture(user, orderId) {
    if (!configured(env)) throw new HttpError(503, 'PayPal checkout is not enabled.');
    if (!/^[A-Z0-9-]{8,64}$/i.test(orderId || '')) throw new HttpError(400, 'Invalid order ID.');
    const { data: row, error } = await database().from('perfi_paypal_orders').select('*').eq('paypal_order_id', orderId).eq('user_id', user.id).eq('payment_environment', 'sandbox').maybeSingle();
    if (error || !row) throw new HttpError(404, 'Checkout not found.');
    if (row.status === 'completed') return { status: 'completed', plan: row.plan };
    // PayPal returns 422 if already captured. Retrieve and verify the existing capture in that case.
    let order;
    try { order = await call(`/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, { method: 'POST', requestId: `perfi-${orderId}` }); }
    catch (err) { order = await call(`/v2/checkout/orders/${encodeURIComponent(orderId)}`); }
    const unit = order.purchase_units?.[0];
    const captures = unit?.payments?.captures || [];
    const paid = captures.find(c => c.status === 'COMPLETED' && c.amount?.currency_code === row.currency && c.amount?.value === row.expected_amount);
    if (order.status !== 'COMPLETED' || !paid || unit.custom_id !== user.id || unit.reference_id !== row.plan) throw new HttpError(409, 'Payment is not verified as completed.');
    const { data, error: rpcError } = await database().rpc('perfi_apply_paypal_payment', { p_order_id: orderId, p_capture_id: paid.id, p_user_id: user.id, p_environment: 'sandbox' });
    if (rpcError) throw new HttpError(503, 'Payment verified, but access could not be activated. Contact support with your PayPal order ID.');
    return data;
  }
  return { create, capture };
}
module.exports = { createPayPal, configured, PLANS };
