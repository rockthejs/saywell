import html, re, pathlib
OUT = pathlib.Path("/home/claude/saywell/public")
UPDATED = "19 December 2026"
CO = "Chinaboy Media Ltd"
CO_FULL = "Chinaboy Media Ltd (company number 05786594, registered in England and Wales), trading as Saywell"
ADDR = "Unit 3 Crown Ind. Est., Poland Street, Manchester, M4 6BN, United Kingdom"

def md(text):
    """Tiny markdown: ## headings, - lists, tables, **bold**, [links](url), paragraphs."""
    out, lines, i = [], text.strip().split("\n"), 0
    def inline(s):
        s = html.escape(s, quote=False)
        s = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", s)
        s = re.sub(r"\[(.+?)\]\((.+?)\)", r'<a href="\2">\1</a>', s)
        return s
    while i < len(lines):
        l = lines[i].rstrip()
        if not l: i += 1; continue
        if l.startswith("## "): out.append(f'<h2 id="{re.sub(r"[^a-z0-9]+","-",l[3:].lower()).strip("-")}">{inline(l[3:])}</h2>'); i += 1; continue
        if l.startswith("- "):
            items = []
            while i < len(lines) and lines[i].startswith("- "): items.append(f"<li>{inline(lines[i][2:])}</li>"); i += 1
            out.append("<ul>" + "".join(items) + "</ul>"); continue
        if l.startswith("|"):
            rows = []
            while i < len(lines) and lines[i].startswith("|"):
                cells = [c.strip() for c in lines[i].strip("|").split("|")]
                if not all(set(c) <= set("- :") for c in cells): rows.append(cells)
                i += 1
            head, body = rows[0], rows[1:]
            out.append('<div class="tbl"><table><thead><tr>' + "".join(f"<th>{inline(c)}</th>" for c in head) + "</tr></thead><tbody>" +
                       "".join("<tr>" + "".join(f"<td>{inline(c)}</td>" for c in r) + "</tr>" for r in body) + "</tbody></table></div>"); continue
        para = [l]; i += 1
        while i < len(lines) and lines[i].strip() and not lines[i].startswith(("## ", "- ", "|")): para.append(lines[i].strip()); i += 1
        out.append(f"<p>{inline(' '.join(para))}</p>")
    return "\n".join(out)

def page(slug, title, intro, body):
    return f"""<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/icons/icon.svg" type="image/svg+xml">
<title>{title} · Saywell</title>
<meta name="description" content="{html.escape(intro)}">
<link rel="canonical" href="https://gosaywell.com/{slug}">
<link rel="stylesheet" href="/css/app.css">
<style>
  .legal {{ max-width: 760px; margin: 0 auto; padding: 24px 0 64px; }}
  .legal h1 {{ font-size: clamp(34px, 5vw, 52px); margin: 10px 0 6px; }}
  .legal h2 {{ font-size: 22px; margin: 34px 0 8px; }}
  .legal p, .legal li {{ line-height: 1.6; }}
  .legal ul {{ padding-left: 20px; }}
  .legal .tbl {{ overflow-x: auto; }}
  .legal table {{ border-collapse: collapse; width: 100%; font-size: 14px; margin: 8px 0; }}
  .legal th, .legal td {{ text-align: left; vertical-align: top; padding: 8px 10px; border-bottom: 1px solid var(--rule); }}
  .legal nav.top {{ display: flex; justify-content: space-between; align-items: center; padding: 18px 0; }}
  .legal nav.top a.brand {{ font-weight: 700; text-decoration: none; color: inherit; }}
  .legal footer {{ margin-top: 48px; display: flex; gap: 18px; flex-wrap: wrap; font-size: 14px; }}
</style>
</head>
<body>
<div class="wrap legal">
  <nav class="top"><a class="brand" href="/">Saywell</a><a href="/app">Open the app</a></nav>
  <span class="eyebrow">Legal</span>
  <h1>{title}</h1>
  <p class="muted">Last updated {UPDATED}</p>
{md(body)}
  <footer class="muted"><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="/refunds">Refunds</a><a href="mailto:support@gosaywell.com">support@gosaywell.com</a><span>© 2026 {CO}</span></footer>
</div>
</body>
</html>
"""

