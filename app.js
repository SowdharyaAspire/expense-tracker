'use strict';
/* Expense tracker - iPhone home-screen web app. Data lives in your Google Sheet (Apps Script API). */

const LS = { settings: 'et-settings', data: 'et-data', outbox: 'et-outbox' };
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const MODES = ['UPI', 'Card', 'Cash', 'Auto-debit', 'NEFT', 'IMPS', 'ATM', 'Other'];
const DEFAULT_ACCOUNTS = [{ bank: 'ICICI', account: '' }, { bank: 'SBI', account: '' }, { bank: 'CUB', account: '' }];
/** The owner's bank accounts (Settings → Bank accounts); falls back to the banks seen in the data. */
function accounts() {
  const a = state.data?.settings?.accounts;
  if (a && a.length) return a;
  const seen = [...new Set((state.data?.transactions || []).map(t => t.bank).filter(b => b && b !== 'Cash' && b !== 'Other'))];
  return seen.length ? seen.map(bank => ({ bank, account: '' })) : DEFAULT_ACCOUNTS;
}
function bankNames() { return [...new Set(accounts().map(a => a.bank))]; }

// Deductions (old tax regime). newAct = section in the Income-tax Act, 2025 (in force from 1 Apr 2026), where confirmed.
// Limits are the usual yearly caps; check current rules or a tax advisor before filing.
const TAX_SECTIONS = [
  { id: '80C', name: '80C: LIC/PLI premium, PPF, ELSS, tax-saver FD, tuition fees', newAct: 'Sec 123', limit: 150000, side: 'Debit' },
  { id: '80CCD(1B)', name: '80CCD(1B): your own NPS (extra)', newAct: 'Sec 124', limit: 50000, side: 'Debit' },
  { id: '80D', name: '80D: health insurance', newAct: 'Sec 126', limit: 25000, side: 'Debit', note: 'Higher for senior citizens; parents get a separate limit' },
  { id: '80G', name: '80G: donations', limit: 0, side: 'Debit' },
  { id: '80E', name: '80E: education loan interest', limit: 0, side: 'Debit' },
  { id: '24(b)', name: '24(b): home loan interest', limit: 200000, side: 'Debit' },
  { id: 'HRA', name: 'HRA: rent paid (keep rent receipts)', limit: 0, side: 'Debit' },
  { id: '80TTA', name: '80TTA: savings account interest', limit: 10000, side: 'Credit' }
];
function taxOf(t) { return t.tax === 'none' ? '' : (t.tax || catInfo(t.category).tax || ''); }
function fyOf(date) { const y = +date.slice(0, 4), m = +date.slice(5, 7); const s = m >= 4 ? y : y - 1; return s + '-' + String(s + 1).slice(2); }

const state = {
  tab: 'home',
  month: monthKey(new Date()),
  period: 'month',
  filters: { q: '', type: '', category: '', bank: '', mode: '', person: '', day: '', transfers: true },
  tf: 'day',
  data: load(LS.data) || null,
  settings: load(LS.settings) || {},
  selectedBar: null,
  loading: false
};

// ------------------------------------------------------------ utils

function load(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
function save(k, v) { localStorage.setItem(k, JSON.stringify(v)); }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function inr(n, dec) {
  const v = Math.abs(Number(n) || 0);
  return '₹' + v.toLocaleString('en-IN', { minimumFractionDigits: dec ? 2 : 0, maximumFractionDigits: dec ? 2 : 0 });
}
function pad(n) { return String(n).padStart(2, '0'); }
function monthKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1); }
function todayStr() { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function nowTime() { const d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
function monthName(key, short) {
  const [y, m] = key.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: short ? 'short' : 'long', year: 'numeric' });
}
function shiftMonth(key, by) { const [y, m] = key.split('-').map(Number); return monthKey(new Date(y, m - 1 + by, 1)); }
function dayLabel(date) {
  if (date === todayStr()) return 'Today';
  const y = new Date(); y.setDate(y.getDate() - 1);
  if (date === monthKey(y) + '-' + pad(y.getDate())) return 'Yesterday';
  const [Y, M, D] = date.split('-').map(Number);
  return new Date(Y, M - 1, D).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
}
function sum(list) { return list.reduce((s, t) => s + (Number(t.amount) || 0), 0); }
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 2600);
}
function newId() { return 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

// ------------------------------------------------------------ data model

const txs = () => (state.data?.transactions || []);
const cats = () => (state.data?.categories || []);
function catInfo(name) { return cats().find(c => c.name === name) || { name, kind: 'Expense', budget: 0, emoji: '📦' }; }
function kindOf(t) { return catInfo(t.category).kind; }
const isSpend = t => t.type === 'Debit' && kindOf(t) === 'Expense';
const isSaving = t => t.type === 'Debit' && kindOf(t) === 'Saving';
const isIncome = t => t.type === 'Credit' && kindOf(t) === 'Income';
function salaryDay() { return Number(state.data?.settings?.salaryDay) || 0; }
/** Month a transaction counts in: salary credited on/after the salary day counts for the next month. */
/** Last working day (Mon-Fri) of a month, e.g. 31 Oct 2026 is a Saturday -> 30. */
function lastWorkingDay(m) {
  const [y, mo] = m.split('-').map(Number);
  for (let d = daysInMonth(m); d > 0; d--) { const w = new Date(y, mo - 1, d).getDay(); if (w > 0 && w < 6) return d; }
  return daysInMonth(m);
}
/** Day of the month from which salary counts for the NEXT month.
 *  Setting 28-31 = "last working day": salary on the last working day, or one working day earlier (a bank holiday),
 *  counts for next month. Any other number = that calendar day. */
function salaryCutoff(m) {
  const sd = salaryDay();
  if (!sd) return 0;
  if (sd < 28) return Math.min(sd, daysInMonth(m));
  const [y, mo] = m.split('-').map(Number);
  let d = lastWorkingDay(m) - 1;
  while (d > 1 && [0, 6].includes(new Date(y, mo - 1, d).getDay())) d--;   // the working day before it
  return d;
}
/** Month a transaction counts in for income/spending analysis (Home, Insights, budgets, "Where your income went"). */
function effMonth(t) {
  const m = t.date.slice(0, 7), cut = salaryCutoff(m);
  if (cut && t.type === 'Credit' && t.category === 'Salary' && Number(t.date.slice(8, 10)) >= cut) return shiftMonth(m, 1);
  return m;
}
/** Bank view: the month/year of the date the bank recorded (Payments, bank and mode tables). Matches the statements. */
/** Does month m ('YYYY-MM') fall in the chosen period? month | year (Jan-Dec) | fy (Apr-Mar) | all */
function monthInPeriod(m, key, period) {
  if (period === 'all') return true;
  if (period === 'year') return m.slice(0, 4) === key.slice(0, 4);
  if (period === 'fy') return fyOf(m + '-01') === fyOf(key + '-01');
  return m === key;
}
// One rule everywhere: salary on the last working day counts for the next month (Payments, Reports, Home, Insights).
function inBankPeriod(t, key = state.month, period = state.period) { return monthInPeriod(effMonth(t), key, period); }
function inPeriod(t, key = state.month, period = state.period) { return monthInPeriod(effMonth(t), key, period); }
/** Period name for card headings; the current month says how far it has got. */
function periodTitle() {
  if (state.period === 'month' && state.month === monthKey(new Date())) return monthName(state.month) + ' · 1–' + new Date().getDate() + ' so far';
  return periodLabel();
}
function periodLabel() {
  return state.period === 'all' ? 'All time' : state.period === 'year' ? state.month.slice(0, 4)
    : state.period === 'fy' ? 'FY ' + fyOf(state.month + '-01') + ' (Apr–Mar)' : monthName(state.month);
}
function sortDesc(list) { return [...list].sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time)); }
function persons() { return [...new Set(txs().map(t => t.person).filter(Boolean))].sort(); }

// ------------------------------------------------------------ API

function connected() { return !!(state.settings.url && state.settings.key); }

async function api(action, payload = {}) {
  if (!connected()) throw new Error('Not connected');
  const res = await fetch(state.settings.url, {
    method: 'POST',
    body: JSON.stringify(Object.assign({ key: state.settings.key, action }, payload))
  });
  const j = await res.json();
  if (!j.ok && j.error === 'Wrong key') throw new Error(`Wrong key (app has ${state.settings.key.length} characters, starts ${state.settings.key.slice(0, 4)}…)`);
  if (!j.ok) throw new Error(j.error || 'Request failed');
  return j;
}

async function refresh(quiet) {
  if (!connected()) { if (!state.data) state.data = demoData(); render(); return; }
  if (state.loading) return;
  state.loading = true; $('#sync').classList.add('spin');
  try {
    await flushOutbox();
    const j = await api('data');
    state.data = { transactions: j.transactions, categories: j.categories, rules: j.rules, unparsed: j.unparsed, sheetUrl: j.sheetUrl, settings: j.settings || {}, at: Date.now() };
    save(LS.data, state.data);
    if (!quiet) toast('Up to date');
  } catch (e) {
    toast('Could not sync: ' + e.message);
  } finally {
    state.loading = false; $('#sync').classList.remove('spin');
    render();
  }
}

async function flushOutbox() {
  const box = load(LS.outbox) || [];
  const left = [];
  for (const item of box) {
    try { await api(item.action, item.payload); } catch (e) { left.push(item); }
  }
  save(LS.outbox, left);
}

/** Runs an action: updates the screen at once, then saves to the Sheet (queued if offline). */
async function mutate(action, payload, applyLocal) {
  applyLocal();
  save(LS.data, state.data);
  render();
  if (!connected()) return;
  try {
    const j = await api(action, payload);
    if (j.alsoUpdated) toast(`Also updated ${j.alsoUpdated} other payment(s) from this payee`);
    if (j.tx) {
      const i = txs().findIndex(t => t.id === j.tx.id);
      if (i >= 0) state.data.transactions[i] = j.tx;
      save(LS.data, state.data);
      render();
    }
  } catch (e) {
    if (action === 'add') {
      const box = load(LS.outbox) || []; box.push({ action, payload }); save(LS.outbox, box);
      toast('Saved on phone, will sync when online');
    } else {
      toast('Not saved: ' + e.message);
    }
  }
}


// ------------------------------------------------------------ insights
// Patterns found in your own data. Descriptive only: no investment or tax advice.

function daysInMonth(key) { const [y, m] = key.split('-').map(Number); return new Date(y, m, 0).getDate(); }
function taxRegime() { return state.data?.settings?.taxRegime || 'new'; }

/**
 * Usual spending for a category (or all spending) over the last 3 months: by this day of the month, and for the whole
 * month. Forecast = spent so far + what usually still comes after today. Rent or SIPs paid on the 1st are then "as usual"
 * instead of being multiplied out over the month.
 */
function usualPace(cat, month = monthKey(new Date()), day = new Date().getDate()) {
  const prev = [1, 2, 3].map(n => shiftMonth(month, -n)).filter(k => txs().some(t => effMonth(t) === k));
  if (!prev.length) return null;
  const spendIn = (k, upto) => sum(txs().filter(t => isSpend(t) && effMonth(t) === k && (!cat || t.category === cat)
    && (upto === undefined || Math.min(+t.date.slice(8, 10), 31) <= upto)));
  const byDay = prev.reduce((a, k) => a + spendIn(k, day), 0) / prev.length;
  const whole = prev.reduce((a, k) => a + spendIn(k), 0) / prev.length;
  return { byDay, whole, rest: Math.max(0, whole - byDay), months: prev.length };
}
function forecast(cat, spent) { const u = usualPace(cat); return u ? spent + u.rest : spent; }

function insights() {
  const out = [];
  const month = monthKey(new Date()), today = todayStr();
  const day = Number(today.slice(8, 10)), dim = daysInMonth(month);
  const monthTx = txs().filter(t => inPeriod(t, month, 'month'));
  const spendOf = (key, cat) => sum(txs().filter(t => inPeriod(t, key, 'month') && isSpend(t) && (!cat || t.category === cat)));
  const prev = [1, 2, 3].map(n => shiftMonth(month, -n)).filter(k => txs().some(t => t.date.slice(0, 7) === k));

  // 1. Categories above what you usually spend BY THIS DAY of the month (not a straight-line projection)
  if (prev.length && day >= 3) {
    const names = [...new Set(monthTx.filter(isSpend).map(t => t.category))];
    names.forEach(cat => {
      if (cat === 'Uncategorised') return;
      const now = spendOf(month, cat), u = usualPace(cat);
      if (!u || u.whole < 300) return;
      const ref = Math.max(u.byDay, u.whole * 0.1);
      if (now > ref * 1.3 && now - ref >= 500) {
        out.push({ w: 3, icon: '📈', title: `${cat} is ${Math.round((now / ref - 1) * 100)}% above your usual by this day`,
          text: `${inr(now)} so far this month. By day ${day} you usually spend about ${inr(ref)}, and ${inr(u.whole)} in the whole month.`, drill: cat });
      }
    });
  }

  // 2. Budgets on pace to run out
  budgetPlan().rows.map(r => Object.assign({}, catInfo(r.name), { budget: r.amount })).forEach(c => {
    const spent = spendOf(month, c.name);
    if (spent > c.budget) {
      out.push({ w: 4, icon: '🚨', title: `${c.name} is over budget`, text: `${inr(spent)} spent against a ${inr(c.budget)} budget (${inr(spent - c.budget)} over).`, drill: c.name });
    } else if (day >= 3 && day < dim) {
      const proj = forecast(c.name, spent);   // spent so far + what usually still comes this month
      if (proj > c.budget * 1.1 && proj - c.budget >= 300) out.push({ w: 3, icon: '⏱️', title: `${c.name} may cross its budget`,
        text: `${inr(spent)} spent; with your usual spending for the rest of the month about ${inr(proj)}, budget ${inr(c.budget)}.`, drill: c.name });
    }
  });

  // 3. Spending + savings more than this month's income
  const inc = sum(monthTx.filter(isIncome)), sp = sum(monthTx.filter(isSpend)), sv = sum(monthTx.filter(isSaving));
  if (inc > 0 && sp + sv > inc) out.push({ w: 4, icon: '⚠️', title: 'Money out is more than income this month', text: `Spent ${inr(sp)} + saved ${inr(sv)} = ${inr(sp + sv)}, income ${inr(inc)}.` });

  // 4. Recurring payments (same payee, similar amount, in 2+ different months)
  const byPayee = {};
  txs().filter(t => t.type === 'Debit' && kindOf(t) === 'Expense' && !['Rent', 'For Others', 'Uncategorised'].includes(t.category) && t.payee).forEach(t => {
    const k = t.payee.toLowerCase(); (byPayee[k] = byPayee[k] || []).push(t);
  });
  const recurring = Object.values(byPayee).map(l => {
    const months = new Set(l.map(t => t.date.slice(0, 7)));
    const amts = l.map(t => t.amount).sort((a, b) => a - b), mid = amts[Math.floor(amts.length / 2)];
    const steady = l.filter(t => Math.abs(t.amount - mid) <= Math.max(10, mid * 0.1)).length >= 2;
    return months.size >= 2 && steady ? { payee: l[0].payee, amount: mid, cat: l[0].category } : null;
  }).filter(Boolean).sort((a, b) => b.amount - a.amount);
  if (recurring.length) {
    const yearly = recurring.reduce((a, r) => a + r.amount * 12, 0);
    out.push({ w: 1, icon: '🔁', title: `${recurring.length} recurring payment${recurring.length > 1 ? 's' : ''} found`,
      text: recurring.slice(0, 5).map(r => `${r.payee} ${inr(r.amount)}`).join(' · ') + `. About ${inr(yearly)} a year in total. Check they are all still in use.` });
  }

  // 5. Small payments adding up
  const small = monthTx.filter(t => isSpend(t) && t.amount < 100);
  if (small.length >= 10) out.push({ w: 1, icon: '🪙', title: `${small.length} small payments under ₹100 this month`, text: `Together ${inr(sum(small))}.` });

  // 6. Biggest single expense this month
  const big = monthTx.filter(isSpend).sort((a, b) => b.amount - a.amount)[0];
  if (big && sp > 0 && big.amount >= sp * 0.25 && big.category !== 'Rent') out.push({ w: 1, icon: '🏷️', title: `Biggest expense: ${inr(big.amount)} to ${big.payee || big.category}`, text: `${Math.round(big.amount / sp * 100)}% of this month's spending (${big.category}, ${dayLabel(big.date)}).`, open: big.id });

  // 7. Cash
  const cash = sum(monthTx.filter(t => t.type === 'Debit' && t.category === 'Cash Withdrawal'));
  if (cash >= 3000) out.push({ w: 1, icon: '🏧', title: `${inr(cash)} withdrawn as cash this month`, text: 'Cash spending is not split by category. Add bigger cash purchases with + if you want them tracked (and change the ATM entry to Own Transfer to avoid counting it twice).' });

  // 8. Housekeeping: sorting, money to get back, stale statements
  const review = txs().filter(t => t.review).length;
  if (review) out.push({ w: 2, icon: '❓', title: `${review} payment${review > 1 ? 's' : ''} need a category`, text: 'Sorting them makes every total and insight more accurate.', act: 'review' });
  const owed = txs().filter(t => t.getBack === 'Yes' && t.date <= shiftDate(today, -30));
  if (owed.length) out.push({ w: 2, icon: '🤝', title: `${inr(sum(owed))} to get back for over a month`, text: [...new Set(owed.map(t => t.person || t.payee))].join(', ') + '.', act: 'owed' });
  const banks = [...new Set(txs().map(t => t.bank).filter(b => b && b !== 'Cash' && b !== 'Other'))];
  banks.forEach(b => {
    const last = txs().filter(t => t.bank === b).map(t => t.date).sort().pop();
    if (last && last <= shiftDate(today, -10)) out.push({ w: 2, icon: '📥', title: `No ${b} entries since ${dayLabel(last)}`, text: `Import a new ${b} statement (Settings → Import bank statement) so nothing is missed.`, tab: 'settings' });
  });

  // 9. Tax regime note (facts only)
  if (taxRegime() === 'new') {
    const fy = fyOf(today);
    const tagged = sum(txs().filter(t => fyOf(t.date) === fy && taxOf(t) && t.type === 'Debit'));
    if (tagged > 0) out.push({ w: 0, icon: '🧾', title: 'New tax regime: these payments do not reduce your tax', text: `${inr(tagged)} this financial year is tagged 80C/80D/HRA etc. Under the new regime most of these deductions do not apply. They are still tracked if you ever compare regimes with a tax advisor.` });
  }
  if (window.extraInsights) out.push(...window.extraInsights());
  return out.sort((a, b) => b.w - a.w);
}

