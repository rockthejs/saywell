// Open WebUI client for the client edition: sign-in, knowledge search, saving meetings, retention.
//
// Endpoints used (check against your Open WebUI version's /openapi.json, available with ENV=dev):
//   POST /api/v1/auths/signin                      { email, password } -> { token, id, email, name, role }
//   GET  /api/v1/auths/                            current user (Bearer token)
//   GET  /api/v1/knowledge/                        knowledge bases the caller can see
//   POST /api/v1/retrieval/query/collection        { collection_names, query, k } -> { documents, metadatas, distances }
//   GET  /api/v1/groups/                           groups (service key)
//   POST /api/v1/files/                            multipart "file" -> { id }
//   GET  /api/v1/files/{id}/process/status         { status: pending | completed | failed }
//   GET  /api/v1/files/{id}/content                raw file
//   DELETE /api/v1/files/{id}
//   POST /api/v1/knowledge/{id}/file/add           { file_id }
//   POST /api/v1/knowledge/{id}/file/remove        { file_id }
//
// SECURITY: Open WebUI versions affected by CVE-2026-45398 let any signed-in user query a private knowledge
// base by ID through the retrieval endpoints. Saywell never passes the Meetings knowledge base ID for
// non-managers, but the Open WebUI server itself must be updated so nobody can do it directly.

export class OwuiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

export function createOwui({ url, serviceKey, fetchImpl = fetch }) {
  const base = String(url || "").replace(/\/$/, "");

  async function call(path, { token, method = "GET", json, form, raw = false } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let body;
    if (json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(json); }
    if (form) body = form;
    const res = await fetchImpl(base + path, { method, headers, body });
    if (!res.ok) {
      let msg = `Open WebUI ${res.status}`;
      try { const j = await res.json(); if (j && j.detail) msg = typeof j.detail === "string" ? j.detail : msg; } catch { /* not JSON */ }
      throw new OwuiError(res.status, msg);
    }
    if (raw) return res;
    const text = await res.text();
    try { return text ? JSON.parse(text) : null; } catch { return text; }
  }

  return {
    configured: !!base,

    async signIn(email, password) {
      const r = await call("/api/v1/auths/signin", { method: "POST", json: { email, password } });
      if (!r || !r.token) throw new OwuiError(401, "Open WebUI didn't return a token.");
      return { token: r.token, id: r.id, email: String(r.email || email).toLowerCase(), name: r.name || "", role: r.role || "user" };
    },

    async whoAmI(token) {
      const r = await call("/api/v1/auths/", { token });
      return { id: r.id, email: String(r.email || "").toLowerCase(), name: r.name || "", role: r.role || "user" };
    },

    /** Knowledge bases the user can see (their own token, so Open WebUI applies their permissions). */
    async knowledgeFor(token) {
      const r = await call("/api/v1/knowledge/", { token });
      const list = Array.isArray(r) ? r : (r && Array.isArray(r.items) ? r.items : []);
      return list.map((k) => ({ id: k.id, name: k.name || k.id }));
    },

    /** Search knowledge bases. Returns [{ text, source, score }]. */
    async search(token, collectionIds, query, k = 4) {
      if (!collectionIds.length || !query.trim()) return [];
      const r = await call("/api/v1/retrieval/query/collection", { token, method: "POST", json: { collection_names: collectionIds, query, k } });
      const docs = (r && r.documents && r.documents[0]) || [];
      const metas = (r && r.metadatas && r.metadatas[0]) || [];
      const dists = (r && r.distances && r.distances[0]) || [];
      return docs.map((text, i) => ({
        text: String(text || "").slice(0, 1200),
        source: (metas[i] && (metas[i].name || metas[i].source || metas[i].file_name)) || "company document",
        page: metas[i] && (metas[i].page !== undefined ? metas[i].page + 1 : undefined),
        score: dists[i]
      })).filter((d) => d.text.trim());
    },

    async groupsWithMember(userId) {
      const r = await call("/api/v1/groups/", { token: serviceKey });
      const list = Array.isArray(r) ? r : [];
      return list.filter((g) => Array.isArray(g.user_ids) && g.user_ids.includes(userId)).map((g) => g.name);
    },

    /** Upload text as a file, wait for Open WebUI to finish processing it, add it to a knowledge base. */
    async saveToKnowledge(kbId, filename, text, { waitMs = 60000, pollMs = 1000 } = {}) {
      const form = new FormData();
      form.append("file", new Blob([text], { type: "text/markdown" }), filename);
      const up = await call("/api/v1/files/", { token: serviceKey, method: "POST", form });
      const fileId = up && up.id;
      if (!fileId) throw new OwuiError(502, "Open WebUI didn't return a file id.");
      const until = Date.now() + waitMs;
      for (;;) {
        let st = null;
        try { st = await call(`/api/v1/files/${encodeURIComponent(fileId)}/process/status`, { token: serviceKey }); } catch { /* older versions */ }
        const status = st && st.status;
        if (!status || status === "completed") break;
        if (status === "failed") throw new OwuiError(502, "Open WebUI couldn't process the meeting file.");
        if (Date.now() > until) throw new OwuiError(504, "Open WebUI took too long to process the meeting file.");
        await new Promise((r) => setTimeout(r, pollMs));
      }
      await call(`/api/v1/knowledge/${encodeURIComponent(kbId)}/file/add`, { token: serviceKey, method: "POST", json: { file_id: fileId } });
      return fileId;
    },

    async fileText(fileId) {
      const res = await call(`/api/v1/files/${encodeURIComponent(fileId)}/content`, { token: serviceKey, raw: true });
      return res.text();
    },

    async deleteFromKnowledge(kbId, fileId) {
      try { await call(`/api/v1/knowledge/${encodeURIComponent(kbId)}/file/remove`, { token: serviceKey, method: "POST", json: { file_id: fileId } }); }
      catch (e) { if (e.status !== 404) throw e; }
      try { await call(`/api/v1/files/${encodeURIComponent(fileId)}`, { token: serviceKey, method: "DELETE" }); }
      catch (e) { if (e.status !== 404) throw e; }
    }
  };
}
