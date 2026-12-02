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

// Bank senders: ICICI, SBI, City Union Bank (old domains and the new *.bank.in domains).
var BANK_QUERY = 'newer_than:7d -label:expense-logged ' +
  '(from:icicibank.com OR from:bank.in OR from:sbi.co.in OR from:onlinesbi.sbi OR from:cityunionbank.com OR from:cityunionbank.in) ' +
  '(debited OR credited OR spent OR withdrawn OR transaction)';

function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('sendBankAlerts').timeBased().everyHours(1).create();
  sendBankAlerts();
  Logger.log('Done. Bank alert emails are now checked every hour.');
}

function sendBankAlerts() {
  var label = GmailApp.getUserLabelByName('expense-logged') || GmailApp.createLabel('expense-logged');
  var threads = GmailApp.search(BANK_QUERY, 0, 50);
  var counts = {};
  threads.forEach(function (thread) {
    var allOk = true;
    thread.getMessages().forEach(function (m) {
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
}
