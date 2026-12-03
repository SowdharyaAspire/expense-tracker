// Run: node tests/parser.test.js
// The SMS below follow the usual ICICI / SBI / CUB formats; replace or add real ones (numbers masked).
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ctx = { module: { exports: {} } };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script/Parser.gs'), 'utf8'), ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script/Rules.gs'), 'utf8'), ctx);
const { parseMessage, categorize, detectDate, splitMessages, parseNarration, emailCore, isBankSender } = ctx.module.exports;
const rules = ctx.DEFAULT_RULES.map(r => ({ keyword: r[0], category: r[1], type: r[2] || 'Debit' }));

const cases = [
  {
    name: 'Real CUB transfer debit (format of a real alert, details changed, 2026-12-01)',
    sender: 'JD-CUBANK-S',
    text: 'Savings No XXXXXXXX42 debited with INR 25000.00 towards TO TRANSFER:PRIYADARSHINI TO MEENAKSHI: SB 50012345678901 on 01-DEC-2026.Avl Bal 10000.00',
    want: { type: 'Debit', amount: 25000, payee: 'MEENAKSHI', bank: 'CUB', account: '42', category: 'Uncategorised' }
  },
  {
    name: 'CUB FD interest credit (format of a real alert, details changed, 2026-12-01)',
    sender: 'JD-CUBANK-S',
    text: 'Savings No XXXXXXXX42 credited with INR 106.90 towards BY CREDIT:UPIMI_OLR ADJ_633333333333_28-11-2026:00655 on 01-DEC-2026.Avl Bal 10106.90',
    want: { type: 'Credit', amount: 106.9, bank: 'CUB', account: '42', ref: '633333333333', payee: 'FD interest', category: 'Interest' }
  },
  {
    name: 'Real ICICI debit to a person (format of a real alert, details changed, 2026-12-01)',
    sender: 'AX-ICICIT-S',
    text: 'ICICI Bank Acct XX123 debited for Rs 133.00 on 01-Dec-26; RAVI KUMAR S credited. UPI:611111111111. Call 18002662 for dispute. SMS BLOCK 546 to 9215676766',
    want: { type: 'Debit', amount: 133, payee: 'RAVI KUMAR S', bank: 'ICICI', account: '123', ref: '611111111111', mode: 'UPI', category: 'Uncategorised' }
  },
  {
    name: 'Real ICICI debit to Zomato (format of a real alert, details changed, 2026-12-01)',
    sender: 'AX-ICICIT-S',
    text: 'ICICI Bank Acct XX123 debited for Rs 383.41 on 01-Dec-26; ZOMATO LIMITED credited. UPI:622222222222. Call 18002662 for dispute. SMS BLOCK 546 to 9215676766',
    want: { type: 'Debit', amount: 383.41, payee: 'ZOMATO LIMITED', bank: 'ICICI', account: '123', category: 'Online Food' }
  },
  {
    name: 'ICICI UPI debit',
    sender: 'JD-ICICIT-S',
    text: 'ICICI Bank Acct XX123 debited for Rs 450.00 on 01-Dec-26; SWIGGY credited. UPI:433512345678. Call 18002662 for dispute. SMS BLOCK 123 to 9215676766.',
    want: { type: 'Debit', amount: 450, payee: 'SWIGGY', bank: 'ICICI', account: '123', ref: '433512345678', mode: 'UPI', category: 'Online Food' }
  },
  {
    name: 'ICICI UPI credit',
    sender: 'AX-ICICIT-S',
    text: 'Dear Customer, Acct XX123 is credited with Rs 2,500.00 on 01-Dec-26 from PRIYA K. UPI:433599998888-ICICI Bank.',
    want: { type: 'Credit', amount: 2500, payee: 'PRIYA K', bank: 'ICICI', ref: '433599998888', category: 'Received' }
  },
  {
    name: 'ICICI credit card spend',
    sender: 'VM-ICICIT',
    text: 'INR 1,299.00 spent using ICICI Bank Card XX4321 on 01-Dec-26 on AMAZON PAY IN. Avl Limit: INR 45,000.00. If not you, call 1800 2662/SMS BLOCK 4321 to 9215676766',
    want: { type: 'Debit', amount: 1299, bank: 'ICICI', account: '4321', mode: 'Card', category: 'Shopping' }
  },
  {
    name: 'SBI UPI debit',
    sender: 'AD-SBIUPI-S',
    text: 'Dear UPI user A/C X1234 debited by 120.0 on date 01Dec26 trf to RAPIDO Refno 433500001111. If not u? call 1800111109. -SBI',
    want: { type: 'Debit', amount: 120, payee: 'RAPIDO', bank: 'SBI', account: '1234', ref: '433500001111', category: 'Travel' }
  },
  {
    name: 'SBI UPI credit',
    sender: 'BZ-SBIUPI-S',
    text: 'Dear SBI UPI User, ur A/cX1234 credited by Rs500 on 01Dec26 by (Ref no 433522223333)',
    want: { type: 'Credit', amount: 500, bank: 'SBI', account: '1234', ref: '433522223333' }
  },
  {
    name: 'SBI NACH mutual fund SIP',
    sender: 'VM-SBIINB',
    text: 'Your a/c no. XXXXXXXX1234 is debited for Rs.5000.00 on 05-12-2026 by NACH towards ICCL MUTUAL FUND (Avl Bal Rs.20,000.00) -SBI',
    want: { type: 'Debit', amount: 5000, bank: 'SBI', mode: 'Auto-debit', category: 'Mutual Fund' }
  },
  {
    name: 'CUB UPI debit',
    sender: 'VK-CUBANK',
    text: 'Your A/c XXXXXX5678 is debited for Rs.860.00 on 01-12-2026 towards UPI/433577778888/BIGBASKET. Avl Bal Rs.12,345.67 - City Union Bank',
    want: { type: 'Debit', amount: 860, bank: 'CUB', account: '5678', ref: '433577778888', mode: 'UPI', category: 'Groceries' }
  },
  {
    name: 'CUB RD instalment',
    sender: 'VK-CUBANK',
    text: 'Rs.2000.00 debited from your A/c XXXX5678 on 03-12-2026 towards RD installment A/c XXXX9012. - CUB',
    want: { type: 'Debit', amount: 2000, bank: 'CUB', category: 'RD' }
  },
  {
    name: 'Pharmacy by UPI to a VPA',
    sender: 'JD-ICICIT-S',
    text: 'ICICI Bank Acct XX123 debited for Rs 312.50 on 02-Dec-26; APOLLO PHARMACY credited. UPI:433511112222.',
    want: { type: 'Debit', amount: 312.5, payee: 'APOLLO PHARMACY', category: 'Medicine' }
  },
  {
    name: 'Refund',
    sender: 'JD-ICICIT-S',
    text: 'Dear Customer, your ICICI Bank Acct XX123 has been credited with INR 199.00 on 02-Dec-26 towards refund from ZOMATO.',
    want: { type: 'Credit', amount: 199, category: 'Refund' }
  }
];

