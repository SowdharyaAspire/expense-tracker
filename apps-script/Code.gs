/**
 * Expense Tracker backend: a Google Sheet + this Apps Script web app.
 *
 * One-time setup (see README.md):
 *   1. Run setup() once. It creates the sheets, seeds categories/rules, makes your secret key
 *      (shown in the log) and the daily-summary + Gmail-check timers.
 *   2. Deploy > New deployment > Web app, Execute as: Me, Who has access: Anyone.
 *      Copy the /exec URL into the iPhone app and the Shortcut.
 *
 * Every request is a POST with a JSON body: {key, action, ...}.
 */

var SHEET_TX = 'Transactions';
var SHEET_CAT = 'Categories';
var SHEET_RULES = 'Rules';
var SHEET_UNPARSED = 'Unparsed';
var TZ = 'Asia/Kolkata';

var TX_COLS = ['id', 'date', 'time', 'type', 'amount', 'category', 'payee', 'person', 'getBack', 'note',
  'mode', 'bank', 'account', 'upi', 'ref', 'source', 'review', 'raw', 'createdAt', 'tax'];
var TX_HEADERS = ['ID', 'Date', 'Time', 'Type', 'Amount', 'Category', 'Paid to / From', 'Person', 'Get back?',
  'Note', 'Mode', 'Bank', 'Account', 'UPI ID', 'Ref no', 'Source', 'Needs review', 'Original message', 'Logged at', 'Tax section'];
var CAT_COLS = ['name', 'kind', 'budget', 'emoji', 'tax'];
var RULE_COLS = ['keyword', 'category', 'type', 'person'];
var UNPARSED_COLS = ['id', 'receivedAt', 'source', 'sender', 'text', 'reason'];

// ---------------------------------------------------------------- setup

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.setSpreadsheetTimeZone(TZ);
  var tx = ensureSheet_(SHEET_TX, TX_HEADERS);
  // Keep IDs, dates, account and ref numbers as text so Sheets does not reformat them.
  tx.getRange('A:D').setNumberFormat('@');
  tx.getRange('F:T').setNumberFormat('@');
  tx.getRange('E:E').setNumberFormat('#,##0.00');
  tx.setFrozenRows(1);

  var cat = ensureSheet_(SHEET_CAT, ['Category', 'Kind', 'Monthly budget', 'Emoji', 'Tax section']);
  if (cat.getLastRow() < 2) {
    cat.getRange(2, 1, DEFAULT_CATEGORIES.length, 5).setValues(DEFAULT_CATEGORIES.map(function (c) {
      return c.concat([DEFAULT_TAX[c[0]] || '']);
    }));
  }
  var rules = ensureSheet_(SHEET_RULES, ['Keyword', 'Category', 'Type', 'Person']);
  if (rules.getLastRow() < 2) {
    var rows = DEFAULT_RULES.map(function (r) { return [r[0], r[1], r[2] || 'Debit', '']; });
    rules.getRange(2, 1, rows.length, 4).setValues(rows);
  }
  ensureSheet_(SHEET_UNPARSED, ['ID', 'Received', 'Source', 'Sender', 'Message', 'Reason']).getRange('A:F').setNumberFormat('@');

  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('API_KEY')) {
    props.setProperty('API_KEY', Utilities.getUuid().replace(/-/g, '').slice(0, 24));
  }
  installTriggers_();
  Logger.log('Setup done. Your secret key: ' + props.getProperty('API_KEY'));
}

function ensureSheet_(name, headers) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function installTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('dailySummary').timeBased().atHour(22).nearMinute(30).everyDays(1).inTimezone(TZ).create();
  ScriptApp.newTrigger('scanGmail').timeBased().everyHours(1).create();
}

/** Run this if you ever want a new secret key (then update the app and the Shortcut). */
function newKey() {
  var k = Utilities.getUuid().replace(/-/g, '').slice(0, 24);
  PropertiesService.getScriptProperties().setProperty('API_KEY', k);
  Logger.log('New secret key: ' + k);
}

// ---------------------------------------------------------------- web API

function doGet() {
  return json_({ ok: true, app: 'expense-tracker', hint: 'Use POST with your key.' });
}

function doPost(e) {
  var body;
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return json_({ ok: false, error: 'Body is not JSON' }); }
  var key = PropertiesService.getScriptProperties().getProperty('API_KEY');
  if (!key || body.key !== key) return json_({ ok: false, error: 'Wrong key' });

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    migrate_();
    switch (body.action) {
      case 'sms': return json_(ingest_(body.text, body.sender, body.at ? new Date(body.at) : new Date(), 'SMS'));
      // From the helper script in another Gmail account (apps-script/helper/PersonalGmail.gs).
      case 'email':
        if (!isBankSender(body.sender)) return json_({ status: 'skipped', reason: 'not a bank email' });
        return json_(ingest_(emailCore(body.text), body.sender, body.at ? new Date(body.at) : new Date(), 'Email'));
      case 'paste': return json_(pasteMessages_(body.text));
      case 'import': return json_(importStatement_(body));
      case 'settings': return json_(saveSettings_(body.settings || {}));
      case 'rules': return json_(editRules_(body.add || [], body.remove || []));
      case 'bulkUpdate': return json_(bulkUpdate_(body.items || []));
      case 'data': return json_(getData_(body));
      case 'add': return json_(addManual_(body.tx || {}));
      case 'update': return json_(updateTx_(body.id, body.changes || {}, body.remember));
      case 'delete': return json_(deleteTx_(body.id));
      case 'categories': return json_(saveCategories_(body.categories || []));
      case 'dismiss': return json_(dismissUnparsed_(body.id));
      case 'dismissMany': return json_(dismissMany_(body.ids || []));
      default: return json_({ ok: false, error: 'Unknown action ' + body.action });
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function json_(obj) {
  if (obj.ok === undefined) obj.ok = true;
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ---------------------------------------------------------------- sheet helpers

function sheet_(name) { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name); }

function readRows_(name, cols) {
  var sh = sheet_(name);
  var n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, cols.length).getValues().map(function (r, i) {
    var o = { _row: i + 2 };
    cols.forEach(function (c, j) { o[c] = r[j]; });
    return o;
  });
}

