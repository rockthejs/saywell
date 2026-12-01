# Going live: step-by-step setup

This is the order to do things in. Each step lists the exact values to copy into the server's environment variables (see `.env.example`). It takes roughly two hours end to end, most of it waiting for verification emails.

You'll need a card for: OpenRouter credits, AssemblyAI (optional, for high-accuracy speech), your host, and a domain.

---

## 1. Domain (10 minutes)

1. **Done:** gosaywell.com is bought. Still run the trade mark checks in `docs/name-and-domain.md` before spending on branding.
2. Set up email for the domain. Sign-in links go out from `login@gosaywell.com` (Resend, step 3), and the legal pages give `privacy@gosaywell.com` and `support@gosaywell.com`, so those two need to reach you. Cloudflare Email Routing (free) can forward them to your normal inbox.
3. The address is **gosaywell.com**. The landing page and the app share it (the app lives at `/app`). Point `www.gosaywell.com` and `getsaywell.co.uk` (if you buy it) at the same place with a redirect.

## 2. Hosting (20 minutes)

The easiest route is **Railway**. Render and Fly.io configs are also in the repo.

1. Sign in to Railway with GitHub and create a project from `rockthejs/saywell`. It picks up `railway.json` and the Dockerfile.
2. Add a **volume** mounted at `/app/data`. Without it, accounts vanish on every deploy.
3. Add the variables:
   - `NODE_ENV=production`
   - `SESSION_SECRET=` the output of `openssl rand -hex 32`
   - `DB_PATH=/app/data/saywell.db`
   - `BASE_URL=https://gosaywell.com` (exactly, no trailing slash)
   - `ADMIN_EMAILS=` your email
4. Add your custom domain in Railway, then create the DNS record it shows you. HTTPS is automatic.
5. Open `https://gosaywell.com/healthz`. It should say `{"ok":true}`.

## 3. Sign-in emails with Resend (15 minutes)

1. Create a Resend account and add your domain. Add the DNS records it gives you (SPF, DKIM) and wait for "Verified".
2. Create an API key and set:
   - `RESEND_API_KEY=re_...`
   - `MAIL_FROM=Saywell <login@gosaywell.com>`
3. Test it: sign in on the live site with your own email. Check it arrives and isn't in spam.

## 4. AI with OpenRouter (10 minutes)

1. Create an OpenRouter account and add about $10 of credit.
2. Go to **Settings → Privacy** and turn on "Zero Data Retention" so it's enforced account-wide. The app also sends it on every request, but belt and braces.
3. Create an API key and set:
   - `OPENROUTER_API_KEY=sk-or-...`
   - `OPENROUTER_PROVIDER_ORDER=google-vertex/europe,amazon-bedrock/eu-west-1`
4. Leave the defaults: Haiku 5.5 for cards, Sonnet 5.5 for debriefs. To try another model later, change `LIVE_MODEL` and compare the Useful/Noise numbers on `/admin.html`.

## 5. Speech (5 minutes, optional on day one)

Free on-device speech in Chrome and Edge needs no setup. Before relying on it, open `https://gosaywell.com/speech-check.html` in Chrome on your Mac:
1. Play a YouTube video in another tab.
2. Press Start, share that tab, and tick "Also share tab audio".
3. Talk over the video.
4. If both columns fill with text, the free route works for calls.

For the high-accuracy option (and as a fallback for other browsers):
1. Create an AssemblyAI account and an API key.
2. In the dashboard, **opt out of model training**. This is what gives zero retention.
3. Set:
   - `ASSEMBLYAI_API_KEY=...`
   - `ASSEMBLYAI_ZONE=eu`

## 6. Payments with Paddle (40 minutes, sandbox first)

1. Create a Paddle **sandbox** account at sandbox-vendors.paddle.com.
2. Create a product "Saywell" with two monthly prices:
   - **Pro:** £12 / month
   - **Team:** £20 / month (quantity = seats)
   Copy the price IDs (`pri_...`).
3. Under **Developer tools → Authentication**:
   - Create a **client-side token** for `PADDLE_CLIENT_TOKEN`.
   - Create an **API key** that can create customer portal sessions, for `PADDLE_API_KEY`.
4. Under **Developer tools → Notifications**, add a destination:
   - URL: `https://gosaywell.com/api/paddle/webhook`
   - Events: all `subscription.*`
   - Copy its secret into `PADDLE_WEBHOOK_SECRET`.
5. Under **Checkout settings**, add your app domain as an approved domain.
6. Set:
   - `PADDLE_ENV=sandbox`
   - `PADDLE_PRICE_PRO=pri_...`
   - `PADDLE_PRICE_TEAM=pri_...`
7. Test it:
   1. Sign in, go to Account and click "Upgrade to Pro".
   2. Pay with Paddle's test card.
   3. Within a few seconds the badge should say Pro.
   4. Click "Manage billing and invoices" and check the portal opens.
8. When you're ready to sell, repeat the setup in the **live** Paddle account, which needs business verification. Then switch `PADDLE_ENV=production` with the live keys and prices.

## 7. Check everything (10 minutes)

Run through `docs/TEST-PLAN.md`.