function shiftDate(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  const x = new Date(y, m - 1, d + days);
  return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate());
}

function insightRows(list) {
  return list.map(i => `<button class="tx" ${i.drill ? `data-drill-cat="${esc(i.drill)}"` : i.act ? `data-act="${esc(i.act)}"` : i.open ? `data-open="${esc(i.open)}"` : i.tab ? `data-tab-go="${esc(i.tab)}"` : ''}>
    <span class="emo">${esc(i.icon)}</span>
    <span class="mid"><div class="name" style="white-space:normal">${esc(i.title)}</div><div class="sub" style="white-space:normal">${esc(i.text)}</div></span></button>`).join('');
}


// ------------------------------------------------------------ icons (stroke, currentColor)
const ICON = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  sliders: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  left: '<path d="m15 18-6-6 6-6"/>', right: '<path d="m9 18 6-6-6-6"/>', x: '<path d="M18 6 6 18M6 6l12 12"/>',
  bank: '<path d="M3 10h18M5 10v7M9.5 10v7M14.5 10v7M19 10v7M3 20h18M12 3l9 5H3z"/>',
  wallet: '<path d="M20 7H5a2 2 0 0 1 0-4h13v4"/><path d="M3 5v14a2 2 0 0 0 2 2h15V7"/><circle cx="16" cy="14" r="1.2"/>',
  spark: '<path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>', up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  repeat: '<path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>'
};
function ic(name, cls) { return `<svg class="ic ${cls || ''}" viewBox="0 0 24 24" aria-hidden="true">${ICON[name] || ''}</svg>`; }

// ------------------------------------------------------------ chart helpers (inline SVG)
// Fixed categorical order --s1..--s8 (validated palette, light/dark steps in CSS); more than 6 slices fold into "Other".
const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5)', 'var(--s6)', 'var(--s7)', 'var(--s8)'];
/** Stable colour per category: the 7 biggest spending categories of ALL time get their own colour (it does not change
 *  from month to month or with filters); every other category shares the neutral "other" grey. Never cycled. */
function catColor(name) {
  const sig = txs().length + '|' + cats().length;
  if (!catColor.c || catColor.c.sig !== sig) {
    const by = {};
    txs().filter(isSpend).forEach(t => { if (t.category !== 'Uncategorised') by[t.category] = (by[t.category] || 0) + t.amount; });
    const top = Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 7).map(e => e[0]);
    catColor.c = { sig, map: new Map(top.map((n, i) => [n, SERIES[i]])) };
  }
  return catColor.c.map.get(name) || 'var(--s-other)';
}

function shortInr(n) {
  const neg = n < 0; n = Math.abs(n);
  let s;
  if (n >= 10000000) s = (n / 10000000).toFixed(1).replace(/\.0$/, '') + 'Cr';
  else if (n >= 100000) s = (n / 100000).toFixed(1).replace(/\.0$/, '') + 'L';
  else if (n >= 1000) s = (n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k';
  else s = String(Math.round(n));
  return (neg ? '−' : '') + '₹' + s;
}
function niceMax(v) {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  return [1, 2, 2.5, 5, 10].map(m => m * p).find(m => m >= v);
}
function chartBox(id, title, sub, body, legend) {
  return `<section class="card chart" id="${id}"><div class="card-head"><div><h2>${esc(title)}</h2>${sub ? `<div class="card-sub">${esc(sub)}</div>` : ''}</div></div>
    <div class="readout muted" data-readout>Tap the chart to see amounts</div>${body}${legend || ''}</section>`;
}

/** Donut: where the money went (top 6 categories + Other). Legend rows double as labels and drill-downs. */
function donutChart(list, sub) {
  const by = {};
  list.forEach(t => { by[t.category] = (by[t.category] || 0) + t.amount; });
  let rows = Object.entries(by).sort((a, b) => b[1] - a[1]);
  const total = rows.reduce((a, r) => a + r[1], 0);
  if (!total) return '';
  const named = rows.filter(r => catColor(r[0]) !== 'var(--s-other)'), rest = rows.filter(r => catColor(r[0]) === 'var(--s-other)');
  if (rest.length > 1) rows = named.concat([['Other categories', rest.reduce((a, r) => a + r[1], 0), true]]);
  const R = 60, W = 16, C = 2 * Math.PI * R;
  let off = 0;
  const arcs = rows.map(([name, v, other]) => {
    const len = v / total * C;
    const color = other ? 'var(--s-other)' : catColor(name);
    const tip = `${name}: ${inr(v)} (${Math.round(v / total * 100)}%)`;
    const a = `<circle cx="75" cy="75" r="${R}" fill="none" stroke="${color}" stroke-width="${W}" stroke-dasharray="${Math.max(0, len - 2).toFixed(2)} ${(C - Math.max(0, len - 2)).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 75 75)" data-tip="${esc(tip)}"/>`;
    off += len;
    return a;
  }).join('');
  const legend = rows.map(([name, v, other]) => `<button ${other ? '' : `data-drill-cat="${esc(name)}"`} data-tip="${esc(name)}: ${inr(v)}">
      <i style="background:${other ? 'var(--s-other)' : catColor(name)}"></i><span>${esc(catInfo(name).emoji || '')} ${esc(name)}</span><b>${shortInr(v)}<em>${Math.round(v / total * 100)}%</em></b></button>`).join('');
  return chartBox('ch-donut', 'Where your money went', sub || 'This month, by category · tap a row to see the payments',
    `<div class="donut-wrap"><svg viewBox="0 0 150 150" role="img" aria-label="Spending by category">
      <circle cx="75" cy="75" r="${R}" fill="none" stroke="var(--line)" stroke-width="${W}"/>${arcs}
      <text x="75" y="73" text-anchor="middle" class="d-big">${shortInr(total)}</text>
      <text x="75" y="91" text-anchor="middle" class="d-small">spent</text></svg>
      <div class="dleg">${legend}</div></div>`);
}

/** Cumulative spending this month vs last month (one axis), with the automatic budget as a reference line. */
function paceChart(month) {
  const prevM = shiftMonth(month, -1);
  const dim = daysInMonth(month), today = todayStr();
  const daily = key => { const d = {}; txs().filter(t => isSpend(t) && t.date.slice(0, 7) === key).forEach(t => { const k = +t.date.slice(8, 10); d[k] = (d[k] || 0) + t.amount; }); return d; };
  const cum = (d, n) => { let a = 0; return Array.from({ length: n }, (_, i) => (a += d[i + 1] || 0)); };
  const lastDay = month === monthKey(new Date()) ? +today.slice(8, 10) : dim;
  const cur = cum(daily(month), lastDay), prev = cum(daily(prevM), daysInMonth(prevM));
  const budget = budgetPlan().total;
  const max = niceMax(Math.max(1, ...cur, ...prev, budget));
  const W = 340, H = 170, L = 6, Rt = 40, T = 10, B = 22, w = W - L - Rt, h = H - T - B;
  const x = d => L + (d - 1) / (dim - 1) * w, y = v => T + h - v / max * h;
  const path = arr => arr.map((v, i) => `${i ? 'L' : 'M'}${x(Math.min(i + 1, dim)).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const grid = [0, 0.5, 1].map(f => `<line class="${f ? 'gridline' : 'baseline'}" x1="${L}" x2="${L + w}" y1="${y(max * f)}" y2="${y(max * f)}"/><text class="axis" x="${L + w + 4}" y="${y(max * f) + 3}">${shortInr(max * f)}</text>`).join('');
  const ticks = [1, 8, 15, 22, dim].map(d => `<text class="axis" x="${x(d)}" y="${H - 6}" text-anchor="middle">${d}</text>`).join('');
  const hits = Array.from({ length: dim }, (_, i) => {
    const d = i + 1, c = cur[i], p = prev[Math.min(i, prev.length - 1)] || 0;
    const tip = `${d} ${monthName(month, true).split(' ')[0]}: ${c === undefined ? 'not yet' : inr(c) + ' so far'} · last month by day ${d}: ${inr(p)}`;
    return `<rect class="hit" x="${(x(d) - w / dim / 2).toFixed(1)}" y="${T}" width="${(w / dim).toFixed(1)}" height="${h}" data-tip="${esc(tip)}"/>`;
  }).join('');
  const endDot = cur.length ? `<circle cx="${x(cur.length)}" cy="${y(cur[cur.length - 1])}" r="4" fill="var(--s1)" stroke="var(--card)" stroke-width="2"/>` : '';
  const budgetLine = budget ? `<line x1="${L}" x2="${L + w}" y1="${y(budget)}" y2="${y(budget)}" stroke="var(--ink-2)" stroke-width="1" stroke-dasharray="2 3"/><text class="axis" x="${L + 2}" y="${y(budget) - 4}">Budget ${shortInr(budget)}</text>` : '';
  const sub = prev.length && cur.length ? (() => {
    const p = prev[Math.min(cur.length, prev.length) - 1] || 0, c = cur[cur.length - 1];
    if (!p) return 'Running total of spending';
    const diff = Math.round((c / p - 1) * 100);
    return `${diff >= 0 ? diff + '% more' : -diff + '% less'} than last month by this day`;
  })() : 'Running total of spending';
  return chartBox('ch-pace', 'This month vs last month', sub,
    `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Cumulative spending this month and last month">${grid}${budgetLine}
      <path d="${path(prev)}" fill="none" stroke="var(--ink-2)" stroke-width="1.5" stroke-dasharray="4 4"/>
      <path d="${path(cur)}" fill="none" stroke="var(--s1)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>${endDot}${ticks}${hits}</svg>`,
    `<div class="legend"><span><i style="background:var(--s1)"></i>${esc(monthName(month, true))}</span><span><i class="dash"></i>${esc(monthName(prevM, true))}</span>${budget ? '<span><i class="dash dot"></i>Monthly budget</span>' : ''}</div>`);
}

// ------------------------------------------------------------ where the income went, per month (Home)
// Stacked bars: Spent, Saved, Loans (net given/repaid), Unspent income; a tick marks the month's income.
// One axis (rupees). Fixed series colours. Tap a month for its numbers. Months follow the salary rule (effMonth).
function monthFlow(m) {
  const l = txs().filter(t => effMonth(t) === m);
  const income = sum(l.filter(isIncome)), spent = sum(l.filter(isSpend)), saved = sum(l.filter(isSaving));
  const loansNet = sum(l.filter(isLoanOut)) - sum(l.filter(isLoanIn));
  const loans = Math.max(0, loansNet), back = Math.max(0, -loansNet);
  const left = income + back - spent - saved - loans;
  return { m, income, spent, saved, loans, back, left };
}
const FLOW = [['spent', 'Spent', 'var(--s1)'], ['saved', 'Saved', 'var(--s3)'], ['loans', 'Loans', 'var(--s7)'], ['left', 'Unspent income', 'var(--s6)']];

function incomeFlowChart() {
  const first = txs().map(t => effMonth(t)).sort()[0];
  if (!first) return '';
  const now = monthKey(new Date());
  const months = [];
  for (let m = first; m <= now; m = shiftMonth(m, 1)) months.push(m);
  const data = months.map(monthFlow);
  const top = niceMax(Math.max(1, ...data.map(d => Math.max(d.income + d.back, d.spent + d.saved + d.loans + Math.max(0, d.left)))));
  const step = 58, bw = 30, H = 190, T = 10, B = 24, h = H - T - B, L = Math.max(4, (320 - months.length * step) / 2), W = Math.max(320, L + months.length * step + 6);
  const y = v => T + h - v / top * h;
  const grid = [0, 0.5, 1].map(f => `<line class="${f ? 'gridline' : 'baseline'}" x1="0" x2="${W}" y1="${y(top * f).toFixed(1)}" y2="${y(top * f).toFixed(1)}"/>`).join('');
  const bars = data.map((d, i) => {
    const x = L + i * step + (step - bw) / 2;
    let acc = 0;
    const parts = FLOW.map(([k, , c]) => [Math.max(0, d[k]), c]).filter(([v]) => v > 0);
    const segs = parts.map(([v, c], j) => {
      const y0 = y(acc), y1 = y(acc + v); acc += v;
      const hh = Math.max(0, y0 - y1 - (j < parts.length - 1 ? 2 : 0));   // 2px surface gap between segments
      if (hh < 0.5) return '';
      const isTop = j === parts.length - 1, r = isTop ? Math.min(4, hh, bw / 2) : 0;
      return isTop
        ? `<path d="M${x},${(y1 + hh).toFixed(1)} V${(y1 + r).toFixed(1)} Q${x},${y1.toFixed(1)} ${x + r},${y1.toFixed(1)} H${x + bw - r} Q${x + bw},${y1.toFixed(1)} ${x + bw},${(y1 + r).toFixed(1)} V${(y1 + hh).toFixed(1)} Z" fill="${c}"/>`
        : `<rect x="${x}" y="${(y0 - hh).toFixed(1)}" width="${bw}" height="${hh.toFixed(1)}" fill="${c}"/>`;
    }).join('');
    const tick = d.income ? `<line x1="${x - 5}" x2="${x + bw + 5}" y1="${y(d.income).toFixed(1)}" y2="${y(d.income).toFixed(1)}" stroke="var(--ink)" stroke-width="2" stroke-linecap="round"/>` : '';
    const name = new Date(+d.m.slice(0, 4), +d.m.slice(5, 7) - 1, 1).toLocaleDateString('en-IN', { month: 'short' });
    const tip = `${monthName(d.m)}${d.m === now ? ' (so far)' : ''}: income ${inr(d.income)}${d.back ? ' + loans back ' + inr(d.back) : ''} · spent ${inr(d.spent)} · saved ${inr(d.saved)}`
      + (d.loans ? ` · loans ${inr(d.loans)}` : '') + (d.left >= 0 ? ` · unspent income ${inr(d.left)}` : ` · ${inr(-d.left)} more than income, paid from your bank balance`);
    return `${segs}${tick}<text class="axis" x="${x + bw / 2}" y="${H - 7}" text-anchor="middle">${name}${d.m.slice(5) === '01' || i === 0 ? ' ' + d.m.slice(2, 4) : ''}</text>
      <rect class="hit" x="${L + i * step}" y="${T}" width="${step}" height="${h}" data-tip="${esc(tip)}"/>`;
  }).join('');
  const cur = data[data.length - 1];
  const sub = cur.income ? `${monthName(now).split(' ')[0]} so far: ${cur.left >= 0 ? inr(cur.left) + ' of income unspent' : inr(-cur.left) + ' more than income'}` : 'Spent, saved and lent, against each month\'s income';
  return `<section class="card chart" id="ch-flow"><div class="card-head"><div><h2>Where your income went</h2><div class="card-sub">${esc(sub)}</div></div></div>
    <div class="readout muted" data-readout>Tap a month to see its numbers</div>
    <div class="hscroll"><svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Monthly income, spending, savings, loans and left over">${grid}${bars}</svg></div>
    <div class="legend">${FLOW.map(([, n, c]) => `<span><i style="background:${c}"></i>${n}</span>`).join('')}<span><i class="line" style="background:var(--ink)"></i>Income</span></div>
    <div class="yaxis muted small">Scale: top line ${shortInr(top)} · swipe for older months</div>
  </section>`;
}

// ------------------------------------------------------------ bank balances
// Latest statement (or alert) balance per bank + every payment the app has for that bank after it.
function bankBalances() {
  const BANK_ORDER = bankNames();
  const b = state.data?.settings?.balances || {};
  return Object.entries(b).map(([bank, x]) => {
    // after the statement day, plus same-day entries the statement did not contain (alerts / hand entries with no bank ref)
    const after = txs().filter(t => t.bank === bank && (t.date > x.date || (x.source !== 'manual' && t.date === x.date && t.source !== 'Statement' && !t.ref)));
    const amount = Number(x.amount) + after.reduce((a, t) => a + (t.type === 'Credit' ? t.amount : -t.amount), 0);
    return { bank, amount, asOf: x.date, after: after.length };
  }).sort((a, b) => (BANK_ORDER.indexOf(a.bank) + 9) % 9 - (BANK_ORDER.indexOf(b.bank) + 9) % 9);
}

// ------------------------------------------------------------ automatic budgets
// Each spending category: its usual month over the last 6 months (a single unusually big month is capped at twice the
// typical month, and categories used only once get no budget). If the total is more than income minus savings,
// flexible categories are scaled down to fit (Rent and budgets you set yourself are kept). Set a budget in
// Settings → Categories to override the automatic one.
const NO_BUDGET = ['Uncategorised', 'For Others', 'Cash Withdrawal'];
function median(a) { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
function budgetPlan(month = monthKey(new Date())) {
  const sig = month + '|' + txs().length + '|' + cats().length + '|' + (state.data?.at || 0);
  if (budgetPlan.c && budgetPlan.c.sig === sig) return budgetPlan.c.v;
  const keys = Array.from({ length: 6 }, (_, i) => shiftMonth(month, -(i + 1))).filter(k => txs().some(t => effMonth(t) === k));
  const n = keys.length;
  const monthly = {};
  txs().filter(isSpend).forEach(t => {
    const i = keys.indexOf(effMonth(t)); if (i < 0) return;
    (monthly[t.category] = monthly[t.category] || Array(n).fill(0))[i] += t.amount;
  });
  const avg = f => n ? sum(txs().filter(t => keys.includes(effMonth(t)) && f(t))) / n : 0;
  const income = avg(isIncome), saving = avg(isSaving);
  const rows = [];
  cats().filter(c => c.kind === 'Expense' && !NO_BUDGET.includes(c.name)).forEach(c => {
    if (Number(c.budget) > 0) { rows.push({ name: c.name, amount: Number(c.budget), auto: false }); return; }
    const vals = monthly[c.name];
    if (!vals) return;
    const active = vals.filter(v => v > 0);
    if (active.length < Math.min(2, n)) return;
    const typical = median(active);
    const capped = vals.map(v => Math.min(v, typical * 2));
    rows.push({ name: c.name, amount: capped.reduce((a, v) => a + v, 0) / n, auto: true, months: active.length });
  });
  const room = income - saving;
  let scaled = false;
  const flex = rows.filter(r => r.auto && r.name !== 'Rent');
  const fixedSum = rows.filter(r => !flex.includes(r)).reduce((a, r) => a + r.amount, 0);
  const flexSum = flex.reduce((a, r) => a + r.amount, 0);
  if (room > 0 && flexSum > 0 && fixedSum + flexSum > room) {
    const f = Math.max(0.6, (room - fixedSum) / flexSum);
    if (f < 1) { flex.forEach(r => { r.amount *= f; }); scaled = true; }
  }
  rows.forEach(r => { if (r.auto) r.amount = Math.ceil(r.amount / 100) * 100; });
  const v = { rows, total: rows.reduce((a, r) => a + r.amount, 0), income, saving, room, months: n, scaled };
  budgetPlan.c = { sig, v };
  return v;
}

function budgetRows(list, limit) {
  const plan = budgetPlan();
  let rows = plan.rows.map(r => {
    const spent = sum(list.filter(t => isSpend(t) && t.category === r.name));
    return Object.assign({}, r, { c: catInfo(r.name), spent, pct: r.amount ? spent / r.amount * 100 : 0 });
  }).sort((a, b) => b.pct - a.pct);
  if (!rows.length) return '<p class="muted small">Budgets appear automatically once there are two months of payments.</p>';
  if (limit) rows = rows.slice(0, limit);
  return rows.map(r => {
    const proj = forecast(r.name, r.spent);
    const cls = r.spent > r.amount ? 'crit' : proj > r.amount * 1.05 ? 'warn' : '';
    const status = r.spent > r.amount ? `<span class="status crit">▲ Over by ${inr(r.spent - r.amount)}</span>`
      : cls === 'warn' ? `<span class="status warn">● Heading for about ${inr(proj)}</span>`
      : r.spent >= r.amount * 0.98 ? `<span class="muted small">✓ Usual amount spent</span>` : `<span class="muted small">${inr(r.amount - r.spent)} left</span>`;
    return `<button class="budget-row" data-drill-cat="${esc(r.name)}">
      <span class="b-ico" style="--c:${catColor(r.name)}">${esc(r.c.emoji)}</span>
      <span class="b-mid"><span class="row between"><span class="b-name">${esc(r.name)}${r.auto ? '' : ' <em class="tag">set by you</em>'}</span><span class="num small"><b>${inr(r.spent)}</b> <span class="muted">/ ${inr(r.amount)}</span></span></span>
        <span class="meter"><i class="${cls}" style="width:${Math.min(100, r.pct).toFixed(1)}%"></i></span>
        <span class="row between">${status}<span class="muted small">${Math.round(r.pct)}%</span></span></span>
    </button>`;
  }).join('');
}

// ------------------------------------------------------------ spending chart (TradingView Lightweight Charts)
// Bars = spending per day / month / financial year. Pinch or scroll to zoom, drag to pan; zooming far out switches
// days -> months -> financial years, zooming in goes back. One price axis (both series are rupees).
const TF = { day: 'Daily', month: 'Monthly', fy: 'Financial year' };
let tv = null;

function spendChartCard() {
  const tf = state.tf || 'day';
  return `<section class="card chart-card">
    <div class="card-head"><div><h2>Spending</h2><div class="card-sub" id="tv-sub">${esc(TF[tf])}</div></div>
      <div class="seg sm" role="tablist">${[['day', 'D'], ['month', 'M'], ['fy', 'FY']].map(([k, l]) => `<button data-tf="${k}" class="${tf === k ? 'on' : ''}" aria-label="${TF[k]}">${l}</button>`).join('')}</div></div>
    <div class="tv-read" id="tv-read">&nbsp;</div>
    <div id="tv" class="tv" aria-label="Spending chart"></div>
    <div class="legend" id="tv-legend"></div>
    <p class="hint">Pinch to zoom, drag to move. Zoom out far to go from days to months to years.</p>
  </section>`;
}

function timeStr(t) {
  if (typeof t === 'string') return t;
  if (t && typeof t === 'object') return t.year + '-' + pad(t.month) + '-' + pad(t.day);
  const d = new Date(t * 1000); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
}

// Series on the chart. Spent = bars; the rest are lines on the same rupee axis. Colours follow the series (fixed slots).
// Tap a legend entry to show or hide it (remembered while the app is open).
const isLoanOut = t => t.type === 'Debit' && /loan/i.test(t.category);
const isLoanIn = t => t.type === 'Credit' && /loan/i.test(t.category);
const CHART_LINES = [
  { id: 'avg', name: '7-day average', color: '--ink-2', dayOnly: true },
  { id: 'income', name: 'Income', color: '--s2', test: isIncome },
  { id: 'saved', name: 'Saved', color: '--s3', test: isSaving },
  { id: 'loanOut', name: 'Loan given / repaid', color: '--s7', test: isLoanOut },
  { id: 'loanIn', name: 'Loan received', color: '--s5', test: isLoanIn }
];
function lineOn(id, tf) {
  const key = tf + ':' + id;
  if (state.tvShow && key in state.tvShow) return state.tvShow[key];
  return tf === 'day' ? id === 'avg' : id !== 'avg';   // days: just the average (daily savings/loans are spiky)
}

function chartSeries(tf) {
  const dates = txs().map(t => t.date).sort();
  if (!dates.length) return { bars: [], lines: [] };
  let keyOf, times;
  if (tf === 'day') {
    keyOf = t => t.date;
    times = [];
    for (let d = dates[0], end = todayStr(); d <= end; d = shiftDate(d, 1)) times.push(d);
  } else {
    keyOf = tf === 'month' ? (t => effMonth(t)) : (t => fyOf(effMonth(t) + '-01'));
    const timeOf = tf === 'month' ? (k => k + '-01') : (k => k.slice(0, 4) + '-04-01');
    const keys = [...new Set(txs().map(keyOf))].filter(k => tf !== 'month' || k <= monthKey(new Date())).sort();
    times = keys.map(timeOf);
    const back = new Map(keys.map((k, i) => [k, times[i]]));
    const inner = keyOf; keyOf = t => back.get(inner(t));
  }
  const total = test => { const m = {}; txs().filter(test).forEach(t => { const k = keyOf(t); if (k) m[k] = (m[k] || 0) + t.amount; }); return times.map(time => ({ time, value: Math.round(m[time] || 0) })); };
  const bars = total(isSpend);
  const lines = CHART_LINES.filter(l => tf === 'day' || !l.dayOnly).map(l => {
    let data;
    if (l.id === 'avg') { let run = 0; data = bars.map((p, i) => { run += p.value - (i >= 7 ? bars[i - 7].value : 0); return { time: p.time, value: Math.round(run / Math.min(i + 1, 7)) }; }); }
    else data = total(l.test);
    return Object.assign({}, l, { data });
  }).filter(l => l.id === 'avg' || l.data.some(p => p.value));      // hide series with nothing in them
  return { bars, lines };
}

function loadLWC() {
  if (window.LightweightCharts) return Promise.resolve();
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = 'vendor/lightweight-charts.js'; s.onload = ok; s.onerror = () => fail(new Error('chart library'));
    document.head.appendChild(s);
  });
}