const skips = [
  'Your OTP for transaction of Rs 450.00 at SWIGGY is 123456. Do not share it with anyone. -ICICI Bank',
  'Rs 999 will be debited from your account on 05-Dec for your SIP. -SBI',
  'Your transaction of Rs 450 at SWIGGY has been declined due to insufficient balance.',
  'Your credit card bill of Rs 4,500 is due on 10-Dec-26. Pay now.'
];

let fails = 0;
const dates = [['debited for Rs 133.00 on 01-Dec-26; X credited', '2026-12-01'], ['A/C X1234 debited by 120.0 on date 01Dec26 trf to', '2026-12-01'],
  ['debited for Rs.860.00 on 01-12-2026 towards', '2026-12-01'], ['on 5/1/26 at', '2026-01-05'], ['UPI:611111111111 only', '']];
for (const [t, want] of dates) {
  if (detectDate(t) !== want) { fails++; console.log(`FAIL date "${t}" -> ${detectDate(t)}, want ${want}`); }
}
// Statement descriptions (typical layouts; replace with real ones when samples arrive)
const narrations = [
  ['UPI/RAVI KUMAR S/ravi@okaxis/Payment/ICICI Bank/611111111111/ICI0a1b2c', { payee: 'RAVI KUMAR S', ref: '611111111111', mode: 'UPI' }],
  ['UPI/ZOMATO LIMITED/zomato.payu@hdfcbank/UPI/HDFC BANK/622222222222', { payee: 'ZOMATO LIMITED', ref: '622222222222' }],
  ['TO TRANSFER-UPI/DR/433500001111/RAPIDO /YESB/rapido.rzp@ok/UPI--', { payee: 'RAPIDO', ref: '433500001111', mode: 'UPI' }],
  ['BY TRANSFER-NEFT*HDFC0000001*N123456789*ACME TECH PVT--', { mode: 'NEFT' }],
  ['ATM WDL/CHENNAI/123456', { mode: 'ATM' }],
  // SBI statement "Details" formats (details changed)
  [' WDL TFR   INB AutoPay~ICICIPrude~SB111111XAA1\n O00AAAAA   0099000000000 AT 00994 ACB TOWN', { payee: 'ICICIPrude', mode: 'Auto-debit' }],
  [' DEBIT   ACHDr YESB00709\n 000011111 INDIAN CLEARIN', { payee: 'INDIAN CLEARIN', mode: 'Auto-debit' }],
  [' DEP TFR   UPI/CR/611111111111/PRIYA KU/ICIC/priya\n kumar/lapt   0097000000000 AT 00994 ACB TOWN', { payee: 'PRIYA KU', ref: '611111111111', mode: 'UPI' }],
  [' POS ATM PURCH   OTHPG 012345    \n   PYU*Flipkart          Bengaluru', { payee: 'Flipkart', mode: 'Card' }],
  [' DEBIT   ACHDr ICIC00261\n 000001111 TP ACH BAJAJ L', { payee: 'BAJAJ L', mode: 'Auto-debit' }],
  [' ATM WDL   ATM CASH 9886      \n    SBI TOWN CASHPOINT CITY', { payee: 'ATM cash withdrawal', mode: 'ATM' }],
  // ICICI statement line formats (details changed)
  ['CMS/ CMS1234567890/EXAMPLE SOFTWARE PVT LTD', { payee: 'EXAMPLE SOFTWARE PVT LTD' }],
  ['MMT/IMPS/644444444444/Monthly savings/PRIYA/CIUB0000999', { payee: 'PRIYA', ref: '644444444444', mode: 'IMPS' }],
  ['UPI/ZOMATO LIM/XXabcd@ptybl/Zomato Pay/YES BANK L/622222222222/PYTM0000000000000000000XXXXXXXXXXXX', { payee: 'ZOMATO LIM', ref: '622222222222', mode: 'UPI' }],
  ['UPI/IRCTC Tick/XX0000@pineaxi/Pay via Pi/AXIS BANK/655555555555/ICI00000000000000000000000000000000', { payee: 'IRCTC Tick', ref: '655555555555' }]
];
for (const [n, want] of narrations) {
  const got = parseNarration(n);
  for (const [k, v] of Object.entries(want)) {
    if (got[k] !== v) { fails++; console.log(`FAIL narration "${n}": ${k} = ${JSON.stringify(got[k])}, want ${JSON.stringify(v)}`); }
  }
}
if (splitMessages(['a debited', '', ' b credited ', '', '', ''].join('\n')).length !== 2) { fails++; console.log('FAIL splitMessages'); }

