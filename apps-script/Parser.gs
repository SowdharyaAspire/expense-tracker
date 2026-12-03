/**
 * Reads one bank SMS or alert email and pulls out the transaction.
 * Pure functions (no Google services), so tests/parser.test.js can run them in Node.
 */

// Exact sender domains of bank alert emails (old domains and RBI's new *.bank.in ones). Gmail's from: search is
// loose (from:bank.in matched almost any .in address), so every email is also checked with isBankSender().
var BANK_DOMAINS = ['icicibank.com', 'icici.bank.in', 'sbi.co.in', 'onlinesbi.sbi', 'sbi.bank.in',
  'cityunionbank.com', 'cityunionbank.in', 'cub.bank.in', 'axisbank.com', 'axis.bank.in', 'axisbank.in'];

function isBankSender(from) {
  var m = String(from || '').toLowerCase().match(/@([a-z0-9.-]+)/);
  if (!m) return false;
  var host = m[1];
  return BANK_DOMAINS.some(function (d) { return host === d || host.slice(-(d.length + 1)) === '.' + d; });
}

var BANKS = [
  { name: 'ICICI', re: /icici/i },
  { name: 'SBI', re: /\bsbi|state bank/i },
  { name: 'CUB', re: /\bcub|city union/i },
  { name: 'Axis', re: /axis\s*bank|axisbank/i }
];

// Messages that mention money but are not a completed payment.
var SKIP_RE = /\botp\b|one[- ]time password|verification code|will be debited|to be debited|is due|due date|min(imum)? amount due|has been declined|was declined|failed|unsuccessful|not processed|collect request|requested (money|rs|inr)|payment request|mandate (has been |is )?(created|registered|set up|approved)|e-?mandate.*(registered|created)|pre-?approved|loan of|get cashback|you could win/i;

var DEBIT_WORDS = /debited|\bspent\b|withdrawn|\bpaid\b|\bsent\b|deducted|purchase|txn of|transaction of/i;
var CREDIT_WORDS = /credited|\breceived\b|deposited|refund|reversed|reversal/i;

var NUM = '([\\d,]+(?:\\.\\d{1,2})?)';
var CUR = '(?:rs\\.?|inr|₹)';
var AMOUNT_AFTER_VERB = new RegExp('(?:debited|credited|spent|withdrawn|paid|sent|received|deposited|deducted|refunded)\\s*(?:by|for|with|of)?\\s*:?\\s*' + CUR + '?\\s*:?\\s*' + NUM, 'i');
var AMOUNT_WITH_CURRENCY = new RegExp(CUR + '\\s*:?\\s*' + NUM, 'i');

function firstIndex(text, re) {
  var m = text.match(re);
  return m ? m.index : -1;
}

function detectBank(text, sender) {
  var s = sender || '';
  for (var i = 0; i < BANKS.length; i++) if (BANKS[i].re.test(s)) return BANKS[i].name;
  var best = '', at = Infinity;
  BANKS.forEach(function (b) {
    var k = firstIndex(text, b.re);
    if (k >= 0 && k < at) { at = k; best = b.name; }
  });
  return best || 'Other';
}

function detectType(text) {
  if (/revers|refund/i.test(text)) return 'Credit';
  var d = firstIndex(text, DEBIT_WORDS), c = firstIndex(text, CREDIT_WORDS);
  if (d < 0 && c < 0) return '';
  if (d < 0) return 'Credit';
  if (c < 0) return 'Debit';
  return d < c ? 'Debit' : 'Credit';
}

function toNumber(s) {
  var n = parseFloat(String(s).replace(/,/g, ''));
  return isFinite(n) ? n : 0;
}

function detectAmount(text) {
  var m = text.match(AMOUNT_AFTER_VERB);
  if (m && toNumber(m[1]) > 0 && !/^\d{9,}$/.test(m[1].replace(/[,.]/g, ''))) return toNumber(m[1]);
  m = text.match(AMOUNT_WITH_CURRENCY);
  if (m && toNumber(m[1]) > 0) return toNumber(m[1]);
  return 0;
}

/** Balance after the payment, from 'Avl Bal Rs.12,345.67' / 'Available Balance in your account is Rs. 1,000.00'. */
function detectBalance(text) {
  var m = String(text).match(/(?:avl\.?\s*bal(?:ance)?|avbl\.?\s*bal|available\s+balance(?:\s+in\s+your\s+(?:a\/c|account))?)\s*(?:is|:|-)?\s*(?:rs\.?|inr|\u20b9)?\s*:?\s*([\d,]+(?:\.\d{1,2})?)/i);
  var n = m ? toNumber(m[1]) : 0;
  return n > 0 ? n : null;
}

