// Saved meeting briefs. They live in this browser only; to share one with a colleague,
// export it as a small file and they import it. Nothing here touches the server.
const FIELDS = ["goal", "audience", "notes", "ourSide", "theirSide"];
const AUDIENCES = ["non-technical", "mixed", "technical"];
const LIMITS = { goal: 1000, notes: 8000, ourSide: 300, theirSide: 300 };
export const MAX_SAVED = 30;

export function cleanBrief(b = {}) {
  const out = {};
  for (const f of FIELDS) out[f] = String(b[f] ?? "").slice(0, LIMITS[f] || 40);
  if (!AUDIENCES.includes(out.audience)) out.audience = "mixed";
  return out;
}

export function briefName(b, fallback = "") {
  const n = String(fallback || "").trim() || String(b.goal || "").trim().split(/[.\n]/)[0];
  return (n || "Untitled brief").slice(0, 60);
}

/** Add or replace a brief by name, newest first, capped at MAX_SAVED. */
export function upsertBrief(list, name, brief, now = Date.now()) {
  const rest = (Array.isArray(list) ? list : []).filter((x) => x && x.name !== name);
  return [{ name, brief: cleanBrief(brief), at: now }, ...rest].slice(0, MAX_SAVED);
}

export function briefToFile(name, brief) {
  return JSON.stringify({ saywell: "brief", version: 1, name, ...cleanBrief(brief) }, null, 2);
}

/** Read an exported brief. Returns { name, brief } or throws with a message a person can act on. */
export function briefFromFile(text) {
  let data;
  try { data = JSON.parse(String(text)); } catch { throw new Error("That file isn't a Saywell brief."); }
  if (!data || data.saywell !== "brief") throw new Error("That file isn't a Saywell brief.");
  const brief = cleanBrief(data);
  return { name: briefName(brief, data.name), brief };
}

export const fileNameFor = (name) => "saywell-brief-" + (String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "untitled") + ".json";