function tvLabel(tf, s) { return tf === 'day' ? dayLabel(s) : tf === 'month' ? monthName(s.slice(0, 7)) : 'FY ' + fyOf(s); }

function unmountSpendChart() {
  if (!tv) return;
  try { state.tvKeep = { tf: tv.tf, range: tv.chart.timeScale().getVisibleLogicalRange() }; } catch (e) { /* chart gone */ }
  tv.chart.remove(); tv = null;
}

async function mountSpendChart() {
  unmountSpendChart();
  const box = $('#tv');
  if (!box) return;
  try { await loadLWC(); } catch (e) { box.innerHTML = '<div class="empty">The chart could not load. Check the internet once, then it works offline.</div>'; return; }
  if (!document.body.contains(box) || tv) return;
  const tf = state.tf || 'day';
  const data = chartSeries(tf), n = data.bars.length;
  if (!n) { box.innerHTML = '<div class="empty">No payments yet.</div>'; return; }
  const css = getComputedStyle(document.documentElement), v = k => css.getPropertyValue(k).trim();
  const LWC = window.LightweightCharts;
  const fmtTick = t => {
    const s = timeStr(t);
    if (tf === 'fy') return 'FY' + fyOf(s).slice(2);
    if (tf === 'month') return new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, 1).toLocaleDateString('en-IN', { month: 'short' }) + (s.slice(5, 7) === '01' ? ' ' + s.slice(2, 4) : '');
    return s.slice(8, 10) === '01' ? new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, 1).toLocaleDateString('en-IN', { month: 'short' }) : String(+s.slice(8, 10));
  };
  const chart = LWC.createChart(box, {
    autoSize: true,
    layout: { background: { type: 'solid', color: 'transparent' }, textColor: v('--ink-2'), fontSize: 11, fontFamily: getComputedStyle(document.body).fontFamily },
    grid: { vertLines: { visible: false }, horzLines: { color: v('--grid') } },
    rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.14, bottom: 0 } },
    timeScale: { borderVisible: false, rightOffset: 1, minBarSpacing: 1.5, tickMarkFormatter: fmtTick, lockVisibleTimeRangeOnResize: true },
    crosshair: { mode: LWC.CrosshairMode.Normal,
      vertLine: { color: v('--ink-2'), width: 1, style: LWC.LineStyle.Dashed, labelVisible: false },
      horzLine: { visible: false, labelVisible: false } },
    localization: { locale: 'en-IN', priceFormatter: p => shortInr(p) },
    handleScale: { axisPressedMouseMove: false }
  });
  const bars = chart.addHistogramSeries({ color: v('--s1'), priceFormat: { type: 'custom', formatter: shortInr, minMove: 1 }, priceLineVisible: false, lastValueVisible: false });
  bars.setData(data.bars);
  const lineSeries = data.lines.map(l => {
    const ser = chart.addLineSeries({ color: v(l.color), lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerRadius: 4,
      pointMarkersVisible: tf !== 'day' && l.id !== 'avg', visible: lineOn(l.id, tf), priceFormat: { type: 'custom', formatter: shortInr, minMove: 1 } });
    ser.setData(l.data);
    return ser;
  });
  const plan = budgetPlan();
  if (tf === 'month' && plan.total) bars.createPriceLine({ price: plan.total, color: v('--ink-2'), lineWidth: 1, lineStyle: LWC.LineStyle.Dotted, axisLabelVisible: true, title: 'Budget' });

  const ts = chart.timeScale();
  const idxOf = date => { let i = data.bars.findIndex(p => p.time > date); i = i < 0 ? n - 1 : Math.max(0, i - 1); return i; };
  const keep = state.tvKeep && state.tvKeep.tf === tf ? state.tvKeep.range : null;
  const focus = state.tvFocus; state.tvFocus = null; state.tvKeep = null;
  if (focus) { const i = idxOf(focus.center); ts.setVisibleLogicalRange({ from: i - focus.width / 2, to: i + focus.width / 2 }); }
  else if (keep) ts.setVisibleLogicalRange(keep);
  else { const show = tf === 'day' ? 31 : tf === 'month' ? 12 : 4; ts.setVisibleLogicalRange({ from: n - show - 0.5, to: n - 0.5 }); }

  const legend = () => {
    $('#tv-legend').innerHTML = `<span><i style="background:${v('--s1')}"></i>Spent</span>` + data.lines.map(l =>
      `<button class="lg ${lineOn(l.id, tf) ? 'on' : ''}" data-line="${l.id}" aria-pressed="${lineOn(l.id, tf)}"><i class="line" style="background:${v(l.color)}"></i>${esc(l.name)}</button>`).join('') +
      (tf === 'month' && plan.total ? '<span><i class="dash dot"></i>Budget</span>' : '');
  };
  legend();
  $('#tv-legend').onclick = e => {
    const btn = e.target.closest('[data-line]'); if (!btn) return;
    const i = data.lines.findIndex(l => l.id === btn.dataset.line);
    const on = !lineOn(btn.dataset.line, tf);
    state.tvShow = Object.assign({}, state.tvShow, { [tf + ':' + btn.dataset.line]: on });
    lineSeries[i].applyOptions({ visible: on });
    legend(); read(state.tvSel && state.tvSel.tf === tf ? state.tvSel.s : data.bars[n - 1].time);
  };
  const idx = new Map(data.bars.map((p, i) => [p.time, i]));
  const read = s => {
    const i = idx.get(s); if (i === undefined) return;
    state.tvSel = { tf, s };
    const extra = data.lines.filter(l => l.id !== 'avg' && lineOn(l.id, tf) && l.data[i].value)
      .map(l => `<span class="rv"><i style="background:${v(l.color)}"></i>${esc(l.name)} ${inr(l.data[i].value)}</span>`).join('');
    $('#tv-read').innerHTML = `<b class="num">${inr(data.bars[i].value)}</b> <span class="muted">spent · ${esc(tvLabel(tf, s))}</span>
      ${extra ? `<span class="rvs">${extra}</span>` : ''}`;
  };
  read(data.bars[n - 1].time);
  chart.subscribeCrosshairMove(p => { if (p.time) read(timeStr(p.time)); });
  chart.subscribeClick(p => { if (p.time) read(timeStr(p.time)); });

  // zoom far out / in -> change granularity, centred where the user is looking
  let settled = false; setTimeout(() => { settled = true; }, 500);
  ts.subscribeVisibleLogicalRangeChange(r => {
    if (!settled || !r) return;
    clearTimeout(mountSpendChart.t);
    mountSpendChart.t = setTimeout(() => {
      if (!tv || tv.chart !== chart) return;
      const span = r.to - r.from;
      const mid = data.bars[Math.max(0, Math.min(n - 1, Math.round((r.from + r.to) / 2)))].time;
      let next = null, f = null;
      if (tf === 'day' && span > 100) { next = 'month'; f = { center: mid.slice(0, 7) + '-01', width: 12 }; }
      else if (tf === 'month' && span < 2.5) { next = 'day'; f = { center: mid.slice(0, 8) + '15', width: 31 }; }
      else if (tf === 'month' && span > 30) { next = 'fy'; f = { center: fyOf(mid).slice(0, 4) + '-04-01', width: 4 }; }
      else if (tf === 'fy' && span < 1.6) { next = 'month'; f = { center: shiftMonth(fyOf(mid).slice(0, 4) + '-04', 6) + '-01', width: 12 }; }
      if (!next) return;
      state.tf = next; state.tvFocus = f;
      $$('[data-tf]').forEach(b => b.classList.toggle('on', b.dataset.tf === next));
      $('#tv-sub').textContent = TF[next];
      mountSpendChart();
    }, 350);
  });
  tv = { chart, tf };
}