TERMS = f"""
These terms are a contract between you and {CO_FULL} ("we", "us"). By creating an account or using Saywell you agree to them. If you keep using Saywell after we update them, you agree to the updated terms.

## 1. The service
Saywell gives you a live meeting adviser ("Saywell Live") and dictation ("Saywell Dictate") in your web browser. Saywell Live listens to a meeting you run or join and shows short suggestions, called cards, about what to say next. It can also write a debrief afterwards.

## 2. Accounts
You need a valid email address. Keep access to that email secure, because sign-in links are sent there. Accounts are for one person. You must be 18 or over.

## 3. Plans, payment and renewal
- **Free:** 2 live conversations a month of up to 20 minutes each, 1 job interview prep a month, 3 Tricky talk preps a month, 5 sets of Dating replies a day, and 60 minutes of dictation.
- **Pro:** £19 a month, or £120 a year, for up to 20 hours of live help a month, unlimited interview prep, Tricky talk and Dating replies, and 20 hours of dictation a month, within the monthly fair use allowance described below.
- **Merchant of record:** Our order process is conducted by our online reseller Paddle.com. Paddle.com is the Merchant of Record for all our orders. Paddle handles payment, invoices, sales tax and refunds, and [Paddle's buyer terms](https://www.paddle.com/legal/checkout-buyer-terms) also apply to your purchase.
- **Billing:** paid plans are billed in advance, monthly or yearly as you choose, and renew automatically at the end of each period until you cancel. Prices include VAT or sales tax where it applies, calculated by Paddle at checkout.
- **Cancelling:** you can cancel at any time from Account, then Manage billing and invoices, or through [paddle.net](https://paddle.net). You keep paid features until the end of the period you've paid for, and you won't be charged again.
- **Refunds:** see our [refund policy](/refunds).
- **Limits:** usage limits reset each month. Each plan also includes a monthly fair use allowance for AI features (cards, summaries, look-ups, prep, replies and debriefs), which covers normal use comfortably; your Account page shows how much you have used. If you reach it, AI features pause until the next month while the transcript keeps working. If usage looks automated or abusive we may contact you or limit it.
- **Price changes:** we'll tell you at least 30 days before a price change applies to you, and you can cancel before it does.

## 4. Acceptable use
You must not use Saywell to:
- break the law, or listen to or transcribe people without telling them where the law requires it
- commit fraud, send spam, or mislead or deceive people
- create or share illegal content, hate, harassment, threats, non-consensual sexual content or deepfakes
- reveal someone's private information (doxxing)
- infringe anyone's copyright, trade marks or other rights
- distribute malware, or test, probe, overload or get round the security or limits of the service
- try to make the AI ignore its instructions or safety rules (jailbreaking), or copy or resell the service

## 5. Telling people in your meetings
You're responsible for telling everyone in a meeting that an AI assistant is listening, and for having a lawful basis to use it where you are. Saywell reminds you before each meeting.

## 6. AI suggestions and accuracy
Cards, debriefs and dictation are produced by AI. They can be wrong, incomplete or out of date. Saywell is not a substitute for professional advice, for example legal, financial or medical advice, and must not be relied on for those without a qualified person checking. You're responsible for what you say and decide, and for checking anything important.

## 7. Your content and the outputs
You're responsible for what you put into Saywell (your notes, briefs and the meetings you use it in) and you must have the right to use it. Between you and us, you own your inputs and the outputs Saywell writes for you, such as cards, transcripts and debriefs, and you can use them as you like, subject to these terms and the law. Saywell does not keep your meeting content (see our [privacy notice](/privacy)). If you think something made with Saywell infringes your rights, email support@gosaywell.com and we'll look into it.

## 8. Moderation and suspension
We may refuse, limit or remove use of Saywell that breaks these terms. We may suspend or close your account if you seriously or repeatedly break these terms, don't pay, or put the security of the service or other people at risk, or where there's a risk of fraud. Where it's reasonable, we'll tell you first and give you a chance to put things right.

## 9. Our service and intellectual property
We own Saywell, its software, design and brand. These terms give you a personal, non-transferable right to use it while your account is open. Some parts are built on open-source software, listed in the app, under their own licences.

## 10. Availability and changes
We work to keep Saywell running well, but we don't guarantee it will be uninterrupted or error-free. We may change or improve features. If a change significantly reduces what you're paying for, you can cancel and ask for a refund of the unused part of your current month.

## 11. Liability
Nothing in these terms limits liability that the law doesn't allow us to limit, such as for death or personal injury caused by negligence, or for fraud. Otherwise, we're not liable for losses that weren't foreseeable, for business losses (such as lost profit, contracts or opportunities), or for decisions made on the basis of AI suggestions. Our total liability to you is limited to the amount you paid for Saywell in the 12 months before the claim. If you're a consumer, you also have legal rights that these terms don't affect.

## 12. Ending your account
You can delete your account at any time from Account, then Delete account. This also cancels any subscription.

## 13. Law
These terms are governed by the law of England and Wales, and disputes go to the courts of England and Wales. If you're a consumer living elsewhere in the UK, you can also use your local courts.

## 14. Contact
Email support@gosaywell.com, or write to {CO}, {ADDR}.
"""

