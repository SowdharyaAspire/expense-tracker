/**
 * Helper for a second Gmail account (where your banks send alerts).
 * Every hour it reads ONLY bank alert emails in this inbox and sends their text to your Expense Tracker.
 * Nothing is forwarded, moved or deleted; handled emails get the label "expense-logged".
 *
 * Setup (in the second account, at script.google.com > New project):
 *   1. Paste this file, fill in EXPENSE_URL and EXPENSE_KEY below, save.
 *   2. Run setup() once and allow access (read Gmail, connect to the web app, run on a timer).
 */

var EXPENSE_URL = 'PASTE_WEB_APP_URL_ENDING_IN_/exec';
var EXPENSE_KEY = 'PASTE_SECRET_KEY';

// Bank senders: exact domains (Gmail's from: search is loose, so every message is checked again below).
var BANK_DOMAINS = ['icicibank.com', 'icici.bank.in', 'sbi.co.in', 'onlinesbi.sbi', 'sbi.bank.in',
  'cityunionbank.com', 'cityunionbank.in', 'cub.bank.in', 'axisbank.com', 'axis.bank.in', 'axisbank.in'];
var BANK_QUERY = 'newer_than:7d -label:expense-logged (' +
  BANK_DOMAINS.map(function (d) { return 'from:' + d; }).join(' OR ') + ') (debited OR credited OR spent OR withdrawn)';

function isBankSender(from) {
  var m = String(from || '').toLowerCase().match(/@([a-z0-9.-]+)/);
  if (!m) return false;
  return BANK_DOMAINS.some(function (d) { return m[1] === d || m[1].slice(-(d.length + 1)) === '.' + d; });
}

function hourly() { sendBankAlerts(); }

function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('hourly').timeBased().everyHours(1).create();
  sendBankAlerts();
  Logger.log('Done. Bank alert emails are now checked every hour.');
}

// One-time: Axis alert emails since 1 April 2026 (other banks for that period came from statements).
// Run backfillAxisTest() first (5 emails), check the app, then backfillAxis() for the rest.
var AXIS_BACKFILL_QUERY = 'after:2026/04/01 -label:expense-logged (from:axisbank.com OR from:axis.bank.in) (debited OR credited OR spent OR withdrawn)';
function backfillAxisTest() { sendBankAlerts(AXIS_BACKFILL_QUERY, 5); }
function backfillAxis() {
  var start = Date.now();
  while (Date.now() - start < 4.5 * 60 * 1000) {          // stay under the 6-minute limit; run again if it says more remain
    if (!sendBankAlerts(AXIS_BACKFILL_QUERY, 25)) break;
  }
  var left = GmailApp.search(AXIS_BACKFILL_QUERY, 0, 1).length;
  Logger.log(left ? 'More Axis emails remain: run backfillAxis() again.' : 'Axis backfill complete.');
}

/** Sends matching bank emails to the tracker. Returns the number of threads handled. */
function sendBankAlerts(query, max) {
  var label = GmailApp.getUserLabelByName('expense-logged') || GmailApp.createLabel('expense-logged');
  var threads = GmailApp.search(query || BANK_QUERY, 0, max || 50);
  var counts = {};
  threads.forEach(function (thread) {
    var allOk = true;
    thread.getMessages().forEach(function (m) {
      if (!isBankSender(m.getFrom())) return;        // old replies in a thread, non-bank senders
      var res = UrlFetchApp.fetch(EXPENSE_URL, {
        method: 'post',
        contentType: 'text/plain',
        payload: JSON.stringify({
          key: EXPENSE_KEY, action: 'email',
          text: m.getPlainBody().slice(0, 4000), sender: m.getFrom(), at: m.getDate().toISOString()
        }),
        muteHttpExceptions: true,
        followRedirects: true
      });
      var status = 'error';
      try {
        var j = JSON.parse(res.getContentText());
        status = j.ok ? (j.status || 'ok') : 'error: ' + j.error;
      } catch (e) { status = 'error: HTTP ' + res.getResponseCode(); }
      if (status.indexOf('error') === 0) allOk = false;
      counts[status] = (counts[status] || 0) + 1;
    });
    if (allOk) thread.addLabel(label);   // failed ones are tried again next hour
  });
  Logger.log('Bank emails checked: ' + threads.length + ' ' + JSON.stringify(counts));
  return threads.length;
}

/** Diagnostic: lists sender + subject (no message bodies) of Axis-related emails since March 2026. */
function findAxisMails() {
  var seen = {};
  GmailApp.search('after:2026/03/01 axis', 0, 100).forEach(function (t) {
    var m = t.getMessages()[0];
    var k = m.getFrom().replace(/.*</, '').replace('>', '') + ' | ' + t.getFirstMessageSubject().slice(0, 60);
    seen[k] = (seen[k] || 0) + t.getMessageCount();
  });
  Object.keys(seen).sort(function (a, b) { return seen[b] - seen[a]; }).slice(0, 25)
    .forEach(function (k) { Logger.log(seen[k] + ' x ' + k); });
}
