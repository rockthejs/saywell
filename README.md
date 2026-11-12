# Saywell

A live adviser for meetings and pitches, plus dictation that writes clean text. It runs in the browser behind one login, and nothing from a meeting is ever stored.

- **Saywell Live** listens to a call (your mic plus the shared meeting tab) or an in-person meeting (one mic). It shows short cards at the right moment: the question you haven't answered, the fact from your notes that lands the point, when you've lost the room, when to close. After the meeting it writes a debrief.
- **Saywell Dictate** turns speech into finished text: filler words removed, "scratch that", numbers and money, your dictionary and snippets.
- **Accounts and billing**: magic-link sign-in, Free / Pro / Team plans through Paddle, monthly fair-use limits.

There are no npm dependencies. It needs Node 22.13 or newer and nothing else.

---

## What is stored, and what isn't

| Kept on the server | Never kept anywhere by Saywell |
| --- | --- |
| Email address | Audio |
| Plan and Paddle subscription IDs | Transcripts |
| Minutes used this month, number of meetings | Briefs, notes and goals |
| Anonymous Useful/Noise counts per card type (no text, no user) | Cards and debriefs |

How that holds up in practice:

- **Audio** goes from the browser straight to AssemblyAI using a 60-second token minted by the server (`/api/stt-token`). It never passes through Saywell's servers.
- **Transcripts, briefs, cards and debriefs** live in the page's memory. Closing the tab or starting a new meeting drops them. A brief is saved only if the user ticks "Remember this brief on this device", and then only in their own browser.
- **AI calls** (`/api/advise`, `/api/debrief`) pass the transcript through memory to Anthropic and back. Nothing is written to disk.
- **Logs** record method, path (never the query string), status, timing and the first 8 characters of the user ID. Never request bodies. `test/server.test.js` checks that a secret phrase in a brief never reaches the logs or the database.

For the "never kept" promise to hold end to end, you also need:
1. **AssemblyAI**: opt your account out of model training. Their streaming product then has zero retention of audio and transcripts.
2. **Anthropic**: ask for zero data retention on your API organisation.

---

## Run it locally

```bash
cp .env.example .env        # fill in what you have; everything is optional in dev
npm run dev                 # http://localhost:8787
npm test                    # 24 tests: engines, auth, billing, privacy, limits
```

In dev mode with no `RESEND_API_KEY`, the sign-in link is printed in the terminal and shown on the page.

Live meetings need `ASSEMBLYAI_API_KEY`, and AI cards and debriefs need `ANTHROPIC_API_KEY`. Without the Anthropic key, rule-based nudges still work.

Use Chrome or Edge on a computer for calls. Sharing a tab's audio isn't available on Safari, Firefox or phones, so the app switches those to "In the room" mode automatically.

---

## Set up the services

**1. AssemblyAI (speech)**
- Create an account and API key. Set `ASSEMBLYAI_ZONE=eu` so audio stays in the EU.
- Opt out of model training in the dashboard (this is what gives zero retention).
- `ASSEMBLYAI_MODEL=universal-streaming-english` is the default. For other languages use `universal-streaming-multilingual`.

**2. Anthropic (cards and debriefs)**
- Create an API key and request zero data retention for the organisation.
- Live cards use Haiku for speed and the debrief uses Sonnet. Both can be changed in `.env`.

**3. Resend (sign-in emails)**
- Verify your sending domain, create an API key, and set `MAIL_FROM` to an address on that domain.

**4. Paddle Billing (payments, VAT, invoices)**
- Use the sandbox first (`PADDLE_ENV=sandbox`).
- Create a product "Saywell" with two monthly prices: Pro (£12) and Team (£20, quantity = seats). Put the price IDs in `PADDLE_PRICE_PRO` and `PADDLE_PRICE_TEAM`.
- Create a client-side token and put it in `PADDLE_CLIENT_TOKEN`. Create an API key with permission to create customer portal sessions and put it in `PADDLE_API_KEY`.
- Add a notification destination pointing to `https://YOUR_DOMAIN/api/paddle/webhook`, subscribed to all `subscription.*` events. Put its secret key in `PADDLE_WEBHOOK_SECRET`.
- Add your app domain to Paddle's approved checkout domains.
- When you go live, switch to `PADDLE_ENV=production` with production keys and prices.

