import { createClient } from "@supabase/supabase-js";

const dialog = document.querySelector("#account-dialog");
const message = document.querySelector("#account-message");
let client;
let config;
let user = null;
let account = null;
let mode = "loading";
let generation = 0;
let saving = false;
let refreshing = false;
let mutationVersion = 0;
let creatingAccount = false;
let authenticating = false;
let loginSuccessful = false;
let recoveryMode = null;
let protectedDashboard = document.body.dataset.accessEnforced === "true";

function publish() {
  document.dispatchEvent(new CustomEvent("monea:account", { detail: { mode, account, user } }));
  render();
}

function render() {
  document.querySelector("#account-toggle").hidden = protectedDashboard;
  document.querySelector("#profile-name").textContent = user?.email || "Financial User";
  document.querySelector("#profile-plan").textContent = mode === "loading" ? "Loading account…"
    : "Lifetime access";
  document.querySelector("#sign-in-form").hidden = !config?.configured || Boolean(user) || Boolean(recoveryMode);
  document.querySelector("#forgot-password-form").hidden = !config?.configured || recoveryMode !== "request";
  document.querySelector("#reset-password-form").hidden = !config?.configured || recoveryMode !== "update" || !user;
  document.querySelector("#account-title").textContent = recoveryMode === "update" ? "Set new password" : recoveryMode === "request" ? "Reset password" : "Account";
  document.querySelector("#sign-out").hidden = !user;
  document.querySelector("#refresh-account").hidden = !user;
}

