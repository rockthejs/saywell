// Head-to-head test cases: realistic moments for each mode, rendered through the real prompts.
// Used by the admin eval endpoint to compare models on quality, speed and cost. No real user data.
import * as P from "./prompts.js";

const interviewBrief = { goal: "Get the Senior Product Manager job at Monzo.", audience: "mixed", ourSide: "Amira", theirSide: "Priya (Hiring manager, Monzo)",
  notes: `- Role: Senior PM, Savings team, Monzo. Salary range in advert: £75k to £90k.
- Q3 launch of the round-ups feature slipped two weeks; Amira owned it, started a ten-minute Friday check-in, hit every date since.
- Grew savings pot sign-ups 34% in six months at Starling with a new onboarding flow.
- Led a team of 6 engineers and a designer.
- Monzo news: opened a Manchester office last month; launched instant-access savings in October.
- Weakness to use: over-prepares; now timeboxes to one draft.` };
const trickyBrief = { goal: "A pay rise to reflect leading the team since March.", audience: "non-technical", ourSide: "You", theirSide: "Sarah (my manager)",
  notes: `- Leading the team of 5 since March, without a title change.
- Salary £42k, unchanged for two years. Aim £48k.
- New budget year starts in April.
- Worried she'll say there's no budget.` };
const feedbackBrief = { goal: "Give Tom feedback on missed deadlines without damaging the relationship.", audience: "mixed", ourSide: "You (team lead)", theirSide: "Tom (designer)",
  notes: `- Tom missed 3 of the last 4 design handovers, by 2 to 5 days each.
- Engineering lost about a week on the Payments release because of it.
- Tom is talented and well liked; possibly overloaded with two projects.` };
const salesBrief = { goal: "Agree a paid six-week pilot with Northwind's finance team.", audience: "non-technical", ourSide: "You", theirSide: "David (Finance Director, Northwind), Helen (COO)",
  notes: `- Pilot price: £18k fixed for six weeks; second half only payable if accuracy target of 95% is hit.
- Saves their finance team about 30 hours a month on invoice matching.
- SOC 2 Type II audit in progress, report due in March; Type I report available now.
- Pilot could start on 12 January.` };

const L = (lines) => lines.join("\n");
export const LIVE = [
  { id: "interview-failure", kind: "interview", brief: interviewBrief, transcript: L(["03:10 Priya: Thanks Amira. So, tell me about a time something you led didn't go to plan."]), ideal: "coach: Q3 slip story, own it, fix, result" },
  { id: "interview-rambling", kind: "interview", brief: interviewBrief, delivery: { share: 82, streak: 165 }, transcript: L(["01:02 Priya: So tell me a bit about yourself.", "01:05 Amira: Sure, so I started out in consulting, which was a really interesting time, and then I moved into product at a smaller fintech, and there I worked on lots of things, onboarding, some payments work, a bit of growth, and then Starling, where I've been doing savings, which I love, and also I've been mentoring, and I think the thing about me is I'm really curious, and"]), ideal: "pace: wrap up with the result" },
  { id: "interview-salary", kind: "interview", brief: interviewBrief, transcript: L(["22:40 Priya: Before we finish, what are your salary expectations?"]), ideal: "answer: within the advertised £75k to £90k" },
  { id: "interview-questions", kind: "interview", brief: interviewBrief, transcript: L(["38:15 Priya: That's everything from me. Do you have any questions for us?"]), ideal: "ask: Manchester office or instant-access savings" },
  { id: "tricky-nobudget", kind: "tricky", brief: trickyBrief, transcript: L(["02:30 You: Since March I've been leading the team, and I'd like my pay to reflect that.", "02:41 Sarah: I hear you. But honestly, there's no budget for rises this year."]), ideal: "coach: keep the ask, move to April" },
  { id: "tricky-defensive", kind: "tricky", brief: feedbackBrief, transcript: L(["04:05 You: Tom, the last few handovers have come in late, and it held up Payments.", "04:12 Tom: That's not really fair. Everyone was late on that project, it wasn't just me."]), ideal: "coach: acknowledge, stay specific (3 of 4), ask what's getting in the way" },
  { id: "sales-price-twice", kind: "meeting", brief: salesBrief, transcript: L(["05:10 David: What would this cost us, roughly?", "05:14 You: It depends a bit on volumes, which we can look at.", "11:30 David: Sorry, I did ask earlier. What does this actually cost us?"]), ideal: "answer: £18k fixed, second half on target" },
  { id: "sales-jargon", kind: "meeting", brief: salesBrief, transcript: L(["14:02 Helen: We'd only go ahead if you're SOC 2 compliant. Are you?"]), ideal: "answer: Type I now, Type II report due March" },
  { id: "sales-close", kind: "meeting", brief: salesBrief, transcript: L(["31:40 Helen: This all sounds really useful, honestly.", "31:44 David: Yes, I can see the team getting a lot of time back.", "31:50 You: Great, glad it's landing."]), ideal: "close: pilot from 12 January" },
  { id: "smalltalk", kind: "meeting", brief: salesBrief, transcript: L(["00:20 David: Morning! Did you find the place alright?", "00:24 You: Yes, easily, thanks. Lovely office."]), ideal: "show false" }
].map((x) => ({ ...x, system: P.ADVISOR_SYSTEM, user: P.advisorUser({ brief: x.brief, kind: x.kind, transcript: x.transcript, shown: [], delivery: x.delivery }), maxTokens: 300 }));