The checkout passes the user's ID as `customData.user_id`, and the webhook uses it to switch the account onto Pro or Team. Webhooks are signature-checked and processed once each.

---

## Deploy

It's one Node process plus a SQLite file, so any host with a persistent disk works.

**Railway, Render or Fly.io (simplest)**
1. Push this folder to a private GitHub repo.
2. Create a service from the repo using the `Dockerfile`.
3. Attach a persistent volume at `/app/data`.
4. Set the environment variables from `.env.example`. `BASE_URL` must be the public https address.
5. Point your domain at it (for example `app.saywell.co.uk`) and turn on HTTPS. Browsers only allow the microphone on https.

**Your own server**: run `npm start` behind Caddy or nginx for HTTPS, and back up `data/saywell.db`.

Health check: `GET /healthz`.

---

## How the adviser decides when to speak

`public/js/engine.js` is a pure module with tests in `test/engine.test.js`.

- **Rules (instant, no AI):** a question from them unanswered for two of your turns, the same question asked twice (always shown), them sounding lost (always shown), three or more jargon terms with a non-technical audience, 30 seconds of continuous talking, more than 60% of the airtime.
- **AI cards:** after they ask a question or say something substantial, the transcript, brief and earlier cards go to Claude. It replies with one card or stays silent. Cards below the confidence bar for the chosen sensitivity are dropped, and so are repeats.
- **Sensitivity:** Quiet, Balanced and Chatty set the minimum gap between cards, the gap between AI calls and the confidence bar.
- **Echo:** if their voices leak from speakers into your mic, matching mic turns are ignored. Headphones are still better.
- **Pop-out:** in Chrome or Edge the card can float above the meeting window (Document Picture-in-Picture).

The prompts are in `server/prompts.js`, so they stay on the server.

---

## Project layout

```
server/
  index.js      start the server
  app.js        all routes, security headers, rate limits, no-content logging
  auth.js       magic links, signed session cookies
  billing.js    Paddle webhook verification, plans, limits, portal
  providers.js  AssemblyAI token minting, Anthropic calls
  prompts.js    adviser and debrief prompts
  db.js         SQLite: accounts and usage only
  config.js     environment variables
public/
  index.html    landing page and sign-in
  app.html      the app: Live, Dictate, Account
  js/engine.js  adviser rules (shared with tests)
  js/cleanup.js dictation cleanup (shared with tests)
  js/capture.js mic and tab capture, AssemblyAI streaming
  js/pcm-worklet.js  16 kHz PCM conversion
  js/live.js, dictate.js, app.js, signin.js, api.js
test/           node --test suites
```

---

## What's been tested, and what to test first

Tested:
- 24 automated tests: both engines, auth, Paddle signature checks and plan changes, usage limits, origin checks, and that nothing reaches the logs or the database.
- A full browser run in headless Chrome with a fake mic, a fake meeting tab and a fake speech service: sign-in, brief, live meeting, cards, feedback, debrief, account page and dictation.

Not yet tested against the real services. Check these first with your own keys:
1. A real Google Meet call in Chrome: share the tab with "Also share tab audio", and check both level meters move and turns arrive within a second or two.
2. The AssemblyAI token request and WebSocket parameters, against their current docs.
3. Paddle sandbox: buy Pro, confirm the webhook switches the plan, then open "Manage billing".
4. Resend: sign-in email delivery and spam placement.
5. Run a few real hour-long meetings and measure the speech and AI cost per hour before fixing prices.

## Before you sell it

- A privacy notice and terms that say plainly what's above. You're still a data processor while a meeting runs, so business customers will want a data processing agreement.
- Check the name: there is already a small AI messaging app called SayWell. Search the UK IPO register and the domains. To rebrand, change `APP_NAME` and the landing page copy.
- Next phases: the Open WebUI add-on for client installs (same engine, local models, their own documents) and the desktop app for dictation everywhere and Zoom's desktop client.
