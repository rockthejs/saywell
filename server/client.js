// Client edition: installed next to a client's Open WebUI (e.g. Rendersafe on the Mac Studio).
// Differences from the public app:
//   - sign in with Open WebUI email and password (no magic links, no billing, no plan limits)
//   - speech runs on the client's own Parakeet server through Saywell's WebSocket (see stt-server.js)
//   - the adviser searches the client's Open WebUI knowledge bases with the user's own token
//   - meetings are saved to a management-only knowledge base, kept 12 months unless marked to keep
import { randomBytes } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { createOwui } from "./owui.js";
import { seal, unseal } from "./auth.js";
import { parseDictionary } from "./stt-server.js";

export function createClientEdition({ config, db, fetchImpl = fetch, log = console.log }) {
  const c = config.client;
  const owui = createOwui({ url: c.owuiUrl, serviceKey: c.owuiServiceKey, fetchImpl });
  const tickets = new Map();   // one-time speech socket tickets, held in memory for 60 seconds

  let dictionary = [];
  if (c.dictionaryFile && existsSync(c.dictionaryFile)) dictionary = parseDictionary(readFileSync(c.dictionaryFile, "utf8"));

  async function isManager(person) {
    if (person.role === "admin") return true;
    if (c.managementEmails.includes(person.email)) return true;
    if (!c.owuiServiceKey) return false;
    try { return (await owui.groupsWithMember(person.id)).some((g) => g.toLowerCase() === c.managementGroup.toLowerCase()); }
    catch (e) { log(JSON.stringify({ level: "warn", msg: "group lookup failed", status: e.status })); return false; }
  }

  const tokenFor = (user) => (user.owui_token ? unseal(user.owui_token, config.sessionSecret) : null);

  return {
    owui,
    dictionary,

    /** Sign in through Open WebUI and link the account. Returns the local user. */
    async signIn(email, password) {
      const person = await owui.signIn(email, password);
      const user = db.userByEmail(person.email) || db.createUser(person.email);
      const manager = await isManager(person);
      db.setOwuiLink(user.id, { owuiId: person.id, sealedToken: seal(person.token, config.sessionSecret), isManager: manager, name: person.name });
      return db.userById(user.id);
    },

    tokenFor,

    /** A one-time ticket so the browser can open the speech socket without putting the session cookie in a URL. */
    speechUrl(user, sessionId, stream, reqHost, secure) {
      for (const [t, v] of tickets) if (v.expires < Date.now()) tickets.delete(t);
      const t = randomBytes(18).toString("base64url");
      tickets.set(t, { userId: user.id, sessionId, stream, expires: Date.now() + 60000 });
      return `${secure ? "wss" : "ws"}://${reqHost}/ws/stt?t=${t}`;
    },
    useTicket(t) {
      const v = tickets.get(t);
      tickets.delete(t);
      return v && v.expires >= Date.now() ? v : null;
    },

    /** Search the knowledge bases this user can see. Managers also get past meetings. */
    async knowledge(user, query) {
      const token = tokenFor(user);
      if (!token || !query.trim()) return [];
      let ids = c.knowledgeIds.length ? c.knowledgeIds.slice() : (await owui.knowledgeFor(token)).map((k) => k.id);
      // Saywell enforces this itself rather than trusting Open WebUI alone (see CVE-2026-45398).
      ids = ids.filter((id) => id !== c.meetingsKbId);
      if (user.is_manager && c.meetingsKbId) ids.push(c.meetingsKbId);
      if (!ids.length) return [];
      return owui.search(token, ids, query, 4);
    },

    /** Save a finished meeting into the management-only knowledge base and index it here. */
    async saveMeeting(user, { title, brief, transcript, cards, debrief }) {
      if (!c.meetingsKbId || !c.owuiServiceKey) throw new Error("Meeting storage isn't configured (OWUI_MEETINGS_KB_ID, OWUI_SERVICE_API_KEY).");
      const when = new Date();
      const stamp = when.toISOString().slice(0, 16).replace("T", " ");
      const name = String(title || "").trim().slice(0, 120) || "Untitled meeting";
      const md = [
        `# ${name}`,
        "",
        `- Date: ${stamp} UTC`,
        `- Run by: ${user.display_name || user.email} (${user.email})`,
        brief && brief.goal ? `- Goal: ${brief.goal}` : "",
        brief && brief.theirSide ? `- With: ${brief.theirSide}` : "",
        "",
        "## Debrief", "", debrief || "(no debrief)", "",
        "## Adviser cards", "", (cards || []).map((x) => `- ${x}`).join("\n") || "(none)", "",
        "## Transcript", "", transcript || "(empty)", ""
      ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
      const filename = `Meeting ${stamp.replace(":", "")} ${name.replace(/[\\/:*?"<>|]/g, " ")}.md`;
      const fileId = await owui.saveToKnowledge(c.meetingsKbId, filename, md);
      const id = db.addMeeting({ title: name, fileId, runner: user, retentionDays: c.retentionDays });
      db.addAudit(user.email, "save", id);
      return id;
    },

    /** Delete meetings past their retention date unless management marked them to keep. */
    async runRetention() {
      const due = db.expiredMeetings();
      for (const m of due) {
        try {
          if (m.owui_file_id) await owui.deleteFromKnowledge(c.meetingsKbId, m.owui_file_id);
          db.markDeleted(m.id);
          db.addAudit("system", "expire", m.id, `kept ${c.retentionDays} days`);
        } catch (e) { log(JSON.stringify({ level: "warn", msg: "retention delete failed", meeting: m.id, status: e.status })); }
      }
      return due.length;
    }
  };
}
