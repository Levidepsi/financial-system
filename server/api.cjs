const { createClient } = require("@supabase/supabase-js");
const { createPayPal, configured: paypalConfigured } = require("./paypal.cjs");
const { HttpError, validateTransactions } = require("./validation.cjs");
const CategoryPolicy = require("../category-policy.js");
const { loginEmail } = require("./login-email.cjs");
const { createAccess, enabled: accessEnabled, productUrl, sessionId } = require("./access.cjs");

const DATABASE_ERRORS = {
  REVISION_CONFLICT: [409, "Another session changed your data. The latest version has been loaded; try again."],
  CATEGORY_LIMIT: [503, "The database needs the free-access update. Please contact the app administrator."],
  INVALID_CATEGORY: [400, "Enter a valid income or expense category name."],
  CHECKOUT_PENDING: [409, "You already have a checkout open for the other plan. Finish it or wait for it to expire before choosing a different plan."],
};

function result({ data, error }) {
  if (error) {
    const known = Object.entries(DATABASE_ERRORS).find(([key]) => error.message?.includes(key));
    if (known) throw new HttpError(...known[1]);
    throw new HttpError(503, "Account storage is unavailable. Please try again.");
  }
  return data;
}

function firstHeader(value) {
  return (Array.isArray(value) ? value[0] : value)?.split(",")[0]?.trim();
}

function hasTrustedOrigin(req, env) {
  const supplied = firstHeader(req.headers.origin);
  if (!supplied) return true;
  if (firstHeader(req.headers["sec-fetch-site"]) === "same-origin") return true;
  let origin;
  try { origin = new URL(supplied).origin; } catch { return false; }
  const allowed = new Set();
  try { if (env.APP_URL) allowed.add(new URL(env.APP_URL).origin); } catch { /* Fall back to the request host. */ }
  const host = firstHeader(req.headers["x-forwarded-host"]) || firstHeader(req.headers.host);
  if (host) {
    const protocol = firstHeader(req.headers["x-forwarded-proto"])
      || (/^(localhost|127\.0\.0\.1)(:|$)/i.test(host) ? "http" : "https");
    try { allowed.add(new URL(`${protocol}://${host}`).origin); } catch { /* Ignore malformed proxy headers. */ }
  }
  return allowed.has(origin);
}

async function rawBody(req) {
  // Never access Vercel's lazy req.body helper: signatures require the
  // original bytes. Vercel restores these on the data/end event stream.
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    req.on("data", (chunk) => {
      length += Buffer.byteLength(chunk);
      if (length > 4_000_000) { reject(new HttpError(413, "Request is too large.")); return; }
      chunks.push(Buffer.from(chunk));
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
    req.on("aborted", () => reject(new HttpError(400, "Request was interrupted.")));
  });
}

async function jsonBody(req) {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new HttpError(415, "Send application/json.");
  try { return JSON.parse((await rawBody(req)).toString("utf8")); }
  catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(400, "Invalid JSON."); }
}