async function request(path, options = {}) {
  const expected = generation;
  const { data, error } = await client.auth.getSession();
  if (error || !data.session || expected !== generation) throw new Error("Sign in to continue.");
  const response = await fetch(`/api/${path}`, {
    ...options,
    cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session.access_token}` },
  });
  const payload = await response.json();
  if (expected !== generation) throw new Error("Your account changed. Please try again.");
  if (!response.ok) {
    if (response.status === 401) {
      await client.auth.signOut({ scope: "local" });
      if (protectedDashboard) location.replace("/login");
    }
    if (protectedDashboard && response.status === 403) location.replace("/login?access=required");
    const failure = new Error(payload.error || "The request failed.");
    failure.status = response.status;
    throw failure;
  }
  return payload;
}

async function refresh() {
  if (!user || refreshing || saving) return;
  const expected = generation;
  const expectedMutation = mutationVersion;
  refreshing = true;
  try {
    const next = await request("account");
    if (expected !== generation || expectedMutation !== mutationVersion) return;
    account = next;
    mode = "account";
    if (!recoveryMode) message.textContent = `${loginSuccessful ? "Login successful. " : ""}${user.email}. One-time purchase. Lifetime access. No subscription. Your financial data is synced to your account.`;
    publish();
  } catch (error) {
    if (expected === generation && expectedMutation === mutationVersion && !recoveryMode) message.textContent = error.message;
    throw error;
  } finally {
    if (expected === generation && expectedMutation === mutationVersion) refreshing = false;
  }
}

function acceptSession(session) {
  const nextUser = session?.user || null;
  if (nextUser?.id === user?.id && mode !== "loading") return;
  generation += 1;
  user = nextUser;
  if (!user && protectedDashboard) { location.replace("/login"); return; }
  if (!user && recoveryMode === "update") recoveryMode = null;
  loginSuccessful = false;
  account = null;
  mode = user ? "loading" : "guest";
  saving = false;
  refreshing = false;
  message.textContent = user ? "Loading your account…" : "Sign in with your email and password to sync your data across devices. One-time purchase. Lifetime access. No subscription.";
  publish();
  // Keep asynchronous auth calls outside Supabase's auth-state lock.
  if (user) setTimeout(() => { void refresh().catch(() => {}); }, 0);
}

window.MoneaAccount = {
  get mode() { return mode; },
  get identity() { return user?.id || "guest"; },
  get plan() { return "free"; },
  open() { dialog.showModal(); },
  refresh,
  save(transactions) { return window.MoneaAccount.mutate("transactions", "PUT", { transactions }); },
  carryForward(month) { return window.MoneaAccount.mutate("transactions/carry-forward", "POST", { month }); },
  createCategory(category) { return window.MoneaAccount.mutate("categories", "POST", category); },
  historyReport() { return request("reports/history"); },
  async mutate(path, method, body) {
    if (mode !== "account") throw new Error("Wait for your account to finish loading.");
    if (saving) throw new Error("An account update is in progress. Please try again.");
    const expected = generation;
    mutationVersion += 1;
    refreshing = false;
    saving = true;
    try {
      const next = await request(path, { method, body: JSON.stringify({ ...body, revision: account.revision }) });
      if (expected !== generation) throw new Error("Your account changed. Please try again.");
      account = { ...account, ...next };
      publish();
      try { localStorage.setItem("monea-account-update", JSON.stringify({ userId: user.id, nonce: crypto.randomUUID() })); } catch { /* Polling still refreshes other sessions. */ }
    } catch (error) {
      if (expected === generation && [403, 409].includes(error.status)) {
        saving = false;
        await refresh();
      }
      throw error;
    } finally {
      if (expected === generation) saving = false;
    }
  },
};

document.querySelectorAll("[data-open-account]").forEach((button) => button.addEventListener("click", () => dialog.showModal()));
document.querySelector("#close-account").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
function setCreatingAccount(value, statusMessage) {
  creatingAccount = value;
  const password = document.querySelector("#account-password");
  password.autocomplete = creatingAccount ? "new-password" : "current-password";
  password.minLength = creatingAccount ? 8 : 1;
  password.value = "";
  document.querySelector("#account-submit").textContent = creatingAccount ? "Create account" : "Sign in";
  document.querySelector("#account-toggle").textContent = creatingAccount ? "Already have an account? Sign in" : "Create an account";
  message.textContent = statusMessage || (creatingAccount
    ? "Create an account with your email and a password of at least 8 characters."
    : "Sign in with your email and password.");
}

document.querySelector("#account-toggle").addEventListener("click", () => {
  if (protectedDashboard) return;
  setCreatingAccount(!creatingAccount);
});

document.querySelector("#forgot-password").addEventListener("click", () => {
  recoveryMode = "request";
  document.querySelector("#recovery-email").value = document.querySelector("#account-email").value;
  document.querySelector("#account-password").value = "";
  message.textContent = "Enter your email to receive a password reset link. Open it in this browser.";
  render();
  document.querySelector("#recovery-email").focus();
});
document.querySelector("#back-to-sign-in").addEventListener("click", () => {
  recoveryMode = null;
  setCreatingAccount(false);
  render();
  document.querySelector("#account-email").focus();
});

for (const id of ["forgot-password-form", "reset-password-form"]) {
  document.getElementById(id).addEventListener("submit", async (event) => {
    event.preventDefault();
    if (authenticating) return;
    const updating = id === "reset-password-form";
    const password = document.querySelector("#new-password");
    if (updating && password.value !== document.querySelector("#confirm-password").value) {
      message.textContent = "Passwords do not match. Please try again.";
      document.querySelector("#confirm-password").focus();
      return;
    }
    authenticating = true;
    const form = event.currentTarget;
    const controls = [...form.querySelectorAll("input, button")];
    controls.forEach(control => { control.disabled = true; });
    message.textContent = updating ? "Saving your new password…" : "Sending reset link…";
    try {
      const { error } = updating
        ? await client.auth.updateUser({ password: password.value })
        : await client.auth.resetPasswordForEmail(document.querySelector("#recovery-email").value.trim(), {
          redirectTo: `${location.origin}${location.pathname}?recovery=1`,
        });
      if (error) throw error;
      if (updating) {
        recoveryMode = null;
        form.reset();
        render();
      }
      message.textContent = updating ? "Password updated successfully. You can now sign in with your new password."
        : "If an account exists for that email, a reset link has been sent. Check your inbox and spam folder, and open the link in this browser.";
    } catch (error) { message.textContent = error.message; }
    finally {
      authenticating = false;
      controls.forEach(control => { control.disabled = false; });
    }
  });
}

document.querySelector("#sign-in-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (authenticating) return;
  authenticating = true;
  let accountCreated = false;
  const controls = [...event.currentTarget.querySelectorAll("button, input")];
  controls.forEach((control) => { control.disabled = true; });
  message.textContent = creatingAccount ? "Creating your account…" : "Signing in…";
  try {
    const credentials = {
      email: document.querySelector("#account-email").value.trim(),
      password: document.querySelector("#account-password").value,
    };
    if (creatingAccount) {
      const response = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(credentials),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not create the account.");
      accountCreated = true;
      setCreatingAccount(false, "Account created successfully. Sign in with your email and password.");
      return;
    }
    const { data, error } = await client.auth.signInWithPassword(credentials);
    if (error) throw error;
    document.querySelector("#account-password").value = "";
    if (data.session) acceptSession(data.session);
    else throw new Error("The account was created, but sign-in did not complete. Please sign in again.");
    loginSuccessful = true;
    message.textContent = "Login successful. Welcome to Perfi!";
    // Only notify after an explicit login, never session restoration or token refresh.
    void request("auth/login-notification", { method: "POST" }).catch(() => {});
  } catch (error) { message.textContent = error.message; }
  finally {
    authenticating = false;
    controls.forEach((control) => { control.disabled = false; });
    if (accountCreated) document.querySelector("#account-password").focus();
  }
});
document.querySelector("#sign-out").addEventListener("click", async () => {
  if (protectedDashboard) {
    try { await request("auth/logout", { method: "POST" }); }
    catch (error) { message.textContent = error.message; return; }
  }
  const { error } = await client.auth.signOut({ scope: "local" });
  if (error) message.textContent = error.message;
  else if (protectedDashboard) location.replace("/login");
});

let lastActivity = 0;
for (const name of ["pointerdown", "keydown"]) {
  document.addEventListener(name, event => {
    if (!event.isTrusted || !protectedDashboard || mode !== "account" || Date.now() - lastActivity < 5 * 60 * 1000) return;
    lastActivity = Date.now();
    void request("auth/activity", { method: "POST" }).catch(() => {});
  }, { passive: true });
}
document.querySelector("#refresh-account").addEventListener("click", () => { void refresh().catch(() => {}); });

window.addEventListener("storage", (event) => {
  if (event.key !== "monea-account-update" || !user) return;
  try { if (JSON.parse(event.newValue)?.userId === user.id) void refresh().catch(() => {}); } catch { /* Ignore malformed notifications. */ }
});
window.addEventListener("online", () => { void refresh().catch(() => {}); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh().catch(() => {}); });
setInterval(() => { if (!document.hidden) void refresh().catch(() => {}); }, 30000);

async function initialize() {
  try {
    const response = await fetch("/api/config", { cache: "no-store" });
    if (!response.ok) throw new Error("Account services are unavailable. Your local demo is still available.");
    config = await response.json();
    protectedDashboard ||= Boolean(config.accessEnabled);
    if (!config.configured) throw new Error("Sign-in is not configured yet. You can still use all features on this device.");
    client = createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: { flowType: "pkce", detectSessionInUrl: true, persistSession: true, autoRefreshToken: true },
    });
    client.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY") recoveryMode = "update";
      acceptSession(session);
      if (event === "PASSWORD_RECOVERY") {
        message.textContent = "Choose a new password with at least 8 characters.";
        render();
        if (!dialog.open) dialog.showModal();
        document.querySelector("#new-password").focus();
      }
    });
    const { error } = await client.auth.getSession();
    const url = new URL(location.href);
    if (url.searchParams.has("recovery")) {
      url.searchParams.delete("recovery");
      for (const key of ["code", "error", "error_code", "error_description"]) url.searchParams.delete(key);
      url.hash = "";
      history.replaceState(null, "", url);
      if (recoveryMode !== "update") {
        recoveryMode = "request";
        message.textContent = "This reset link is expired or could not be verified. Request a new link and open it in the same browser.";
      }
      if (!dialog.open) dialog.showModal();
    } else if (error) throw error;
    if (url.searchParams.has("billing") || url.searchParams.has("plan")) {
      url.searchParams.delete("billing");
      url.searchParams.delete("plan");
      history.replaceState(null, "", url);
    }
  } catch (error) {
    if (!user) mode = protectedDashboard ? "loading" : "guest";
    message.textContent = error.message;
    publish();
  }
  render();
}

void initialize();