// ------------------------------------------------------------ rendering

function render() {
  $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === state.tab));
  const titles = { home: 'Overview', list: 'Payments', insights: 'Insights', reports: 'Reports', settings: 'Settings' };
  $('#title').textContent = titles[state.tab] || 'Overview';
  const hr = new Date().getHours();
  $('#hello').textContent = state.tab === 'home' ? (hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening') : new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
  const urgent = state.data ? insights().filter(i => i.w >= 3).length : 0;
  $('#ins-dot').hidden = !urgent; $('#ins-dot').textContent = urgent;
  const banner = $('#banner');
  const outbox = (load(LS.outbox) || []).length;
  if (!connected()) {
    banner.hidden = false;
    banner.innerHTML = 'Showing <b>sample data</b>. Connect your Google Sheet in Settings to see your real payments.';
  } else if (outbox) {
    banner.hidden = false; banner.textContent = `${outbox} entry waiting to sync.`;
  } else banner.hidden = true;
  unmountSpendChart();
  const v = $('#view');
  v.innerHTML = ({ home: viewHome, list: viewList, insights: viewInsights, reports: viewReports, settings: viewSettings }[state.tab] || viewHome)();
  v.classList.remove('fade'); void v.offsetWidth; v.classList.add('fade');
  bindView(v);
  $$('.hscroll', v).forEach(h => { h.scrollLeft = h.scrollWidth; });
  if ($('#tv')) mountSpendChart();
}

function txRow(t) {
  const c = catInfo(t.category);
  const isIn = t.type === 'Credit', transfer = kindOf(t) === 'Transfer';
  const shifted = effMonth(t) !== t.date.slice(0, 7) ? 'counts for ' + monthName(effMonth(t), true) : '';
  const meta = [t.person && (isIn ? 'from ' : 'for ') + t.person, t.bank, t.mode, t.source === 'Auto' ? 'added automatically' : '', shifted].filter(Boolean).join(' · ');
  return `<button class="tx${transfer ? ' muted-row' : ''}" data-open="${esc(t.id)}">
    <span class="avatar" style="--c:${t.review ? 'var(--s-other)' : catColor(c.name)}">${esc(t.review ? '❓' : (c.emoji || '📦'))}</span>
    <span class="mid"><span class="name">${esc(t.payee || (isIn ? 'Money received' : 'Payment'))}</span>
      <span class="sub">${t.review ? '<span class="badge">Needs category</span>' : `<span class="cat">${esc(c.name)}</span>`}${meta ? ' · ' + esc(meta) : ''}</span></span>
    <span class="right"><span class="amt ${isIn ? 'in' : ''}">${isIn ? '+' : '−'}${inr(t.amount, t.amount % 1 !== 0)}</span>
      <span class="time">${esc(t.time || '')}${t.getBack === 'Yes' ? ' · to get back' : ''}</span></span>
  </button>`;
}

function ring(pct, cls) {
  const R = 30, C = 2 * Math.PI * R, len = Math.min(100, pct) / 100 * C;
  return `<svg class="ring ${cls}" viewBox="0 0 76 76" aria-hidden="true"><circle cx="38" cy="38" r="${R}" class="ring-bg"/>
    <circle cx="38" cy="38" r="${R}" class="ring-fg" stroke-dasharray="${len.toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 38 38)"/>
    <text x="38" y="43" text-anchor="middle">${Math.round(pct)}%</text></svg>`;
}

function viewHome() {
  if (!state.data) return '<div class="empty">Connecting to your Google Sheet…<br><span class="small">The first time can take up to 10 seconds. After that the app opens instantly.</span></div>';
  const month = monthKey(new Date());
  const mtx = txs().filter(t => inPeriod(t, month, 'month'));
  const spent = sum(mtx.filter(isSpend)), saved = sum(mtx.filter(isSaving)), income = sum(mtx.filter(isIncome));
  const todaySpend = sum(txs().filter(t => t.date === todayStr() && isSpend(t)));
  const plan = budgetPlan(), budget = plan.total;
  const review = txs().filter(t => t.review);
  const unparsed = state.data.unparsed || [];
  const recent = sortDesc(txs()).slice(0, 6);
  const bankTotal = bankBalances().reduce((a, b) => a + b.amount, 0);
  const pct = budget ? spent / budget * 100 : 0;
  const dim = daysInMonth(month), day = new Date().getDate();
  const bal = bankBalances(), total = bal.reduce((a, b) => a + b.amount, 0);
  const asOf = bal.length ? bal.map(b => b.asOf).sort()[0] : '';

  return `
  <section class="hero">
    <div class="hero-top"><span class="eyebrow">${ic('wallet')} Total in your banks</span>${asOf ? `<span class="as-of">statements to ${esc(dayLabel(asOf))}</span>` : ''}</div>
    <div class="hero-big num">${bal.length ? (total < 0 ? '−' : '') + inr(total) : '—'}</div>
    ${bal.length ? `<div class="banks">${bal.map(b => `<button class="bank" data-drill-bank="${esc(b.bank)}">
        <span class="bank-name">${ic('bank')} ${esc(b.bank)}</span><b class="num">${b.amount < 0 ? '−' : ''}${inr(b.amount)}</b>
        <span class="bank-sub">${b.after ? `+${b.after} new` : 'as per statement'}</span></button>`).join('')}</div>`
      : '<p class="hero-note">Import a bank statement once to see each account\'s balance here.</p>'}
  </section>

  <section class="card month-card">
    <div class="mc-top">
      <div><div class="eyebrow dark">${esc(monthName(month).split(' ')[0])} spending</div>
        <div class="big num">${inr(spent)}</div>
        <div class="muted small">${budget ? (spent > budget ? `<span class="status crit">▲ ${inr(spent - budget)} over</span> the ${inr(budget)} budget` : `${inr(budget - spent)} left of ${inr(budget)} · ${dim - day} days to go`) : `${day} of ${dim} days`}</div></div>
      ${budget ? ring(pct, spent > budget ? 'crit' : forecast(null, spent) > budget * 1.05 ? 'warn' : '') : ''}
    </div>
    <div class="stats">
      <div><span>Today</span><b class="num">${shortInr(todaySpend)}</b></div>
      <div><span>Income</span><b class="num in">${shortInr(income)}</b></div>
      <div><span>Saved</span><b class="num">${shortInr(saved)}</b></div>
      <button class="stat-btn" data-act="left-explain"><span>Left in banks ${ic('right')}</span><b class="num ${bankTotal < 0 ? 'neg' : ''}">${shortInr(bankTotal)}</b></button>
    </div>
  </section>

  ${review.length ? `<button class="card action" data-act="review"><span class="pill">${review.length}</span>
    <span><b>Payment${review.length > 1 ? 's' : ''} need a category</b><br><span class="muted small">Sort them in a few taps</span></span>${ic('right', 'go')}</button>` : ''}
  ${unparsed.length ? `<button class="card action" data-act="unparsed"><span class="pill">${unparsed.length}</span>
    <span><b>Messages I could not read</b><br><span class="muted small">Check and add them by hand</span></span>${ic('right', 'go')}</button>` : ''}

  ${incomeFlowChart()}

  ${plan.rows.length ? `<section class="card"><div class="card-head"><div><h2>Budgets</h2><div class="card-sub">Automatic, from your last ${plan.months} month${plan.months > 1 ? 's' : ''}</div></div>
    <button class="link small" data-tab-go="insights">All ${ic('right')}</button></div>${budgetRows(mtx, 4)}</section>` : ''}

  <section class="card"><div class="card-head"><h2>Recent</h2><button class="link small" data-tab-go="list">See all ${ic('right')}</button></div>
    ${recent.length ? recent.map(txRow).join('') : '<div class="empty">No payments yet.</div>'}
  </section>`;
}

function viewInsights() {
  if (!state.data) return '<div class="empty">Loading…</div>';
  const ins = insights();
  const month = monthKey(new Date());
  const mtx = txs().filter(t => inPeriod(t, month, 'month'));
  const plan = budgetPlan();
  const groups = [
    ['Needs attention', ins.filter(i => i.w >= 3)],
    ['To do', ins.filter(i => i.w === 2)],
    ['Good to know', ins.filter(i => i.w <= 1)]
  ];
  const label = i => i.drill ? 'See payments' : i.act === 'review' ? 'Sort now' : i.act === 'owed' ? 'See who' : i.open ? 'Open payment' : i.tab === 'settings' ? 'Import statement' : '';
  const card = i => `<section class="card insight w${i.w}"><div class="ico">${esc(i.icon)}</div><div>
      <h3>${esc(i.title)}</h3><p>${esc(i.text)}</p>
      ${label(i) ? `<button class="go-btn" ${i.drill ? `data-drill-cat="${esc(i.drill)}"` : i.act ? `data-act="${esc(i.act)}"` : i.open ? `data-open="${esc(i.open)}"` : `data-tab-go="${esc(i.tab)}"`}>${label(i)} ${ic('right')}</button>` : ''}
    </div></section>`;
  return `
  <div class="ins-summary">
    <div class="crit"><b>${groups[0][1].length}</b><span>Need attention</span></div>
    <div class="todo"><b>${groups[1][1].length}</b><span>To do</span></div>
    <div><b>${groups[2][1].length}</b><span>Good to know</span></div>
  </div>
  ${ins.length ? groups.filter(g => g[1].length).map(([t, l]) => `<div class="sec-title">${t}</div>${l.map(card).join('')}`).join('')
    : '<div class="card empty">Nothing to flag right now. 🎉<br>Insights appear as your payments come in.</div>'}
  <div class="sec-title">Trends</div>
  ${spendChartCard()}
  <div class="sec-title">This month</div>
  ${donutChart(mtx.filter(isSpend)) || '<section class="card empty">No spending yet this month.</section>'}
  ${paceChart(month)}
  <section class="card"><div class="card-head"><div><h2>Budgets</h2><div class="card-sub">Set automatically every month</div></div></div>
    ${budgetRows(mtx)}
    ${plan.rows.length ? `<p class="muted small">Each budget is your usual month for that category over the last ${plan.months} month${plan.months > 1 ? 's' : ''}
      (one unusually big month is capped). Average income ${inr(plan.income)}, savings ${inr(plan.saving)} a month, so up to ${inr(Math.max(0, plan.room))} is
      available for spending.${plan.scaled ? ' Your usual spending was more than that, so the flexible budgets were reduced to fit.' : ''}
      To set your own number for a category, use Settings → Categories.</p>` : ''}
  </section>
  <p class="muted small foot">Insights are patterns found in your own payments, to help you notice things. They are not financial or tax advice.</p>`;
}

/** Money moved between your own accounts (own transfers, FD closures, MF redemptions). Loans are NOT own money moving. */
function isOwnMove(t) { return kindOf(t) === 'Transfer' && !/loan/i.test(t.category); }
const EMPTY_FILTERS = () => ({ q: '', type: '', category: '', bank: '', mode: '', person: '', day: '', transfers: true });   // own transfers counted by default: totals match the bank

function filteredList() {
  const f = state.filters;
  const q = (f.q || '').trim().toLowerCase();
  return sortDesc(txs().filter(t => (f.day ? t.date === f.day : inBankPeriod(t))
    && (f.transfers || f.category || !isOwnMove(t))
    && (!f.type || (f.type === 'review' ? t.review : t.type === f.type))
    && (!f.category || t.category === f.category)
    && (!f.bank || t.bank === f.bank)
    && (!f.mode || t.mode === f.mode)
    && (!f.person || t.person === f.person)
    && (!q || [t.payee, t.note, t.person, t.upi, t.category, t.bank, t.mode, String(t.amount)].join(' ').toLowerCase().includes(q))));
}

