# Expenses: iPhone expense tracker (free)

Bank SMS (ICICI, SBI, CUB, incl. GPay payments) → iPhone Shortcut → Google Apps Script → Google Sheet.
The iPhone app is a home-screen web app that reads and edits the same Sheet.

```
apps-script/   Code.gs (API, duplicates, own-transfer matching, budget alerts, daily email, Gmail backup)
               Parser.gs (reads bank SMS/email), Rules.gs (starting categories + merchant rules)
web/           the iPhone app (index.html, app.js, style.css, sw.js, manifest, icons)
tests/         node tests/parser.test.js
```

What is stored for every payment (sheet **Transactions**): date, time, money in/out, amount, category,
paid to / from, person (for "For Others"), get back? (Yes / Returned), note, mode (UPI, Card, Auto-debit,
NEFT, IMPS, ATM, Cash), bank, last digits of the account, UPI ID, reference number, source (SMS / Email /
Manual), needs review, the original message, and when it was logged.

---

## Step 1: Google Sheet + backend (10 min, on the laptop)

1. Open <https://sheets.new>, name it **Expenses**.
2. **Extensions → Apps Script**. Delete what is there, then create 3 files and paste in the content of
   `apps-script/Code.gs`, `Parser.gs` and `Rules.gs` (+ button → Script).
   Project Settings (gear) → tick *Show "appsscript.json"* → paste `apps-script/appsscript.json`.
3. Pick **setup** in the function list → **Run** → allow the permissions (Sheets, Gmail read, send email to
   yourself, timers). Google shows "unverified app" because it is your own script: Advanced → Go to project.
4. **Execution log** shows `Your secret key: ...`. Copy it.
5. **Deploy → New deployment → Web app**. Execute as **Me**, access **Anyone** → Deploy.
   Copy the **Web app URL** (ends in `/exec`).
   ("Anyone" is needed so the Shortcut can reach it; every request must carry your secret key.)

After code changes: Deploy → Manage deployments → edit → Version: New version (the URL stays the same).

## Step 2: Put the app on the iPhone

1. Open the app link in **Safari** on the iPhone (the GitHub Pages link).
2. Share button → **Add to Home Screen**. Open it from the home screen.
3. Settings tab → paste the Web app URL and the secret key → **Save and test**.

## Step 3: Shortcut that logs every bank SMS (5 min, on the iPhone)

Shortcuts app → **Automation** → **+** → **Message**:

1. *Message Contains*: `debited` → Next.
2. Choose **Run Immediately** (turn off "Notify When Run" if you want it silent) → Next → **New Blank Automation**.
3. Add action **Get Contents of URL**:
   - URL: your Web app URL
   - Tap **>** : Method **POST**, Request Body **JSON**, add 3 fields (all *Text*):
     - `key` → your secret key
     - `action` → `sms`
     - `text` → tap and pick the variable **Shortcut Input**, then tap it again and choose **Content**
   - (optional) a 4th field `sender` → Shortcut Input → **Sender**
4. Done.

Repeat for *Message Contains* `spent` (credit card spends) and `credited` (money received). Same action.

Test: send yourself a message (from another phone) like
`ICICI Bank Acct XX123 debited for Rs 1.00 on 01-Dec-26; TEST SHOP credited. UPI:123456789012.`
It should appear in the app within a few seconds (then delete it from the app).

## How it behaves

- **Categories** come from the **Rules** sheet (merchant word → category, first match wins).
  When you sort a payment and keep *Always use this category for ...* ticked, a rule is added and other
  waiting payments from that payee are sorted too.
- **Needs category**: unknown payees (usually people). Home → "Payments need a category".
- **For Others**: pick it, add the person's name, and choose *Get back: Yes* if they will repay. Reports → the
  people table shows given / got back / still to get. Mark *Returned* when they pay.
- **Own transfers** between your ICICI / SBI / CUB accounts are matched automatically (same amount, debit
  and credit within 15 min) and left out of spending.
- **MF and RD** count as savings, not spending.
- **Duplicates**: the same payment from SMS and email is logged once (reference number, or amount + time).
- **Messages that look like payments but could not be read** go to the **Unparsed** sheet and show on Home.
  OTPs, failed payments, bill reminders and "will be debited" notices are ignored.
- **Daily email at 10:30 pm**: today's spend, month so far, what needs sorting, money others owe you.
- **Budget email** when a category passes 80% and 100% of its monthly budget (set budgets in Settings).
- **Gmail backup** every hour: bank alert emails from ICICI / SBI / CUB are logged too (labelled
  `expense-logged`). Change the search with Script Property `GMAIL_QUERY`.
- **Cash**: tap **+** in the app.

Bank SMS formats change. If a bank's SMS is read wrongly, add it to `tests/parser.test.js`
(mask the numbers), fix `Parser.gs`, run `node tests/parser.test.js`, paste the new Parser.gs into Apps Script
and deploy a new version. Apps Script editor → `tryMessage` shows how one SMS is read.

## Notes

- Opening the app with `#add` opens the add form; `#review` opens sorting.
- Changing the secret key: run `newKey`, then update the app Settings and the 3 automations.
- Icons: `python tools/make_icons.py web`.
