// Run: node tests/import.test.js
// Statement import against hand-entered payments, with the Google services faked (made-up data).
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const dir = path.join(__dirname, '../apps-script/');
function load() {
  const ctx = { module: { exports: {} }, console };
  vm.createContext(ctx);
  for (const f of ['Rules.gs', 'Parser.gs', 'Code.gs']) vm.runInContext(fs.readFileSync(dir + f, 'utf8'), ctx);
  return ctx;
}

function run(existing, rows, bank = 'SBI', account = '1234') {
  const ctx = load();
  const writes = [], appended = [];
  existing.forEach((e, i) => { e._row = i + 2; });
  ctx.readTxs_ = () => existing.map(e => Object.assign({}, e));
  ctx.readRules_ = () => [];
  ctx.readSettings_ = () => ({});
  ctx.log_ = () => {};
  let n = 0;
  ctx.newId_ = () => 'id' + (n++);
  ctx.Utilities = { formatDate: () => '2026-12-03 10:00:00' };
  ctx.sheet_ = () => ({
    getRange: (row) => ({ setValues: (v) => writes.push({ row, v: v[0] }) }),
    getLastRow: () => existing.length + 1
  });
  // capture new rows written in one block at the end
  const orig = ctx.sheet_;
  ctx.sheet_ = () => Object.assign(orig(), {
    getRange: (row, c, nrows) => ({ setValues: (v) => (nrows > 1 || row > existing.length + 1 ? appended.push(...v) : writes.push({ row, v: v[0] })) })
  });
  const res = ctx.importStatement_({ bank, account, rows });
  return { res, writes, appended, cols: ctx.TX_COLS };
}

let fails = 0;
const check = (cond, msg) => { if (!cond) { fails++; console.log('FAIL ' + msg); } };
const hand = (o) => Object.assign({ id: 'm', type: 'Debit', category: 'Online Food', payee: 'Tea', person: '', getBack: '',
  note: '', mode: 'UPI', bank: 'SBI', account: '', upi: '', ref: '', source: 'Manual', review: false, raw: '', time: '' }, o);
const row = (o) => Object.assign({ type: 'Debit', narration: 'UPI/DR/611111111111/TEA SHOP/YESB/x', ref: '' }, o);

// 1. logged the next morning (date one day later) -> matched, not added twice; category kept, bank details added
{
  const { res, writes, cols } = run([hand({ date: '2026-12-02', amount: 20 })],
                                    [row({ date: '2026-12-01', amount: 20 })]);
  check(res.added === 0 && res.matchedManual === 1, `next-day entry should match: ${JSON.stringify(res)}`);
  const w = writes[0] && writes[0].v;
  check(w && w[cols.indexOf('category')] === 'Online Food' && w[cols.indexOf('ref')] === '611111111111'
        && w[cols.indexOf('date')] === '2026-12-01' && w[cols.indexOf('account')] === '1234', 'matched entry keeps category, gets ref/account/date');
}
// 2. two identical payments on one day, only one logged by hand -> 1 matched, 1 added
{
  const { res } = run([hand({ date: '2026-12-01', amount: 20 })],
                      [row({ date: '2026-12-01', amount: 20 }),
                       row({ date: '2026-12-01', amount: 20, narration: 'UPI/DR/622222222222/TEA SHOP/YESB/x' })]);
  check(res.matchedManual === 1 && res.added === 1, `one-to-one: ${JSON.stringify(res)}`);
}
// 3. hand entry for ICICI must not swallow an SBI payment
{
  const { res } = run([hand({ date: '2026-12-01', amount: 20, bank: 'ICICI' })], [row({ date: '2026-12-01', amount: 20 })]);
  check(res.matchedManual === 0 && res.added === 1, `other bank must not match: ${JSON.stringify(res)}`);
}
// 4. cash entries never match statement rows; 3 days apart never matches
{
  const { res } = run([hand({ date: '2026-12-01', amount: 20, mode: 'Cash', bank: 'Cash' }),
                       hand({ date: '2026-11-27', amount: 20 })], [row({ date: '2026-12-01', amount: 20 })]);
  check(res.matchedManual === 0 && res.added === 1, `cash / far dates must not match: ${JSON.stringify(res)}`);
}
// 5. re-importing a statement row that already exists (same ref) is still a duplicate
{
  const { res } = run([hand({ date: '2026-12-01', amount: 20, source: 'Statement', ref: '611111111111', account: '1234' })],
                      [row({ date: '2026-12-01', amount: 20 })]);
  check(res.duplicates === 1 && res.added === 0, `same ref = duplicate: ${JSON.stringify(res)}`);
}
// 6. card payment from a bank email alert (no ref) posts 2 days later in the statement -> matched, not doubled
{
  const { res } = run([hand({ date: '2026-12-02', amount: 389, source: 'Email', mode: 'Card', bank: 'ICICI' })],
                      [row({ date: '2026-12-04', amount: 389, narration: 'VIN/SWIGGY/x' })], 'ICICI');
  check(res.matchedManual === 1 && res.added === 0, `card alert 2 days earlier should match: ${JSON.stringify(res)}`);
}
// 7. a hand entry 2 days off still does not match (only alerts get 3 days)
{
  const { res } = run([hand({ date: '2026-12-02', amount: 50 })], [row({ date: '2026-12-04', amount: 50 })]);
  check(res.matchedManual === 0 && res.added === 1, `hand entry 2 days off must not match: ${JSON.stringify(res)}`);
}
// 8. automatic monthly entry (source Auto) on the 2nd, bank debits on the 5th -> matched, not doubled
{
  const { res } = run([hand({ date: '2026-12-02', amount: 4000, source: 'Auto', mode: 'Auto-debit', category: 'Mutual Fund' })],
                      [row({ date: '2026-12-05', amount: 4000, narration: 'ACH DR INDIAN CLEARING CORP' })]);
  check(res.matchedManual === 1 && res.added === 0, `auto entry 3 days earlier should match: ${JSON.stringify(res)}`);
}
console.log(fails ? `${fails} check(s) failed` : 'all import checks pass');
process.exit(fails ? 1 : 0);