function periodNav() {
  const all = state.period === 'all';
  return `<div class="periodnav">
    <div class="seg sm full">${[['month', 'Month'], ['year', 'Year'], ['fy', 'FY'], ['all', 'All time']].map(([k, l]) => `<button data-period="${k}" class="${state.period === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="monthnav">${all ? '' : `<button class="round" data-shift="-1" aria-label="Previous">${ic('left')}</button>`}
    <strong>${esc(periodLabel())}</strong>
    ${all ? '' : `<button class="round" data-shift="1" aria-label="Next">${ic('right')}</button>`}</div></div>`;
}

function options(list, sel, all) {
  return `<option value="">${esc(all)}</option>` + list.map(v => {
    const [val, lab] = Array.isArray(v) ? v : [v, v];
    return `<option value="${esc(val)}" ${val === sel ? 'selected' : ''}>${esc(lab)}</option>`;
  }).join('');
}

function viewList() {
  if (!state.data) return '<div class="empty">Loading…</div>';
  const f = state.filters;
  const usedBanks = bankNames().concat(['Cash']).filter(b => txs().some(t => t.bank === b));
  const chip = (key, val, label) => `<button class="fchip ${f[key] === val ? 'on' : ''}" data-chip="${key}:${esc(val)}">${label}</button>`;
  const fullDay = d => { const [Y, M, D] = d.split('-').map(Number); return new Date(Y, M - 1, D).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }); };
  const active = [
    f.category && ['category', catInfo(f.category).emoji + ' ' + f.category],
    f.mode && ['mode', f.mode],
    f.person && ['person', f.person]
  ].filter(Boolean);
  return `
  <div class="list-top">
    <label class="searchbox">${ic('search')}<input type="search" placeholder="Search payee, note, amount" value="${esc(f.q)}" data-search enterkeyhint="search"></label>
    ${f.day ? `<div class="monthnav"><strong>${esc(fullDay(f.day))}</strong><button class="fchip on" data-act="clear-day">Whole month ${ic('x')}</button></div>` : periodNav()}
    <div class="chiprow">
      ${chip('type', '', 'All')}${chip('type', 'Debit', 'Money out')}${chip('type', 'Credit', 'Money in')}${txs().some(t => t.review) ? chip('type', 'review', 'Needs category') : ''}
      <span class="sep"></span>${usedBanks.map(b => chip('bank', b, b)).join('')}
      <span class="sep"></span><button class="fchip ${f.transfers ? 'on' : ''}" data-act="toggle-transfers">${ic('repeat')} Own transfers</button>
      <button class="fchip" data-act="filters">${ic('sliders')} More</button>
    </div>
    ${active.length ? `<div class="chiprow active-filters">${active.map(([k, l]) => `<button class="fchip on" data-clear="${k}">${esc(l)} ${ic('x')}</button>`).join('')}
      <button class="link small" data-act="clear-filters">Clear all</button></div>` : ''}
  </div>
  <div id="list-body">${listBody()}</div>`;
}

/** Totals and rows for the current filters. The totals always add up exactly to the rows shown. */
function listBody() {
  const f = state.filters;
  const list = filteredList();
  const out = list.filter(t => t.type === 'Debit'), inn = list.filter(t => t.type === 'Credit');
  const part = (l, test) => sum(l.filter(test));
  const outParts = [['Spent', part(out, isSpend)], ['Saved', part(out, isSaving)], ['Loans', part(out, isLoanOut)], ['Own transfers', part(out, isOwnMove)]].filter(x => x[1]);
  const inParts = [['Income', part(inn, isIncome)], ['Loans back', part(inn, isLoanIn)], ['Own transfers', part(inn, isOwnMove)]].filter(x => x[1]);
  const byDay = {};
  list.forEach(t => { (byDay[t.date] = byDay[t.date] || []).push(t); });
  const net = l => sum(l.filter(t => t.type === 'Credit')) - sum(l.filter(t => t.type === 'Debit'));
  const fullDay = d => { const [Y, M, D] = d.split('-').map(Number); return new Date(Y, M - 1, D).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }); };
  const hiddenMoves = !f.transfers && !f.category ? txs().filter(t => (f.day ? t.date === f.day : inBankPeriod(t)) && isOwnMove(t)).length : 0;
  return `
  <div class="sumstrip">
    <div><span>Money out · ${out.length}</span><b class="num">${inr(sum(out))}</b>${outParts.length > 1 ? `<em>${outParts.map(([n, v]) => `${n} ${shortInr(v)}`).join(' · ')}</em>` : ''}</div>
    <div><span>Money in · ${inn.length}</span><b class="num in">${inr(sum(inn))}</b>${inParts.length > 1 ? `<em>${inParts.map(([n, v]) => `${n} ${shortInr(v)}`).join(' · ')}</em>` : ''}</div>
  </div>
  ${hiddenMoves ? `<p class="muted small note-line">${hiddenMoves} transfer${hiddenMoves > 1 ? 's' : ''} between your own accounts hidden, so totals will not match the bank · <button class="link small" data-act="toggle-transfers">Show</button></p>` : ''}
  ${Object.keys(byDay).length ? Object.entries(byDay).map(([d, l]) => {
    const n = net(l);
    return `<div class="day-head"><span><b>${esc(dayLabel(d))}</b>${['Today', 'Yesterday'].includes(dayLabel(d)) ? ' · ' + esc(fullDay(d)) : ''}</span><span class="num ${n > 0 ? 'in' : ''}">${n ? (n > 0 ? '+' : '−') + inr(n) : ''}</span></div>
    <div class="card list-card">${l.map(txRow).join('')}</div>`;
  }).join('') : '<div class="card empty">Nothing here for these filters.</div>'}
  ${list.length ? `<button class="btn ghost" data-act="csv">Export these ${list.length} (CSV)</button>` : ''}`;
}

/** How this month's money adds up to what is in the banks now (bank entries only; cash is outside the banks). */
function openLeftExplain() {
  const month = monthKey(new Date());
  const bal = bankBalances(), total = bal.reduce((a, b) => a + b.amount, 0);
  const banks = new Set(bal.map(b => b.bank));
  // calendar days of this month, so "brought forward" is simply what the banks held at the end of last month
  const l = txs().filter(t => t.date.slice(0, 7) === month && banks.has(t.bank));
  const net = sum(l.filter(t => t.type === 'Credit')) - sum(l.filter(t => t.type === 'Debit'));
  const carried = total - net;
  const early = txs().filter(t => t.category === 'Salary' && t.type === 'Credit' && effMonth(t) === month && t.date.slice(0, 7) !== month);
  const rows = [
    ['Brought forward', carried, 'in your banks at the end of ' + monthName(shiftMonth(month, -1)).split(' ')[0]
      + (early.length ? `, including ${monthName(month).split(' ')[0]}'s salary ${inr(sum(early))} paid on ${dayLabel(early[0].date)}` : '')],
    ['Income', sum(l.filter(isIncome)), 'salary, interest, refunds'],
    ['Loans back', sum(l.filter(isLoanIn)), ''],
    ['Spent', -sum(l.filter(isSpend)), ''],
    ['Saved & invested', -sum(l.filter(isSaving)), 'MF, RD, gold, insurance'],
    ['Loans given / repaid', -sum(l.filter(isLoanOut)), ''],
    ['Own money moved', sum(l.filter(t => isOwnMove(t) && t.type === 'Credit')) - sum(l.filter(t => isOwnMove(t) && t.type === 'Debit')), 'FD closed, MF redeemed, transfers between your accounts']
  ].filter(r => Math.abs(r[1]) >= 0.5);
  const sign = v => (v < 0 ? '−' : '+') + inr(v, Math.abs(v) % 1 >= 0.005);
  openSheet('Left in your banks', `
    <section class="card">
      ${rows.map(([n, v, note], i) => `<div class="flowrow"><span>${esc(n)}${note ? `<small class="muted"> · ${esc(note)}</small>` : ''}</span><b class="num ${v < 0 ? '' : 'in'}">${i ? sign(v) : inr(v)}</b><em></em></div>`).join('')}
      <div class="flowrow total"><span>Left in your banks now</span><b class="num">${inr(total)}</b><em></em></div>
    </section>
    <section class="card">${bal.map(b => `<div class="flowrow"><span>${ic('bank')} ${esc(b.bank)}</span><b class="num">${inr(b.amount, true)}</b><em></em></div>`).join('')}
      <p class="muted small">Each bank: its latest statement or the balance you typed, plus everything added after it.
        If a bank shows a different number in its app, a payment is missing here: add it with ＋ or type the bank's balance in Settings → Bank accounts.</p></section>`);
}

function openFilters() {
  const f = state.filters;
  openSheet('Filters', `
    <label class="field"><span>Category</span><select id="ff-category">${options(cats().map(c => [c.name, c.emoji + ' ' + c.name]), f.category, 'Any category')}</select></label>
    <label class="field"><span>Payment mode</span><select id="ff-mode">${options([...new Set(txs().map(t => t.mode).filter(Boolean))].sort(), f.mode, 'Any mode')}</select></label>
    ${persons().length ? `<label class="field"><span>Person</span><select id="ff-person">${options(persons(), f.person, 'Anyone')}</select></label>` : ''}
    <button class="btn" id="ff-apply">Show payments</button>
    <button class="btn ghost" id="ff-clear">Clear all filters</button>`, el => {
    $('#ff-apply', el).addEventListener('click', () => {
      f.category = $('#ff-category', el).value; f.mode = $('#ff-mode', el).value; f.person = $('#ff-person', el)?.value || '';
      closeSheet(); render();
    });
    $('#ff-clear', el).addEventListener('click', () => { state.filters = EMPTY_FILTERS(); closeSheet(); render(); });
  });
}

function viewReports() {
  if (!state.data) return '<div class="empty">Loading…</div>';
  const list = txs().filter(t => inPeriod(t));
  const spend = list.filter(isSpend);
  const spent = sum(spend), saved = sum(list.filter(isSaving)), income = sum(list.filter(isIncome));
  const byCat = {};
  spend.forEach(t => { const c = byCat[t.category] = byCat[t.category] || { v: 0, n: 0 }; c.v += t.amount; c.n++; });
  const catRows = Object.entries(byCat).sort((a, b) => b[1].v - a[1].v);
  const top = catRows.length ? catRows[0][1].v : 1;
  const group = (key, l) => {
    const g = {};
    l.forEach(t => { const k = t[key] || '—'; const o = g[k] = g[k] || { out: 0, inn: 0, n: 0 }; if (t.type === 'Debit') o.out += t.amount; else o.inn += t.amount; o.n++; });
    return Object.entries(g).sort((a, b) => (b[1].out + b[1].inn) - (a[1].out + a[1].inn));
  };
  const payees = (() => {
    const g = {};
    spend.forEach(t => { const k = t.payee || '—'; const o = g[k] = g[k] || { v: 0, n: 0, cat: t.category }; o.v += t.amount; o.n++; });
    return Object.entries(g).sort((a, b) => b[1].v - a[1].v).slice(0, 10);
  })();
  const nonTransfer = list.filter(t => kindOf(t) !== 'Transfer');
  const people = {};
  txs().filter(t => t.person).forEach(t => {
    const p = people[t.person] = people[t.person] || { given: 0, back: 0, pending: 0 };
    if (t.type === 'Debit') { p.given += t.amount; if (t.getBack === 'Yes') p.pending += t.amount; }
    else p.back += t.amount;
  });
  const peopleRows = Object.entries(people).sort((a, b) => b[1].pending - a[1].pending || b[1].given - a[1].given);
  const savingCats = cats().filter(c => c.kind === 'Saving').map(c => [c, sum(list.filter(t => isSaving(t) && t.category === c.name))]).filter(x => x[1] > 0);
  // Where the income went: spending, savings and loans (net of loans that came back), and what is left over.
  const loansOut = sum(list.filter(isLoanOut)), loansIn = sum(list.filter(isLoanIn)), loansNet = loansOut - loansIn;
  const used = spent + saved + Math.max(0, loansNet);
  const leftV = income + Math.max(0, -loansNet) - used;
  const base = Math.max(income + Math.max(0, -loansNet), used, 1);
  const flow = [['Spent', spent, 'var(--s1)'], ['Saved & invested', saved, 'var(--s3)'], ['Loans given / repaid', Math.max(0, loansNet), 'var(--s7)']].filter(x => x[1] > 0);
  // bank view for the same period: actual dates, every credit and debit (matches the statements)
  const bankList = txs().filter(t => inBankPeriod(t));
  const banks = group('bank', bankList);

  return `${periodNav()}
  <section class="card">
    <div class="card-head"><div><h2>Where your income went</h2><div class="card-sub">${esc(periodTitle())} · income ${inr(income)}${loansNet < 0 ? ' + loans returned ' + inr(-loansNet) : ''}${salaryDay() ? ' · salary counted in the month it is for' : ''}</div></div></div>
    <div class="flowbar">${flow.map(([n, v, c]) => `<i style="width:${(v / base * 100).toFixed(2)}%;background:${c}" title="${esc(n)}"></i>`).join('')}${leftV > 0 ? `<i class="rest" style="width:${(leftV / base * 100).toFixed(2)}%"></i>` : ''}</div>
    ${flow.map(([n, v, c]) => `<div class="flowrow"><span><i style="background:${c}"></i>${esc(n)}</span><b class="num">${inr(v)}</b><em>${income && used <= income ? Math.round(v / income * 100) + '%' : ''}</em></div>`).join('')}
    <div class="flowrow total"><span>${leftV >= 0 ? '<i class="rest"></i>Unspent income' : 'Paid from your bank balance'}</span><b class="num ${leftV < 0 ? 'neg' : 'in'}">${inr(leftV)}</b><em>${income && leftV >= 0 ? Math.round(leftV / income * 100) + '%' : ''}</em></div>
    <p class="muted small">${leftV >= 0 ? 'Unspent income is the part of this income that was not spent, saved or lent. It is not your bank balance: that also includes money from earlier months (Home → Left in banks).'
      : 'More went out than came in this period, so the difference came from money already in your accounts.'}</p>
  </section>

  <section class="card"><h2>Spending by category</h2><p class="card-sub" style="margin:-8px 0 10px">Same as Home and Insights</p>
    ${catRows.length ? catRows.map(([name, o]) => {
      const c = catInfo(name);
      return `<button class="hbar" data-drill-cat="${esc(name)}">
        <span>${esc(c.emoji)} ${esc(name)} <span class="muted small">· ${o.n}</span></span>
        <span class="num"><b>${inr(o.v)}</b> <span class="muted small">${Math.round(o.v / spent * 100)}%</span></span>
        <span class="track"><i style="width:${(o.v / top * 100).toFixed(1)}%;background:${catColor(name)}"></i></span></button>`;
    }).join('') : '<div class="empty">No spending in this period.</div>'}
  </section>

  ${savingCats.length ? `<section class="card"><h2>Savings &amp; investments</h2><table>
    ${savingCats.map(([c, v]) => `<tr data-drill-cat="${esc(c.name)}"><td>${esc(c.emoji)} ${esc(c.name)}</td><td class="r"><b>${inr(v)}</b></td></tr>`).join('')}</table></section>` : ''}

  <section class="card"><h2>Top places you paid</h2>
    ${payees.length ? `<table><tr><th>Paid to</th><th class="r">Times</th><th class="r">Total</th></tr>
    ${payees.map(([p, o]) => `<tr><td>${esc(p)}<div class="muted small">${esc(o.cat)}</div></td><td class="r">${o.n}</td><td class="r"><b>${inr(o.v)}</b></td></tr>`).join('')}</table>` : '<div class="empty">Nothing yet.</div>'}
  </section>

  <div class="sec-title">Bank view · same as Payments</div>
  <section class="card"><div class="card-head"><div><h2>By bank account</h2><div class="card-sub">${esc(periodTitle())}</div></div></div>
    <table><tr><th>Bank</th><th class="r">Money in</th><th class="r">Money out</th><th class="r">Net</th></tr>
    ${banks.map(([b, o]) => `<tr data-drill-bank="${esc(b)}"><td>${esc(b)}<div class="muted small">${o.n} entries</div></td><td class="r in">${inr(o.inn)}</td><td class="r">${inr(o.out)}</td><td class="r ${o.inn - o.out < 0 ? 'neg' : ''}"><b>${o.inn - o.out < 0 ? '−' : '+'}${inr(o.inn - o.out)}</b></td></tr>`).join('')}
    <tr class="tot"><td>All banks</td><td class="r in">${inr(sum(bankList.filter(t => t.type === 'Credit')))}</td><td class="r">${inr(sum(bankList.filter(t => t.type === 'Debit')))}</td><td class="r"><b>${inr(sum(bankList.filter(t => t.type === 'Credit')) - sum(bankList.filter(t => t.type === 'Debit')))}</b></td></tr></table>
    <p class="muted small">Every credit and debit, including transfers between your accounts, same as the Payments page. Salary paid on the last working day counts for the next month. Tap a bank to see its payments.</p>
  </section>

  <section class="card"><div class="card-head"><div><h2>By payment mode</h2><div class="card-sub">${esc(periodTitle())}</div></div></div>
    <table><tr><th>Mode</th><th class="r">Entries</th><th class="r">Money out</th><th class="r">Money in</th></tr>
    ${group('mode', bankList).map(([m, o]) => `<tr><td>${esc(m)}</td><td class="r">${o.n}</td><td class="r">${inr(o.out)}</td><td class="r in">${inr(o.inn)}</td></tr>`).join('')}
    <tr class="tot"><td>Total</td><td class="r">${bankList.length}</td><td class="r">${inr(sum(bankList.filter(t => t.type === 'Debit')))}</td><td class="r in">${inr(sum(bankList.filter(t => t.type === 'Credit')))}</td></tr></table>
    <p class="muted small">Every entry in ${esc(periodLabel())}, same as Payments. Use Month / Year / FY / All time at the top to change the period.</p>
  </section>

  ${taxCard()}

  <section class="card" id="people"><h2>Given or spent for others (all time)</h2>
    ${peopleRows.length ? `<table><tr><th>Person</th><th class="r">Given</th><th class="r">Got back</th><th class="r">To get</th></tr>
    ${peopleRows.map(([p, o]) => `<tr data-drill-person="${esc(p)}"><td>${esc(p)}</td><td class="r">${inr(o.given)}</td><td class="r">${inr(o.back)}</td><td class="r"><b>${o.pending ? inr(o.pending) : '—'}</b></td></tr>`).join('')}</table>
    <p class="muted small">"To get" counts payments marked <b>Get back: Yes</b>. Mark them <b>Returned</b> when paid back.</p>`
      : '<div class="empty">When you pay for someone, pick "For Others" and add their name.</div>'}
  </section>`;
}


function taxCard() {
  const fy = fyOf(state.month + '-01');
  const list = txs().filter(t => fyOf(t.date) === fy && taxOf(t));
  const rows = TAX_SECTIONS.map(sec => {
    const l = list.filter(t => taxOf(t) === sec.id && t.type === sec.side);
    return { sec, v: sum(l), n: l.length };
  }).filter(r => r.n);
  const regimeNote = taxRegime() === 'new'
    ? `<p class="small" style="margin:0 0 8px"><b>You are on the new tax regime.</b> These old-regime deductions mostly do not reduce your tax; they are listed for your records only.</p>`
    : '';
  return `<section class="card" id="tax"><h2>Tax-related payments · FY ${esc(fy)} (Apr–Mar)</h2>${regimeNote}
    ${rows.length ? rows.map(({ sec, v, n }) => {
      const pct = sec.limit ? v / sec.limit * 100 : 0;
      return `<div class="budget-row">
        <div class="row between"><span>${esc(sec.name)}</span><span class="num small"><b>${inr(v)}</b>${sec.limit ? ' / ' + inr(sec.limit) : ''}</span></div>
        ${sec.limit ? `<div class="meter"><i class="${pct >= 100 ? 'warn' : ''}" style="width:${Math.min(100, pct).toFixed(1)}%"></i></div>` : ''}
        <div class="muted small" style="margin-top:4px">${n} payment${n > 1 ? 's' : ''}${sec.newAct ? ' · new Act: ' + esc(sec.newAct) : ''}${pct >= 100 ? ' · limit reached, more does not reduce tax' : ''}${sec.note ? ' · ' + esc(sec.note) : ''}</div>
      </div>`;
    }).join('') : '<div class="empty">No tax-related payments tagged in this financial year yet.</div>'}
    <p class="muted small">Tagged from the category (e.g. Insurance → 80C, Health Insurance → 80D, Rent → HRA) or per payment
      (open a payment → <b>Tax section</b>; e.g. only ELSS mutual funds count for 80C).
      These deductions apply under the <b>old tax regime</b>; the new regime (the default) allows almost none of them.
      Check which regime you chose with your employer, keep receipts and certificates, and confirm with a tax advisor before filing.</p>
    <button class="btn ghost" data-act="csv-tax">Export tax payments for FY ${esc(fy)} (CSV)</button>
  </section>`;
}