function detectAccount(text) {
  var m = text.match(/(?:a\/c|\bac\b|acct|account|card)(?:\s*no\.?)?(?:\s*ending(?:\s*with)?)?[\s:.]*[x*.]*\s*(\d{3,6})\b/i) ||
    text.match(/\b(?:savings|current|sb)\s*(?:a\/c\s*)?no\.?\s*[x*]+(\d{2,6})\b/i);    // CUB: "Savings No XXXXXXXX42"
  return m ? m[1].slice(-4) : '';
}

function detectRef(text) {
  var m = text.match(/(?:upi\s*ref(?:erence)?(?:\s*(?:no|number|id))?|ref(?:erence)?(?:\s*(?:no|number|id))?|refno|rrn|utr|txn\s*(?:id|no)|\bupi)[\s:.#\/-]*(?:is\s*)?(\d{9,})/i) ||
    text.match(/(?:^|[^\d])(\d{12})(?!\d)/);                               // bare 12-digit UPI/RRN, e.g. "ADJ_633333333333_"
  return m ? m[1] : '';
}

function detectUpi(text) {
  var m = text.match(/([a-z0-9._-]{2,}@[a-z][a-z0-9]{1,})(?![.a-z0-9])/i);
  return m ? m[1].toLowerCase() : '';
}

function detectMode(text) {
  if (/\bnach\b|\becs\b|mandate|autopay|auto[- ]?debit|standing instruction|\bsip\b/i.test(text)) return 'Auto-debit';
  if (/\bupi|\bvpa\b|@ok|@ybl|@paytm|@axl|@ibl/i.test(text)) return 'UPI';
  if (/\batm\b|cash withdrawal|withdrawn/i.test(text)) return 'ATM';
  if (/\bcard\b|\bpos\b/i.test(text)) return 'Card';
  if (/\bneft\b/i.test(text)) return 'NEFT';
  if (/\bimps\b/i.test(text)) return 'IMPS';
  if (/\brtgs\b/i.test(text)) return 'RTGS';
  return 'Other';
}

var END = '(?=\\s+(?:on|via|ref|refno|upi|using|from|for|avl|avbl|bal|info|date|a/c|acct)\\b|\\s*[.;(]|\\s*-\\s|$)';
var PAYEE_DEBIT = [
  /;\s*([^;.]+?)\s+credited/i,                                   // ICICI: "...; SWIGGY credited."
  /\bto\s+transfer\s*:\s*.+?\s+to\s+([^:]+?)\s*:/i,               // CUB: "TO TRANSFER:<YOU> TO MEENAKSHI: SB ..."
  /\bto\s+transfer\s*:\s*([^:]+?)\s*(?::|\s+on\b)/i,
  new RegExp('\\btrf\\s+to\\s+(.+?)' + END, 'i'),               // SBI: "trf to SWIGGY Refno ..."
  new RegExp('\\b(?:paid|sent|transferred|transfer)\\s+to\\s+(?:vpa\\s+)?(.+?)' + END, 'i'),
  new RegExp('\\bfavou?ring\\s+(.+?)' + END, 'i'),
  /\b(?:upi|imps|neft|pos|nach|ach)\/(?:[a-z0-9]*\d[a-z0-9]*\/)+([a-z][^\/\n.;]{1,40})/i, // "UPI/4335.../BIGBASKET", Axis "UPI/P2M/6111.../SWIGGY"
  new RegExp('\\bat\\s+(.+?)' + END, 'i'),                      // card: "spent ... at AMAZON on"
  new RegExp('\\bon\\s+([a-z][a-z0-9 &*._-]{2,40}?)' + END, 'i'), // card: "on 01-Dec-26 on AMAZON PAY IN."
  /\binfo:?\s*(?:vin|vps|ips|pos|ecom)\s*[*\/]\s*([a-z][\w&' .-]{1,40}?)(?=\s*\.\s|\s+the\b|\s*$)/i,  // ICICI card: "Info: VIN*Swiggy . The..."
  /\binfo:?\s*(?:upi|imps|neft|pos|ach|nach)?[\/-]?(?:[a-z]{0,4}\d+[\/-])?([a-z][^\/\n]{1,40})/i,
  new RegExp('\\btowards\\s+(?:nach\\s+|ecs\\s+|si\\s+)?(.+?)' + END, 'i'),
  new RegExp('\\bfor\\s+(?:nach\\s+|ecs\\s+|si\\s+)?(.+?)' + END, 'i'),
  new RegExp('\\bto\\s+(?:vpa\\s+)?(.+?)' + END, 'i')
];
var PAYEE_CREDIT = [
  /\b(?:upi|imps|neft|rtgs)\/(?:[a-z0-9]*\d[a-z0-9]*\/)*([a-z][^\/\n.;]{1,40})/i,  // Axis "by NEFT/EXAMPLE SOFTWARE/N123"
  /\bby\s+transfer\s*:\s*([^:]+?)\s+to\s+/i,                     // CUB: "BY TRANSFER:<SENDER> TO <YOU>"
  /\bby\s+credit\s*:\s*([a-z][a-z ]+?)(?:[_:\d]|\s+on\b)/i,       // CUB: "BY CREDIT:UPIMI_OLR ADJ_..."
  new RegExp('\\b(?:from|by)\\s+(?:vpa\\s+)?(.+?)' + END, 'i'),
  /\binfo:?\s*(?:upi|imps|neft)?[\/-]?(?:[a-z]{0,4}\d+[\/-])?([a-z][^\/\n]{1,40})/i
];

function cleanPayee(s) {
  s = String(s || '').replace(/\s+/g, ' ').replace(/^(vpa|mr\.?|ms\.?|mrs\.?)\s+/i, '').trim();
  s = s.replace(/[\s,:-]+$/, '');
  if (!s || /^(your|ur|a\/c|ac\b|acct|account|the|rs\.?|inr|date\b|\d)/i.test(s)) return '';
  if (/^(sbi|icici|cub|city union)\b/i.test(s) && s.length < 12) return '';
  return s.length > 60 ? s.slice(0, 60) : s;
}

function detectPayee(text, type) {
  var list = type === 'Credit' ? PAYEE_CREDIT : PAYEE_DEBIT;
  for (var i = 0; i < list.length; i++) {
    var m = text.match(list[i]);
    if (m) {
      var p = cleanPayee(m[1]);
      if (p) return p;
    }
  }
  return '';
}

var MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** Date written in the message ("01-Dec-26", "01Dec26", "01-12-2026", "01/12/26") as yyyy-mm-dd, or ''. */
function detectDate(text) {
  var d, m, y, r = String(text).match(/\b(\d{1,2})[-\s]?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[-\s,]?(\d{4}|\d{2})\b/i);
  if (r) { d = +r[1]; m = MONTHS[r[2].toLowerCase()]; y = +r[3]; }
  else {
    r = String(text).match(/\b(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4}|\d{2})\b/);
    if (!r) return '';
    d = +r[1]; m = +r[2]; y = +r[3];
  }
  if (y < 100) y += 2000;
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return '';
  return y + '-' + (m < 10 ? '0' : '') + m + '-' + (d < 10 ? '0' : '') + d;
}

var NARRATION_NOISE = /^(upi|dr|cr|cms|mmt|vin|onl|nfs|to transfer|by transfer|transfer|payment|paid|pay|neft|imps|rtgs|nach|ach|pos|ecom|inb|mob|mb|bil|onl|ft|trf|p2a|p2m|collect|sent using paytm upi|upi intent|na|null|from|to|ref|txn|icici bank|state bank of india|sbi|city union bank|cub|[a-z]{4}0[a-z0-9]{6}|[a-z]{4})$/i;

/**
 * Reads a bank statement description, e.g. ICICI "UPI/RAVI KUMAR S/ravi@okaxis/Payment/ICICI Bank/611111111111"
 * or SBI "TO TRANSFER-UPI/DR/611111111111/RAVI /YESB/ravi@ok/UPI". Returns {payee, upi, ref, mode}.
 */
function narrationMode(t) {
  if (/\bpos\b.*\bpurch|\bpos\b|\becom\b|^vin\//i.test(t)) return 'Card';          // ICICI "VIN/..." = debit card
  if (/\bimps/i.test(t)) return 'IMPS';
  if (/\bneft\b/i.test(t)) return 'NEFT';
  if (/cash deposit/i.test(t)) return 'Cash';                 // SBI "POS ATM PURCH" is a card purchase
  if (/\bach\s*dr\b|\bachdr\b|\bnach\b|autopay|\bsi\b/i.test(t)) return 'Auto-debit';
  var m = detectMode(t);
  return m === 'Other' && /\bcash\b|\batw\b|\bnwd\b/i.test(t) ? 'ATM' : m;
}

function narrationPayee_(t) {
  var m;
  if (/cash deposit/i.test(t)) return 'Cash deposit';
  if (/olr\s*adj/i.test(t)) return 'FD interest';
  if (/funds\s*:\s*fd\b|fd\s+closure|premature/i.test(t)) return 'FD closure';
  if (/\batm\s+(wdl|cash)|\bcash\s+wdl|\bnwd\b|\batw\b/i.test(t) && !/\bpurch/i.test(t)) return 'ATM cash withdrawal';
  if (/int\s+trf\s+frm|\bint\.?\s*pd\b|interest/i.test(t) && !/\bupi\//i.test(t)) return 'FD interest';
  if ((m = t.match(/imps[a-z]*\d+\s*:\s*([^\/:]+?)\s*\//i))) return m[1];                       // CUB "IMPSICI6111...:<NAME>/<REMARK>"
  if ((m = t.match(/transfer\s*:\s*.+?\s+to\s+([^:]+?)\s*:/i))) return m[1];                      // CUB "TO TRANSFER:<YOU> TO <PAYEE>:"
  if ((m = t.match(/neft:utr:[^:]*:[a-z]{4}0[a-z0-9]{6}:([^:]+?)\s*::/i))) return m[1];               // CUB "NEFT:UTR:...:<IFSC>:<PAYEE>::"
  if ((m = t.match(/neft\*[a-z0-9]+\*[a-z0-9]+\*\s*(.+?)[\s0-]*$/i))) return m[1];                 // SBI "NEFT*HDFC0000240*HDFCH...*ADITYA BIRLA 0"
  if ((m = t.match(/\bach\s*cr\s+\S+\s+\d+\s+(.+?)(?:\s+\d{6,})?$/i))) return m[1];            // SBI dividend "ACHCr HDFC0273 3000018137 TML DIV 30062026"
  if (/^cemtex/i.test(t) && (m = t.match(/\d([A-Z][A-Z .&]{3,})$/))) return m[1];                    // "...5298219802HINDALCO INDUSTRIES L"
  if (/\blad\b|loan\s+(repayment|settlement)\s*::/i.test(t) && !/^(mmt|upi)\//i.test(t)) return 'Loan against FD';
  if (/\brd\s+\d{9,}/i.test(t)) return 'RD instalment';                                             // CUB "EMI:: RD 5008..."
  if (/atm\s*card\s+amc|\bamc\b.*\*/i.test(t)) return 'Debit card annual fee';
  if (/charges?\b/i.test(t) && !/\bupi\//i.test(t)) return 'Bank charges';
  if ((m = t.match(/\*\s*([a-z][a-z0-9.&'-]*(?:\s[a-z][a-z0-9.&'-]*)?)/i)) && /\bpos\b|\becom\b|\bpyu\b/i.test(t)) return m[1].replace(/\s+[A-Z][a-z]+$/, '');  // "PYU*Flipkart Bengaluru"
  if ((m = t.match(/\bach\s*dr\s+\S+\s+\d+\s+(?:tp\s+ach\s+)?(.+)$/i))) return m[1];                              // SBI "ACHDr YESB00709 000011111 INDIAN CLEARIN"
  if ((m = t.match(/autopay~([^~]+)/i))) return m[1];                                                            // SBI "INB AutoPay~ICICIPrude~..."
  return '';
}

function parseNarration(text) {
  var t = String(text || '').replace(/\s+/g, ' ').trim().replace(/\s+\d{10,}\s+at\s+\d+\s+.*$/i, '');
  var refM = t.match(/(?:^|[^\d])(\d{12})(?!\d)/) || t.match(/\bref\D{0,5}(\d{9,})\b/i);
  var upi = detectUpi(t);
  var payee = narrationPayee_(t);
  // SBI wraps "WDL TFR"/"DEP TFR"/"DEBIT" in front of the UPI path, and splits words over lines.
  var core = t.replace(/^(?:(?:wdl|dep)\s+tfr|debit|credit|cemtex\s+dep|(?:to|by)(?:\s+(?:onl|int\s+transfer|transfer|atm))?)\s*:?\s*/i, '').replace(/\s+\d{10,}\s+at\s+\d+\s+.*$/i, '');
  var parts = payee ? [] : core.split(/[\/|~]|\s-\s|-(?=[A-Z]{3})/);
  // ICICI IMPS: "MMT/IMPS/<ref>/<remark>/<NAME>/<IFSC>" - the name comes after the remark.
  if (/^mmt\/imps\//i.test(t) && parts[4] && /[a-z]{2}/i.test(parts[4])) parts = [parts[4]];
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i].replace(/^(to|by)\s+transfer\s*-?\s*/i, '').trim();
    if (!p || p.indexOf('@') >= 0 || /^\d/.test(p) || !/[a-z]{2}/i.test(p) || NARRATION_NOISE.test(p)) continue;
    if ((p.match(/\d/g) || []).length >= 6) continue;            // ids like "CMS1234567890"
    if (p.length < 3) continue;
    payee = p.length > 60 ? p.slice(0, 60) : p;
    break;
  }
  if (!payee && upi) payee = upi;
  if (!payee) payee = t.slice(0, 60);
  return { payee: payee.trim(), upi: upi, ref: refM ? refM[1] : '', mode: narrationMode(t) };
}

/**
 * The transaction part of a bank alert email: drops the footer ("never share your OTP", disclaimers...)
 * so safety reminders are not mistaken for an OTP message, and keeps the first 800 characters.
 */
function emailCore(text) {
  var t = String(text || '').replace(/\s+/g, ' ').trim();
  var cut = t.search(/never share|do not share|don't share|please do not reply|this is a (system|computer)[- ]generated|disclaimer|to unsubscribe|for any (queries|clarification)|in case you have not|if you have not (done|made|authori[sz]ed)|if this transaction was not|call (us|our) (at|on)|warm regards|regards,|sincerely/i);
  if (cut > 40) t = t.slice(0, cut);
  return t.slice(0, 800);
}

/** Splits pasted text into separate messages (blank lines, or a new "ICICI Bank Acct..."-style start). */
function splitMessages(text) {
  return String(text || '').split(/\n\s*\n/).map(function (s) { return s.trim(); }).filter(Boolean);
}

/**
 * Returns {skip, reason} for messages to ignore, {ok:false, reason} when it looks like a payment
 * but could not be read, else {ok:true, type, amount, payee, upi, mode, bank, account, ref}.
 */
function parseMessage(text, sender) {
  var t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return { skip: true, reason: 'empty' };
  if (SKIP_RE.test(t)) return { skip: true, reason: 'not a completed payment (OTP, reminder, offer or failed)' };
  var type = detectType(t);
  if (!type) return { skip: true, reason: 'no debit/credit words' };
  var amount = detectAmount(t);
  if (!amount) return { ok: false, reason: 'could not find the amount' };
  var upi = detectUpi(t);
  var payee = /olr\s*adj/i.test(t) ? 'FD interest' : (detectPayee(t, type) || upi);
  return {
    ok: true, type: type, amount: amount, payee: payee, upi: upi,
    mode: detectMode(t), bank: detectBank(t, sender), account: detectAccount(t), ref: detectRef(t),
    balance: detectBalance(t)
  };
}

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function ruleMatches(keyword, hay) {
  var k = String(keyword || '').trim();
  if (!k) return false;
  return new RegExp('(^|[^a-z0-9])' + escapeRe(k) + '($|[^a-z0-9])', 'i').test(hay);
}

/**
 * rules: [{keyword, category, person, type}] in priority order (first match wins).
 * Looks at payee + UPI id first, then the whole message.
 */
function categorize(tx, rules, raw) {
  var hays = [(tx.payee || '') + ' ' + (tx.upi || ''), raw || ''];
  for (var h = 0; h < hays.length; h++) {
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      if (r.type && r.type !== tx.type) continue;
      if (ruleMatches(r.keyword, hays[h])) return { category: r.category, person: r.person || '' };
    }
  }
  if (tx.type === 'Credit') return { category: 'Received', person: '' };
  return { category: 'Uncategorised', person: '' };
}

if (typeof module !== 'undefined') {
  module.exports = { parseMessage: parseMessage, categorize: categorize, ruleMatches: ruleMatches, detectDate: detectDate, splitMessages: splitMessages, parseNarration: parseNarration, emailCore: emailCore,
    isBankSender: isBankSender, detectBalance: detectBalance };
}
