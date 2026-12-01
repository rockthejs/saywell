// Stand-ins for Open WebUI, a Parakeet speech server and Ollama, for trying the client edition locally.
//   node test/e2e/fake-services.mjs            (listens on 8790)
//   EDITION=client SAYWELL_DEV=1 OWUI_URL=http://localhost:8790 OWUI_SERVICE_API_KEY=svc OWUI_MEETINGS_KB_ID=kb-meetings \
//   SPEECH_SERVER_URL=http://localhost:8790/v1/audio/transcriptions LIVE_PROVIDER=ollama DEBRIEF_PROVIDER=ollama \
//   OLLAMA_BASE_URL=http://localhost:8790/v1 npm start
// Sign in as helen@example.com / demo (management) or sam@example.com / demo.
import { createServer } from "node:http";

const users = { "helen@example.com": { id: "u-helen", name: "Helen" }, "sam@example.com": { id: "u-sam", name: "Sam" } };
const files = {};
let n = 0;

const read = (req) => new Promise((r) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => r(Buffer.concat(c))); });
const json = (res, o, s = 200) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };

createServer(async (req, res) => {
  const u = new URL(req.url, "http://x"), p = u.pathname, body = await read(req);
  if (p === "/api/v1/auths/signin") {
    const { email, password } = JSON.parse(body); const usr = users[email];
    return usr && password === "demo" ? json(res, { token: `tok-${usr.id}`, id: usr.id, email, name: usr.name, role: "user" }) : json(res, { detail: "Invalid credentials" }, 400);
  }
  if (p === "/api/v1/groups/") return json(res, [{ id: "g1", name: "Management", user_ids: ["u-helen"] }]);
  if (p === "/api/v1/knowledge/") return json(res, [{ id: "kb-specs", name: "Specs" }, { id: "kb-meetings", name: "Meetings" }]);
  if (p === "/api/v1/retrieval/query/collection") return json(res, { documents: [["Pilot pricing: £18,000 fixed for six weeks. Reference client: defence engineering firm, search time cut from 40 minutes to 2."]], metadatas: [[{ name: "Pricing and references.docx" }]], distances: [[0.1]] });
  if (p === "/api/v1/files/" && req.method === "POST") {
    const id = `file-${++n}`; const text = body.toString("utf8");
    files[id] = text.slice(text.indexOf("\r\n\r\n") + 4, text.lastIndexOf("\r\n--")); return json(res, { id });
  }
  if (/process\/status$/.test(p)) return json(res, { status: "completed" });
  if (/\/file\/(add|remove)$/.test(p)) return json(res, { ok: true });
  if (/\/content$/.test(p)) { res.writeHead(200); return res.end(files[p.split("/")[4]] || ""); }
  if (req.method === "DELETE") return json(res, { ok: true });
  if (p === "/v1/audio/transcriptions") return json(res, { text: "Sorry, what does the pilot cost?" });
  if (p === "/v1/chat/completions") {
    const b = JSON.parse(body);
    if (b.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const t of ["How it went\n", "Clear demo; the price came late.\n\n", "Three moments to fix\n", "- 00:40 They asked about cost. Say: \"The pilot is £18,000 fixed.\""]) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
      res.write("data: [DONE]\n\n"); return res.end();
    }
    return json(res, { choices: [{ message: { content: '{"show":true,"type":"answer","text":"Give the price: £18,000 fixed for six weeks","why":"They asked what it costs","source":"Pricing and references.docx","confidence":0.9}' } }] });
  }
  json(res, { detail: "not found" }, 404);
}).listen(Number(process.env.PORT || 8790), () => console.log("fake services on", process.env.PORT || 8790));
