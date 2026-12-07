# Client edition: installing Saywell next to a client's Open WebUI

This is the version for Rendersafe and other clients with their own AI server. Everything runs on their machine:
- **speech:** Parakeet
- **AI:** Ollama
- **storage:** Open WebUI

Nothing leaves their network.

## How it differs from the public app

| | Public app | Client edition (`EDITION=client`) |
| --- | --- | --- |
| Sign-in | Email link | Their Open WebUI email and password |
| Billing and limits | Paddle plans | None |
| Speech | On-device in the browser, or AssemblyAI | Parakeet on their server (on-device also available) |
| AI | OpenRouter (zero retention) | Ollama on their server |
| Company knowledge | Notes typed into the brief | Notes plus their Open WebUI knowledge bases, searched as the signed-in user |
| Meetings | Never stored | Saved to a Management-only knowledge base, kept 12 months unless kept |
| Who sees saved meetings | Nobody | Management (Open WebUI admins, the Management group, or `MANAGEMENT_EMAILS`) |
| Non-managers after a meeting | Everything | Their own debrief only |

---

## 1. Open WebUI first (security)

1. **Update Open WebUI** to a release that fixes **CVE-2026-45398**. In affected versions, any signed-in user who knows a private knowledge base's ID can read it through the retrieval API. Saywell never sends the Meetings ID for non-managers, but someone could call Open WebUI directly. Do not store meetings until this is patched.
2. **Admin Panel → Users → Groups:** create a group called **Management** and add the managers.
3. **Workspace → Knowledge:** create a knowledge base called **Meetings**.
   - Set its access to **Private**, shared with the **Management** group only.
   - Copy its ID from the address bar into `OWUI_MEETINGS_KB_ID`.
4. **API key:** sign in as an admin account (ideally a dedicated "saywell-service" admin user).
   - Go to **Settings → Account → API keys** and create a key for `OWUI_SERVICE_API_KEY`.
   - Make sure API keys are enabled in **Admin Panel → Settings → General**.
5. **Check the endpoints** if Open WebUI has changed a lot since this was written. Start it with `ENV=dev` and look at `/docs`. The routes used are listed at the top of `server/owui.js`.

## 2. Parakeet speech server

Saywell ships its own small Parakeet server in `deploy/parakeet/` (MLX on Apple Silicon, OpenAI-compatible, starts at login). On the Mac Studio:

```bash
bash deploy/parakeet/install.sh
curl -F file=@test.mp3 http://127.0.0.1:8178/v1/audio/transcriptions
```

The same server can also be Open WebUI's speech-to-text engine (Admin Panel > Settings > Audio > Speech-to-Text: OpenAI, base URL `http://localhost:8178/v1`, or `http://host.docker.internal:8178/v1` when Open WebUI runs in Docker). See `deploy/parakeet/README.md`.

How it connects:
- **Settings:** point `SPEECH_SERVER_URL` at it.
- **How audio flows:** browsers send audio to Saywell over a WebSocket. Saywell cuts it into sentences at natural pauses and sends each one to Parakeet. Expect text about 1 to 2 seconds after someone stops speaking.
- **Client names and jargon:** put "heard = written" lines in `SPEECH_DICTIONARY_FILE`, for example `render safe = Rendersafe`.

## 3. Ollama models

```bash
ollama pull gemma4:26b    # live cards: fast (Mixture of Experts, ~4B active)
ollama pull gemma4:31b    # debriefs
```

You can swap in Qwen 3.8 27B or any other model with `LIVE_MODEL` and `DEBRIEF_MODEL`. The live card prompt asks for short JSON, and `<think>` blocks are ignored.

## 4. Saywell itself

```bash
sudo mkdir -p /opt/saywell && sudo chown $USER /opt/saywell
git clone https://github.com/rockthejs/saywell /opt/saywell && cd /opt/saywell
cp .env.client.example .env      # fill it in
brew install node                # Node 22.13 or newer
npm test                         # all green before going further
npm start                        # check the log says "client edition"
```

**Start at boot:** edit `deploy/co.saywell.server.plist`, copy it to `/Library/LaunchDaemons/`, then run:

```bash
sudo launchctl bootstrap system /Library/LaunchDaemons/co.saywell.server.plist
```

## 5. HTTPS over NetBird

Browsers only allow the mic and tab sharing on https.

1. Give the Mac Studio a hostname on a domain you control, for example `saywell.rendersafe.co.uk`. Point its DNS record at the Mac Studio's **NetBird IP**.
2. Run Caddy with a DNS-challenge certificate. See `deploy/Caddyfile.example`. That works even though the machine isn't open to the internet.
3. Set `BASE_URL` to that https address.

The team then opens `https://saywell.rendersafe.co.uk` in Chrome while connected to NetBird.

## 6. Check it works

1. A manager and a non-manager each sign in.
   - The manager sees a **Meetings** tab and a "Management" badge.
   - The non-manager doesn't see the tab.
2. The non-manager runs a short test call:
   1. Name the meeting and start it, leaving "Office speech server" selected.
   2. Ask a question that one of the knowledge base documents answers, and check a card cites that document.
   3. End the meeting. The debrief ends with **[Saved for management]**.
   4. Check they can download their debrief but not the transcript.
3. The manager opens **Meetings**:
   1. Open the test meeting, then check the access log shows "opened".
   2. Search Open WebUI chat for something said in the meeting, using the Meetings knowledge base.
4. Retention runs hourly. Deleted meetings show as "deleted (retention)" in the access log.

## 7. Day-to-day

- **Logs:** `data/saywell.log`. These hold no meeting content.
- **Backups:** `data/saywell.db` holds sign-ins and the meeting index. The meetings themselves are in Open WebUI, so back up Open WebUI as usual.
- **Updates:** `cd /opt/saywell && git pull && npm test`, then run `sudo launchctl kickstart -k system/co.saywell.server`.
- **Power:** a UPS with a USB shutdown link, or a power station whose UPS mode switches in under 10 ms. Also set "Start up automatically after a power failure" in Energy settings.

## Paperwork

See `docs/legal/dpa.md`. The client is the controller: they tell participants that meetings are recorded and kept. You're the processor, with remote access over NetBird for support only.
