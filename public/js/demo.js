// Landing page: a mock call that plays out in real time, so visitors see how Saywell feeds them the line.
const SCENES = [
  {
    tab: "Job interview", title: "Interview · Google Meet", them: { name: "Priya", role: "Hiring manager", av: "P" },
    beats: [
      { who: "them", say: "Tell me about a time something you led didn't go to plan." },
      { card: { kind: "Your story", tone: "insert", text: "The Q3 launch that slipped. Own it, give the fix, end on the result.", why: "From your CV and prep" } },
      { who: "you", say: "Our Q3 launch slipped two weeks, and that was on me. I'd stopped checking in. So I set up a ten-minute Friday check-in, and we've hit every date since." },
      { who: "them", say: "Great answer. Do you have any questions for us?" },
      { card: { kind: "Ask them", tone: "insert", text: "They opened a Manchester office last month. Ask who's leading it.", why: "From this week's company news" } },
      { who: "you", say: "I saw you opened in Manchester last month. Who's leading it, and would this role work with them?" }
    ]
  },
  {
    tab: "Pay rise", title: "1:1 · Zoom", them: { name: "Sarah", role: "Your manager", av: "S" },
    beats: [
      { who: "them", say: "I hear you. But honestly, there's no budget for rises this year." },
      { card: { kind: "Pushback", tone: "strike", text: "You expected this. Don't drop the ask. Agree what the role's worth now, and when it can start.", why: "From your prep: their likely pushback" } },
      { who: "you", say: "I understand, and thanks for being straight with me. I've been leading the team since March, so could we agree the number now and start it in April, when the new budget opens?" },
      { who: "them", say: "That's fair, and you've more than earned it. Let's agree a number you're happy with, and I'll take it to finance." }
    ]
  },
  {
    tab: "Look it up", title: "Client call · Google Meet", them: { name: "Mark", role: "Head of Delivery", av: "M" },
    beats: [
      { who: "them", say: "Before we sign, can you confirm you're happy working outside IR35?" },
      { lookup: "IR35", card: { kind: "Look-up", tone: "insert", text: "IR35: UK tax rules on whether a contractor should be taxed like an employee. Outside IR35 means you're treated as your own business.", why: "Highlighted in your transcript, explained from the web" } },
      { who: "you", say: "Yes, outside IR35 suits me. I invoice through my own company, and I'm happy to share a reviewed contract." }
    ]
  },
  {
    tab: "Sales call", title: "Pitch · Teams", them: { name: "David", role: "Finance Director", av: "D" },
    beats: [
      { who: "them", say: "Sorry, I did ask earlier. What does this actually cost us?" },
      { card: { kind: "Answer", tone: "answer", text: "He's asked twice. Give the number now: £18k fixed for the pilot.", why: "From your notes: pricing" } },
      { who: "you", say: "Eighteen thousand, fixed. And you only pay the second half if we hit the accuracy target." },
      { who: "them", say: "Right. That I can take to the board." }
    ]
  }
];

const root = document.getElementById("callDemo");
if (root) start(root);