function txToRow_(tx) {
  return TX_COLS.map(function (c) {
    var v = tx[c];
    if (c === 'amount') return Number(v) || 0;
    if (c === 'review') return v ? 'Yes' : '';
    return v === undefined || v === null ? '' : String(v);
  });
}

function normTx_(o) {
  var tx = {};
  TX_COLS.forEach(function (c) { tx[c] = o[c]; });
  if (tx.date instanceof Date) tx.date = Utilities.formatDate(tx.date, TZ, 'yyyy-MM-dd');
  if (tx.time instanceof Date) tx.time = Utilities.formatDate(tx.time, TZ, 'HH:mm');
  tx.amount = Number(tx.amount) || 0;
  tx.review = tx.review === true || String(tx.review).toLowerCase() === 'yes';
  ['id', 'date', 'time', 'account', 'ref', 'createdAt'].forEach(function (c) { tx[c] = String(tx[c] || ''); });
  return tx;
}

function readTxs_() { return readRows_(SHEET_TX, TX_COLS).map(function (o) { var t = normTx_(o); t._row = o._row; return t; }); }

/** Rules from the Rules sheet (yours win), then any built-in rules added in later versions that the sheet lacks. */
function readRules_() {
  var rules = readRows_(SHEET_RULES, RULE_COLS).filter(function (r) { return r.keyword && r.category; })
    .map(function (r) { return { keyword: String(r.keyword), category: String(r.category), type: String(r.type || 'Debit'), person: String(r.person || '') }; });
  var have = {};
  rules.forEach(function (r) { have[r.keyword.toLowerCase() + '|' + r.type] = true; });
  DEFAULT_RULES.forEach(function (d) {
    var type = d[2] || 'Debit';
    if (!have[d[0].toLowerCase() + '|' + type]) rules.push({ keyword: d[0], category: d[1], type: type, person: '' });
  });
  return rules;
}

function readCategories_() {
  return readRows_(SHEET_CAT, CAT_COLS).filter(function (c) { return c.name; })
    .map(function (c) { return { name: String(c.name), kind: String(c.kind || 'Expense'), budget: Number(c.budget) || 0, emoji: String(c.emoji || ''), tax: String(c.tax || '') }; });
}

/** One-time upgrades of an existing sheet (new columns, new built-in categories). Safe to run many times. */
function migrate_() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('SCHEMA') === '3') return;
  if (props.getProperty('SCHEMA') === '2') {
    var haveCats = {};
    readCategories_().forEach(function (c) { haveCats[c.name] = true; });
    DEFAULT_CATEGORIES.forEach(function (c) {
      if (!haveCats[c[0]]) sheet_(SHEET_CAT).appendRow(c.concat([DEFAULT_TAX[c[0]] || '']));
    });
    props.setProperty('SCHEMA', '3');
    return;
  }
  var tx = sheet_(SHEET_TX);
  tx.getRange(1, TX_COLS.length).setValue('Tax section').setFontWeight('bold');
  tx.getRange(1, TX_COLS.length, tx.getMaxRows(), 1).setNumberFormat('@');
  var cat = sheet_(SHEET_CAT);
  cat.getRange(1, 5).setValue('Tax section').setFontWeight('bold');
  var have = {};
  readCategories_().forEach(function (c) { have[c.name] = c; });
  // Fill tax sections for existing built-in categories, add the new built-in categories.
  var rows = readRows_(SHEET_CAT, CAT_COLS);
  rows.forEach(function (r) {
    if (!r.tax && DEFAULT_TAX[r.name]) cat.getRange(r._row, 5).setValue(DEFAULT_TAX[r.name]);
  });
  DEFAULT_CATEGORIES.forEach(function (c) {
    if (!have[c[0]]) cat.appendRow(c.concat([DEFAULT_TAX[c[0]] || '']));
  });
  props.setProperty('SCHEMA', '3');
}

function newId_() { return Utilities.formatDate(new Date(), TZ, 'yyMMddHHmmss') + Math.random().toString(36).slice(2, 6); }

// ---------------------------------------------------------------- adding transactions

/** Reads one SMS/email and logs it. Returns {status: added|duplicate|skipped|unparsed}. */
function ingest_(text, sender, when, source, dateFromText) {
  var res = ingestInner_(text, sender, when, source, dateFromText);
  log_(source, res.status, res.reason || (res.tx ? res.tx.amount + ' ' + res.tx.payee : ''), text);
  return res;
}

