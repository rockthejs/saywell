// Saywell Dictate cleanup engine. Pure module: runs in the browser and in Node tests.
// Turns raw speech-to-text into finished text: fillers, "scratch that", numbers, dictionary, snippets, commands.

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/* ---------- defaults ---------- */
export const DEFAULT_DICT = [
  "git hub = GitHub", "github = GitHub", "type script = TypeScript", "typescript = TypeScript",
  "java script = JavaScript", "javascript = JavaScript", "claude code = Claude Code", "chat gpt = ChatGPT",
  "open ai = OpenAI", "next js = Next.js", "vs code = VS Code", "super base = Supabase", "supabase = Supabase",
  "pull request = pull request", "saywell = Saywell"
].join("\n");
export const DEFAULT_SNIPS = [
  "my calendar link = cal.com/your-name",
  "my sign off = Speak soon,\\nYour name",
  "the zoom link = zoom.us/j/0000000000"
].join("\n");

/* ---------- cleanup engine ---------- */
const FILLERS = new Set(["um", "umm", "uh", "uhh", "uhm", "er", "erm", "ah", "ahh", "hmm", "mm", "mhm"]);
const SMALL = { zero:0, one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10, eleven:11, twelve:12, thirteen:13, fourteen:14, fifteen:15, sixteen:16, seventeen:17, eighteen:18, nineteen:19 };
const TENS = { twenty:20, thirty:30, forty:40, fifty:50, sixty:60, seventy:70, eighty:80, ninety:90 };
const MULT = { hundred:100, thousand:1e3, million:1e6, billion:1e9 };
const CURRENCY = { pounds:"£", pound:"£", quid:"£", dollars:"$", dollar:"$", bucks:"$", euros:"€", euro:"€" };
const COMMANDS = [
  { words: ["new", "paragraph"], out: "\n\n", label: "¶" },
  { words: ["new", "line"], out: "\n", label: "↵" },
  { words: ["full", "stop"], out: ".", label: "." },
  { words: ["question", "mark"], out: "?", label: "?" },
  { words: ["exclamation", "mark"], out: "!", label: "!" },
  { words: ["exclamation", "point"], out: "!", label: "!" },
  { words: ["comma"], out: ",", label: "," },
  { words: ["colon"], out: ":", label: ":" },
  { words: ["scratch", "that"], scratch: true },
  { words: ["delete", "that"], scratch: true }
];

function parsePairs(text, unescape) {
  return text.split("\n").map((l) => l.trim()).filter((l) => l && l.includes("=")).map((l) => {
    const i = l.indexOf("=");
    const from = l.slice(0, i).trim().toLowerCase().replace(/[^\p{L}\p{N}\s'.-]/gu, "").split(/\s+/).filter(Boolean);
    let to = l.slice(i + 1).trim();
    if (unescape) to = to.replace(/\\n/g, "\n");
    return { words: from, to };
  }).filter((p) => p.words.length && p.to).sort((a, b) => b.words.length - a.words.length);
}

function isNumWord(w) { return w in SMALL || w in TENS || w in MULT; }

function tokenize(raw) {
  const out = [];
  for (const w of raw.split(/\s+/).filter(Boolean)) {
    const m = w.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}%]*)$/u);
    const core = (m ? m[2] : w);
    // split hyphenated number words like twenty-five
    const parts = core.toLowerCase().split("-");
    if (parts.length > 1 && parts.every(isNumWord)) {
      parts.forEach((p, idx) => out.push({ orig: idx === 0 ? w : "", core: p, trail: idx === parts.length - 1 ? (m ? m[3] : "") : "", lead: "" }));
      continue;
    }
    out.push({ orig: w, core: core.toLowerCase(), raw: core, lead: m ? m[1] : "", trail: m ? m[3] : "" });
  }
  return out;
}

function matchSeq(toks, i, words) {
  if (i + words.length > toks.length) return false;
  for (let k = 0; k < words.length; k++) {
    if (toks[i + k].core !== words[k]) return false;
    if (k < words.length - 1 && /[.,?!;:]/.test(toks[i + k].trail)) return false;
  }
  return true;
}
const origOf = (toks, i, n) => toks.slice(i, i + n).map((t) => t.orig).filter(Boolean).join(" ");