function viewSettings() {
  const s = state.settings;
  return `
  <section class="card"><h2>Connect your Google Sheet</h2>
    <label class="field"><span>Web app URL (ends with /exec)</span><input id="set-url" type="url" value="${esc(s.url || '')}" placeholder="https://script.google.com/macros/s/…/exec" autocapitalize="off" autocorrect="off"></label>
    <label class="field"><span>Secret key (from the setup log)</span><input id="set-key" type="text" spellcheck="false" value="${esc(s.key || '')}" autocapitalize="off" autocorrect="off"></label>
    <button class="btn" data-act="connect">Save and test</button>
    ${state.data?.sheetUrl ? `<a class="btn ghost" style="text-align:center;text-decoration:none" href="${esc(state.data.sheetUrl)}" target="_blank" rel="noopener">Open my Google Sheet</a>` : ''}
  </section>
  <section class="card"><h2>Bank accounts</h2>
    <p class="muted small">Your accounts appear in the + form, filters, statement import and the balance cards.
      The balance is what the bank shows now; statements and alerts keep it up to date after that.</p>
    ${accounts().map(a => {
      const b = (state.data?.settings?.balances || {})[a.bank];
      return `<div class="acct-row"><span class="b-ico" style="--c:var(--s1)">${ic('bank')}</span>
        <span class="b-mid"><b>${esc(a.bank)}</b>${a.account ? ' · ' + esc(a.account) : ''}<br><span class="muted small">${b ? 'Balance ' + inr(b.amount) + ' on ' + esc(dayLabel(b.date)) + ' (' + esc(b.source === 'manual' ? 'typed' : b.source || 'statement') + ')' : 'No balance yet'}</span></span>
        <button class="link small" data-acct-bal="${esc(a.bank)}">Balance</button><button class="link small danger-link" data-acct-del="${esc(a.bank)}">Remove</button></div>`;
    }).join('')}
    <div class="grid2" style="margin-top:6px">
      <label class="field"><span>Bank name</span><input id="acct-bank" placeholder="e.g. HDFC" autocapitalize="characters"></label>
      <label class="field"><span>Last digits (optional)</span><input id="acct-no" inputmode="numeric" placeholder="e.g. 4321"></label>
    </div>
    <label class="field"><span>Balance now (optional)</span><input id="acct-amt" inputmode="decimal" placeholder="₹ as shown in the bank app"></label>
    <button class="btn ghost" data-act="acct-add">Add bank account</button>
  </section>
  ${recurringCard()}
  <section class="card"><h2>Tax regime</h2>
    <p class="muted small">Used only to word the tax card and insights. Ask your employer if unsure.</p>
    <div class="seg" style="display:flex"><button style="flex:1" data-regime="new" class="${taxRegime() === 'new' ? 'on' : ''}">New regime</button><button style="flex:1" data-regime="old" class="${taxRegime() === 'old' ? 'on' : ''}">Old regime</button></div>
  </section>
  <section class="card"><h2>Salary month</h2>
    <p class="muted small">Salary credited on or after this day of the month counts as <b>next month's</b> income
      (e.g. 25: salary on 30 Nov counts for December). <b>28–31 = last working day</b> (Mon–Fri) of each month: salary on that day, or one
      working day earlier for a bank holiday, counts for next month. 0 = off. Only the <b>💼 Salary</b> category moves.
      Tip: a day a few days before month end (like 25) also catches salary paid early for weekends or holidays.</p>
    <div class="row"><label class="field" style="flex:1;margin:0"><input id="set-salary-day" inputmode="numeric" value="${salaryDay() || ''}" placeholder="0 (off)"></label>
      <button class="btn" style="width:auto;margin:0;padding:11px 18px" data-act="salary-save">Save</button></div>
  </section>
  <section class="card"><h2>Import bank statement</h2>
    <p class="muted small">Download the statement from net banking as <b>Excel or CSV</b> (not PDF) and pick the file here.
      Payments already logged are skipped, so overlapping dates are fine.</p>
    <div class="grid2">
      <label class="field"><span>Bank</span><select id="imp-bank">${bankNames().concat(['Other']).map(b => `<option>${esc(b)}</option>`).join('')}</select></label>
      <label class="field"><span>Account last digits</span><input id="imp-acct" inputmode="numeric" placeholder="e.g. 546" value="${esc(commonAccount(bankNames()[0]))}"></label>
    </div>
    <label class="field"><span>Statement file</span><input id="imp-file" type="file" accept=".csv,.xls,.xlsx,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>
  </section>
  <section class="card"><h2>Categories and monthly budgets</h2>
    <p class="muted small">Kind: Expense counts as spending. Saving = MF, RD, FD, insurance. Transfer = between your own accounts (and FD withdrawals); not counted.
      Budget empty = automatic (your usual month); type a number to set your own. Last column: tax section used by default for that category.</p>
    <div id="cat-rows">${cats().map(catEditRow).join('')}</div>
    <button class="btn ghost" data-act="cat-add">Add category</button>
    <button class="btn" data-act="cat-save">Save categories</button>
  </section>
  <section class="card"><h2>Data</h2>
    <button class="btn ghost" data-act="csv-all">Export all payments (CSV)</button>
    <button class="btn ghost" data-act="sync">Sync now</button>
    ${connected() ? '' : '<p class="muted small">Sample data is shown until you connect.</p>'}
    <p class="muted small">Last sync: ${state.data?.at ? new Date(state.data.at).toLocaleString('en-IN') : 'never'}</p>
  </section>
  <section class="card"><h2>About</h2>
    <p class="muted small">Charts by TradingView Lightweight Charts™, Copyright (c) TradingView, Inc.,
      <a href="https://www.tradingview.com/" target="_blank" rel="noopener">tradingview.com</a> (Apache License 2.0).
      Spreadsheet import by SheetJS.</p>
  </section>`;
}
// ------------------------------------------------------------ monthly auto-debits
function recurring() { return state.data?.settings?.recurring || []; }
/** Debits that repeat with the same bank and amount on about the same day in at least 2 of the last 3 months. */
function recurringSuggestions() {
  const since = shiftMonth(monthKey(new Date()), -3) + '-01';
  const g = {};
  txs().filter(t => t.type === 'Debit' && t.date >= since && t.bank && t.bank !== 'Cash' && kindOf(t) !== 'Transfer' && t.source !== 'Auto').forEach(t => {
    const k = t.bank + '|' + t.amount.toFixed(2) + '|' + (t.payee || '').slice(0, 14);
    (g[k] = g[k] || []).push(t);
  });
  const have = recurring().map(r => r.bank + '|' + Number(r.amount).toFixed(2));
  const used = {};
  have.forEach(k => { used[k] = (used[k] || 0) + 1; });
  const out = [];
  Object.values(g).forEach(l => {
    const months = new Set(l.map(t => t.date.slice(0, 7)));
    if (months.size < 2) return;
    const days = l.map(t => +t.date.slice(8, 10)).sort((a, b) => a - b), day = days[Math.floor(days.length / 2)];
    if (days[days.length - 1] - days[0] > 6) return;                         // not on a steady day
    const perMonth = Math.round(l.length / months.size);
    const t = l[l.length - 1], k = t.bank + '|' + t.amount.toFixed(2);
    for (let i = 0; i < perMonth; i++) {
      if (used[k] > 0) { used[k]--; continue; }
      out.push({ name: t.payee, amount: t.amount, day, bank: t.bank, account: t.account, category: t.category, mode: t.mode === 'UPI' ? 'UPI' : 'Auto-debit' });
    }
  });
  return out.sort((a, b) => a.day - b.day);
}
function recurringCard() {
  const list = recurring().slice().sort((a, b) => a.day - b.day);
  const sugg = recurringSuggestions();
  const total = list.filter(r => r.active !== false).reduce((a, r) => a + Number(r.amount), 0);
  const ord = d => d + (d % 10 === 1 && d !== 11 ? 'st' : d % 10 === 2 && d !== 12 ? 'nd' : d % 10 === 3 && d !== 13 ? 'rd' : 'th');
  return `<section class="card" id="recurring"><h2>Monthly auto-debits</h2>
    <p class="muted small">Added automatically on their day each month (in the evening), so your balance stays right without typing them.
      If the payment is already there, or the bank takes it a few days later, nothing is added twice.</p>
    ${list.length ? list.map(r => `<div class="acct-row"><span class="b-ico" style="--c:${catColor(r.category)}">${esc(catInfo(r.category).emoji || '🔁')}</span>
      <span class="b-mid"><b>${esc(r.name || r.category)}</b> · ${inr(r.amount, Number(r.amount) % 1 !== 0)}<br>
        <span class="muted small">${ord(r.day)} of every month · ${esc(r.bank)} · ${esc(r.category)}</span></span>
      <button class="link small danger-link" data-rec-del="${esc(r.id)}">Remove</button></div>`).join('')
      + `<p class="small"><b>${inr(total, total % 1 !== 0)}</b> a month in ${list.length} auto-debit${list.length > 1 ? 's' : ''}.</p>`
      : '<p class="muted small">None yet.</p>'}
    ${sugg.length ? `<div class="sec-title" style="margin:14px 0 6px">Found in your payments</div>
      ${sugg.map((r, i) => `<div class="acct-row"><span class="b-mid"><b>${esc(r.name)}</b> · ${inr(r.amount, r.amount % 1 !== 0)}<br>
        <span class="muted small">around the ${ord(r.day)} · ${esc(r.bank)} · ${esc(r.category)}</span></span>
        <button class="link small" data-rec-add="${i}">Add</button></div>`).join('')}` : ''}
    <div class="sec-title" style="margin:14px 0 0">Add one yourself</div>
    <div class="grid2">
      <label class="field"><span>Name</span><input id="rec-name" placeholder="e.g. SIP, insurance, EMI"></label>
      <label class="field"><span>Amount</span><input id="rec-amt" inputmode="decimal" placeholder="₹"></label>
      <label class="field"><span>Day of month</span><input id="rec-day" inputmode="numeric" placeholder="1–31"></label>
      <label class="field"><span>Bank</span><select id="rec-bank">${bankNames().map(b => `<option>${esc(b)}</option>`).join('')}</select></label>
    </div>
    <label class="field"><span>Category</span><select id="rec-cat">${cats().filter(c => c.kind !== 'Income' && c.name !== 'Uncategorised').map(c => `<option value="${esc(c.name)}">${esc(c.emoji)} ${esc(c.name)}</option>`).join('')}</select></label>
    <button class="btn ghost" data-act="rec-add">Add auto-debit</button>
  </section>`;
}
function saveRecurring(list, msg) {
  mutate('settings', { settings: { recurring: list } }, () => { state.data.settings = Object.assign({}, state.data.settings, { recurring: list }); });
  toast(msg);
}

function catEditRow(c) {
  return `<div class="cat-row">
    <input value="${esc(c.emoji)}" data-c="emoji" aria-label="Emoji">
    <input value="${esc(c.name)}" data-c="name" aria-label="Name">
    <select data-c="kind">${['Expense', 'Saving', 'Income', 'Transfer'].map(k => `<option ${k === c.kind ? 'selected' : ''}>${k}</option>`).join('')}</select>
    <input value="${c.budget || ''}" data-c="budget" inputmode="numeric" placeholder="Budget" aria-label="Monthly budget">
    <select data-c="tax" aria-label="Tax section"><option value="">No tax</option>${TAX_SECTIONS.map(x => `<option ${x.id === c.tax ? 'selected' : ''}>${x.id}</option>`).join('')}</select>
  </div>`;
}

// ------------------------------------------------------------ sheet (modal) forms

function openSheet(title, html, bind) {
  $('#sheet-title').textContent = title;
  $('#sheet-body').innerHTML = html;
  $('#sheet').hidden = false;
  $('#sheet .sheet-card').scrollTop = 0;
  bind && bind($('#sheet-body'));
}
function closeSheet() { $('#sheet').hidden = true; $('#sheet-body').innerHTML = ''; }

function catChips(type, selected) {
  const wantKinds = type === 'Credit' ? ['Income', 'Transfer'] : ['Expense', 'Saving', 'Transfer'];
  return `<div class="chips">${cats().filter(c => wantKinds.includes(c.kind) && c.name !== 'Uncategorised')
    .map(c => `<button type="button" class="chip ${c.name === selected ? 'on' : ''}" data-cat="${esc(c.name)}">${esc(c.emoji)} ${esc(c.name)}</button>`).join('')}</div>`;
}

const PERSON_CATS = ['For Others', 'Received Back', 'Received'];