function start(root) {
  const $ = (s) => root.querySelector(s);
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const tabs = $(".cd-tabs");
  SCENES.forEach((s, i) => {
    const b = document.createElement("button");
    b.type = "button"; b.role = "tab"; b.textContent = s.tab;
    b.addEventListener("click", () => play(i, true));
    tabs.append(b);
  });
  let run = 0, current = 0, visible = false, started = false;
  const wait = (ms, id) => new Promise((r, x) => setTimeout(() => (id === run ? r() : x(new Error("stop"))), ms));

  function reset(i) {
    const s = SCENES[i];
    [...tabs.children].forEach((b, k) => b.setAttribute("aria-selected", String(k === i)));
    $("#cdTitle").textContent = s.title;
    $("#cdThemAv").textContent = s.them.av;
    $("#cdThemName").textContent = `${s.them.name} · ${s.them.role}`;
    $("#cdLines").innerHTML = "";
    hideCard(); clearLookup();
    $("#cdProg").style.transition = "none"; $("#cdProg").style.width = "0";
    speaking(null);
  }
  function speaking(who) {
    $("#cdThem").classList.toggle("talking", who === "them");
    $("#cdYou").classList.toggle("talking", who === "you");
  }
  function hideCard() { $("#cdCard").classList.remove("show", "thinking"); }
  // Look-up: a cursor highlights a word in the transcript, then taps "Look up".
  const cursor = $("#cdCursor"), pill = $("#cdPill");
  function clearLookup() { cursor.classList.remove("on"); pill.classList.remove("on", "press"); root.querySelectorAll(".cd-term").forEach((m) => m.classList.remove("sel")); }
  async function lookUp(term, id) {
    const spans = root.querySelectorAll("#cdLines li span");
    const span = spans[spans.length - 1];
    const text = span.textContent, at = text.indexOf(term);
    if (at < 0) return;
    span.textContent = "";
    const mark = document.createElement("mark"); mark.className = "cd-term"; mark.textContent = term;
    span.append(text.slice(0, at), mark, text.slice(at + term.length));
    const win = $(".cd-win").getBoundingClientRect(), r = mark.getBoundingClientRect();
    const x = r.left - win.left, y = r.top - win.top;
    cursor.style.transform = `translate(${win.width * 0.7}px, ${win.height * 0.5}px)`;
    cursor.classList.add("on");
    await wait(300, id);
    cursor.style.transform = `translate(${x - 2}px, ${y + r.height / 2}px)`;
    await wait(750, id);
    mark.classList.add("sel");
    cursor.style.transform = `translate(${x + r.width}px, ${y + r.height / 2}px)`;
    await wait(700, id);
    pill.style.transform = `translate(${Math.max(8, x + r.width / 2 - 44)}px, ${y - 34}px)`;
    pill.classList.add("on");
    await wait(450, id);
    cursor.style.transform = `translate(${x + r.width / 2}px, ${y - 20}px)`;
    await wait(550, id);
    pill.classList.add("press");
    await wait(250, id);
    pill.classList.remove("on"); cursor.classList.remove("on");
  }
  function addLine(who, name) {
    const li = document.createElement("li");
    li.className = who;
    li.innerHTML = `<b></b><span></span>`;
    li.querySelector("b").textContent = name;
    $("#cdLines").append(li);
    while ($("#cdLines").children.length > 3) $("#cdLines").firstElementChild.remove();
    return li.querySelector("span");
  }
  function showCard(c, thinking) {
    const card = $("#cdCard");
    card.dataset.tone = c.tone;
    $("#cdKind").textContent = c.kind;
    $("#cdWhy").textContent = c.why;
    card.classList.add("show");
    card.classList.toggle("thinking", thinking);
    $("#cdText").textContent = thinking ? "" : c.text;
  }

  async function play(i, byHand) {
    const id = ++run; current = i;
    reset(i);
    const s = SCENES[i];
    if (still) {   // no motion: show the whole exchange at once
      for (const b of s.beats) {
        if (b.card) { showCard(b.card, false); if (b.lookup) root.querySelectorAll("#cdLines li span").forEach((sp) => { if (sp.textContent.includes(b.lookup)) sp.innerHTML = sp.textContent.replace(b.lookup, `<mark class="cd-term sel">${b.lookup}</mark>`); }); }
        else addLine(b.who, b.who === "you" ? "You" : s.them.name).textContent = b.say;
      }
      return;
    }
    const total = s.beats.reduce((t, b) => t + (b.lookup ? 7800 : b.card ? 3200 : b.say.split(" ").length * 210 + 900), 0) + 2600;
    requestAnimationFrame(() => { $("#cdProg").style.transition = `width ${total}ms linear`; $("#cdProg").style.width = "100%"; });
    try {
      await wait(500, id);
      for (const b of s.beats) {
        if (b.lookup) {
          speaking(null);
          await lookUp(b.lookup, id);
          showCard(b.card, true);
          await wait(900, id);
          showCard(b.card, false);
          const words = b.card.text.split(" ");
          const el = $("#cdText"); el.textContent = "";
          for (const w of words) { el.textContent += (el.textContent ? " " : "") + w; await wait(45, id); }
          await wait(2600, id);
          clearLookup();
        } else if (b.card) {
          speaking(null);
          showCard(b.card, true);
          await wait(900, id);
          showCard(b.card, false);
          const words = b.card.text.split(" ");
          const el = $("#cdText"); el.textContent = "";
          for (const w of words) { el.textContent += (el.textContent ? " " : "") + w; await wait(55, id); }
          await wait(3200 - 900 - words.length * 55, id);
        } else {
          if (b.who === "them") hideCard();
          speaking(b.who);
          const span = addLine(b.who, b.who === "you" ? "You" : s.them.name);
          for (const w of b.say.split(" ")) { span.textContent += (span.textContent ? " " : "") + w; await wait(210, id); }
          speaking(null);
          await wait(900, id);
        }
      }
      await wait(2600, id);
      if (visible) play((i + 1) % SCENES.length, false);
      else started = false;
    } catch { /* a newer run took over */ }
  }

  new IntersectionObserver((entries) => {
    visible = entries.some((e) => e.isIntersecting);
    if (visible && !started) { started = true; play(current, false); }
  }, { threshold: 0.35 }).observe(root);
  reset(0);
  if (still) play(0, false);
}
