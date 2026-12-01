# Real-world test plan

Run these after setup, before inviting anyone. Note results in a copy of the table at the bottom.

## A. Smoke test (15 minutes)

1. **Sign in:** sign in with a new email. The link arrives and works once. Reusing it shows "expired".
2. **Dictate:**
   1. Open the Dictate tab and allow the mic.
   2. Say: "um so the quote is two thousand pounds scratch that three thousand pounds full stop".
   3. The clean text should read: "So the quote is £3,000."
3. **Speech check:** open `/speech-check.html` and confirm both columns transcribe (see SETUP step 5).
4. **Admin:** `/admin.html` loads for your email, and shows "Admins only" for anyone else.

## B. Solo call test (20 minutes)

1. Start a Google Meet with yourself on a second device, such as your phone, so there's a "them".
2. In Saywell:
   1. Brief: goal "close a pilot", audience "Non-technical leadership".
   2. Notes: add a price, for example "Pilot £18k fixed".
   3. Mode: "On a call", Balanced. Start, and share the Meet tab with audio.
3. From the phone, ask "What does it cost?". From the laptop, ramble about architecture: "RAG pipeline, embeddings, vector database, reranker".
4. **Expect:**
   - both level meters move
   - transcript lines within about 2 seconds
   - a "Jargon" card
   - an "Answer" card if you dodge the price twice
   - possibly an AI card pointing to the £18k note
5. Press "Pop out card" and check the card floats over the Meet window.
6. End the meeting. The debrief streams in, and Copy and Download work.
7. Close the tab and reopen it: the meeting is gone (this is the no-storage promise).

## C. Real meetings (5 to 10 over a week)

Use it in real calls with people who know it's running. After each one:
- Mark every card **Useful** or **Noise**.
- Note anything it should have said but didn't.

## D. Cost check

After the real meetings:
- `/admin.html` now shows AI calls, tokens and cost by job, and the AI cost per meeting hour. Cross-check it once against OpenRouter's usage page, then trust it. AssemblyAI (if used) is separate: check their dashboard.
- **Target:** under 5p per meeting hour on on-device speech, under 35p on cloud speech.

## E. Long meetings and the installable app

- Run one meeting over two hours (or paste a long transcript into a test). The debrief should mention things from the middle, not just the start and end. On `/admin.html` you'll see "debrief-notes" calls.
- On the live https domain, Chrome shows an install icon in the address bar. Install it, open from the dock, and check Live and Dictate work. On a phone, "Add to Home Screen" should show the Saywell icon.
- Saved briefs: save one, share it as a file, open the file in another browser.

## F. Payments

Sandbox checkout, webhook upgrade, billing portal, then cancel and check the badge returns to Free at the end of the period.

| Date | Test | Result | Notes |
| --- | --- | --- | --- |
| | | | |