function ingestInner_(text, sender, when, source, dateFromText) {
  var p = parseMessage(text, sender);
  if (p.skip) return { status: 'skipped', reason: p.reason };
  if (!p.ok) {
    var seen = readRows_(SHEET_UNPARSED, UNPARSED_COLS).some(function (u) { return String(u.text) === String(text); });
    if (!seen) sheet_(SHEET_UNPARSED).appendRow([newId_(), Utilities.formatDate(when, TZ, 'yyyy-MM-dd HH:mm'), source, sender || '', text, p.reason]);
    return { status: 'unparsed', reason: p.reason };
  }
  var tx = {
    id: newId_(), date: Utilities.formatDate(when, TZ, 'yyyy-MM-dd'), time: Utilities.formatDate(when, TZ, 'HH:mm'),
    type: p.type, amount: p.amount, payee: p.payee, upi: p.upi, mode: p.mode, bank: p.bank,
    account: p.account, ref: p.ref, source: source, raw: String(text).slice(0, 1000), note: '', getBack: '',
    createdAt: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss')
  };
  if (dateFromText) {
    var d = detectDate(text);
    if (d) { tx.date = d; tx.time = ''; }
  }
  var c = categorize(tx, readRules_(), text);
  tx.category = c.category;
  cashRent_(tx);
  tx.person = c.person;
  tx.review = c.category === 'Uncategorised' || (tx.type === 'Credit' && c.category === 'Received');

  var recent = readTxs_().slice(-300);
  var dup = findDuplicate_(tx, recent);
  if (dup) return { status: 'duplicate', id: dup.id };

  sheet_(SHEET_TX).appendRow(txToRow_(tx));
  if (p.balance && tx.bank !== 'Other') setBalance_(tx.bank, tx.account, p.balance, tx.date, tx.time, source);
  var linked = linkOwnTransfer_(tx, recent);
  if (!linked) checkBudget_(tx);
  return { status: 'added', tx: tx };
}

/** Pasted from the app: one or more SMS, dated by the date written in each message. */
function pasteMessages_(text) {
  var results = splitMessages(text).map(function (m) {
    var r = ingest_(m, '', new Date(), 'Pasted', true);
    return { status: r.status, reason: r.reason || '', amount: r.tx ? r.tx.amount : '', payee: r.tx ? r.tx.payee : '', date: r.tx ? r.tx.date : '' };
  });
  return { status: 'done', results: results };
}

/**
 * Bank statement rows from the app: {bank, account, rows: [{date: 'yyyy-mm-dd', type, amount, narration, ref}]}.
 * Rows already logged (from SMS, email or an earlier import) are skipped.
 */
