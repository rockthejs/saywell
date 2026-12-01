// Prompts live on the server so the product's judgement isn't shipped to every browser.

const clip = (s, n) => String(s || "").slice(0, n);
// For long meetings keep the opening and the most recent part, which matter most, rather than cutting the end off.
const clipMiddle = (s, n) => {
  s = String(s || "");
  if (s.length <= n) return s;
  const head = Math.floor(n * 0.2), tail = n - head;
  return s.slice(0, head) + "\n[... middle of the meeting trimmed for length ...]\n" + s.slice(-tail);
};
const AUDIENCE = { "non-technical": "Non-technical leadership", mixed: "Mixed: leadership and technical people", technical: "Technical team" };

export function cleanBrief(b = {}) {
  return {
    goal: clip(b.goal, 1000).trim(),
    audience: AUDIENCE[b.audience] ? b.audience : "mixed",
    notes: clip(b.notes, 8000).trim(),
    ourSide: clip(b.ourSide, 300).trim() || "You",
    theirSide: clip(b.theirSide, 300).trim() || "the other side"
  };
}

export const ADVISOR_SYSTEM = `You are Saywell Live, a discreet meeting advisor. You whisper to one side of a meeting (OUR SIDE) through a small overlay while they talk.
Most of the time you stay silent. Show a card only when it would clearly help OUR SIDE in the next 30 seconds.
Good cards: answer a question they asked that we dodged; add one specific fact from the notes that fits this exact moment; suggest a sharp question to ask them; translate jargon into impact for this audience; move to a concrete next step when the moment is right.
Bad cards: generic advice, repeating what was just said, anything a sharp presenter is already doing, anything not supported by the notes.
Never invent figures, clients, dates or claims. Facts must come from the notes or the transcript.
Write in plain British English. No em dashes.
Reply with JSON only, no prose:
{"show": true|false, "type": "ask|add|answer|clarify|close", "text": "max 14 words, imperative, may include the exact words to say", "why": "max 16 words", "source": "the note used, short, or empty", "confidence": 0.0-1.0}`;

export function advisorUser({ brief, mode, transcript, shown, knowledge }) {
  const b = cleanBrief(brief);
  return `Meeting goal: ${b.goal || "not given"}
Audience: ${AUDIENCE[b.audience]}
OUR SIDE: ${b.ourSide}
Other side: ${b.theirSide}
${mode === "room" ? "This is an in-person meeting recorded from one microphone, so speakers are not labelled. Infer who is who from context.\n" : ""}
Facts and notes OUR SIDE can use:
${b.notes || "none"}
${Array.isArray(knowledge) && knowledge.length ? `
Company documents that matched what was just said (use only if directly relevant; put the document name in "source"):
${knowledge.slice(0, 4).map((k, i) => `[${i + 1}] ${clip(k.source, 120)}${k.page ? `, p.${k.page}` : ""}: ${clip(k.text, 900).replace(/\s+/g, " ")}`).join("\n")}
` : ""}
Transcript so far, oldest first. The last line was just spoken:
${clipMiddle(transcript, 30000)}

Cards already shown (do not repeat or rephrase):
${(Array.isArray(shown) ? shown : []).slice(-20).map((s) => "- " + clip(s, 200)).join("\n") || "none"}

Decide whether to show ONE card now.`;
}

export const DEBRIEF_SYSTEM = `You write short, candid post-meeting debriefs for the team that ran the meeting. Be specific and kind but honest.
Use these plain-text headings, each followed by hyphen bullets:
How it went (two sentences, no bullets)
Three moments to fix (timestamp, what happened, the exact words to say instead)
Questions still open
Follow-ups to send
British English. No em dashes. Under 280 words. Only use facts from the transcript and notes.`;

// Long meetings: the debrief model reads notes on each part rather than a trimmed transcript.
export const LONG_MEETING_CHARS = 90000;
export function splitTranscript(transcript, size = 40000, max = 10) {
  const lines = String(transcript || "").split("\n");
  const parts = [];
  let cur = "";
  for (const line of lines) {
    if (cur && cur.length + line.length + 1 > size) { parts.push(cur); cur = ""; }
    cur += (cur ? "\n" : "") + line.slice(0, size);
  }
  if (cur) parts.push(cur);
  if (parts.length <= max) return parts;
  // Very long: keep the first part and the most recent ones.
  return [parts[0], ...parts.slice(-(max - 1))];
}

export const SECTION_SYSTEM = `You take working notes on one part of a longer meeting, for someone who will write the debrief later.
Hyphen bullets only, under 150 words. Keep timestamps. Note: decisions, numbers and commitments said; questions asked and whether they were answered; moments where OUR SIDE struggled, with the exact words used; follow-ups promised.
Only facts from this part. British English. No em dashes.`;

export function sectionUser({ brief, part, index, total }) {
  const b = cleanBrief(brief);
  return `Meeting goal: ${b.goal || "not given"}
OUR SIDE: ${b.ourSide}
Other side: ${b.theirSide}

Part ${index + 1} of ${total} of the transcript:
${part}`;
}

export function debriefUser({ brief, transcript, cards, sectionNotes }) {
  const b = cleanBrief(brief);
  if (Array.isArray(sectionNotes) && sectionNotes.length) {
    return `Goal: ${b.goal || "not given"}
Audience: ${AUDIENCE[b.audience]}
OUR SIDE: ${b.ourSide}
Notes they had: ${b.notes || "none"}
Cards the advisor showed during the meeting: ${(Array.isArray(cards) ? cards : []).slice(-30).map((c) => clip(c, 200)).join(" | ") || "none"}

This was a long meeting, so here are working notes on each part in order, then the last stretch word for word.
${sectionNotes.map((n, i) => `Part ${i + 1}:\n${clip(n, 2000)}`).join("\n\n")}

Last stretch of the transcript:
${String(transcript || "").slice(-12000)}`;
  }
  return `Goal: ${b.goal || "not given"}
Audience: ${AUDIENCE[b.audience]}
OUR SIDE: ${b.ourSide}
Notes they had: ${b.notes || "none"}
Cards the advisor showed during the meeting: ${(Array.isArray(cards) ? cards : []).slice(-30).map((c) => clip(c, 200)).join(" | ") || "none"}

Transcript:
${clipMiddle(transcript, 120000)}`;
}
