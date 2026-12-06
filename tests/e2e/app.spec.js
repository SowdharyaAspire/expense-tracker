// End-to-end QA of the expense tracker against a fake sheet with made-up data.
// Run: npm run e2e
const { test, expect } = require('@playwright/test');
const { installFakeSheet } = require('./fake-sheet');

const NOW = '2027-01-15T10:00:00+05:30';
const num = s => Number(String(s).replace(/[^0-9.\-−]/g, '').replace('−', '-')) || 0;

// independent re-implementation of the rules the app must follow (so the test does not just mirror the app)
function lastWorkingDay(y, m) { for (let d = new Date(y, m, 0).getDate(); d > 0; d--) { const w = new Date(y, m - 1, d).getDay(); if (w && w < 6) return d; } }
function countsIn(t) {
  const [y, m, d] = t.date.split('-').map(Number);
  if (t.category === 'Salary' && t.type === 'Credit') {
    const lwd = lastWorkingDay(y, m);
    let before = lwd - 1; while ([0, 6].includes(new Date(y, m - 1, before).getDay())) before--;
    if (d >= before) { const n = new Date(y, m, 1); return n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0'); }
  }
  return t.date.slice(0, 7);
}

async function open(page, hash = '') {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|sheetjs/i.test(m.text())) errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  await page.clock.setFixedTime(new Date(NOW));
  const sheet = await installFakeSheet(page);
  await page.goto('/' + hash);
  await expect(page.locator('#banner')).toBeHidden();                       // connected, no "sample data" banner
  await expect.poll(() => sheet.calls.filter(c => c.action === 'data').length, { timeout: 20000 }).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  return Object.assign(sheet, { errors });
}
const tab = async (page, name) => {                 // tab bar for home/list/plan/wealth, in-app links for the rest
  const btn = page.locator(`.tabs [data-tab="${name}"]`);
  if (await btn.count()) await btn.click(); else await page.evaluate(n => window.goTab(n), name);
  await page.waitForTimeout(150);
};
async function listTotals(page) {
  const rows = page.locator('#list-body .tx');
  let out = 0, inn = 0;
  for (const a of await rows.locator('.amt').allTextContents()) { if (a.trim().startsWith('+')) inn += Math.abs(num(a)); else out += Math.abs(num(a)); }
  const strip = (await page.locator('.sumstrip b').allTextContents()).map(num);
  return { rows: await rows.count(), out: Math.round(out), inn: Math.round(inn), shownOut: Math.round(strip[0]), shownIn: Math.round(strip[1]) };
}

test('home: bank balances, Left in banks and its breakdown agree', async ({ page }) => {
  const s = await open(page);
  // expected balance per bank: statement balance + every entry after the statement date
  const exp = {};
  for (const [b, x] of Object.entries(s.db.settings.balances)) exp[b] = x.amount + s.db.transactions.filter(t => t.bank === b && t.date > x.date).reduce((a, t) => a + (t.type === 'Credit' ? t.amount : -t.amount), 0);
  const total = Object.values(exp).reduce((a, v) => a + v, 0);
  expect(num(await page.locator('.acct.total b').textContent())).toBe(total);
  for (const [b, v] of Object.entries(exp)) expect(num(await page.locator(`.acct[data-drill-bank="${b}"] b`).textContent())).toBe(v);
  await page.locator('[data-act="left-explain"]').click();
  const sheet = page.locator('#sheet-body');
  const vals = (await sheet.locator('section').first().locator('.flowrow b').allTextContents()).map(num);
  const last = vals.pop();
  expect(last).toBe(total);
  expect(Math.round(vals.reduce((a, v) => a + v, 0))).toBe(total);              // brought forward + movements = left
  expect(s.errors).toEqual([]);
});

test('salary on the last working day counts for the next month', async ({ page }) => {
  const s = await open(page, '#list');
  // January list holds the 31 Dec salary (marked) and not December's 30 Nov one
  await expect(page.locator('#list-body .tx', { hasText: 'ACME LTD' })).toHaveCount(1);
  await expect(page.locator('#list-body .tx', { hasText: 'ACME LTD' })).toContainText('counts for Jan 2027');
  await page.locator('[data-shift="-1"]').click();                         // December
  await expect(page.locator('#list-body .tx', { hasText: 'ACME LTD' })).toHaveCount(1);
  await expect(page.locator('.day-head', { hasText: 'Mon, 30 Nov' })).toHaveCount(1);
  await page.locator('[data-shift="-1"]').click();                         // November: 30 Oct (Fri; 31 Oct is Saturday)
  await expect(page.locator('.day-head', { hasText: '30 Oct' })).toHaveCount(1);
  expect(s.errors).toEqual([]);
});