// Email alerts: only real bank senders are read (Gmail's from: search is loose)
for (const [from, want] of [['ICICI Bank <alert@icicibank.com>', true], ['noreply@sbi.bank.in', true],
  ['Alerts <alerts@axisbank.com>', true], ['x@inconf.in', false], ['hr@example-company.com', false],
  ['a@notreallyicicibank.com', false], ['someone@gmail.com', false]]) {
  if (isBankSender(from) !== want) { fails++; console.log(`FAIL isBankSender ${from}`); }
}
// ICICI debit-card alert email (format of a real alert, details changed)
{
  const mail = 'Dear Customer, Greetings from ICICI Bank. A purchase of Rs. 389.00 has been made using your Debit Card ' +
    'linked to ICICI Bank Account XX123 on 02-Dec-26. Info: VIN*Swiggy . The Available Balance in your account is Rs. 1,000.00.';
  const p = parseMessage(emailCore(mail), 'alert@icicibank.com');
  const got = [p.type, p.amount, p.payee, p.mode, p.bank].join('|');
  if (got !== 'Debit|389|Swiggy|Card|ICICI') { fails++; console.log('FAIL ICICI card email: ' + got); }
}
for (const c of cases) {
  const p = parseMessage(c.text, c.sender);
  const got = Object.assign({}, p, p.ok ? categorize(p, rules, c.text) : {});
  for (const [k, v] of Object.entries(c.want)) {
    try { assert.strictEqual(got[k], v); }
    catch (e) { fails++; console.log(`FAIL ${c.name}: ${k} = ${JSON.stringify(got[k])}, want ${JSON.stringify(v)}`); }
  }
}
for (const s of skips) {
  const p = parseMessage(s, '');
  if (!p.skip) { fails++; console.log('FAIL should skip: ' + s); }
}
console.log(fails ? `${fails} check(s) failed` : `all ${cases.length + skips.length} cases pass`);
process.exit(fails ? 1 : 0);
