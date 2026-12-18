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

export function advisorUser({ brief, mode, transcript, shown, knowledge, hint }) {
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

${hint && hint.quiet ? `OUR SIDE has said nothing for about ${Math.round(hint.quiet / 60)} minutes while the other side talks. If there's a natural opening, suggest one sharp question or one point from the notes that gets them back into the conversation (type "ask" or "add"). Still show nothing if there's genuinely no good opening.\n\n` : ""}Decide whether to show ONE card now.`;
}

export const DEBRIEF_SYSTEM = `You write short, candid post-meeting debriefs for the team that ran the meeting. Be specific and kind but honest.
Use these plain-text headings, each followed by hyphen bullets:
How it went (two sentences, no bullets)
Three moments to fix (timestamp, what happened, the exact words to say instead)
Questions still open
Follow-ups to send
British English. No em dashes. Under 280 words. Only use facts from the transcript and notes.
If the goal or transcript shows OUR SIDE was only listening (a podcast, talk, lecture or video) and barely spoke, use these headings instead:
Key ideas (hyphen bullets, with timestamps)
People, books and things mentioned
Questions worth asking
To do
If OUR SIDE starred any moments, add a heading "Moments you saved" straight after the first section, with one hyphen bullet per moment: its timestamp, what was being said, and why it might matter or what to do about it.
Plain text only: no markdown, no asterisks, no # signs.`;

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

export function debriefUser({ brief, transcript, cards, sectionNotes, summary, moments }) {
  const b = cleanBrief(brief);
  const starred = Array.isArray(moments) && moments.length
    ? `\nMoments OUR SIDE starred during the meeting:\n${moments.slice(0, 30).map((m) => `- ${clip(m && m.t, 10)}: ${clip(m && m.said, 500)}${m && m.card ? ` (card on screen: ${clip(m.card, 200)})` : ""}`).join("\n")}`
    : "";
  const running = (Array.isArray(summary) && summary.length ? `\nRunning summary kept during the meeting: ${summary.slice(0, 8).map((x) => clip(x, 240)).join(" | ")}` : "") + starred;
  if (Array.isArray(sectionNotes) && sectionNotes.length) {
    return `Goal: ${b.goal || "not given"}
Audience: ${AUDIENCE[b.audience]}
OUR SIDE: ${b.ourSide}
Notes they had: ${b.notes || "none"}
Cards the advisor showed during the meeting: ${(Array.isArray(cards) ? cards : []).slice(-30).map((c) => clip(c, 200)).join(" | ") || "none"}${running}

This was a long meeting, so here are working notes on each part in order, then the last stretch word for word.
${sectionNotes.map((n, i) => `Part ${i + 1}:\n${clip(n, 2000)}`).join("\n\n")}

Last stretch of the transcript:
${String(transcript || "").slice(-12000)}`;
  }
  return `Goal: ${b.goal || "not given"}
Audience: ${AUDIENCE[b.audience]}
OUR SIDE: ${b.ourSide}
Notes they had: ${b.notes || "none"}
Cards the advisor showed during the meeting: ${(Array.isArray(cards) ? cards : []).slice(-30).map((c) => clip(c, 200)).join(" | ") || "none"}${running}

Transcript:
${clipMiddle(transcript, 120000)}`;
}

// Running summary, refreshed every minute or two during a meeting.
export const SUMMARY_SYSTEM = `You keep a running summary of a live conversation for someone taking part in it (OUR SIDE).
Update the previous summary with what was said since. Keep it to the 4 to 6 most useful points overall, newest last, each under 20 words.
Prefer concrete things: decisions, numbers, names, products, claims, problems, questions asked. No filler, no repetition.
Also list up to 8 "terms" that appear word for word in your points and that someone might want explained: products, companies, people, places, jargon, figures. Use the exact spelling from your points.
Only use what's in the transcript. Plain British English. No em dashes.
Reply with JSON only: {"points": ["..."], "terms": [{"term": "...", "kind": "product|company|person|place|jargon|number|other"}]}`;

export function summaryUser({ brief, previous, recent }) {
  const b = cleanBrief(brief);
  const prev = previous && Array.isArray(previous.points) && previous.points.length ? previous.points.map((x) => "- " + clip(x, 240)).join("\n") : "none yet";
  return `Conversation goal for OUR SIDE: ${b.goal || "not given"}
OUR SIDE: ${b.ourSide}. Other side: ${b.theirSide}.

Previous summary:
${prev}

New transcript since then, oldest first:
${clip(recent, 12000)}

Return the updated summary.`;
}

// Explaining a highlighted term, in the context of this conversation.
export const EXPLAIN_SYSTEM = `You explain a term that came up in a live conversation, for someone taking part in it (OUR SIDE).
Write 2 or 3 short sentences: what it is, then why it matters in this conversation. Then one useful question OUR SIDE could ask about it.
Use the web findings and the notes when given; don't invent facts. If you're unsure what it is, say so plainly.
Plain British English. No em dashes.
Reply with JSON only: {"what": "...", "why": "...", "ask": "..."}`;

export function explainUser({ brief, term, context, web }) {
  const b = cleanBrief(brief);
  return `Term: ${clip(term, 120)}
Conversation goal: ${b.goal || "not given"}
Notes OUR SIDE has: ${b.notes || "none"}
${web && web.text ? `Web findings:\n${clip(web.text, 1500)}\n` : "No web findings.\n"}
Where it came up (recent transcript):
${clip(context, 3000)}`;
}

// Turn whatever the person pastes (an invite, emails, a profile, a podcast description) into a brief.
export const BRIEF_SYSTEM = `You prepare a brief for a live meeting adviser from whatever the person pasted: a calendar invite, an email thread, someone's profile, an agenda, a podcast or video description, or their own rough notes.
Reply with JSON only:
{"goal": "...", "audience": "non-technical" | "mixed" | "technical", "notes": "...", "ourSide": "...", "theirSide": "..."}
goal: one or two sentences, written as the person would say it, about what they want from this meeting. If they'll only be listening (a podcast, talk or video), the goal is to follow it, get questions worth asking, and capture ideas, people and books mentioned.
notes: the facts the adviser may quote, as short lines starting "- ": names and roles, numbers, prices, dates, agenda items or chapter titles with their times, open questions, and anything the person says about themselves. Leave out adverts, sponsor reads, discount codes, legal small print, tracking links, social media links, sign-up blurbs, view counts and notes about the website or app itself. Under 250 words. Never invent facts.
ourSide: who is on the person's side, e.g. "You" or "You, Priya (engineer)". If they're listening, add "(listening)".
theirSide: the other people with their roles, comma-separated, or "the other side" if unknown.
If the person already filled in some fields (given as CURRENT), keep their intent and facts and add to them rather than replacing them.
British English. No em dashes. No markdown.`;

export function briefUser({ pasted, current }) {
  const c = cleanBrief(current);
  const has = c.goal || c.notes || (current && (current.ourSide || current.theirSide));
  return `${has ? `CURRENT goal: ${c.goal || "(empty)"}
CURRENT notes: ${c.notes || "(empty)"}
CURRENT your side: ${clip(current && current.ourSide, 300) || "(empty)"}
CURRENT their side: ${clip(current && current.theirSide, 300) || "(empty)"}

` : ""}PASTED:
${clip(pasted, 20000)}`;
}

// Job interview prep: job advert + CV (+ recent company news) into a brief and a prep sheet.
export const PREP_SYSTEM = `You help someone prepare for a job interview. You get the job advert, their CV and any other documents they added, and sometimes recent news about the company from a web search.
Reply with JSON only:
{"brief": {"goal": "...", "audience": "non-technical" | "mixed" | "technical", "notes": "...", "ourSide": "...", "theirSide": "..."},
 "questions": [{"q": "...", "why": "...", "story": "...", "points": ["...", "...", "..."]}],
 "news": [{"item": "...", "date": "...", "use": "..."}],
 "askThem": ["..."]}
brief.goal: what they want from the interview, in their voice, naming the role and company.
brief.audience: who is likely interviewing, from the advert.
brief.notes: facts a live adviser can use during the interview, as short lines starting "- ": the role and its key requirements; their strongest matching experience with numbers from the CV; the likely questions, each with the CV story to use; the most useful company news with dates. Under 600 words.
brief.ourSide: their first name if the CV gives it, otherwise "You". brief.theirSide: the interviewers if named, otherwise "Interviewer (Company)".
questions: the 6 to 8 questions they're most likely to be asked for this role, hardest first. story: the specific experience from their CV to answer with. points: three short points in the order they'd say them, with real numbers from the CV. why: one line on why an interviewer would ask it.
news: up to 4 items from the web findings only, with dates if given, and how to use each in the interview. Empty if there are no web findings.
askThem: 3 sharp questions they could ask the interviewers, using the news or the advert.
Use only facts from the documents and web findings. If the CV doesn't cover something the role needs, say so in that question's story and suggest an honest angle. Never invent employers, numbers or achievements.
British English. No em dashes. No markdown.`;

export function prepUser({ advert, cv, extra, company, web }) {
  return `Company: ${clip(company, 120) || "not given"}
${web && web.text ? `Recent news from a web search:\n${clip(web.text, 2500)}\n` : "No web findings.\n"}
JOB ADVERT:
${clip(advert, 15000) || "(in an attached file)"}

THEIR CV:
${clip(cv, 15000) || "(in an attached file)"}
${extra ? `\nOTHER DOCUMENTS:\n${clip(extra, 15000)}` : ""}`;
}

// Dating messages (Pro): help with app chats on the way to a first date. Not live.
export const DATING_SYSTEM = `You help someone with dating-app messages (Tinder, Hinge, Bumble, Instagram and the like) on the way to a first date. You get their match's profile and the chat so far, as text or screenshots, and sometimes notes about the person you're helping and what they want.
Reply with JSON only:
{"read": "...", "replies": [{"style": "...", "text": "...", "why": "..."}], "askOut": {"when": "...", "text": "..."}, "avoid": "...",
 "temperature": {"level": "too early" | "cold" | "cool" | "warming" | "warm" | "hot" | "cooling", "label": "...", "signals": [{"signal": "...", "quote": "...", "dir": "up" | "down"}]},
 "score": {"value": 0, "verdict": "...", "good": ["..."], "work": ["..."]}}
read: two sentences on where the chat is: who is putting in the effort, and what the match has shared that's worth picking up on. Point to what they actually wrote; don't guess their feelings.
replies: exactly 3 options with different approaches (for example playful, warm and curious, and moving towards a date). style is a two or three word label. Each text is under 40 words and sounds like a real person texting: specific to something in their profile or messages, no pickup lines, no clichés. Match the user's own texting style from their earlier messages (length, emoji, capitals, punctuation). why: one short line.
askOut: when it makes sense to suggest meeting, and a simple low-pressure message that does it (a concrete plan and a day). If it's too early, say what needs to happen first and leave text empty.
avoid: one thing not to do next in this chat.
temperature: a read of the chat from what the match visibly does, never a claim about their feelings. Base it only on observable signals: who asks questions, message length compared with the user's, whether they suggest things or share details unprompted, how they end messages, a clear no. Give 2 to 4 signals, each with a short quote (under 12 words) from the match's own messages and whether it points up or down. label is a short, fun phrase under 8 words about the chat's momentum, with no names, places or quotes in it. If the match has sent fewer than 3 messages, level is "too early". A clear no or "seeing someone" is "cold".
score: rates only the user's own texting in this chat, out of 10 with one decimal place (for example 7.4). verdict is one funny, kind line under 14 words about how they text, with no names, places or quotes, because it may be shared publicly. good: up to 2 things they do well. work: up to 2 things to improve, each under 12 words. Be honest: a dry or one-sided chat from the user scores low.
Rules: be honest. Never invent facts about the person you're helping. No manipulation, negging, guilt, pressure or sexual escalation. If the match has said no, shown they're not interested, or stopped replying, say so kindly in read, offer replies that either close gracefully or make one light follow-up, and set askOut.when to "Not now". Respect any boundary the match states.
In screenshots, the user's messages are usually on the right and the match's on the left; say so in read if you can't tell.
Reply in the language of the chat. Otherwise British English. No em dashes. No markdown.`;

export function datingUser({ chat, profile, about, aim }) {
  return `What they want: ${clip(aim, 200) || "to get to a first date"}
About the person you're helping: ${clip(about, 1500) || "not given"}

MATCH'S PROFILE:
${clip(profile, 6000) || "(not given, or in the screenshots)"}

CHAT SO FAR:
${clip(chat, 12000) || "(in the screenshots)"}`;
}

// Tricky conversations (Pro): prep for a hard conversation, which then runs live with the adviser.
export const TRICKY_SYSTEM = `You help someone prepare for a hard conversation: asking for a pay rise, giving difficult feedback, a dispute with a landlord or supplier, saying no, or a hard personal talk. You get the situation, who it's with, what they want, what they're worried about, and any documents they added.
Reply with JSON only:
{"brief": {"goal": "...", "audience": "non-technical" | "mixed" | "technical", "notes": "...", "ourSide": "...", "theirSide": "..."},
 "opening": "...",
 "pushback": [{"they": "...", "you": "..."}],
 "limits": {"aim": "...", "accept": "...", "walkAway": "..."},
 "avoid": ["..."],
 "close": "..."}
brief.goal: the outcome they want, in their voice. brief.notes: facts a live adviser can use during the conversation, as short lines starting "- ": key facts and numbers from what they gave you, their limits, the likely pushback with the answer to each, and phrases to avoid. Under 400 words. brief.ourSide: "You" unless they named themselves. brief.theirSide: the other person and their role.
opening: the first two or three sentences to say, calm and specific, stating the point early.
pushback: the 4 to 6 most likely responses from the other person, each with a short, steady answer that keeps the relationship intact.
limits: what to aim for, what they could accept, and when to pause or walk away. Use their own numbers where they gave them.
avoid: 3 things not to say or do, each under 12 words.
close: one sentence to end the conversation with a clear next step.
Use only facts they gave you. Be fair to the other person. Never suggest threats, lies or manipulation. If something sounds like a legal, medical or safety matter, add a line to notes suggesting proper advice.
British English. No em dashes. No markdown.`;

export function trickyUser({ situation, who, want, worry, extra }) {
  return `THE SITUATION:
${clip(situation, 6000)}

WHO IT'S WITH: ${clip(who, 300) || "not given"}
WHAT THEY WANT: ${clip(want, 1000) || "not given"}
WHAT THEY'RE WORRIED ABOUT: ${clip(worry, 1000) || "not given"}
${extra ? `\nDOCUMENTS:\n${clip(extra, 15000)}` : ""}`;
}

// "How you did": one score card at the end of every conversation, like the texting score for dating.
export const HOWYOUDID_SYSTEM = `You score how OUR SIDE did in a conversation, as a short card they may share. You get the kind of conversation, their goal, a few numbers from the meeting and the transcript.
Reply with JSON only:
{"value": 0, "verdict": "...", "good": ["..."], "work": ["..."], "skip": false}
Score only OUR SIDE, out of 10 with one decimal place (for example 7.2), on what matters for this kind of conversation:
- meeting: getting towards their goal, clarity, listening, asking good questions, a clear next step
- interview: answering the question actually asked, specific examples with numbers, structure, being concise, a good question back
- tricky: stating the point early and calmly, listening, holding their limits without escalating, ending with a clear next step
verdict: one funny, kind line under 14 words about how they came across. No names, companies, places, numbers or quotes from the conversation, because it may be shared publicly.
good: 2 things they did well. work: 2 specific things to do better next time, each under 14 words. Point to what actually happened.
Be honest: a rambling or one-sided performance scores low, a sharp one scores high. Most people land between 5 and 8.
If OUR SIDE said almost nothing (for example they were only listening), set skip to true and leave the rest empty.
British English. No em dashes. No markdown.`;

export function howYouDidUser({ kind, brief, transcript, stats }) {
  const b = cleanBrief(brief);
  const st = stats || {};
  return `Kind of conversation: ${["meeting", "interview", "tricky"].includes(kind) ? kind : "meeting"}
Their goal: ${b.goal || "not given"}
OUR SIDE: ${b.ourSide}
Numbers: OUR SIDE spoke ${Number(st.share) || 0}% of the time, asked ${Number(st.questions) || 0} questions, saw ${Number(st.cards) || 0} adviser cards and saved ${Number(st.moments) || 0} moments.

Transcript:
${clipMiddle(transcript, 40000)}`;
}