function readNumber(toks, i) {
  let j = i, total = 0, current = 0, used = 0, dec = "";
  while (j < toks.length) {
    const w = toks[j].core;
    if (w === "and" && used > 0 && j + 1 < toks.length && isNumWord(toks[j + 1].core) && !(toks[j + 1].core in MULT)) { j++; continue; }
    if (w === "point" && used > 0 && j + 1 < toks.length && toks[j + 1].core in SMALL && SMALL[toks[j + 1].core] < 10) {
      j++;
      while (j < toks.length && toks[j].core in SMALL && SMALL[toks[j].core] < 10) { dec += SMALL[toks[j].core]; j++; if (/[.,?!;:]/.test(toks[j - 1].trail)) break; }
      break;
    }
    if (!isNumWord(w)) break;
    if (w in SMALL) {
      const v = SMALL[w], r = current % 100;
      // "nineteen oh five", "twenty eleven", "nineteen ninety nine": spoken in pairs
      current = (current > 0 && (current % 10 !== 0 || (r >= 10 && r < 20) || v >= 10)) ? current * 100 + v : current + v;
    }
    else if (w in TENS) current = (current > 0 && current % 100 !== 0) ? current * 100 + TENS[w] : current + TENS[w];
    else if (w === "hundred") current = (current || 1) * 100;
    else { total += (current || 1) * MULT[w]; current = 0; }
    used++; j++;
    if (/[.,?!;:]/.test(toks[j - 1].trail)) break;
  }
  if (!used) return null;
  return { value: total + current, dec, end: j };
}

function fmtNum(v, dec, money) {
  const s = (v >= 10000 || (money && v >= 1000)) ? v.toLocaleString("en-GB") : String(v);
  return dec ? s + "." + dec : s;
}