test('payments totals = rows = reports tables, for every period and chip', async ({ page }) => {
  test.setTimeout(180000);   // many screens and chips; GitHub's machines are slower
  const s = await open(page);
  for (const period of ['month', 'year', 'fy', 'all']) {
    await tab(page, 'list');
    await page.locator(`[data-period="${period}"]`).click();
    const label = await page.locator('.periodnav strong').textContent();
    const want = s.db.transactions.filter(t => period === 'all' || (period === 'month' ? countsIn(t) === '2027-01'
      : period === 'year' ? countsIn(t).startsWith('2027') : countsIn(t) >= '2026-04' && countsIn(t) <= '2027-03'));
    const lt = await listTotals(page);
    expect(lt.rows, label + ' rows').toBe(want.length);
    expect(lt.shownOut, label + ' out').toBe(lt.out);
    expect(lt.shownIn, label + ' in').toBe(lt.inn);
    expect(lt.out).toBe(Math.round(want.filter(t => t.type === 'Debit').reduce((a, t) => a + t.amount, 0)));
    for (const chip of ['type:Debit', 'type:Credit', 'bank:AAA', 'bank:CCC']) {
      await page.locator(`[data-chip="${chip}"]`).click();
      const c = await listTotals(page);
      expect(c.shownOut, `${label} ${chip} out`).toBe(c.out);
      expect(c.shownIn, `${label} ${chip} in`).toBe(c.inn);
      await page.locator(`[data-chip="${chip}"]`).click();                 // toggle off
    }
    await tab(page, 'reports');
    const bankTot = (await page.locator('.card', { hasText: 'By bank account' }).locator('tr.tot td').allTextContents()).map(num);
    const modeTot = (await page.locator('.card', { hasText: 'By payment mode' }).locator('tr.tot td').allTextContents()).map(num);
    expect(bankTot[1], label + ' bank in').toBe(lt.inn);
    expect(bankTot[2], label + ' bank out').toBe(lt.out);
    expect(modeTot[1], label + ' mode entries').toBe(lt.rows);
    expect(modeTot[2], label + ' mode out').toBe(lt.out);
  }
  expect(s.errors).toEqual([]);
});

test('filters: chips, More sheet, visible removable filter, search keeps the keyboard', async ({ page }) => {
  const s = await open(page, '#list');
  await page.locator('[data-act="filters"]').click();
  await page.locator('#ff-category').selectOption('Online Food');
  await page.locator('#ff-apply').click();
  await expect(page.locator('.active-filters')).toContainText('Online Food');
  const cats = await page.locator('#list-body .tx .cat').allTextContents();
  expect(cats.length).toBe(3);
  expect(new Set(cats)).toEqual(new Set(['Online Food']));
  await page.locator('[data-clear="category"]').click();
  await expect(page.locator('.active-filters')).toHaveCount(0);
  const input = page.locator('[data-search]');
  await input.fill('metro');
  await page.waitForTimeout(400);
  await expect(page.locator('#list-body .tx')).toHaveCount(1);
  expect(await input.evaluate(el => el === document.activeElement)).toBe(true);   // same box, still focused
  expect(s.errors).toEqual([]);
});

test('add, edit, sort and delete a payment are sent to the sheet', async ({ page }) => {
  const s = await open(page);
  await page.locator('.tabs [data-tab="add"]').click();
  await page.locator('#f-amount').fill('123.50');
  await page.locator('#f-payee').fill('TEA STALL');
  await page.locator('#f-cats [data-cat="Online Food"]').click();
  await page.locator('#f-bank').selectOption('CCC');
  await page.locator('#f-save').click();
  await expect.poll(() => s.calls.find(c => c.action === 'add')).toBeTruthy();
  const add = s.calls.find(c => c.action === 'add').tx;
  expect([add.amount, add.payee, add.category, add.bank, add.date]).toEqual([123.5, 'TEA STALL', 'Online Food', 'CCC', '2027-01-15']);
  await tab(page, 'list');
  const row = page.locator('#list-body .tx', { hasText: 'TEA STALL' });
  await expect(row).toHaveCount(1);
  await row.click();
  await page.locator('#f-cats [data-cat="Groceries"]').click();
  await page.locator('#f-save').click();
  await expect.poll(() => s.calls.find(c => c.action === 'update')?.changes.category).toBe('Groceries');
  // needs-category review
  await tab(page, 'home');
  await page.locator('[data-act="review"]').click();
  await page.locator('#f-cats [data-cat="Shopping"]').click();
  await page.locator('#f-save').click();
  await expect.poll(() => s.calls.filter(c => c.action === 'update').length).toBe(2);
  expect(s.calls.filter(c => c.action === 'update')[1].changes.review).toBe(false);
  // delete
  await tab(page, 'list');
  await page.locator('#list-body .tx', { hasText: 'TEA STALL' }).click();
  await page.locator('#f-delete').click();
  await expect.poll(() => s.calls.some(c => c.action === 'delete')).toBe(true);
  await expect(page.locator('#list-body .tx', { hasText: 'TEA STALL' })).toHaveCount(0);
  expect(s.errors).toEqual([]);
});