function txForm(t, mode) {
  const isNew = mode === 'add';
  return `
  <div class="seg" style="display:flex;margin:4px 0 6px"><button type="button" style="flex:1" data-type="Debit" class="${t.type !== 'Credit' ? 'on' : ''}">Money out</button><button type="button" style="flex:1" data-type="Credit" class="${t.type === 'Credit' ? 'on' : ''}">Money in</button></div>
  <label class="field"><input class="amount-input num" id="f-amount" inputmode="decimal" placeholder="₹0" value="${t.amount || ''}" ${isNew ? 'autofocus' : ''}></label>
  <label class="field"><span>${t.type === 'Credit' ? 'From' : 'Paid to'}</span><input id="f-payee" value="${esc(t.payee)}" placeholder="Shop, app or person"></label>
  <div class="field"><span>Category</span><div id="f-cats">${catChips(t.type, t.category)}</div></div>
  <div id="f-person-box" ${PERSON_CATS.includes(t.category) || t.person ? '' : 'hidden'}>
    <label class="field"><span>Person</span><input id="f-person" value="${esc(t.person)}" list="people-list" placeholder="Name"></label>
    <datalist id="people-list">${persons().map(p => `<option value="${esc(p)}">`).join('')}</datalist>
    <label class="field" id="f-getback-box" ${t.type === 'Credit' ? 'hidden' : ''}><span>Get this money back?</span>
      <select id="f-getback">${[['', 'No'], ['Yes', 'Yes, they will pay me back'], ['Returned', 'Already returned']].map(([v, l]) => `<option value="${v}" ${(t.getBack || '') === v || (v === '' && t.getBack === 'No') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
  </div>
  <div class="grid2">
    <label class="field"><span>Date</span><input id="f-date" type="date" value="${esc(t.date)}"></label>
    <label class="field"><span>Time</span><input id="f-time" type="time" value="${esc(t.time)}"></label>
    <label class="field"><span>Mode</span><select id="f-mode">${MODES.map(m => `<option ${m === t.mode ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
    <label class="field"><span>Bank</span><select id="f-bank">${[...new Set([...bankNames(), 'Cash', 'Other', t.bank].filter(Boolean))].map(b => `<option ${b === t.bank ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select></label>
  </div>
  <label class="field"><span>Tax section</span><select id="f-tax">
    <option value="">${catInfo(t.category).tax ? 'Category default (' + esc(catInfo(t.category).tax) + ')' : 'None (category default)'}</option>
    <option value="none" ${t.tax === 'none' ? 'selected' : ''}>Not for tax</option>
    ${TAX_SECTIONS.map(x => `<option value="${esc(x.id)}" ${t.tax === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
  <label class="field"><span>Note</span><textarea id="f-note" placeholder="Optional">${esc(t.note)}</textarea></label>
  ${t.type !== 'Credit' ? `<label class="field"><span>Split with (names, comma separated)</span><input id="f-split" value="${esc(((window.prefs && prefs().splits || {})[t.id] || {}).people?.join(', ') || '')}" placeholder="e.g. Ravi, Meena: they owe you their share"></label>` : ''}
  <label class="field"><span>Receipt or document link</span><input id="f-link" type="url" value="${esc((window.prefs && prefs().links || {})[t.id] || '')}" placeholder="Google Drive / photo link (optional)"></label>
  ${!isNew && t.payee && t.source !== 'Manual' ? `<label class="chk"><input type="checkbox" id="f-remember" ${t.review ? 'checked' : ''}> Always use this category for "${esc(t.payee)}"</label>` : ''}
  ${t.raw ? `<div class="field"><span>Original ${esc(t.source === 'Email' ? 'email' : 'SMS')}</span><div class="raw">${esc(t.raw)}</div></div>` : ''}
  ${t.ref || t.upi || t.account ? `<p class="muted small">${[t.account && 'A/c ' + t.account, t.upi, t.ref && 'Ref ' + t.ref].filter(Boolean).map(esc).join(' · ')}</p>` : ''}
  <button class="btn" id="f-save">${isNew ? 'Add' : mode === 'review' ? 'Save and next' : 'Save'}</button>
  ${mode === 'review' ? '<button class="btn ghost" id="f-skip">Skip for now</button>' : ''}
  ${mode === 'edit' ? '<button class="btn danger" id="f-delete">Delete this entry</button>' : ''}`;
}

function bindTxForm(el, t, mode, onDone) {
  const form = Object.assign({}, t);
  el.addEventListener('click', e => {
    const typeBtn = e.target.closest('[data-type]');
    if (typeBtn) {
      form.type = typeBtn.dataset.type;
      $$('[data-type]', el).forEach(b => b.classList.toggle('on', b === typeBtn));
      $('#f-cats', el).innerHTML = catChips(form.type, form.category);
      $('#f-getback-box', el).hidden = form.type === 'Credit';
      return;
    }
    const chip = e.target.closest('[data-cat]');
    if (chip) {
      form.category = chip.dataset.cat;
      $$('[data-cat]', el).forEach(b => b.classList.toggle('on', b === chip));
      const needPerson = PERSON_CATS.includes(form.category);
      $('#f-person-box', el).hidden = !needPerson && !$('#f-person', el).value;
      if (needPerson) $('#f-person', el).focus();
      if (form.category === 'For Others' && $('#f-remember', el)) $('#f-remember', el).checked = false;
    }
  });
  $('#f-save', el).addEventListener('click', () => {
    const amount = parseFloat(String($('#f-amount', el).value).replace(/[₹,\s]/g, ''));
    if (!(amount > 0)) { toast('Enter the amount'); return; }
    if (!form.category || form.category === 'Uncategorised') { toast('Pick a category'); return; }
    const changes = {
      type: form.type || 'Debit', amount, category: form.category, payee: $('#f-payee', el).value.trim(),
      person: $('#f-person', el).value.trim(), getBack: form.type === 'Credit' ? '' : $('#f-getback', el).value,
      date: $('#f-date', el).value || todayStr(), time: $('#f-time', el).value || nowTime(),
      mode: $('#f-mode', el).value, bank: $('#f-bank', el).value, note: $('#f-note', el).value.trim(), review: false, tax: $('#f-tax', el).value
    };
    const txId = mode === 'add' ? newId() : t.id;
    if (window.saveTxExtras) saveTxExtras(txId, amount, $('#f-split', el)?.value || '', $('#f-link', el)?.value || '');
    if (mode === 'add') {
      const tx = Object.assign({ id: txId, source: 'Manual', account: '', upi: '', ref: '', raw: '' }, changes);
      mutate('add', { tx }, () => { state.data.transactions.push(tx); });
      toast('Added ' + inr(amount));
    } else {
      const remember = !!($('#f-remember', el) && $('#f-remember', el).checked);
      mutate('update', { id: t.id, changes, remember }, () => {
        const x = txs().find(y => y.id === t.id);
        Object.assign(x, changes);
        if (remember) {
          txs().forEach(y => {
            if (y.id !== t.id && y.review && y.type === x.type && ((x.upi && y.upi === x.upi) || (!x.upi && y.payee === x.payee))) {
              y.category = x.category; y.person = x.person || y.person; y.review = false;
            }
          });
        }
      });
    }
    onDone('saved');
  });
  $('#f-skip', el)?.addEventListener('click', () => onDone('skip'));
  $('#f-delete', el)?.addEventListener('click', () => {
    if (!confirm('Delete this entry?')) return;
    mutate('delete', { id: t.id }, () => { state.data.transactions = txs().filter(y => y.id !== t.id); });
    onDone('deleted');
  });
}

function openTx(id) {
  const t = txs().find(x => x.id === id);
  if (!t) return;
  openSheet('Edit payment', txForm(t, 'edit'), el => bindTxForm(el, t, 'edit', closeSheet));
}

function openAdd(prefill) {
  const t = Object.assign({ type: 'Debit', amount: '', payee: '', category: '', person: '', getBack: '', date: todayStr(), time: nowTime(), mode: 'UPI', bank: bankNames()[0] || 'Cash', note: '' }, prefill);
  openSheet('Add payment', txForm(t, 'add'), el => bindTxForm(el, t, 'add', closeSheet));
}

function openReview(skipped = new Set()) {
  const list = sortDesc(txs().filter(t => t.review && !skipped.has(t.id)));
  if (!list.length) { closeSheet(); toast('All sorted 🎉'); return; }
  const t = list[0];
  openSheet(`Sort payment (${list.length} left)`, txForm(Object.assign({}, t, { category: '' }), 'review'), el =>
    bindTxForm(el, t, 'review', how => { if (how === 'skip') skipped.add(t.id); openReview(skipped); }));
}

function openUnparsed() {
  const list = state.data.unparsed || [];
  if (!list.length) { closeSheet(); return; }
  openSheet('Messages I could not read', list.map(u => `
    <div class="card"><div class="muted small">${esc(u.receivedAt)} · ${esc(u.sender || u.source)}</div>
      <div class="raw" style="margin:8px 0;box-shadow:none;padding:0">${esc(u.text)}</div>
      <div class="row"><button class="btn" style="margin:0" data-u-add="${esc(u.id)}">Add by hand</button>
      <button class="btn ghost" style="margin:0" data-u-del="${esc(u.id)}">Ignore</button></div></div>`).join(''),
  el => el.addEventListener('click', e => {
    const add = e.target.closest('[data-u-add]'), del = e.target.closest('[data-u-del]');
    const id = (add || del)?.dataset.uAdd || (add || del)?.dataset.uDel;
    if (!id) return;
    const u = list.find(x => String(x.id) === id);
    mutate('dismiss', { id }, () => { state.data.unparsed = list.filter(x => String(x.id) !== id); });
    if (add) {
      const m = String(u.text).match(/(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)/i);
      openAdd({ amount: m ? m[1].replace(/,/g, '') : '', note: String(u.text).slice(0, 120), type: /credited/i.test(u.text) ? 'Credit' : 'Debit' });
    } else openUnparsed();
  }));
}

// ------------------------------------------------------------ export

function downloadCsv(list, name) {
  const cols = ['date', 'time', 'type', 'amount', 'category', 'payee', 'person', 'getBack', 'note', 'mode', 'bank', 'account', 'upi', 'ref', 'source', 'taxSection'];
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const csv = [cols.join(','), ...list.map(t => cols.map(c => q(c === 'taxSection' ? taxOf(t) : t[c])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ------------------------------------------------------------ events

// ------------------------------------------------------------ statement import

function commonAccount(bank) {
  const own = accounts().find(a => a.bank === bank && a.account);
  if (own) return own.account;
  const n = {};
  txs().filter(t => t.bank === bank && t.account).forEach(t => { n[t.account] = (n[t.account] || 0) + 1; });
  return Object.keys(n).sort((a, b) => n[b] - n[a])[0] || '';
}

function loadXLSX() {
  if (window.XLSX) return Promise.resolve();
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
    s.onload = ok; s.onerror = () => fail(new Error('Could not load the spreadsheet reader (check internet)'));
    document.head.appendChild(s);
  });
}

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function cellDate(v) {
  if (v instanceof Date && !isNaN(v)) return v.getFullYear() + '-' + pad(v.getMonth() + 1) + '-' + pad(v.getDate());
  if (typeof v === 'number' && v > 20000 && v < 80000) {           // Excel day number
    const d = new Date(Math.round((v - 25569) * 86400000));
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  const s = String(v || '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + '-' + pad(m[2]) + '-' + pad(m[3]);
  let d, mo, y;
  m = s.match(/^(\d{1,2})[-\/. ]([a-z]{3})[a-z]*[-\/. ,]+(\d{2,4})/i);
  if (m) { d = +m[1]; mo = MON[m[2].toLowerCase()]; y = +m[3]; }
  else {
    m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})/);      // Indian banks: day first
    if (!m) return '';
    d = +m[1]; mo = +m[2]; y = +m[3];
  }
  if (y < 100) y += 2000;
  if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return '';
  return y + '-' + pad(mo) + '-' + pad(d);
}
function cellAmount(v) {
  if (typeof v === 'number') return Math.abs(v);
  const n = parseFloat(String(v || '').replace(/inr|rs\.?|₹|,|\s|cr|dr/gi, ''));
  return isFinite(n) ? Math.abs(n) : 0;
}

/** Finds the transactions table in a statement grid (first row that looks like a header) and reads it. */
/** Whole-file opening and closing balance (rows oldest first or newest first), for the balance check. */
function stmtSummary(rows) {
  const withBal = rows.filter(r => r.balance !== undefined);
  if (!withBal.length) return undefined;
  const newestFirst = rows[0].date > rows[rows.length - 1].date;
  const first = newestFirst ? withBal[withBal.length - 1] : withBal[0];
  const lastRow = newestFirst ? withBal[0] : withBal[withBal.length - 1];
  const opening = first.balance + (first.type === 'Credit' ? -first.amount : first.amount);
  return { from: first.date, to: lastRow.date, opening: Math.round(opening * 100) / 100, closing: lastRow.balance };
}

function statementRows(grid) {
  const find = (row, re, not) => row.findIndex((c, i) => re.test(c) && !(not || []).includes(i));
  for (let h = 0; h < Math.min(grid.length, 80); h++) {
    const row = grid[h].map(c => String(c).replace(/\s+/g, ' ').trim().toLowerCase());
    const drcr = find(row, /^(dr ?\/ ?cr|cr ?\/ ?dr|type|txn type|dr\/cr indicator)$/);
    let date = find(row, /(txn|tran|transaction|posting)\.? ?date/);
    if (date < 0) date = find(row, /^date$|^date\b/);
    if (date < 0) date = find(row, /date/);
    const narr = find(row, /narration|description|particulars|remarks|details/);
    const debit = find(row, /withdrawal|debit|^dr\.?$|paid out/, [drcr]);
    const credit = find(row, /deposit|credit|^cr\.?$|paid in/, [drcr, debit]);
    const amount = find(row, /^(txn |transaction )?amount/, [debit, credit]);
    const ref = find(row, /ref|cheque|chq|utr/, [narr]);
    const bal = find(row, /balance/, [narr, debit, credit, amount]);
    if (date < 0 || narr < 0 || !((debit >= 0 && credit >= 0) || (amount >= 0 && drcr >= 0))) continue;
    const rows = [];
    for (let i = h + 1; i < grid.length; i++) {
      const r = grid[i];
      const d = cellDate(r[date]);
      if (!d) continue;
      let type, amt;
      if (debit >= 0 && cellAmount(r[debit]) > 0) { type = 'Debit'; amt = cellAmount(r[debit]); }
      else if (credit >= 0 && cellAmount(r[credit]) > 0) { type = 'Credit'; amt = cellAmount(r[credit]); }
      else if (amount >= 0 && drcr >= 0) { amt = cellAmount(r[amount]); type = /^c/i.test(String(r[drcr]).trim()) ? 'Credit' : 'Debit'; }
      if (!(amt > 0)) continue;
      const b = bal >= 0 ? cellAmount(r[bal]) : NaN;   // closing balance after this row (CR/DR marks stripped)
      rows.push({ date: d, type, amount: amt, narration: String(r[narr] || '').trim(),
                  ref: ref >= 0 ? ((String(r[ref] || '').match(/\d{9,}/) || [''])[0]) : '',
                  balance: Number.isFinite(b) && String(r[bal]).trim() !== '' ? b : undefined });
    }
    return rows;
  }
  return [];
}

async function readStatement(file) {
  if (/\.pdf$/i.test(file.name)) throw new Error('PDF statements cannot be read. Download it as Excel or CSV.');
  await loadXLSX();
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', raw: true, cellDates: false });
  for (const name of wb.SheetNames) {
    const grid = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' });
    const rows = statementRows(grid);
    if (rows.length) return rows;
  }
  throw new Error('Could not find the transactions table in this file. Send me a sample (numbers hidden) and I will add this layout.');
}

async function importFile(file) {
  const bank = $('#imp-bank').value, account = $('#imp-acct').value.replace(/\D/g, '');
  let rows;
  try { rows = await readStatement(file); } catch (e) { toast(e.message); return; }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  const out = rows.filter(r => r.type === 'Debit'), inn = rows.filter(r => r.type === 'Credit');
  openSheet('Import statement', `
    <div class="card">
      <div><b>${esc(bank)}${account ? ' · ' + esc(account) : ''}</b> · ${esc(file.name)}</div>
      <div class="muted small">${rows.length} transactions · ${esc(dayLabel(rows[0].date))} to ${esc(dayLabel(rows[rows.length - 1].date))}</div>
      <div class="row between" style="margin-top:8px"><span>Out <b>${inr(sum(out))}</b> (${out.length})</span><span>In <b style="color:var(--credit)">${inr(sum(inn))}</b> (${inn.length})</span></div>
    </div>
    <div class="card"><h2>First rows (check they look right)</h2><table>
      ${rows.slice(0, 6).map(r => `<tr><td>${esc(r.date)}<div class="muted small">${esc(r.narration.slice(0, 60))}</div></td><td class="r" style="${r.type === 'Credit' ? 'color:var(--credit)' : ''}">${r.type === 'Credit' ? '+' : '−'}${inr(r.amount, true)}</td></tr>`).join('')}
    </table></div>
    ${account ? '' : '<p class="small" style="color:var(--crit)">Tip: enter the account\'s last digits first, so these match your SMS/email entries.</p>'}
    <button class="btn" id="imp-go">Import ${rows.length} transactions</button>`, el => {
    $('#imp-go', el).addEventListener('click', async () => {
      if (!connected()) { toast('Connect your Google Sheet first'); return; }
      const btn = $('#imp-go', el); btn.disabled = true;
      let added = 0, dups = 0, matched = 0, balanceNote = null;
      try {
        for (let i = 0; i < rows.length; i += 150) {
          btn.textContent = `Importing ${Math.min(i + 150, rows.length)} of ${rows.length}…`;
          const last = i + 150 >= rows.length;
          const j = await api('import', { bank, account, rows: rows.slice(i, i + 150), summary: last ? stmtSummary(rows) : undefined });
          if (j.balance) balanceNote = j.balance;
          added += j.added || 0; dups += j.duplicates || 0; matched += j.matchedManual || 0;
        }
        closeSheet();
        const bn = balanceNote && balanceNote.difference !== undefined
          ? (Math.abs(balanceNote.difference) < 1 ? ' · Balance matches the statement ✓'
             : ` · Balance differs by ${inr(Math.abs(balanceNote.difference))}: some payments are ${balanceNote.difference > 0 ? 'counted as spent but not in the statement' : 'missing'}`) : '';
        toast(`Added ${added} new` + (matched ? `, matched ${matched} you entered by hand` : '') + `, skipped ${dups} already logged` + bn);
        refresh(true);
      } catch (e) { btn.disabled = false; btn.textContent = 'Try again'; toast('Import failed: ' + e.message); }
    });
  });
}

function bindView(v) {
  $('#imp-file', v)?.addEventListener('change', e => { const f = e.target.files[0]; if (f) importFile(f); e.target.value = ''; });
  $('#imp-bank', v)?.addEventListener('change', e => { $('#imp-acct').value = commonAccount(e.target.value); });
  const search = $('[data-search]', v);
  if (search) search.addEventListener('input', () => {
    state.filters.q = search.value;
    clearTimeout(bindView.t);
    bindView.t = setTimeout(() => { const body = $('#list-body'); if (body) body.innerHTML = listBody(); }, 200);
  });
}

document.addEventListener('click', e => {
  const tipEl = e.target.closest('.chart [data-tip]');
  if (tipEl && !tipEl.closest('[data-drill-cat]')) {
    const box = tipEl.closest('.chart');
    $$('.hit.on', box).forEach(h => h.classList.remove('on'));
    if (tipEl.classList.contains('hit')) tipEl.classList.add('on');
    const r = $('[data-readout]', box); r.textContent = tipEl.dataset.tip; r.classList.remove('muted');
    return;
  }
  const tabBtn = e.target.closest('.tabs [data-tab]');
  if (tabBtn) {
    if (tabBtn.dataset.tab === 'add') { openAdd(); return; }
    state.tab = tabBtn.dataset.tab; window.scrollTo(0, 0); render(); return;
  }
  if (e.target.closest('#sheet') && !e.target.closest('.sheet-card')) { closeSheet(); return; }
  if (e.target.closest('#sheet')) return;

  const el = e.target.closest('[data-open],[data-act],[data-shift],[data-period],[data-drill-cat],[data-drill-person],[data-drill-bank],[data-tab-go],[data-regime],[data-tf],[data-chip],[data-acct-del],[data-acct-bal],[data-clear],[data-rec-del],[data-rec-add]');
  if (!el) return;
  const d = el.dataset;
  if (d.open) openTx(d.open);
  else if (d.tabGo) { state.tab = d.tabGo; window.scrollTo(0, 0); render(); }
  else if (d.shift) {
    state.filters.day = '';
    state.month = ['year', 'fy'].includes(state.period) ? shiftMonth(state.month, 12 * Number(d.shift)) : state.period === 'all' ? state.month : shiftMonth(state.month, Number(d.shift));
    state.selectedBar = null; render();
  } else if (d.period) { state.period = d.period; state.selectedBar = null; render(); }
  else if (d.tf) {
    if (state.tf === d.tf) return;
    state.tf = d.tf; state.tvKeep = null;
    $$('[data-tf]').forEach(b => b.classList.toggle('on', b.dataset.tf === d.tf));
    $('#tv-sub').textContent = TF[d.tf];
    mountSpendChart();
  } else if (d.chip) {
    const [k, val] = [d.chip.slice(0, d.chip.indexOf(':')), d.chip.slice(d.chip.indexOf(':') + 1)];
    state.filters[k] = state.filters[k] === val && val ? '' : val; render();
  } else if (d.clear) { state.filters[d.clear] = ''; render(); }
  else if (d.drillBank) { state.filters = Object.assign(EMPTY_FILTERS(), { bank: d.drillBank }); if (state.tab === 'home') { state.month = monthKey(new Date()); state.period = 'month'; } state.tab = 'list'; window.scrollTo(0, 0); render(); }
  else if (d.drillCat) { state.filters = Object.assign(EMPTY_FILTERS(), { category: d.drillCat }); state.tab = 'list'; window.scrollTo(0, 0); render(); }
  else if (d.drillPerson) { state.filters = Object.assign(EMPTY_FILTERS(), { person: d.drillPerson }); state.period = 'all'; state.tab = 'list'; render(); }
  else if (d.recDel) {
    const r = recurring().find(x => x.id === d.recDel);
    if (r && confirm(`Stop adding ${r.name} (${inr(r.amount)}) every month? Payments already added stay.`)) saveRecurring(recurring().filter(x => x.id !== d.recDel), 'Auto-debit removed');
  } else if (d.recAdd !== undefined) {
    const r = recurringSuggestions()[Number(d.recAdd)];
    if (r) saveRecurring(recurring().concat([Object.assign({ id: newId(), since: todayStr(), active: true }, r)]), `${r.name} added`);
  } else if (d.acctDel) {
    const bank = d.acctDel;
    if (!confirm(`Remove ${bank} from your bank accounts? Its past payments stay; only the account and its balance card go.`)) return;
    const list = accounts().filter(x => x.bank !== bank);
    mutate('settings', { settings: { accounts: list, removeBalance: bank } }, () => {
      const st = state.data.settings = Object.assign({}, state.data.settings, { accounts: list });
      if (st.balances) { st.balances = Object.assign({}, st.balances); delete st.balances[bank]; }
    });
    toast('Removed ' + bank);
  } else if (d.acctBal) {
    const bank = d.acctBal, acct = accounts().find(x => x.bank === bank) || {};
    openSheet('Balance · ' + bank, `<p class="muted small">Type the balance the bank app shows right now. Payments dated after today are counted on top of it.
      Importing a statement later replaces it with the statement's closing balance.</p>
      <label class="field"><input class="amount-input num" id="bal-amt" inputmode="decimal" placeholder="₹0"></label>
      <button class="btn" id="bal-save">Save balance</button>`, el => {
      $('#bal-save', el).addEventListener('click', () => {
        const amt = parseFloat($('#bal-amt', el).value.replace(/[₹,\s]/g, ''));
        if (!isFinite(amt)) { toast('Enter the balance'); return; }
        // the bank's balance already includes today's payments, so only entries dated after today are added on top
        const balance = { bank, amount: amt, date: todayStr(), account: acct.account || '' };
        mutate('settings', { settings: { balance } }, () => {
          const st = state.data.settings = Object.assign({}, state.data.settings);
          st.balances = Object.assign({}, st.balances, { [bank]: Object.assign({ source: 'manual' }, balance) });
        });
        closeSheet(); toast(bank + ' balance saved');
      });
    });
  } else if (d.regime) {
    mutate('settings', { settings: { taxRegime: d.regime } }, () => { state.data.settings = Object.assign({}, state.data.settings, { taxRegime: d.regime }); });
    toast(d.regime === 'new' ? 'New tax regime' : 'Old tax regime');
  }
  else if (d.act) action(d.act);
});

function action(a) {
  if (a === 'all-insights') { state.tab = 'insights'; window.scrollTo(0, 0); render(); }
  else if (a === 'review') openReview();
  else if (a === 'filters') openFilters();
  else if (a === 'left-explain') openLeftExplain();
  else if (a === 'toggle-transfers') { state.filters.transfers = !state.filters.transfers; render(); }
  else if (a === 'clear-filters') { state.filters = Object.assign(EMPTY_FILTERS(), { q: state.filters.q }); render(); }
  else if (a === 'clear-day') { state.filters.day = ''; render(); }
  else if (a === 'tv-go' && state.tvSel) {
    const { tf, s } = state.tvSel;
    state.filters = Object.assign(EMPTY_FILTERS(), { day: tf === 'day' ? s : '' });
    state.month = s.slice(0, 7); state.period = 'month'; state.tab = 'list'; window.scrollTo(0, 0); render();
  }
  else if (a === 'unparsed') openUnparsed();
  else if (a === 'owed') { state.tab = 'reports'; render(); setTimeout(() => $('#people')?.scrollIntoView({ behavior: 'smooth' }), 50); }
  else if (a === 'sync') refresh();
  else if (a === 'csv') downloadCsv(filteredList(), `payments-${periodLabel().replace(/[^A-Za-z0-9-]+/g, '-')}.csv`);
  else if (a === 'csv-all') downloadCsv(sortDesc(txs()), 'all-payments.csv');
  else if (a === 'csv-tax') { const fy = fyOf(state.month + '-01'); downloadCsv(sortDesc(txs().filter(t => fyOf(t.date) === fy && taxOf(t))), `tax-payments-FY${fy}.csv`); }
  else if (a === 'connect') {
    state.settings = { url: $('#set-url').value.trim(), key: $('#set-key').value.replace(/[^A-Za-z0-9]/g, '') };
    $('#set-key').value = state.settings.key;
    save(LS.settings, state.settings);
    if (!connected()) { toast('Enter both the URL and the key'); return; }
    state.data = null; localStorage.removeItem(LS.data);
    refresh();
  } else if (a === 'salary-save') {
    const day = Math.max(0, Math.min(31, parseInt($('#set-salary-day').value, 10) || 0));
    mutate('settings', { settings: { salaryDay: day } }, () => { state.data.settings = Object.assign({}, state.data.settings, { salaryDay: day }); });
    toast(day ? `Salary from day ${day} counts for next month` : 'Salary month off');
  } else if (a === 'acct-add') {
    const bank = $('#acct-bank').value.replace(/[^A-Za-z0-9 &.-]/g, '').trim().slice(0, 20);
    const account = $('#acct-no').value.replace(/\D/g, '').slice(-4);
    const amt = parseFloat($('#acct-amt').value.replace(/[₹,\s]/g, ''));
    if (!bank) { toast('Enter the bank name'); return; }
    if (['cash', 'other'].includes(bank.toLowerCase())) { toast('Pick a bank name, not Cash or Other'); return; }
    if (accounts().some(x => x.bank.toLowerCase() === bank.toLowerCase())) { toast(bank + ' is already in the list'); return; }
    const list = accounts().concat([{ bank, account }]);
    const changes = { accounts: list };
    if (isFinite(amt)) changes.balance = { bank, amount: amt, date: todayStr(), account };
    mutate('settings', { settings: changes }, () => {
      const st = state.data.settings = Object.assign({}, state.data.settings, { accounts: list });
      if (changes.balance) st.balances = Object.assign({}, st.balances, { [bank]: Object.assign({ source: 'manual' }, changes.balance) });
    });
    toast('Added ' + bank);
  } else if (a === 'rec-add') {
    const amount = parseFloat($('#rec-amt').value.replace(/[₹,\s]/g, '')), day = parseInt($('#rec-day').value, 10);
    if (!(amount > 0)) { toast('Enter the amount'); return; }
    if (!(day >= 1 && day <= 31)) { toast('Enter the day of the month (1–31)'); return; }
    const bank = $('#rec-bank').value, acct = accounts().find(x => x.bank === bank) || {};
    const r = { id: newId(), name: $('#rec-name').value.trim() || $('#rec-cat').value, amount, day, bank, account: acct.account || '',
      category: $('#rec-cat').value, mode: 'Auto-debit', since: todayStr(), active: true };
    saveRecurring(recurring().concat([r]), 'Auto-debit added');
  } else if (a === 'cat-add') {
    $('#cat-rows').insertAdjacentHTML('beforeend', catEditRow({ name: '', kind: 'Expense', budget: 0, emoji: '📦' }));
  } else if (a === 'cat-save') {
    const list = $$('#cat-rows .cat-row').map(r => ({
      emoji: $('[data-c="emoji"]', r).value.trim(), name: $('[data-c="name"]', r).value.trim(),
      kind: $('[data-c="kind"]', r).value, budget: Number($('[data-c="budget"]', r).value) || 0, tax: $('[data-c="tax"]', r).value
    })).filter(c => c.name);
    mutate('categories', { categories: list }, () => { state.data.categories = list; });
    toast('Categories saved');
  }
}

$('#sync').addEventListener('click', () => refresh());
$('#sheet-close').addEventListener('click', closeSheet);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && connected() && Date.now() - (state.data?.at || 0) > 60000) refresh(true);
});

// ------------------------------------------------------------ sample data (shown before connecting)

function demoData() {
  const categories = [
    ['Groceries', 'Expense', 6000, '🛒'], ['Online Food', 'Expense', 3000, '🍔'], ['Eating Out', 'Expense', 0, '🍽️'],
    ['Rent', 'Expense', 15000, '🏠'], ['Medicine', 'Expense', 1500, '💊'], ['Travel', 'Expense', 2500, '🚕'],
    ['Fuel', 'Expense', 0, '⛽'], ['Bills & Recharge', 'Expense', 2000, '💡'], ['Shopping', 'Expense', 3000, '🛍️'],
    ['For Others', 'Expense', 0, '🤝'], ['Household', 'Expense', 0, '🧺'], ['Personal Care', 'Expense', 0, '💇'],
    ['Entertainment', 'Expense', 0, '🎬'], ['Education', 'Expense', 0, '📚'], ['Gifts & Functions', 'Expense', 0, '🎁'],
    ['Cash Withdrawal', 'Expense', 0, '🏧'], ['Other', 'Expense', 0, '📦'], ['Uncategorised', 'Expense', 0, '❓'],
    ['Mutual Fund', 'Saving', 0, '📈'], ['RD', 'Saving', 0, '🏦'], ['Own Transfer', 'Transfer', 0, '🔁'],
    ['Salary', 'Income', 0, '💼'], ['Received', 'Income', 0, '📥'], ['Received Back', 'Income', 0, '↩️'],
    ['Refund', 'Income', 0, '💸'], ['Interest', 'Income', 0, '🪙']
  ].map(([name, kind, budget, emoji]) => ({ name, kind, budget, emoji, tax: { Rent: 'HRA' }[name] || '' }));
  categories.push({ name: 'Insurance', kind: 'Saving', budget: 0, emoji: '🛡️', tax: '80C' });
  const now = new Date();
  const ym = monthKey(now), day = now.getDate();
  const prev = shiftMonth(ym, -1);
  const T = [];
  let n = 0;
  const add = (mk, d, time, type, amount, category, payee, bank, mode, extra = {}) => {
    if (mk === ym && d > day) return;
    T.push(Object.assign({ id: 'd' + (n++), date: mk + '-' + pad(d), time, type, amount, category, payee, person: '', getBack: '', note: '', mode, bank, account: bank === 'ICICI' ? '123' : bank === 'SBI' ? '1234' : '5678', upi: '', ref: '', source: 'SMS', review: false, raw: '' }, extra));
  };
  for (const mk of [prev, ym]) {
    add(mk, 1, '09:05', 'Credit', 62000, 'Salary', 'ACME TECH PVT LTD', 'ICICI', 'NEFT');
    add(mk, 1, '10:15', 'Debit', 15000, 'Rent', 'R KUMAR (Rent)', 'ICICI', 'UPI');
    add(mk, 5, '06:00', 'Debit', 5000, 'Mutual Fund', 'ICCL MUTUAL FUND', 'SBI', 'Auto-debit');
    add(mk, 3, '11:00', 'Debit', 2000, 'RD', 'RD installment', 'CUB', 'Auto-debit');
    [[2, 860, 'BIGBASKET'], [9, 1240, 'DMART'], [16, 455, 'ZEPTO'], [23, 1980, 'DMART'], [28, 610, 'BLINKIT']].forEach(([d, a, p]) => add(mk, d, '19:20', 'Debit', a, 'Groceries', p, 'ICICI', 'UPI'));
    [[2, 340, 'SWIGGY'], [6, 289, 'ZOMATO'], [8, 512, 'SWIGGY'], [13, 199, 'ZOMATO'], [19, 430, 'SWIGGY'], [27, 375, 'ZOMATO']].forEach(([d, a, p]) => add(mk, d, '21:10', 'Debit', a, 'Online Food', p, 'SBI', 'UPI'));
    [[4, 120, 'RAPIDO'], [7, 245, 'UBER INDIA'], [12, 60, 'CMRL METRO'], [20, 310, 'OLA']].forEach(([d, a, p]) => add(mk, d, '08:40', 'Debit', a, 'Travel', p, 'ICICI', 'UPI'));
    add(mk, 10, '18:30', 'Debit', 312.5, 'Medicine', 'APOLLO PHARMACY', 'ICICI', 'UPI');
    add(mk, 11, '20:00', 'Debit', 1299, 'Shopping', 'AMAZON PAY IN', 'ICICI', 'Card');
    add(mk, 14, '10:00', 'Debit', 599, 'Bills & Recharge', 'AIRTEL', 'SBI', 'UPI');
    add(mk, 18, '13:30', 'Debit', 10000, 'Own Transfer', 'Self transfer', 'ICICI', 'IMPS');
    add(mk, 18, '13:30', 'Credit', 10000, 'Own Transfer', 'Self transfer', 'CUB', 'IMPS');
  }
  add(prev, 3, '07:00', 'Debit', 4850.67, 'Insurance', 'BAJAJ L', 'SBI', 'Auto-debit');
  add(ym, 1, '17:45', 'Debit', 1500, 'For Others', 'MEENA S', 'ICICI', 'UPI', { person: 'Meena', getBack: 'Yes', note: 'Train tickets for her' });
  add(ym, 1, '16:20', 'Debit', 2000, 'For Others', 'AMMA', 'SBI', 'UPI', { person: 'Amma', getBack: '', note: 'Medicines for home' });
  add(prev, 21, '12:00', 'Debit', 800, 'For Others', 'KARTHIK R', 'ICICI', 'UPI', { person: 'Karthik', getBack: 'Returned' });
  add(prev, 26, '09:00', 'Credit', 800, 'Received Back', 'KARTHIK R', 'ICICI', 'UPI', { person: 'Karthik' });
  add(ym, day, '12:41', 'Debit', 450, 'Uncategorised', 'SRI MURUGAN STORES', 'ICICI', 'UPI', { review: true, upi: 'murugan.stores@okaxis', raw: 'ICICI Bank Acct XX123 debited for Rs 450.00; SRI MURUGAN STORES credited. UPI:433512345678.' });
  add(ym, day, '09:12', 'Debit', 120, 'Uncategorised', 'PRIYA K', 'SBI', 'UPI', { review: true, raw: 'Dear UPI user A/C X1234 debited by 120.0 trf to PRIYA K Refno 433500001111. -SBI' });
  const balances = { ICICI: { amount: 48250, date: prev + '-28' }, SBI: { amount: 31400.5, date: prev + '-28' }, CUB: { amount: 12900, date: prev + '-28' } };
  return { transactions: T, categories, rules: [], unparsed: [], at: 0, demo: true, settings: { balances } };
}

// ------------------------------------------------------------ start

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // A new version installs in the background; reload once when it takes over so updates show without restarting twice.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !window.__reloaded) { window.__reloaded = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js').then(r => r.update()).catch(() => {});
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') navigator.serviceWorker.getRegistration().then(r => r && r.update()); });
}
if (!connected() && state.data && !state.data.demo) state.data = null;
if (!connected() && !state.data) state.data = demoData();
function startApp() {
  if (['home', 'list', 'insights', 'reports', 'settings', 'plan', 'wealth', 'glance'].includes(location.hash.slice(1))) state.tab = location.hash.slice(1);
  render();
  if (location.hash === '#add') openAdd();
  if (location.hash === '#review') openReview();
  refresh(true);
}
if (!document.querySelector('script[src^="features.js"]')) startApp();