export function clean(raw, opts) {
  const toks = tokenize(raw);
  const dict = parsePairs(opts.dict, false);
  const snips = parsePairs(opts.snips, true);
  const pieces = [];
  const lastKept = () => { for (let k = pieces.length - 1; k >= 0; k--) if (pieces[k].out) return pieces[k]; return null; };
  let i = 0;
  while (i < toks.length) {
    const t = toks[i];
    // commands
    const cmd = COMMANDS.find((c) => matchSeq(toks, i, c.words));
    if (cmd) {
      const orig = origOf(toks, i, cmd.words.length);
      if (cmd.scratch) {
        pieces.push({ kind: "cmd", orig, out: "", label: "scratch", scratch: true });
      } else {
        pieces.push({ kind: "cmd", orig, out: cmd.out, label: cmd.label, punct: !cmd.out.includes("\n") });
      }
      i += cmd.words.length; continue;
    }
    // snippets: "insert <name>"
    if (t.core === "insert") {
      const s = snips.find((sn) => matchSeq(toks, i + 1, sn.words));
      if (s) { const n = s.words.length + 1; pieces.push({ kind: "snip", orig: origOf(toks, i, n), out: s.to }); i += n; continue; }
    }
    // fillers
    if (opts.fillers && FILLERS.has(t.core)) { pieces.push({ kind: "del", orig: t.orig, out: "", trail: t.trail }); i++; continue; }
    // stutter repeats (the the)
    const prev = lastKept();
    if (opts.fillers && prev && prev.core && prev.core === t.core && t.core.length > 1 && !/[.,?!;:]/.test(prev.trailRaw || "") && !["had", "that"].includes(t.core) && !isNumWord(t.core)) {
      pieces.push({ kind: "del", orig: t.orig, out: "" }); i++; continue;
    }
    // numbers
    if (opts.numbers && isNumWord(t.core)) {
      const n = readNumber(toks, i);
      if (n) {
        const count = n.end - i;
        const nextTok = toks[n.end];
        let unit = "", extra = 0, cur = "";
        if (nextTok && CURRENCY[nextTok.core]) { cur = CURRENCY[nextTok.core]; extra = 1; }
        else if (nextTok && nextTok.core === "percent") { unit = "%"; extra = 1; }
        else if (nextTok && nextTok.core === "per" && toks[n.end + 1] && toks[n.end + 1].core === "cent") { unit = "%"; extra = 2; }
        if (count > 1 || n.value >= 10 || cur || unit || n.dec) {
          const lastTok = toks[n.end + extra - 1];
          const out = cur + fmtNum(n.value, n.dec, !!cur) + unit + (lastTok.trail || "");
          pieces.push({ kind: "num", orig: origOf(toks, i, count + extra), out, core: t.core });
          i = n.end + extra; continue;
        }
      }
    }
    // dictionary
    const d = dict.find((e) => matchSeq(toks, i, e.words));
    if (d) {
      const n = d.words.length;
      const lastTok = toks[i + n - 1];
      const out = (t.lead || "") + d.to + (lastTok.trail || "");
      const same = origOf(toks, i, n) === out;
      pieces.push({ kind: same ? "keep" : "dict", orig: origOf(toks, i, n), out, core: d.words.join(" ") });
      i += n; continue;
    }
    pieces.push({ kind: "keep", orig: t.orig, out: (t.lead || "") + (t.raw ?? t.core) + (t.trail || ""), core: t.core, trailRaw: t.trail });
    i++;
  }

  // resolve "scratch that": if the next phrase restarts with a word used earlier in the
  // sentence ("push it to friday, scratch that, push it to thursday"), take back from that word;
  // otherwise take back the whole sentence.
  pieces.forEach((s, c) => {
    if (!s.scratch) return;
    const next = pieces.slice(c + 1).find((p) => p.out && p.core);
    let start = c;
    for (let k = c - 1; k >= 0; k--) {
      const p = pieces[k];
      if (!p.out) continue;
      if (/[.?!]$|\n/.test(p.out)) break;
      start = k;
    }
    let from = start;
    if (next) {
    let found = false;
    for (let k = c - 1; k >= start; k--) if (pieces[k].out && pieces[k].core === next.core) { from = k; found = true; break; }
    // "two thousand pounds, scratch that, three thousand pounds": swap the last number for the new one
    if (!found && next.kind === "num") for (let k = c - 1; k >= start; k--) if (pieces[k].out && pieces[k].kind === "num") { from = k; break; }
  }
    for (let k = from; k < c; k++) if (pieces[k].out) { pieces[k].scratched = true; pieces[k].out = ""; }
  });

  // build output text
  let text = "";
  for (const p of pieces) {
    if (!p.out) continue;
    if (p.kind === "cmd" && p.punct) {
      text = /[.?!]/.test(p.out) ? text.replace(/[\s,;:.?!]+$/, "") + p.out : text.replace(/[\s,;:]+$/, "") + p.out;
      continue;
    }
    if (p.out.startsWith("\n")) {
      text = text.replace(/[ \t]+$/, "");
      if (opts.caps && p.out === "\n\n" && /[\p{L}\p{N}%)]$/u.test(text)) text += ".";
      text += p.out; continue;
    }
    if (text && !/\s$/.test(text)) text += " ";
    text += p.out;
  }
  text = text.replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n").trim();
  if (opts.caps && text) {
    text = text.replace(/(^|[.?!]\s+|\n)(\p{Ll})/gu, (m, a, b) => a + b.toUpperCase());
    text = text.replace(/\bi\b(?=$|[\s'’,.?!])/g, "I");
    text = text.replace(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|april|june|july|august|september|october|november|december)\b/g, (m) => m[0].toUpperCase() + m.slice(1));
    const lastP = [...pieces].reverse().find((p) => p.out);
    if (/[\p{L}\p{N}%)]$/u.test(text) && !(lastP && lastP.kind === "snip")) text += ".";
  }
  // diff markup
  let html = "";
  let edits = 0;
  for (const p of pieces) {
    let seg = "";
    if (p.scratched) { seg = `<del title="Scratched">${esc(p.orig)}</del>`; edits++; }
    else if (p.kind === "keep") seg = esc(p.orig);
    else if (p.kind === "del") { seg = `<del title="Removed">${esc(p.orig)}</del>`; edits++; }
    else if (p.kind === "cmd") { seg = `<span class="cmd" title="Command: ${esc(p.orig)}">${esc(p.label === "scratch" ? "scratch that" : p.label)}</span>`; edits++; }
    else { seg = `<del>${esc(p.orig)}</del> <ins title="${p.kind === "num" ? "Number" : p.kind === "snip" ? "Snippet" : "Dictionary"}">${esc(p.out)}</ins>`; edits++; }
    if (seg) html += (html ? " " : "") + seg;
  }
  // join runs of struck words into one strike
  let prevHtml;
  do { prevHtml = html; html = html.replace(/(<del title="(\w+)">[^<]*)<\/del> <del title="\2">/g, "$1 "); } while (html !== prevHtml);
  return { text, html, edits };
}
