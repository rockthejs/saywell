// Magic-link sign-in and signed session cookies. No passwords to store or leak.
import { createHmac, createHash, randomBytes, timingSafeEqual } from "node:crypto";

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const SESSION_DAYS = 30;

export function signSession(userId, secret, days = SESSION_DAYS) {
  const payload = b64u(JSON.stringify({ u: userId, e: Date.now() + days * 86400000 }));
  const sig = b64u(createHmac("sha256", secret).update(payload).digest());
  return `${payload}.${sig}`;
}

export function verifySession(value, secret) {
  if (!value || typeof value !== "string" || !value.includes(".")) return null;
  const [payload, sig] = value.split(".");
  const expected = createHmac("sha256", secret).update(payload).digest();
  let given;
  try { given = Buffer.from(sig, "base64url"); } catch { return null; }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (!data.u || !data.e || data.e < Date.now()) return null;
    return data.u;
  } catch { return null; }
}

export function sessionCookie(value, { secure, days = SESSION_DAYS }) {
  return `sw_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86400}${secure ? "; Secure" : ""}`;
}
export const clearCookie = (secure) => `sw_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;

export function newLoginToken() {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}
export const hashToken = (t) => createHash("sha256").update(String(t)).digest("hex");

export const validEmail = (e) => typeof e === "string" && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);

export async function sendLoginEmail({ to, link, appName, mail, fetchImpl = fetch }) {
  const html = `<div style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.5;color:#16181a">
    <p>Here's your sign-in link for ${appName}. It works once and expires in 15 minutes.</p>
    <p><a href="${link}" style="display:inline-block;background:#16181a;color:#fff;padding:12px 18px;border-radius:999px;text-decoration:none">Sign in to ${appName}</a></p>
    <p style="color:#5d6460;font-size:13px">If you didn't ask for this, ignore this email. Nobody can sign in without the link.</p></div>`;
  const res = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${mail.resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: mail.from, to: [to], subject: `Your ${appName} sign-in link`, html, text: `Sign in to ${appName}: ${link}\n\nThis link works once and expires in 15 minutes.` })
  });
  if (!res.ok) throw new Error(`email failed: ${res.status}`);
}