function createHandler({ env = process.env, db: providedDb, fetch: sendRequest = globalThis.fetch } = {}) {
  let db = providedDb;
  const authConfigured = () => Boolean(env.SUPABASE_URL && env.SUPABASE_ANON_KEY && env.SUPABASE_SERVICE_ROLE_KEY);
  // Billing is deliberately disabled even if old Stripe credentials remain.
  const billingConfigured = () => false;

  function database() {
    if (!authConfigured()) throw new HttpError(503, "Account sign-in is not configured yet.");
    return db ||= createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY,
      { auth: { persistSession: false, autoRefreshToken: false } });
  }
  async function accountFor(userId) {
    result(await database().from("monea_accounts").upsert({ user_id: userId }, { onConflict: "user_id", ignoreDuplicates: true }));
    return result(await database().from("monea_accounts").select("*").eq("user_id", userId).single());
  }
  const access = createAccess({ env, database, sendRequest });
  const paypal = createPayPal({ env, database, fetcher: sendRequest });
  return async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store, private");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      const url = new URL(req.url, "http://localhost");
      const route = url.searchParams.get("route") || url.pathname.replace(/^\/api\/?/, "");
      if (route.startsWith("page/")) {
        if (req.method !== "GET") throw new HttpError(405, "Method not allowed.");
        await access.page(req, res, route.slice(5));
        return;
      }
      if (route === "paypal/create" || route === "paypal/capture") {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed.");
        if (!req.headers.origin || !hasTrustedOrigin(req, env)) throw new HttpError(403, "Unrecognized request origin.");
        const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
        if (!token) throw new HttpError(401, "Log in before purchasing.");
        const { data: auth, error } = await database().auth.getUser(token);
        if (error || !auth?.user) throw new HttpError(401, "Invalid login session.");
        const body = await jsonBody(req);
        const output = route === "paypal/create" ? await paypal.create(auth.user, body.plan) : await paypal.capture(auth.user, body.orderId);
        res.end(JSON.stringify(output));
        return;
      }
      if (route.startsWith("billing/") || route.startsWith("stripe/")) {
        throw new HttpError(410, "Perfi uses a one-time purchase through Raket PH. In-app subscriptions and billing are disabled.");
      }
      if (route === "config" && req.method === "GET") {
        res.end(JSON.stringify({ configured: authConfigured(), billingConfigured: billingConfigured(), paypalConfigured: paypalConfigured(env),
          accessEnabled: accessEnabled(env), productUrl: productUrl(env),
          supabaseUrl: authConfigured() ? env.SUPABASE_URL : null,
          supabaseAnonKey: authConfigured() ? env.SUPABASE_ANON_KEY : null }));
        return;
      }
      if (route === "auth/register") {
        if (accessEnabled(env)) throw new HttpError(403, "Create your account through the activation page after purchasing Perfi.");
        if (req.method !== "POST") { res.setHeader("Allow", "POST"); throw new HttpError(405, "Method not allowed."); }
        if (!hasTrustedOrigin(req, env)) {
          throw new HttpError(403, "Unrecognized request origin.");
        }
        const body = await jsonBody(req);
        const email = typeof body?.email === "string" ? body.email.trim() : "";
        const password = typeof body?.password === "string" ? body.password : "";
        if (!email || email.length > 254 || !email.includes("@") || /[\u0000-\u001f\u007f]/.test(email)) {
          throw new HttpError(400, "Enter a valid email address.");
        }
        if (password.length < 8 || password.length > 72) {
          throw new HttpError(400, "Use a password between 8 and 72 characters.");
        }
        const { error } = await database().auth.admin.createUser({ email, password, email_confirm: true });
        if (error) {
          if (["email_exists", "user_already_exists"].includes(error.code)
            || /already (been )?registered|already exists/i.test(error.message || "")) {
            throw new HttpError(409, "An account already exists for this email. Sign in instead.");
          }
          if (error.status && error.status < 500) throw new HttpError(400, error.message || "Could not create the account.");
          throw new HttpError(503, "Could not create the account. Please try again.");
        }
        res.statusCode = 201;
        res.end(JSON.stringify({ created: true }));
        return;
      }
      if (["activation/session", "activation/register"].includes(route)) {
        if (!accessEnabled(env)) throw new HttpError(503, "Activation is not enabled yet.");
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed.");
        if (!req.headers.origin || !hasTrustedOrigin(req, env)) throw new HttpError(403, "Unrecognized request origin.");
        if (route === "activation/session") {
          let identity;
          try { identity = await access.webIdentity(req); } catch (error) { if (![401, 403].includes(error.status)) throw error; }
          if (identity) { res.end(JSON.stringify({ state: "active", redirect: "/dashboard" })); return; }
          const session = await access.activation(req, res, true);
          res.end(JSON.stringify({ state: session.state }));
        } else {
          const result = await access.register(req, res, await jsonBody(req));
          res.statusCode = 201;
          res.end(JSON.stringify(result));
        }
        return;
      }
      const allowed = { account: "GET", transactions: "PUT", "transactions/carry-forward": "POST", categories: "POST", "reports/history": "GET", "auth/login-notification": "POST",
        "auth/session": "POST", "auth/activity": "POST", "auth/logout": "POST" };
      if (!Object.hasOwn(allowed, route)) throw new HttpError(404, "Not found.");
      if (req.method !== allowed[route]) { res.setHeader("Allow", allowed[route]); throw new HttpError(405, "Method not allowed."); }
      if (req.method !== "GET" && !hasTrustedOrigin(req, env)) {
        throw new HttpError(403, "Unrecognized request origin.");
      }
      const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
      if (!token) throw new HttpError(401, "Sign in to continue.");
      const { data: auth, error } = await database().auth.getUser(token);
      if (error || !auth?.user) throw new HttpError(401, "Your session expired. Sign in again.");
      const user = auth.user;
      if (route === "auth/logout") {
        if (accessEnabled(env)) await access.logout(req, res, user, token);
        res.end(JSON.stringify({ loggedOut: true }));
        return;
      }
      if (accessEnabled(env)) await access.authorize(user.id, sessionId(token), req.method !== "GET" && route !== "auth/login-notification");
      if (route === "auth/session") {
        if (accessEnabled(env)) await access.bridge(req, res, user, token);
        res.end(JSON.stringify({ access: "lifetime", redirect: "/dashboard" }));
        return;
      }
      if (route === "auth/activity") { res.end(JSON.stringify({ active: true })); return; }
      if (route === "auth/login-notification") {
        const signedInAt = Date.parse(user.last_sign_in_at);
        const age = Date.now() - signedInAt;
        if (!user.email || !Number.isFinite(age) || age < 0 || age > 5 * 60 * 1000) {
          throw new HttpError(400, "A recent login is required.");
        }
        let notification = "unavailable";
        if (env.RESEND_API_KEY && env.LOGIN_EMAIL_FROM) {
          try {
            const response = await sendRequest("https://api.resend.com/emails", {
              method: "POST",
              headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json",
                "Idempotency-Key": `login/${user.id}/${signedInAt}` },
              body: JSON.stringify({ from: env.LOGIN_EMAIL_FROM, to: [user.email],
                ...loginEmail(signedInAt) }),
              signal: AbortSignal.timeout(5000),
            });
            if (response.ok) {
              notification = "sent";
              console.log("Login notification email accepted by Resend.");
            }
            else console.warn("Login notification email was rejected:", response.status);
          } catch (error) {
            // Log only diagnostic identifiers, never request headers or email contents.
            const diagnostic = [error?.name, error?.cause?.code]
              .filter((value) => typeof value === "string" && /^[A-Za-z0-9_]+$/.test(value))
              .join(" / ");
            console.warn("Login notification email could not be sent:", diagnostic || "Unknown error");
          }
        } else {
          const missing = ["RESEND_API_KEY", "LOGIN_EMAIL_FROM"].filter((name) => !env[name]);
          console.warn("Login notification email skipped. Missing server configuration:", missing.join(", "));
        }
        res.end(JSON.stringify({ notification }));
        return;
      }
      const account = await accountFor(user.id);
      let payload;
      if (route === "account") {
        const details = result(await database().rpc("monea_account_details", { p_user_id: user.id }));
        payload = { user: { id: user.id, email: user.email }, categories: details.categories, plan: "free", revision: account.revision,
          transactions: account.transactions };
      } else if (route === "categories") {
        const body = await jsonBody(req);
        const category = CategoryPolicy.normalize(body?.type, body?.name);
        if (!category || !Number.isSafeInteger(body.revision) || body.revision < 0) throw new HttpError(400, "Enter a valid category and revision.");
        payload = result(await database().rpc("monea_create_category", {
          p_user_id: user.id, p_revision: body.revision, p_type: category.type, p_name: category.name,
        }));
      } else if (route === "reports/history") {
        payload = { transactions: account.transactions };
      } else if (route === "transactions/carry-forward") {
        const body = await jsonBody(req);
        // Allow the client's current month across time zones at month boundaries.
        const allowedMonths = [-1, 0, 1].map(days => new Date(Date.now() + days * 86400000).toISOString().slice(0, 7));
        if (!allowedMonths.includes(body?.month) || !Number.isSafeInteger(body?.revision) || body.revision < 0) throw new HttpError(400, "Invalid month or revision.");
        payload = result(await database().rpc("monea_carry_forward", {
          p_user_id: user.id, p_revision: body.revision, p_month: body.month,
        }));
      } else if (route === "transactions") {
        const body = await jsonBody(req);
        if (!Number.isSafeInteger(body?.revision) || body.revision < 0) throw new HttpError(400, "Invalid revision.");
        payload = result(await database().rpc("monea_save_transactions", {
          p_user_id: user.id, p_revision: body.revision, p_transactions: validateTransactions(body.transactions),
        }));
      }
      res.end(JSON.stringify(payload));
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 503;
      res.statusCode = status;
      res.end(JSON.stringify({ error: error instanceof HttpError ? error.message : "The service is temporarily unavailable. Please try again." }));
    }
  };
}

module.exports = { createHandler, rawBody };