REFUNDS = """
We want you to be happy with Saywell. If you're not, you can have your money back.

## 14-day money-back guarantee on your first payment
If Pro isn't for you, you can ask for a full refund within **14 days** of your first payment, for any reason. This applies once per account, to your first Pro payment, whether monthly or yearly. Renewals aren't covered, but you can cancel at any time so you're not charged again.

This doesn't affect your statutory rights. If something we sell you is faulty or not as described, you're entitled to a remedy under UK consumer law whatever the time limit above.

## How to ask for a refund
Our orders are handled by our reseller, Paddle.com, which is the Merchant of Record. To request a refund:
- go to [paddle.net](https://paddle.net), find your order using the email you paid with, and request a refund there, or
- email support@gosaywell.com and we'll arrange it with Paddle for you.

Refunds go back to the payment method you used. They're usually processed within 5 to 10 working days, depending on your bank.

## Cancelling
You can cancel at any time from Account, then Manage billing and invoices, or at paddle.net. You'll keep paid features until the end of the period you've paid for, and you won't be charged again.

## Your legal rights
This policy is in addition to your rights under consumer law, not instead of them.
"""

PRIVACY = f"""
Saywell is run by {CO_FULL}. Our registered address is {ADDR}. We are the controller of the personal data described here. You can contact us about privacy at privacy@gosaywell.com.

## The short version
We keep your email address, your plan and how much you've used Saywell. We never keep audio, transcripts, meeting notes, adviser cards or debriefs.

## What we collect, why, and for how long
| Data | Why we use it | Lawful basis | How long we keep it |
| --- | --- | --- | --- |
| Email address | To create your account and send sign-in links | Contract | Until you delete your account |
| Plan and subscription details from Paddle (IDs and status, not card details) | To give you the features you've paid for | Contract | Until you delete your account. Paddle keeps payment and tax records as the law requires |
| Minutes and meetings used each month | To apply plan limits and prevent abuse | Contract | 12 months |
| Anonymous counts of cards marked Useful or Noise (no text, not linked to you) | To improve the adviser | Legitimate interests | Kept, as they identify no one |
| Server logs (time, page address, status code, part of your account ID) | Security and fixing faults | Legitimate interests | Up to 30 days |
| Emails you send us | To answer you | Legitimate interests | Up to 2 years after we've dealt with it |

## Meetings and dictation
- **Speech on your device:** in Chrome and Edge, speech is usually turned into text by your own browser and never leaves your computer.
- **Cloud speech:** if your browser can't do that (for example Safari, Firefox or Brave), your audio goes from your browser to our speech provider, AssemblyAI, in the EU. It's transcribed and not kept.
- **Cards, debriefs, prep and replies:** the text of the conversation, your brief, your notes, and anything you add for interview prep, Tricky talk or Dating replies are sent through OpenRouter's European service, with zero data retention enforced, to an AI model hosted in Europe: Anthropic's Claude on Google Cloud or Amazon Web Services, or OpenAI's GPT on Microsoft Azure. They're processed and not kept, and not used to train models.
- **Filling in a brief and interview prep:** text you paste and files you add (such as a job advert or your CV) go the same way to fill in your brief and write your prep. Word and text files are read in your browser; PDFs are sent to be read. None of it is kept, and a CV you ask us to remember stays in your browser, not on our servers. For interview prep, the company name you type (and nothing else) is also searched on the web through Exa for recent news.
- **Tricky conversations and dating messages (Pro):** what you type, and any screenshots or files you add, go the same way to write your prep or suggested replies, and aren't kept. Dating screenshots usually show another person's profile and messages, so only add what you're comfortable sharing, and don't include anything they told you in confidence.
- **Running summary and look-ups:** the same route writes the "So far" summary during a meeting. If you tap a highlighted term to learn more, the word or phrase you tapped (and nothing else from your meeting) is also searched on the web through OpenRouter's search partner, Exa, and the result is explained using your meeting for context.
- **In your browser:** transcripts and cards exist only in your browser tab, and closing the tab removes them. If "Keep a history on this device" is on (it is unless you turn it off), your prep sheets, debriefs, replies and scores are kept in your browser's storage so you can look back at them; transcripts aren't. They stay on that device, never on our servers, and you can delete them one by one or all at once. Briefs and a CV you choose to remember are kept the same way.

## Who we share data with
We use these service providers, who process data for us under contract:
- **Paddle** (Paddle.com and its group companies), our reseller and Merchant of Record, for payments, invoices and tax. Paddle is also an independent controller of the payment data it collects.
- **Railway** (servers, hosted in the EU)
- **Resend** (sign-in emails, EU region)
- **Cloudflare** (domain name service and forwarding of emails sent to our addresses)
- **AssemblyAI** (cloud speech, EU region)
- **OpenRouter** (European service) and the AI provider it routes to, Anthropic via Google Cloud or Amazon Web Services, or OpenAI via Microsoft Azure, all in Europe (cards, summaries, debriefs, prep and replies, zero retention), and Exa (web search for a term you tap, which receives only that term)
- **Google Fonts** (the website's typefaces, which means your browser contacts Google)

We may also share data with professional advisers, such as lawyers and accountants, and with authorities where the law requires it. We don't sell personal data or use it for advertising.

## International transfers
Some of these providers are based in, or may access data from, the United States or other countries outside the UK. Where personal data leaves the UK, we rely on UK adequacy regulations or the UK International Data Transfer Agreement or Addendum, used with the EU Standard Contractual Clauses.

## Cookies and storage
We use one cookie, sw_session, which keeps you signed in for up to 30 days. It's strictly necessary, so it doesn't need consent. The app also stores your settings and any briefs you save in your browser's local storage. We don't use analytics, advertising or tracking cookies.

## Security
We use encrypted connections throughout, keep the data we hold to a minimum, restrict access to it, and choose providers that meet recognised security standards.

## Your rights
Under UK data protection law you have the right to:
- access the personal data we hold about you
- have it corrected if it's wrong (rectification)
- have it deleted (erasure). You can delete your account yourself from Account, then Delete account
- restrict how we use it
- receive it in a portable format (portability)
- object to how we use it
- withdraw consent where we rely on it

Email privacy@gosaywell.com to use these rights. We'll reply within one month. You can also complain to the Information Commissioner's Office at [ico.org.uk](https://ico.org.uk), and you're welcome to contact us first so we can try to put things right.

## Changes
If we change this notice in a way that matters, we'll tell you by email or in the app.
"""

pages = [("terms", "Terms of service", "The terms for using Saywell, the live meeting adviser and dictation app.", TERMS),
         ("refunds", "Refund policy", "Saywell's 14-day money-back guarantee on your first payment, and how to request a refund.", REFUNDS),
         ("privacy", "Privacy notice", "What Saywell collects, why, and what it never keeps.", PRIVACY)]
for slug, title, intro, body in pages:
    (OUT / f"{slug}.html").write_text(page(slug, title, intro, body))
    print("wrote", slug)
