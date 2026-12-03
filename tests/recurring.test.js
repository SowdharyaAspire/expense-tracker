// Run: node tests/recurring.test.js
// Monthly auto-debits: added on their day, never twice, two equal SIPs both added (made-up data).
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function run(today, recurring, existing) {
  const RealDate = Date;
  class FakeDate extends RealDate { constructor(...a) { super(...(a.length ? a : [today + 'T21:00:00+05:30'])); } }
  const ctx = { module: { exports: {} }, console, Date: FakeDate, Math, JSON, String, Number, Object };
  vm.createContext(ctx);
  const dir = path.join(__dirname, '../apps-script/');
  for (const f of ['Rules.gs', 'Parser.gs', 'Code.gs']) vm.runInContext(fs.readFileSync(dir + f, 'utf8'), ctx);
  const added = [];
  const pad = n => String(n).padStart(2, '0');
  ctx.Utilities = { formatDate: (d, tz, f) => { const x = new RealDate(d.getTime() + 330 * 60000); const day = x.getUTCFullYear() + '-' + pad(x.getUTCMonth() + 1) + '-' + pad(x.getUTCDate()); return f === 'yyyy-MM-dd' ? day : day + ' 00:00:00'; } };
  ctx.readSettings_ = () => ({ recurring });
  ctx.readTxs_ = () => existing.map(e => Object.assign({}, e));
  ctx.sheet_ = () => ({ appendRow: row => added.push(row) });
  ctx.log_ = () => {};
  let n = 0; ctx.newId_ = () => 'n' + (n++);
  const count = ctx.addRecurring_();
  return { count, added: added.map(r => ({ date: r[ctx.TX_COLS.indexOf('date')], amount: r[ctx.TX_COLS.indexOf('amount')], source: r[ctx.TX_COLS.indexOf('source')] })) };
}

let fails = 0;
const check = (c, m) => { if (!c) { fails++; console.log('FAIL ' + m); } };
const R = (o) => Object.assign({ id: 'r', name: 'SIP', amount: 2000, day: 2, bank: 'SBI', category: 'Mutual Fund', since: '2026-12-01', active: true }, o);
const T = (o) => Object.assign({ id: 'x', type: 'Debit', bank: 'SBI', amount: 2000, date: '2027-01-02', source: 'Statement' }, o);

// due today, nothing there -> added once, dated the due day
{ const r = run('2027-01-02', [R({})], []); check(r.count === 1 && r.added[0].date === '2027-01-02' && r.added[0].source === 'Auto', 'due today: ' + JSON.stringify(r)); }
// already there (bank took it a day later, came in by statement) -> not added
{ const r = run('2027-01-04', [R({})], [T({ date: '2027-01-03' })]); check(r.count === 0, 'already there: ' + JSON.stringify(r)); }
// two equal SIPs, one already there -> only the other is added
{ const r = run('2027-01-02', [R({ id: 'a' }), R({ id: 'b' })], [T({})]); check(r.count === 1, 'two equal SIPs: ' + JSON.stringify(r)); }
// not due yet / before it was set up -> nothing
{ const r = run('2027-01-01', [R({})], []); check(r.count === 0, 'not due yet: ' + JSON.stringify(r)); }
{ const r = run('2026-12-03', [R({ since: '2026-12-04' })], []); check(r.count === 0, 'before set-up: ' + JSON.stringify(r)); }
// missed run: due 2 days ago and still missing -> added with the due date
{ const r = run('2027-01-04', [R({})], []); check(r.count === 1 && r.added[0].date === '2027-01-02', 'catch-up: ' + JSON.stringify(r)); }
// day 31 in a 30-day month -> last day
{ const r = run('2027-04-30', [R({ day: 31 })], []); check(r.count === 1 && r.added[0].date === '2027-04-30', 'day 31: ' + JSON.stringify(r)); }
// running twice the same evening adds nothing the second time
{ const first = run('2027-01-02', [R({})], []);
  const r = run('2027-01-02', [R({})], [T({ source: 'Auto' })]); check(first.count === 1 && r.count === 0, 'second run: ' + JSON.stringify(r)); }
console.log(fails ? `${fails} check(s) failed` : 'all auto-debit checks pass');
process.exit(fails ? 1 : 0);