test('insights: chart draws, legend toggles, donut and budgets', async ({ page }) => {
  const s = await open(page);
  await tab(page, 'insights');
  await expect(page.locator('#tv canvas').first()).toBeVisible();
  const lg = page.locator('#tv-legend [data-line]').first();
  const before = await lg.getAttribute('aria-pressed');
  await lg.click();
  await expect(page.locator('#tv-legend [data-line]').first()).toHaveAttribute('aria-pressed', before === 'true' ? 'false' : 'true');
  await expect(page.locator('#ch-donut')).toBeVisible();
  await expect(page.locator('.budget-row').first()).toBeVisible();
  await page.locator('[data-tf="month"]').click();
  await expect(page.locator('#tv-sub')).toHaveText('Monthly');
  expect(s.errors).toEqual([]);
});

test('home chart: tapping a month explains it', async ({ page }) => {
  const s = await open(page);
  const hits = page.locator('#ch-flow .hit');
  expect(await hits.count()).toBeGreaterThanOrEqual(3);
  await hits.nth(await hits.count() - 2).click({ force: true });
  await expect(page.locator('#ch-flow [data-readout]')).toContainText('December 2026');
  await expect(page.locator('#ch-flow [data-readout]')).toContainText('income ₹1,00,000');
  expect(s.errors).toEqual([]);
});

test('settings: bank account and auto-debit are saved', async ({ page }) => {
  const s = await open(page);
  await page.locator('[data-tab-go="settings"]').first().click();
  await page.locator('#acct-bank').fill('DDD');
  await page.locator('#acct-no').fill('4444');
  await page.locator('#acct-amt').fill('2500');
  await page.locator('[data-act="acct-add"]').click();
  await expect.poll(() => s.calls.find(c => c.action === 'settings' && c.settings.accounts)?.settings.accounts.length).toBe(4);
  await page.locator('#rec-name').fill('Gym');
  await page.locator('#rec-amt').fill('999');
  await page.locator('#rec-day').fill('5');
  await page.locator('[data-act="rec-add"]').click();
  await expect.poll(() => s.calls.find(c => c.action === 'settings' && c.settings.recurring)?.settings.recurring[0].amount).toBe(999);
  await expect(page.locator('#recurring')).toContainText('Gym');
  await tab(page, 'home');
  await expect(page.locator('.acct[data-drill-bank="DDD"]')).toContainText('₹2,500');
  expect(s.errors).toEqual([]);
});

