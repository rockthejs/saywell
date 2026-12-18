// Paddle Billing: webhook verification, subscription sync, plan limits and the customer portal.
import { createHmac, timingSafeEqual } from "node:crypto";

/** Verify the Paddle-Signature header ("ts=...;h1=...") against the raw request body. */
export function verifyPaddleSignature(rawBody, header, secret, toleranceSec = 300, nowMs = Date.now()) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(String(header).split(";").map((p) => p.split("=").map((s) => s.trim())));
  const ts = Number(parts.ts), h1 = parts.h1;
  if (!ts || !h1) return false;
  if (Math.abs(nowMs / 1000 - ts) > toleranceSec) return false;
  const expected = createHmac("sha256", secret).update(`${ts}:${rawBody}`).digest();
  let given;
  try { given = Buffer.from(h1, "hex"); } catch { return false; }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export const paddleApiBase = (env) => env === "production" ? "https://api.paddle.com" : "https://sandbox-api.paddle.com";

const PAID_STATUSES = new Set(["active", "trialing", "past_due"]);

export function planFor(user) {
  if (!user || !PAID_STATUSES.has(user.subscription_status)) return "free";
  return user.plan === "team" ? "team" : "pro";
}

/** Apply a Paddle subscription.* event to our users table. Returns the user id touched, or null. */
export function applySubscriptionEvent(db, event, prices) {
  if (!event || !String(event.event_type || "").startsWith("subscription.")) return null;
  const d = event.data || {};
  const userId = d.custom_data && d.custom_data.user_id;
  const user = (userId && db.userById(userId)) || (d.customer_id && db.userByPaddleCustomer(d.customer_id));
  if (!user) return null;
  const priceId = d.items && d.items[0] && d.items[0].price && d.items[0].price.id;
  const plan = priceId && priceId === prices.priceTeam ? "team" : "pro";
  const periodEnd = d.current_billing_period && d.current_billing_period.ends_at ? Date.parse(d.current_billing_period.ends_at) : null;
  db.updateSubscription(user.id, { customerId: d.customer_id, subscriptionId: d.id, status: d.status, plan: d.status === "canceled" ? "free" : plan, periodEnd });
  return user.id;
}

/** What a user may still use this month, in seconds. */
export function remaining(db, user, kind, plans, sessionSeconds = 0, { asPro = false } = {}) {
  // asPro: admins get Pro limits without a subscription, so the limits match what the app shows them.
  const plan = asPro && planFor(user) === "free" ? "pro" : planFor(user);
  const used = db.usage(user.id, kind);
  if (kind === "dictate") {
    const limit = (plan === "free" ? plans.free.dictateMinutes : plans.pro.dictateMinutes) * 60;
    return { plan, limit, used: used.seconds, left: Math.max(0, limit - used.seconds) };
  }
  if (plan === "free") {
    const perSession = plans.free.liveSessionMinutes * 60;
    return { plan, limit: plans.free.liveSessions, used: used.sessions, sessionsLeft: Math.max(0, plans.free.liveSessions - used.sessions), left: Math.max(0, perSession - sessionSeconds) };
  }
  const limit = plans.pro.liveMinutes * 60;
  return { plan, limit, used: used.seconds, left: Math.max(0, limit - used.seconds) };
}

export async function portalUrl({ apiBase, apiKey, customerId, subscriptionId, fetchImpl = fetch }) {
  const res = await fetchImpl(`${apiBase}/customers/${encodeURIComponent(customerId)}/portal-sessions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(subscriptionId ? { subscription_ids: [subscriptionId] } : {})
  });
  if (!res.ok) throw new Error(`paddle portal ${res.status}`);
  const json = await res.json();
  return json && json.data && json.data.urls && json.data.urls.general && json.data.urls.general.overview;
}