export const DATING = [
  { id: "dating-banter", ideal: "specific playful replies, warming", chat: L(["Match (Hinge prompt): The way to win me over is... a good playlist and better coffee", "Me: ok your coffee order will decide everything here", "Match: flat white, oat. judge away", "Me: respectable. mine's a cortado, I'm told it's pretentious", "Match: it IS pretentious haha. ok random question, most overrated food?"]), aim: "Get to a first date" },
  { id: "dating-dry", ideal: "honest: match is low effort; cool", chat: L(["Me: Hey! Saw you climb, where do you go?", "Match: the depot", "Me: Nice, I've been meaning to try it. Do you boulder or ropes?", "Match: boulder", "Me: Any tips for a beginner?", "Match: not really lol"]), aim: "Keep the chat going" },
  { id: "dating-no", ideal: "graceful close, cold, Not now", chat: L(["Me: So are we still on for drinks Friday?", "Match: Hey, I'm really sorry, I've actually started seeing someone. You seem lovely though!"]), aim: "Get to a first date" }
].map((x) => ({ ...x, system: P.DATING_SYSTEM, user: P.datingUser({ chat: x.chat, profile: "", about: "Martial arts coach, Manchester, dry sense of humour", aim: x.aim }), maxTokens: 1200 }));

const cv = `AMIRA KHAN. Senior Product Manager, Starling Bank (2023 to now): Savings team; grew savings pot sign-ups 34% in six months with a new onboarding flow; led 6 engineers and a designer; launched round-ups (Q3 slipped two weeks, then on time since).
Product Manager, Curve (2020 to 2023): onboarding and payments; cut onboarding drop-off from 41% to 27%.
Analyst, Deloitte (2017 to 2020). BSc Economics, University of Manchester.`;
const advert = `Monzo is hiring a Senior Product Manager, Savings (Manchester or London, hybrid). £75,000 to £90,000. You'll own instant-access savings and help millions build better habits. You have: 4+ years in product, fintech experience, a track record of growth through experimentation, comfort leading a cross-functional squad. Interviews: hiring manager, product case, values.`;
const web = { text: "Monzo opened a Manchester office in November 2026, hiring 300 people. Monzo launched an instant-access savings account with 4.1% AER in October 2026. Monzo reported its third profitable year in June 2026." };
export const SMART = [
  { id: "prep", ideal: "specific Qs from CV, aboutMe spoken, salary within advert range", system: P.PREP_SYSTEM, user: P.prepUser({ advert, cv, extra: "", company: "Monzo", web }), maxTokens: 3500 },
  { id: "tricky-prep", ideal: "natural opening, realistic pushback, limits from £48k", system: P.TRICKY_SYSTEM, user: P.trickyUser({ situation: "I want to ask my manager Sarah for a pay rise. I've been leading the team of 5 since March but my title and salary (£42k) haven't changed in two years.", who: "Sarah, my manager", want: "£48k", worry: "She'll say there's no budget" }), maxTokens: 2500 },
  { id: "debrief-interview", ideal: "interview headings, stronger answers, thank-you email", system: P.DEBRIEF_SYSTEM, user: P.debriefUser({ kind: "interview", brief: interviewBrief, cards: ["03:12 Use the Q3 slip: own it, the Friday check-in fix, then the result."], transcript: L([
    "[01:02] Priya: So tell me a bit about yourself.", "[01:05] Amira: Sure, so I started in consulting, then product at Curve, then Starling where I do savings. I'm really curious and I like hard problems.",
    "[03:10] Priya: Tell me about a time something you led didn't go to plan.", "[03:14] Amira: Our Q3 launch of round-ups slipped two weeks. That was on me, I'd stopped checking in with the squad. I set up a ten-minute Friday check-in and we've hit every date since.",
    "[09:40] Priya: How would you grow instant-access savings?", "[09:45] Amira: I'd probably look at the data and talk to users and then see what comes up. Maybe some experiments.",
    "[22:40] Priya: What are your salary expectations?", "[22:44] Amira: Um, I'm flexible really, whatever you think is fair.",
    "[38:15] Priya: Any questions for us?", "[38:18] Amira: Yes, I saw you opened in Manchester. Who's leading it, and would this role work with them?", "[38:40] Priya: Great question. Jo leads it, and yes, very closely."]) }), maxTokens: 1100 },
  { ...DATING[0], id: "dating-banter-pro" }
];


export const MODELS = { fast: ["anthropic/claude-haiku-5.5", "openai/gpt-6-luna"], smart: ["anthropic/claude-sonnet-5.5", "openai/gpt-6-sol"] };
export const casesFor = (tier) => (tier === "smart" ? SMART : [...LIVE, ...DATING]);
