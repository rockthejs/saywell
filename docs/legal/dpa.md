# Data processing agreement (draft template)

This agreement is between **[Client name]** (the "Controller") and **[Chinaboy Media Ltd]** (the "Processor"). It forms part of the services agreement dated [date]. It is written for UK GDPR Article 28.

## 1. Subject and duration
The Processor provides, installs and supports Saywell [and related AI systems] for the Controller for the duration of the services agreement.

## 2. Nature and purpose of processing
- **Public service:** live transcription of meetings and dictation, AI-generated suggestions during meetings, and post-meeting debriefs.
- **Client edition:** additionally stores meeting transcripts, debriefs and adviser cards on the Controller's own server for the Controller's management.

## 3. Types of personal data and data subjects
- **Data subjects:**
  - the Controller's staff who use Saywell
  - people taking part in the Controller's meetings, such as customers, suppliers and partners
- **Personal data:** names, voices (audio, processed and not stored by the Processor), what people say in meetings, and staff account details.
- **Special category data** is not intended to be processed. The Controller will avoid briefing the adviser with it.

## 4. Controller responsibilities
The Controller:
- decides whether and when to record and analyse meetings
- tells meeting participants that an AI assistant is listening and, in the client edition, that the meeting is being recorded and kept
- has a lawful basis for this processing
- sets who can see stored meetings. The client edition's default is a management-only group.

## 5. Processor obligations
The Processor will:
1. process personal data only on the Controller's documented instructions, including this agreement
2. ensure anyone with access is bound by confidentiality
3. apply appropriate security measures (Annex B)
4. not engage another processor without the Controller's prior written consent (sub-processors in Annex A are approved)
5. help the Controller respond to data subject requests and meet its security, breach-notification and impact-assessment obligations
6. notify the Controller without undue delay, and within 48 hours, of becoming aware of a personal data breach
7. at the end of the services, delete or return the personal data at the Controller's choice, unless law requires storage
8. make available the information needed to show compliance, and allow reasonable audits

## 6. Remote access
For the client edition, the Processor accesses the Controller's server only through the agreed secure network (NetBird), only to install, maintain or support the system, and keeps a log of access sessions.

## Annex A: approved sub-processors
- **Public service:**
  - [Host]
  - Resend
  - Paddle
  - AssemblyAI (EU)
  - OpenRouter, routing only to zero-retention endpoints
- **Client edition:** none. Speech (Parakeet), AI (Ollama) and storage (Open WebUI) all run on the Controller's own hardware.

## Annex B: security measures
- **Encryption:** HTTPS for all access, and encrypted network access (NetBird) for the client edition.
- **Sign-in:** single-use sign-in links that expire in 15 minutes, and signed session cookies.
- **Access control:** stored meetings are visible to a management group only. Every time a meeting is opened, the access is logged.
- **Retention:** stored meetings are deleted automatically after 12 months unless management marks them to keep.
- **No content in logs:** application logs contain no meeting content.
- **Updates:** Open WebUI is kept on a version without known access-control flaws (for example CVE-2026-45398).