test('statement import sends rows and the balance summary', async ({ page }) => {
  const s = await open(page);
  await page.locator('[data-tab-go="settings"]').first().click();
  await page.locator('#imp-bank').selectOption('AAA');
  const csv = 'Txn Date,Description,Debit,Credit,Balance\n01-02-2027,UPI/DR/1/SHOP/x,100.00,,49900.00\n02-02-2027,NEFT CR SALARY,,500.00,50400.00\n';
  await page.locator('#imp-file').setInputFiles({ name: 'made-up.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.locator('#imp-go')).toHaveText('Import 2 transactions', { timeout: 20000 });
  await page.locator('#imp-go').click();
  await expect.poll(() => s.calls.find(c => c.action === 'import')).toBeTruthy();
  const imp = s.calls.find(c => c.action === 'import');
  expect(imp.rows.length).toBe(2);
  expect(imp.summary).toEqual({ from: '2027-02-01', to: '2027-02-02', opening: 50000, closing: 50400 });
  await expect(page.locator('#toast')).toContainText('Balance matches');
  expect(s.errors).toEqual([]);
});

test('@visual every screen fits the phone and renders', async ({ page }, info) => {
  const s = await open(page);
  for (const t of ['home', 'list', 'plan', 'wealth', 'insights', 'reports', 'settings']) {
    if (t === 'settings') await page.locator('[data-tab-go="settings"]').first().click(); else await tab(page, t);
    await page.waitForTimeout(400);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(over, t + ' horizontal overflow').toBeLessThanOrEqual(0);
    await page.screenshot({ path: info.outputPath(`${info.project.name}-${t}.png`), fullPage: true });
  }
  expect(s.errors).toEqual([]);
});

test('insights: a normal month raises no alarms; a real overspend does', async ({ page }) => {
  const s = await open(page);
  await tab(page, 'insights');
  await expect(page.locator('.ins-summary .crit b')).toHaveText('0');          // rent on the 1st, SIPs on the 2nd = usual
  await expect(page.locator('.budget-row .status.warn, .budget-row .status.crit')).toHaveCount(0);
  await page.locator('.tabs [data-tab="add"]').click();
  await page.locator('#f-amount').fill('5000');
  await page.locator('#f-payee').fill('PARTY ORDER');
  await page.locator('#f-cats [data-cat="Online Food"]').click();
  await page.locator('#f-save').click();
  await tab(page, 'insights');
  await expect(page.locator('.insight', { hasText: 'Online Food' }).first()).toBeVisible();
  expect(Number(await page.locator('.ins-summary .crit b').textContent())).toBeGreaterThan(0);
  expect(s.errors).toEqual([]);
});

test('redesign: safe to spend, quick add, accounts, coming up', async ({ page }) => {
  const s = await open(page);
  await expect(page.locator('.hero2 .h2-big')).toContainText('₹');
  await page.locator('.quick input').fill('250 swiggy CCC');
  await page.locator('.quick .q-go').click();
  await expect.poll(() => s.calls.find(c => c.action === 'add')?.tx).toMatchObject({ amount: 250, payee: 'Swiggy', bank: 'CCC', category: 'Online Food' });
  await page.locator('.quick input').fill('+5000 freelance AAA');
  await page.locator('.quick .q-go').click();
  await expect.poll(() => s.calls.filter(c => c.action === 'add').length).toBe(2);
  expect(s.calls.filter(c => c.action === 'add')[1].tx.type).toBe('Credit');
  await expect(page.locator('.acct.total')).toBeVisible();
  await page.locator('[data-act="safe-explain"]').click();
  await expect(page.locator('#sheet-body')).toContainText('Safe to spend per day');
  expect(s.errors).toEqual([]);
});

test('plan: cash-flow calendar, afford check, goal and yearly expense saved as prefs', async ({ page }) => {
  const s = await open(page);
  await tab(page, 'plan');
  await expect(page.locator('#cashflow')).toContainText('Salary (expected)');     // 29 Jan 2027 is the last working day
  await page.locator('[data-afford] input').fill('15000');
  await page.locator('[data-afford] .btn').click();
  await expect(page.locator('#afford-out .verdict')).toBeVisible();
  await page.locator('[data-act="goal-add"]').click();
  await page.locator('#sf-name').fill('Emergency fund');
  await page.locator('#sf-target').fill('200000');
  await page.locator('#sf-save').click();
  await expect.poll(() => s.calls.find(c => c.action === 'settings' && c.settings.prefs?.goals)?.settings.prefs.goals[0].target).toBe(200000);
  await page.locator('[data-act="annual-add"]').click();
  await page.locator('#sf-name').fill('Car insurance');
  await page.locator('#sf-amount').fill('12000');
  await page.locator('#sf-save').click();
  await expect(page.locator('.card', { hasText: 'Yearly expenses' })).toContainText('Set aside ₹1,000 a month');
  expect(s.db.transactions.length).toBeGreaterThan(40);                            // no transaction was touched
  expect(s.errors).toEqual([]);
});

test('wealth: net worth = banks + invested + lent - owed, split bill and link stored in prefs', async ({ page }) => {
  const s = await open(page);
  await tab(page, 'wealth');
  const nw = await page.evaluate(() => netWorthAt());
  expect(nw.total).toBe(nw.banks + nw.invested + nw.lent - nw.owe + nw.other);
  expect(nw.lent).toBe(20000);                                     // lent 30,000 to FRIEND, 10,000 came back
  expect(num(await page.locator('.hero2.wealth .h2-big').textContent())).toBe(Math.round(nw.total));
  await expect(page.locator('.card', { hasText: 'Loans and people' })).toContainText('FRIEND');
  await page.locator('.tabs [data-tab="add"]').click();
  await page.locator('#f-amount').fill('900');
  await page.locator('#f-payee').fill('DINNER');
  await page.locator('#f-cats [data-cat="Online Food"]').click();
  await page.locator('#f-split').fill('Ravi, Meena');
  await page.locator('#f-link').fill('https://drive.google.com/x');
  await page.locator('#f-save').click();
  await expect.poll(() => s.db.settings.prefs?.splits && Object.values(s.db.settings.prefs.splits)[0]?.each).toBe(300);
  expect(Object.values(s.db.settings.prefs.links)[0]).toBe('https://drive.google.com/x');
  await tab(page, 'wealth');
  await expect(page.locator('.card', { hasText: 'From split bills' })).toContainText('Meena');
  expect(s.errors).toEqual([]);
});