function importStatement_(body) {
  var rows = body.rows || [];
  var bank = String(body.bank || 'Other'), account = String(body.account || '').slice(-4);
  var rules = readRules_();
  var existing = readTxs_();
  var out = [], added = 0, dups = 0;
  var now = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
  // Earlier statement rows without a reference number, counted by date+type+amount+description, so an overlapping
  // re-import is recognised while two genuine identical payments on one day (e.g. two SIPs) are both kept.
  var stmtKey = function (date, type, amount, raw) {
    return [date, type, Number(amount).toFixed(2), String(raw || '').replace(/\s+/g, '').toLowerCase().slice(0, 80)].join('|');
  };
  // Payments the owner entered by hand (no bank reference): each can match ONE statement row of the same bank,
  // type and amount, dated the same day or one day apart (logged the next morning). Cash entries never match.
  var manual = existing.filter(function (e) {
    return e.source !== 'Statement' && !e.ref && e.bank !== 'Cash' && e.mode !== 'Cash';
  });
  // hand entries: same day or one day apart; bank alerts (card payments post 1-3 days later): up to 3 days
  var window_ = function (e) { return e.source === 'Manual' ? 1 : 3; };
  var dayNum = function (d) { return Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5; };
  var matched = 0;
  var earlier = {};
  existing.forEach(function (e) {
    if (e.source === 'Statement') { var k = stmtKey(e.date, e.type, e.amount, e.raw); earlier[k] = (earlier[k] || 0) + 1; }
  });
  rows.forEach(function (r) {
    var amount = Number(r.amount) || 0;
    if (!(amount > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(String(r.date))) return;
    var n = parseNarration(r.narration);
    if (r.type === 'Credit' && n.payee === 'ATM cash withdrawal') n.payee = 'Cash deposit';
    var tx = {
      id: newId_() + out.length, date: String(r.date), time: '', type: r.type === 'Credit' ? 'Credit' : 'Debit', amount: amount,
      payee: n.payee, upi: n.upi, mode: n.mode, bank: bank, account: account, ref: String(r.ref || n.ref || ''),
      source: 'Statement', raw: String(r.narration || '').slice(0, 500), note: '', getBack: '', createdAt: now
    };
    var c = categorize(tx, rules, tx.raw);
    tx.category = c.category; tx.person = c.person;
    cashRent_(tx);
    tx.review = c.category === 'Uncategorised' || (tx.type === 'Credit' && c.category === 'Received');
    var sk = stmtKey(tx.date, tx.type, tx.amount, tx.raw);
    var dup = earlier[sk] > 0 || existing.concat(out).some(function (e) {
      if (e.source !== 'Statement' && !e.ref) return false;   // no-ref entries are matched one-to-one below                 // hand entries are matched one-to-one below
      if (e.type !== tx.type || Math.abs(e.amount - tx.amount) > 0.001) return false;
      if (tx.ref && e.ref) return e.ref === tx.ref;
      return e.date === tx.date && (!e.account || e.account === tx.account) && e.source !== 'Statement';
    });
    if (dup) { if (earlier[sk] > 0) earlier[sk]--; dups++; return; }
    var hand = null, best = 9;
    manual.forEach(function (e) {
      if (e._used || e.type !== tx.type || Math.abs(e.amount - tx.amount) > 0.001) return;
      if (e.bank && e.bank !== bank) return;
      var gap = Math.abs(dayNum(e.date) - dayNum(tx.date));
      if (gap <= window_(e) && gap < best) { hand = e; best = gap; }
    });
    if (hand) {                                                // keep the owner's category, payee, note, person
      hand._used = true;
      hand.date = tx.date; hand.bank = bank; hand.account = account; hand.ref = tx.ref;
      hand.upi = hand.upi || tx.upi; hand.mode = tx.mode || hand.mode; hand.raw = tx.raw;
      if (!hand.note && hand.source === 'Manual') hand.note = 'Matched with ' + bank + ' statement';
      sheet_(SHEET_TX).getRange(hand._row, 1, 1, TX_COLS.length).setValues([txToRow_(hand)]);
      matched++;
      return;
    }
    // Own transfer: the other side (opposite type, same amount and UPI ref) is already logged from another account.
    if (tx.ref) {
      var other = existing.filter(function (e) {
        return e.type !== tx.type && e.ref === tx.ref && Math.abs(e.amount - tx.amount) < 0.001 &&
          !(e.bank === tx.bank && e.account === tx.account);
      })[0];
      if (other) {
        tx.category = 'Own Transfer'; tx.review = false; tx.note = 'Auto: matched with ' + other.bank + ' ' + other.account;
        if (other.category !== 'Own Transfer') {
          other.category = 'Own Transfer'; other.review = false;
          sheet_(SHEET_TX).getRange(other._row, 1, 1, TX_COLS.length).setValues([txToRow_(other)]);
        }
      }
    }
    out.push(tx);
  });
  var check = reconcile_(bank, account, body.summary, existing.concat(out));
  if (out.length) {
    var sh = sheet_(SHEET_TX);
    sh.getRange(sh.getLastRow() + 1, 1, out.length, TX_COLS.length).setValues(out.map(txToRow_));
    added = out.length;
  }
  log_('Statement', 'imported', bank + ' ' + account + ': ' + added + ' added, ' + dups + ' already there, ' +
       matched + ' matched to hand entries', '');
  return { status: 'imported', added: added, duplicates: dups, matchedManual: matched, balance: check };
}

/** Latest known balance per bank (from statements and alerts), kept in the app settings. */
function setBalance_(bank, account, amount, date, time, source) {
  var props = PropertiesService.getScriptProperties();
  var s = readSettings_();
  s.balances = s.balances || {};
  var old = s.balances[bank];
  var stamp = String(date) + ' ' + String(time || '23:59');
  if (old && String(old.date) + ' ' + String(old.time || '23:59') > stamp) return;   // keep the newer one
  s.balances[bank] = { amount: Number(amount), date: String(date), time: String(time || ''), account: String(account || ''),
                       source: source, updated: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm') };
  props.setProperty('APP_SETTINGS', JSON.stringify(s));
}

/**
 * Statement closing balance vs what the app expected: the previous known balance plus the money in and out the
 * app has for this bank since then. A difference means payments are missing (or counted twice).
 */
function reconcile_(bank, account, summary, allTx) {
  // summary = { from, to, opening, closing } for the WHOLE statement file, sent with its last chunk.
  if (!summary || summary.closing === undefined || summary.closing === null) return null;
  var from = String(summary.from), to = String(summary.to);
  var appNet = allTx.filter(function (t) {
    return t.bank === bank && String(t.date) >= from && String(t.date) <= to;
  }).reduce(function (sum, t) { return sum + (t.type === 'Credit' ? t.amount : -t.amount); }, 0);
  var opening = Number(summary.opening), closing = Number(summary.closing);
  var result = { bank: bank, from: from, to: to, opening: opening, statement: closing,
                 expected: Math.round((opening + appNet) * 100) / 100 };
  result.difference = Math.round((closing - result.expected) * 100) / 100;
  setBalance_(bank, account, closing, to, '23:59', 'statement');
  return result;
}

/** Keeps the last 300 messages received (any status) in the Log sheet, newest first. */
function log_(source, status, detail, text) {
  try {
    var sh = sheet_('Log') || ensureSheet_('Log', ['Time', 'Source', 'Result', 'Detail', 'Message']);
    sh.insertRowAfter(1);
    sh.getRange(2, 1, 1, 5).setValues([[Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'), source, status, String(detail || ''), String(text || '').slice(0, 500)]]);
    if (sh.getLastRow() > 301) sh.deleteRows(302, sh.getLastRow() - 301);
  } catch (e) { /* logging must never block saving */ }
}

function minutesOf_(t) {
  var d = new Date(t.date + 'T' + (t.time || '12:00') + ':00+05:30');
  return d.getTime() / 60000;
}

function findDuplicate_(tx, recent) {
  for (var i = recent.length - 1; i >= 0; i--) {
    var r = recent[i];
    if (r.type !== tx.type || Math.abs(r.amount - tx.amount) > 0.001) continue;
    if (tx.ref && r.ref) { if (r.ref === tx.ref) return r; continue; }
    // No reference number: same amount, account and source type within 30 minutes from a different source.
    if (!r.time || !tx.time) { if (r.date === tx.date && r.account === tx.account && r.payee === tx.payee) return r; continue; }
    if (r.source !== tx.source && r.source !== 'Manual' && (!tx.account || !r.account || r.account === tx.account) &&
        Math.abs(minutesOf_(r) - minutesOf_(tx)) <= 30) return r;
  }
  return null;
}

/** A credit in one of your accounts matching a debit from another within 15 minutes = own transfer. */
function linkOwnTransfer_(tx, recent) {
  var want = tx.type === 'Credit' ? 'Debit' : 'Credit';
  for (var i = recent.length - 1; i >= 0; i--) {
    var r = recent[i];
    if (r.type !== want || Math.abs(r.amount - tx.amount) > 0.001) continue;
    if (r.category === 'Own Transfer' || r.bank === 'Other') continue;
    if (r.bank === tx.bank && r.account === tx.account) continue;
    if (!r.time || !tx.time) {
      if (r.date !== tx.date || !(tx.ref && r.ref === tx.ref)) continue; // pasted: no time, match by UPI ref
    } else if (Math.abs(minutesOf_(r) - minutesOf_(tx)) > 15) continue;
    if (tx.ref && r.ref && tx.ref !== r.ref) continue;
    var sh = sheet_(SHEET_TX);
    var catCol = TX_COLS.indexOf('category') + 1, revCol = TX_COLS.indexOf('review') + 1, noteCol = TX_COLS.indexOf('note') + 1;
    sh.getRange(r._row, catCol).setValue('Own Transfer');
    sh.getRange(r._row, revCol).setValue('');
    sh.getRange(r._row, noteCol).setValue('Auto: matched with ' + tx.bank + ' ' + tx.account);
    var last = sh.getLastRow();
    sh.getRange(last, catCol).setValue('Own Transfer');
    sh.getRange(last, revCol).setValue('');
    sh.getRange(last, noteCol).setValue('Auto: matched with ' + r.bank + ' ' + r.account);
    return true;
  }
  return false;
}

function addManual_(t) {
  var now = new Date();
  var tx = {
    id: t.id || newId_(), date: t.date || Utilities.formatDate(now, TZ, 'yyyy-MM-dd'),
    time: t.time || Utilities.formatDate(now, TZ, 'HH:mm'), type: t.type || 'Debit', amount: Number(t.amount) || 0,
    category: t.category || 'Uncategorised', payee: t.payee || '', person: t.person || '', getBack: t.getBack || '',
    note: t.note || '', mode: t.mode || 'Cash', bank: t.bank || (t.mode === 'Cash' ? 'Cash' : ''), account: t.account || '',
    upi: '', ref: '', source: 'Manual', review: false, raw: '', tax: t.tax || '',
    createdAt: Utilities.formatDate(now, TZ, 'yyyy-MM-dd HH:mm:ss')
  };
  if (!(tx.amount > 0)) return { ok: false, error: 'Amount must be more than 0' };
  if (readTxs_().some(function (r) { return r.id === tx.id; })) return { status: 'duplicate', id: tx.id };
  sheet_(SHEET_TX).appendRow(txToRow_(tx));
  checkBudget_(tx);
  return { status: 'added', tx: tx };
}

var EDITABLE = ['date', 'time', 'type', 'amount', 'category', 'payee', 'person', 'getBack', 'note', 'mode', 'bank', 'account', 'review', 'tax'];

function updateTx_(id, changes, remember) {
  var rows = readTxs_();
  var tx = rows.filter(function (r) { return r.id === String(id); })[0];
  if (!tx) return { ok: false, error: 'Not found' };
  var before = tx.category;
  EDITABLE.forEach(function (c) { if (changes[c] !== undefined) tx[c] = changes[c]; });
  if (changes.review === undefined) tx.review = false;
  sheet_(SHEET_TX).getRange(tx._row, 1, 1, TX_COLS.length).setValues([txToRow_(tx)]);

  var updatedOthers = 0;
  if (remember && tx.payee) {
    var keyword = tx.upi || tx.payee;
    sheet_(SHEET_RULES).insertRowBefore(2);
    sheet_(SHEET_RULES).getRange(2, 1, 1, 4).setValues([[keyword, tx.category, tx.type, tx.person || '']]);
    // Apply to other entries from the same payee that still need review.
    rows.forEach(function (r) {
      if (r.id === tx.id || !r.review) return;
      if ((tx.upi && r.upi === tx.upi) || (!tx.upi && r.payee === tx.payee)) {
        if (r.type !== tx.type) return;
        r.category = tx.category; r.person = tx.person || r.person; r.review = false;
        sheet_(SHEET_TX).getRange(r._row, 1, 1, TX_COLS.length).setValues([txToRow_(r)]);
        updatedOthers++;
      }
    });
  }
  if (before !== tx.category) checkBudget_(tx);
  delete tx._row;
  return { status: 'updated', tx: tx, alsoUpdated: updatedOthers };
}

/** Many edits in one go: [{id, changes}] - reads the sheet once and writes it back once (fast). */
function bulkUpdate_(items) {
  var sh = sheet_(SHEET_TX);
  var n = sh.getLastRow() - 1;
  if (n < 1 || !items.length) return { status: 'updated', updated: 0 };
  var range = sh.getRange(2, 1, n, TX_COLS.length);
  var values = range.getValues();
  var idCol = TX_COLS.indexOf('id'), at = {};
  values.forEach(function (row, i) { at[String(row[idCol])] = i; });
  var updated = 0;
  items.forEach(function (it) {
    var i = at[String(it.id)];
    if (i === undefined) return;
    var o = {};
    TX_COLS.forEach(function (c, j) { o[c] = values[i][j]; });
    var tx = normTx_(o);
    EDITABLE.forEach(function (c) { if (it.changes && it.changes[c] !== undefined) tx[c] = it.changes[c]; });
    if (!it.changes || it.changes.review === undefined) tx.review = false;
    values[i] = txToRow_(tx);
    updated++;
  });
  range.setValues(values);
  return { status: 'updated', updated: updated };
}

/** Adds rules at the top (highest priority) and removes rules by keyword + type. */
function editRules_(add, remove) {
  var sh = sheet_(SHEET_RULES), removed = 0;
  var rows = readRows_(SHEET_RULES, RULE_COLS);
  for (var i = rows.length - 1; i >= 0; i--) {
    var r = rows[i];
    if (remove.some(function (x) { return String(x.keyword).toLowerCase() === String(r.keyword).toLowerCase() && (!x.type || x.type === String(r.type || 'Debit')); })) {
      sh.deleteRow(r._row); removed++;
    }
  }
  add.slice().reverse().forEach(function (a) {
    if (!a.keyword || !a.category) return;
    sh.insertRowBefore(2);
    sh.getRange(2, 1, 1, 4).setValues([[String(a.keyword), String(a.category), String(a.type || 'Debit'), String(a.person || '')]]);
  });
  return { status: 'rules updated', added: add.length, removed: removed };
}

function deleteTx_(id) {
  var tx = readTxs_().filter(function (r) { return r.id === String(id); })[0];
  if (!tx) return { ok: false, error: 'Not found' };
  sheet_(SHEET_TX).deleteRow(tx._row);
  return { status: 'deleted' };
}

function saveCategories_(list) {
  var rows = list.filter(function (c) { return c && c.name; }).map(function (c) {
    return [String(c.name), String(c.kind || 'Expense'), Number(c.budget) || 0, String(c.emoji || ''), String(c.tax || '')];
  });
  if (!rows.length) return { ok: false, error: 'No categories' };
  var sh = sheet_(SHEET_CAT);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 5).clearContent();
  sh.getRange(2, 1, rows.length, 5).setValues(rows);
  return { status: 'saved', categories: readCategories_() };
}

/** Remove several unreadable-message rows at once (bottom up, so row numbers stay valid). */
function dismissMany_(ids) {
  var want = {};
  ids.forEach(function (i) { want[String(i)] = true; });
  var rows = readRows_(SHEET_UNPARSED, UNPARSED_COLS).filter(function (u) { return want[String(u.id)]; });
  rows.sort(function (a, b) { return b._row - a._row; }).forEach(function (u) { sheet_(SHEET_UNPARSED).deleteRow(u._row); });
  return { status: 'dismissed', count: rows.length };
}

function dismissUnparsed_(id) {
  var r = readRows_(SHEET_UNPARSED, UNPARSED_COLS).filter(function (u) { return String(u.id) === String(id); })[0];
  if (r) sheet_(SHEET_UNPARSED).deleteRow(r._row);
  return { status: 'dismissed' };
}

/** App settings shared by every device. salaryDay: salary credited on/after this day counts for next month (0 = off). */
function readSettings_() {
  var s = {};
  try { s = JSON.parse(PropertiesService.getScriptProperties().getProperty('APP_SETTINGS') || '{}'); } catch (e) { s = {}; }
  if (s.salaryDay === undefined) s.salaryDay = 0;
  if (!s.taxRegime) s.taxRegime = 'new';
  return s;
}

/**
 * Rent paid in cash: an ATM withdrawal in the first days of the month within the usual rent range is Rent.
 * Owner's rule (settings.cashRent, default first 7 days, 14,000-15,000).
 */
function cashRent_(tx) {
  if (tx.type !== 'Debit' || tx.category !== 'Cash Withdrawal') return;
  var r = readSettings_().cashRent;
  if (r === null) return;
  r = r || { maxDay: 7, min: 14000, max: 15000 };
  var day = Number(String(tx.date).slice(8, 10));
  if (day <= r.maxDay && tx.amount >= r.min && tx.amount <= r.max) {
    tx.category = 'Rent';
    tx.note = tx.note || 'Rent paid in cash (first-week withdrawal)';
  }
}

function saveSettings_(changes) {
  var s = readSettings_();
  if (changes.salaryDay !== undefined) s.salaryDay = Math.max(0, Math.min(31, Number(changes.salaryDay) || 0));
  if (changes.taxRegime === 'new' || changes.taxRegime === 'old') s.taxRegime = changes.taxRegime;
  if (changes.cashRent !== undefined) s.cashRent = changes.cashRent;   // {maxDay, min, max} or null to switch off
  if (Object.prototype.toString.call(changes.accounts) === '[object Array]') {
    // [{bank, account}] - the owner's bank accounts (names shown in the app; last digits match alerts/statements)
    s.accounts = changes.accounts.map(function (a) {
      return { bank: String(a.bank || '').replace(/[^A-Za-z0-9 &.-]/g, '').trim().slice(0, 20), account: String(a.account || '').replace(/\D/g, '').slice(-4) };
    }).filter(function (a) { return a.bank && a.bank !== 'Cash' && a.bank !== 'Other'; }).slice(0, 15);
  }
  if (changes.balance && changes.balance.bank) {
    // balance typed by the owner (e.g. a new account with no statement yet); counts from the end of that day
    s.balances = s.balances || {};
    s.balances[String(changes.balance.bank)] = { amount: Number(changes.balance.amount) || 0, date: String(changes.balance.date), time: '23:59',
      account: String(changes.balance.account || ''), source: 'manual', updated: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm') };
  }
  if (Object.prototype.toString.call(changes.recurring) === '[object Array]') {
    // monthly auto-debits the owner set up: added automatically on their day (see addRecurring_)
    s.recurring = changes.recurring.map(function (r) {
      return { id: String(r.id || newId_()).slice(0, 40), name: String(r.name || '').slice(0, 40), amount: Math.round(Number(r.amount) * 100) / 100,
        day: Math.max(1, Math.min(31, Number(r.day) || 1)), bank: String(r.bank || '').slice(0, 20), account: String(r.account || '').replace(/\D/g, '').slice(-4),
        category: String(r.category || 'Uncategorised').slice(0, 40), mode: String(r.mode || 'Auto-debit').slice(0, 20),
        since: String(r.since || Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd')).slice(0, 10), active: r.active !== false };
    }).filter(function (r) { return r.amount > 0 && r.bank; }).slice(0, 40);
  }
  if (changes.removeBalance) { s.balances = s.balances || {}; delete s.balances[String(changes.removeBalance)]; }
  if (changes.prefs && typeof changes.prefs === 'object' && Object.prototype.toString.call(changes.prefs) !== '[object Array]') {
    // app choices (goals, yearly expenses, splits, links, loan directions, other assets...): merged key by key, null removes
    s.prefs = s.prefs || {};
    Object.keys(changes.prefs).forEach(function (k) {
      if (!/^[A-Za-z0-9_]{1,40}$/.test(k)) return;
      if (changes.prefs[k] === null) delete s.prefs[k]; else s.prefs[k] = changes.prefs[k];
    });
    if (JSON.stringify(s.prefs).length > 60000) throw new Error('Preferences are too large (60 KB limit).');
  }
  PropertiesService.getScriptProperties().setProperty('APP_SETTINGS', JSON.stringify(s));
  return { status: 'saved', settings: s };
}

function getData_(body) {
  var since = body.since || '';
  var txs = readTxs_().filter(function (t) { return !since || t.date >= since; })
    .map(function (t) { delete t._row; return t; });
  return {
    transactions: txs,
    categories: readCategories_(),
    rules: readRules_(),
    unparsed: readRows_(SHEET_UNPARSED, UNPARSED_COLS).map(function (u) { delete u._row; u.id = String(u.id); u.receivedAt = String(u.receivedAt); return u; }),
    sheetUrl: SpreadsheetApp.getActiveSpreadsheet().getUrl(),
    settings: readSettings_(),
    serverTime:Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm:ss")
  };
}

// ---------------------------------------------------------------- alerts and summaries

function myEmail_() { return Session.getEffectiveUser().getEmail(); }
function inr_(n) { return '₹' + Math.round(n).toLocaleString('en-IN'); }

/** Emails once when a category passes 80% and once when it passes 100% of its monthly budget. */
function checkBudget_(tx) {
  if (tx.type !== 'Debit') return;
  var cat = readCategories_().filter(function (c) { return c.name === tx.category; })[0];
  if (!cat || cat.kind !== 'Expense' || !(cat.budget > 0)) return;
  var month = String(tx.date).slice(0, 7);
  var total = readTxs_().filter(function (t) {
    return t.type === 'Debit' && t.category === cat.name && t.date.slice(0, 7) === month;
  }).reduce(function (s, t) { return s + t.amount; }, 0);
  var before = total - tx.amount;
  var props = PropertiesService.getScriptProperties();
  [100, 80].some(function (pct) {
    var line = cat.budget * pct / 100;
    var flag = 'ALERT_' + month + '_' + cat.name + '_' + pct;
    if (total >= line && before < line && !props.getProperty(flag)) {
      props.setProperty(flag, '1');
      MailApp.sendEmail(myEmail_(), 'Budget: ' + cat.name + ' at ' + Math.round(total / cat.budget * 100) + '%',
        cat.name + ' this month: ' + inr_(total) + ' of ' + inr_(cat.budget) + ' budget.\n' +
        'Latest: ' + inr_(tx.amount) + ' to ' + (tx.payee || 'unknown') + ' on ' + tx.date + '.');
      return true;
    }
    return false;
  });
}

/**
 * Monthly auto-debits (Settings -> Monthly auto-debits). Runs with the daily job: for every auto-debit whose day fell in
 * the last 5 days, adds the payment unless one is already there (same bank and amount within 3 days, any source; each
 * existing payment counts once, so two equal SIPs need two entries). Entries are source 'Auto' with no ref, so the
 * monthly statement import matches them to the real debit (up to 3 days apart) instead of adding it twice.
 */
function addRecurring_() {
  var list = (readSettings_().recurring || []).filter(function (r) { return r.active !== false; });
  if (!list.length) return 0;
  var now = new Date();
  var today = Utilities.formatDate(now, TZ, 'yyyy-MM-dd');
  var dayNum = function (d) { return Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5; };
  var txs = readTxs_(), claimed = {}, added = 0;
  list.forEach(function (r) {
    [-1, 0].forEach(function (back) {
      var y = +today.slice(0, 4), m = +today.slice(5, 7) - 1 + back;
      var first = new Date(y, m, 1), dim = new Date(y, m + 1, 0).getDate();
      var due = Utilities.formatDate(new Date(first.getFullYear(), first.getMonth(), Math.min(r.day, dim)), TZ, 'yyyy-MM-dd');
      if (due > today || dayNum(today) - dayNum(due) > 5 || due < r.since) return;
      var match = txs.filter(function (t) {
        return !claimed[t.id] && t.type === 'Debit' && t.bank === r.bank && Math.abs(t.amount - r.amount) < 0.01 && Math.abs(dayNum(t.date) - dayNum(due)) <= 3;
      })[0];
      if (match) { claimed[match.id] = true; return; }
      var tx = { id: newId_(), date: due, time: '07:00', type: 'Debit', amount: r.amount, category: r.category, payee: r.name, person: '',
        getBack: '', note: 'Monthly auto-debit (added automatically)', mode: r.mode || 'Auto-debit', bank: r.bank, account: r.account || '',
        upi: '', ref: '', source: 'Auto', review: false, raw: '', tax: '', createdAt: Utilities.formatDate(now, TZ, 'yyyy-MM-dd HH:mm:ss') };
      sheet_(SHEET_TX).appendRow(txToRow_(tx));
      txs.push(tx); claimed[tx.id] = true; added++;
    });
  });
  if (added) log_('Auto', 'added', added + ' monthly auto-debit(s)', '');
  return added;
}

function dailySummary() {
  try { addRecurring_(); } catch (e) { log_('Auto', 'error', String(e), ''); }
  var today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  var month = today.slice(0, 7);
  var cats = readCategories_();
  var kind = {};
  cats.forEach(function (c) { kind[c.name] = c.kind; });
  var txs = readTxs_();
  var isSpend = function (t) { return t.type === 'Debit' && (kind[t.category] || 'Expense') === 'Expense'; };
  var todays = txs.filter(function (t) { return t.date === today; });
  var spentToday = todays.filter(isSpend).reduce(function (s, t) { return s + t.amount; }, 0);
  var monthSpend = txs.filter(function (t) { return t.date.slice(0, 7) === month && isSpend(t); })
    .reduce(function (s, t) { return s + t.amount; }, 0);
  var budget = cats.filter(function (c) { return c.kind === 'Expense'; }).reduce(function (s, c) { return s + c.budget; }, 0);
  var review = txs.filter(function (t) { return t.review; }).length;
  var owed = txs.filter(function (t) { return t.getBack === 'Yes'; }).reduce(function (s, t) { return s + t.amount; }, 0);

  var lines = todays.map(function (t) {
    return (t.type === 'Debit' ? '−' : '+') + inr_(t.amount) + '  ' + (t.payee || '?') + '  [' + t.category + ']';
  });
  var body = 'Today: ' + inr_(spentToday) + ' spent in ' + todays.filter(isSpend).length + ' payments\n' +
    'This month: ' + inr_(monthSpend) + (budget ? ' of ' + inr_(budget) + ' budget' : '') + '\n' +
    (review ? 'Needs a category: ' + review + '\n' : '') +
    (owed ? 'Others still owe you: ' + inr_(owed) + '\n' : '') +
    '\n' + (lines.length ? lines.join('\n') : 'No transactions today.');
  MailApp.sendEmail(myEmail_(), 'Spent ' + inr_(spentToday) + ' today · ' + inr_(monthSpend) + ' this month', body);
}

// ---------------------------------------------------------------- Gmail backup

/**
 * Hourly: reads bank alert emails (ICICI, SBI, CUB) from the last 2 days that are not yet labelled,
 * logs them (duplicates of SMS entries are skipped by ref number / amount+time) and labels them.
 * Change the search with the Script Property GMAIL_QUERY.
 */
function scanGmail() {
  var q = PropertiesService.getScriptProperties().getProperty('GMAIL_QUERY') ||
    'newer_than:2d -label:expense-logged (' + BANK_DOMAINS.map(function (d) { return 'from:' + d; }).join(' OR ') + ') (debited OR credited OR spent OR withdrawn)';
  var since = new Date(Date.now() - 3 * 24 * 3600 * 1000);
  var label = GmailApp.getUserLabelByName('expense-logged') || GmailApp.createLabel('expense-logged');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    GmailApp.search(q, 0, 30).forEach(function (thread) {
      thread.getMessages().forEach(function (m) {
        if (!isBankSender(m.getFrom()) || m.getDate() < since) return;   // old replies in a thread, non-banks
        var text = emailCore(m.getPlainBody());
        ingest_(text, m.getFrom(), m.getDate(), 'Email');
      });
      thread.addLabel(label);
    });
  } finally {
    lock.releaseLock();
  }
}

/** Test from the editor: paste an SMS here and run it to see how it is read (nothing is saved). */
function tryMessage() {
  var sms = 'ICICI Bank Acct XX123 debited for Rs 450.00 on 01-Dec-26; SWIGGY credited. UPI:433512345678.';
  var p = parseMessage(sms, '');
  if (p.ok) p.category = categorize(p, readRules_(), sms).category;
  Logger.log(JSON.stringify(p, null, 2));
}
