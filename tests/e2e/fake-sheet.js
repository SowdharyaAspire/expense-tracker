// A fake Google Sheet (Apps Script web app) with MADE-UP data, for end-to-end tests. Never real bank data.
// Records every request so tests can check what the app sent.
const URL = 'https://sheet.example.test/exec';
const KEY = 'testkey123';

const CATEGORIES = [
  ['Groceries', 'Expense', '🛒'], ['Online Food', 'Expense', '🍔'], ['Rent', 'Expense', '🏠'], ['Travel', 'Expense', '🚕'],
  ['Shopping', 'Expense', '🛍️'], ['Entertainment', 'Expense', '🎬'], ['Bills & Recharge', 'Expense', '💡'], ['Medicine', 'Expense', '💊'],
  ['For Others', 'Expense', '🤝'], ['Uncategorised', 'Expense', '❓'], ['Mutual Fund', 'Saving', '📈'], ['RD', 'Saving', '🏦'],
  ['Insurance', 'Saving', '🛡️'], ['Own Transfer', 'Transfer', '🔁'], ['FD Withdrawal', 'Transfer', '🏦'], ['Loan', 'Transfer', '🤲'],
  ['Salary', 'Income', '💼'], ['Interest', 'Income', '🪙'], ['Refund', 'Income', '💸'], ['Received', 'Income', '📥']
].map(([name, kind, emoji]) => ({ name, kind, emoji, budget: 0, tax: '' }));

function makeData() {
  const T = [];
  let n = 0;
  const add = (date, type, amount, category, payee, bank, mode, extra = {}) => T.push(Object.assign({
    id: 't' + (n++), date, time: '10:00', type, amount, category, payee, person: '', getBack: '', note: '', mode, bank,
    account: { AAA: '111', BBB: '222', CCC: '333' }[bank] || '', upi: '', ref: String(600000000000 + n), source: 'Statement', review: false, raw: '', tax: ''
  }, extra));
  // salary on the last working day: 30 Oct 2026 (Fri; 31 Oct is Sat), 30 Nov (Mon), 31 Dec (Thu)
  for (const [d, m] of [['2026-10-30', '10'], ['2026-11-30', '11'], ['2026-12-31', '12']]) add(d, 'Credit', 100000, 'Salary', 'ACME LTD', 'AAA', 'NEFT');
  for (const m of ['2026-11', '2026-12', '2027-01']) {
    add(m + '-01', 'Debit', 15000, 'Rent', 'LANDLORD', 'AAA', 'UPI');
    add(m + '-02', 'Debit', 4000, 'Mutual Fund', 'INDIAN CLEARIN', 'BBB', 'Auto-debit');
    add(m + '-02', 'Debit', 2000, 'Mutual Fund', 'INDIAN CLEARIN', 'BBB', 'Auto-debit');
    add(m + '-02', 'Debit', 2000, 'Mutual Fund', 'INDIAN CLEARIN', 'BBB', 'Auto-debit');
    add(m + '-03', 'Debit', 2500, 'Insurance', 'LIFE INS', 'BBB', 'Auto-debit');
    add(m + '-05', 'Debit', 20000, 'Own Transfer', 'Self transfer', 'AAA', 'IMPS');
    add(m + '-05', 'Credit', 20000, 'Own Transfer', 'Self transfer', 'BBB', 'IMPS');
    [[6, 420], [9, 180], [12, 650]].forEach(([d, a]) => add(m + '-' + String(d).padStart(2, '0'), 'Debit', a, 'Online Food', 'SWIGGY', 'AAA', 'UPI'));
    add(m + '-08', 'Debit', 1200, 'Groceries', 'DMART', 'CCC', 'Card');
    add(m + '-10', 'Debit', 300, 'Travel', 'METRO', 'AAA', 'UPI');
  }
  add('2026-11-28', 'Debit', 499, 'Entertainment', 'NETFLIX', 'CCC', 'UPI');
  add('2026-12-31', 'Debit', 499, 'Entertainment', 'NETFLIX', 'CCC', 'UPI');
  add('2026-12-15', 'Debit', 30000, 'Loan', 'FRIEND', 'AAA', 'UPI');
  add('2027-01-11', 'Credit', 10000, 'Loan', 'FRIEND', 'AAA', 'UPI');
  add('2027-01-12', 'Debit', 250, 'Uncategorised', 'SHOP X', 'AAA', 'UPI', { review: true, source: 'Email', ref: '' });
  return {
    transactions: T, categories: CATEGORIES, rules: [], unparsed: [], sheetUrl: '',
    settings: {
      salaryDay: 31, taxRegime: 'new',
      accounts: [{ bank: 'AAA', account: '111' }, { bank: 'BBB', account: '222' }, { bank: 'CCC', account: '333' }],
      balances: { AAA: { amount: 50000, date: '2026-12-31', source: 'statement' }, BBB: { amount: 30000, date: '2026-12-31', source: 'statement' }, CCC: { amount: 8000, date: '2026-12-31', source: 'statement' } },
      recurring: []
    }
  };
}

/** Installs the fake sheet on a Playwright page. Returns { data, calls }. */
async function installFakeSheet(page) {
  const db = makeData();
  const calls = [];
  await page.route(URL, async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    calls.push(body);
    let res = { ok: true };
    if (body.key !== KEY) res = { ok: false, error: 'Wrong key' };
    else if (body.action === 'data') res = Object.assign({ ok: true }, JSON.parse(JSON.stringify(db)));
    else if (body.action === 'add') { const tx = Object.assign({ source: 'Manual', ref: '' }, body.tx); db.transactions.push(tx); res = { ok: true, status: 'added', tx }; }
    else if (body.action === 'update') { const tx = db.transactions.find(t => t.id === body.id); Object.assign(tx, body.changes); res = { ok: true, status: 'updated', tx }; }
    else if (body.action === 'delete') { db.transactions = db.transactions.filter(t => t.id !== body.id); res = { ok: true, status: 'deleted' }; }
    else if (body.action === 'settings') {             // like the server: prefs merge key by key
      const { prefs, ...rest } = body.settings; Object.assign(db.settings, rest);
      if (prefs) { db.settings.prefs = db.settings.prefs || {}; for (const [k, v] of Object.entries(prefs)) { if (v === null) delete db.settings.prefs[k]; else db.settings.prefs[k] = v; } }
      res = { ok: true, status: 'saved', settings: db.settings }; }
    else if (body.action === 'categories') { db.categories = body.categories; res = { ok: true, status: 'saved' }; }
    else if (body.action === 'import') res = { ok: true, status: 'imported', added: body.rows.length, duplicates: 0, matchedManual: 0, balance: body.summary ? { difference: 0 } : null };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(res) });
  });
  await page.addInitScript(([url, key]) => {
    if (!localStorage.getItem('et-settings')) localStorage.setItem('et-settings', JSON.stringify({ url, key }));
  }, [URL, KEY]);
  return { db, calls };
}

module.exports = { installFakeSheet, makeData, URL, KEY };
