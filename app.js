'use strict';
/* Expense tracker - iPhone home-screen web app. Data lives in your Google Sheet (Apps Script API). */

const LS = { settings: 'et-settings', data: 'et-data', outbox: 'et-outbox' };
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const MODES = ['UPI', 'Card', 'Cash', 'Auto-debit', 'NEFT', 'IMPS', 'ATM', 'Other'];
const BANKS = ['ICICI', 'SBI', 'CUB', 'Cash', 'Other'];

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
  filters: { q: '', type: '', category: '', bank: '', mode: '', person: '' },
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
function effMonth(t) {
  const m = t.date.slice(0, 7), sd = Math.min(salaryDay(), daysInMonth(m));   // 31 = last day of any month
  if (sd && t.type === 'Credit' && t.category === 'Salary' && Number(t.date.slice(8, 10)) >= sd) return shiftMonth(m, 1);
  return m;
}
function inPeriod(t, key = state.month, period = state.period) {
  const m = effMonth(t);
  return period === 'year' ? m.slice(0, 4) === key.slice(0, 4) : m === key;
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

function insights() {
  const out = [];
  const month = monthKey(new Date()), today = todayStr();
  const day = Number(today.slice(8, 10)), dim = daysInMonth(month);
  const monthTx = txs().filter(t => inPeriod(t, month, 'month'));
  const spendOf = (key, cat) => sum(txs().filter(t => inPeriod(t, key, 'month') && isSpend(t) && (!cat || t.category === cat)));
  const prev = [1, 2, 3].map(n => shiftMonth(month, -n)).filter(k => txs().some(t => t.date.slice(0, 7) === k));

  // 1. Categories running higher than usual (projected to month end vs average of earlier months)
  if (prev.length && day >= 5) {
    const names = [...new Set(monthTx.filter(isSpend).map(t => t.category))];
    names.forEach(cat => {
      if (cat === 'Uncategorised' || cat === 'Rent') return;
      const now = spendOf(month, cat), proj = now / day * dim;
      const usual = prev.reduce((a, k) => a + spendOf(k, cat), 0) / prev.length;
      if (usual >= 300 && proj > usual * 1.3 && proj - usual >= 500) {
        out.push({ w: 3, icon: '📈', title: `${cat} is running ${Math.round((proj / usual - 1) * 100)}% above usual`,
          text: `${inr(now)} so far this month; at this pace about ${inr(proj)} by month end. Your usual is ${inr(usual)} a month.`, drill: cat });
      }
    });
  }

  // 2. Budgets on pace to run out
  cats().filter(c => c.kind === 'Expense' && c.budget > 0).forEach(c => {
    const spent = spendOf(month, c.name);
    if (spent > c.budget) {
      out.push({ w: 4, icon: '🚨', title: `${c.name} is over budget`, text: `${inr(spent)} spent against a ${inr(c.budget)} budget (${inr(spent - c.budget)} over).`, drill: c.name });
    } else if (day >= 5 && day < dim) {
      const proj = spent / day * dim;
      if (proj > c.budget * 1.1) out.push({ w: 3, icon: '⏱️', title: `${c.name} may cross its budget`, text: `At this pace about ${inr(proj)} by month end, budget ${inr(c.budget)}. ${inr(c.budget - spent)} left for ${dim - day} days.`, drill: c.name });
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


// ------------------------------------------------------------ charts (inline SVG)
// Fixed categorical order --s1..--s8 (validated palette, light/dark steps in CSS); more than 6 slices fold into "Other".
const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5)', 'var(--s6)', 'var(--s7)', 'var(--s8)'];

function shortInr(n) {
  n = Math.abs(n);
  if (n >= 10000000) return '₹' + (n / 10000000).toFixed(1).replace(/\.0$/, '') + 'Cr';
  if (n >= 100000) return '₹' + (n / 100000).toFixed(1).replace(/\.0$/, '') + 'L';
  if (n >= 1000) return '₹' + (n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return '₹' + Math.round(n);
}

function chartBox(id, title, sub, body, legend) {
  return `<section class="card chart" id="${id}"><h2>${esc(title)}${sub ? `<span class="sub">${esc(sub)}</span>` : ''}</h2>
    <div class="readout muted" data-readout>Tap the chart to see amounts</div>${body}${legend || ''}</section>`;
}

/** Donut: where the money went this month (top 6 categories + Other). Legend rows double as labels and drill-downs. */
function donutChart(list) {
  const by = {};
  list.forEach(t => { by[t.category] = (by[t.category] || 0) + t.amount; });
  let rows = Object.entries(by).sort((a, b) => b[1] - a[1]);
  const total = rows.reduce((a, r) => a + r[1], 0);
  if (!total) return '';
  if (rows.length > 7) { const rest = rows.slice(6).reduce((a, r) => a + r[1], 0); rows = rows.slice(0, 6).concat([['Other', rest, true]]); }
  const R = 60, W = 18, C = 2 * Math.PI * R;
  let off = 0;
  const arcs = rows.map(([name, v, other], i) => {
    const len = v / total * C;
    const color = other ? 'var(--s-other)' : SERIES[i];
    const tip = `${name}: ${inr(v)} (${Math.round(v / total * 100)}%)`;
    const a = `<circle cx="75" cy="75" r="${R}" fill="none" stroke="${color}" stroke-width="${W}" stroke-dasharray="${Math.max(0, len - 2).toFixed(2)} ${(C - Math.max(0, len - 2)).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 75 75)" data-tip="${esc(tip)}"/>`;
    off += len;
    return a;
  }).join('');
  const legend = rows.map(([name, v, other], i) => `<button ${other ? '' : `data-drill-cat="${esc(name)}"`} data-tip="${esc(name)}: ${inr(v)}">
      <i style="background:${other ? 'var(--s-other)' : SERIES[i]}"></i><span>${esc(catInfo(name).emoji || '')} ${esc(name)}</span><b>${shortInr(v)}<em>${Math.round(v / total * 100)}%</em></b></button>`).join('');
  return chartBox('ch-donut', 'Where your money went', 'This month, by category · tap a row to see the payments',
    `<div class="donut-wrap"><svg viewBox="0 0 150 150" role="img" aria-label="Spending by category">
      <circle cx="75" cy="75" r="${R}" fill="none" stroke="var(--line)" stroke-width="${W}"/>${arcs}
      <text x="75" y="72" text-anchor="middle" style="font-size:17px;font-weight:800;fill:var(--ink)">${shortInr(total)}</text>
      <text x="75" y="90" text-anchor="middle" style="font-size:11px;fill:var(--ink-2)">spent</text></svg>
      <div class="dleg">${legend}</div></div>`);
}

/** Cumulative spending this month vs last month (one axis). */
function paceChart(month) {
  const prevM = shiftMonth(month, -1);
  const dim = daysInMonth(month), today = todayStr();
  const daily = key => { const d = {}; txs().filter(t => isSpend(t) && t.date.slice(0, 7) === key).forEach(t => { const k = +t.date.slice(8, 10); d[k] = (d[k] || 0) + t.amount; }); return d; };
  const cum = (d, n) => { let a = 0; return Array.from({ length: n }, (_, i) => (a += d[i + 1] || 0)); };
  const lastDay = month === monthKey(new Date()) ? +today.slice(8, 10) : dim;
  const cur = cum(daily(month), lastDay), prev = cum(daily(prevM), daysInMonth(prevM));
  const budget = cats().filter(c => c.kind === 'Expense').reduce((a, c) => a + (+c.budget || 0), 0);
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
  const budgetLine = budget ? `<line x1="${L}" x2="${L + w}" y1="${y(budget)}" y2="${y(budget)}" stroke="var(--crit)" stroke-width="1" stroke-dasharray="2 3"/><text class="axis" x="${L + 2}" y="${y(budget) - 4}">Budget ${shortInr(budget)}</text>` : '';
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
    `<div class="legend"><span><i style="background:var(--s1)"></i>${esc(monthName(month, true))}</span><span><i class="dash"></i>${esc(monthName(prevM, true))}</span>${budget ? '<span><i class="dash" style="border-color:var(--crit)"></i>Monthly budget</span>' : ''}</div>`);
}

/** Last 6 months: spent vs income, grouped bars. */
function sixMonthChart(month) {
  const keys = Array.from({ length: 6 }, (_, i) => shiftMonth(month, i - 5));
  const data = keys.map(k => ({ k, spent: sum(txs().filter(t => inPeriod(t, k, 'month') && isSpend(t))), inc: sum(txs().filter(t => inPeriod(t, k, 'month') && isIncome(t))) }));
  if (!data.some(d => d.spent || d.inc)) return '';
  const max = niceMax(Math.max(1, ...data.map(d => Math.max(d.spent, d.inc))));
  const W = 340, H = 170, L = 6, Rt = 40, T = 10, B = 22, w = W - L - Rt, h = H - T - B;
  const gw = w / 6, bw = Math.min(16, gw / 3);
  const y = v => T + h - v / max * h;
  const grid = [0, 0.5, 1].map(f => `<line class="${f ? 'gridline' : 'baseline'}" x1="${L}" x2="${L + w}" y1="${y(max * f)}" y2="${y(max * f)}"/><text class="axis" x="${L + w + 4}" y="${y(max * f) + 3}">${shortInr(max * f)}</text>`).join('');
  const bar = (x, v, color) => {
    const top = y(v), hh = T + h - top;
    if (hh < 0.5) return '';
    const r = Math.min(4, hh, bw / 2);
    return `<path d="M${x},${T + h} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${T + h} Z" fill="${color}"/>`;
  };
  const groups = data.map((d, i) => {
    const cx = L + gw * i + gw / 2;
    const tip = `${monthName(d.k)}: spent ${inr(d.spent)} · income ${inr(d.inc)}${d.inc ? ' · left ' + (d.inc - d.spent < 0 ? '−' : '') + inr(d.inc - d.spent) : ''}`;
    return `${bar(cx - bw - 1, d.spent, 'var(--s1)')}${bar(cx + 1, d.inc, 'var(--s2)')}
      <text class="axis" x="${cx}" y="${H - 6}" text-anchor="middle">${esc(monthName(d.k, true).slice(0, 3))}</text>
      <rect class="hit" x="${L + gw * i}" y="${T}" width="${gw}" height="${h}" data-tip="${esc(tip)}"/>`;
  }).join('');
  return chartBox('ch-6m', 'Last 6 months', 'Spending vs income (salary counted in its salary month)',
    `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Spending and income for the last six months">${grid}${groups}</svg>`,
    `<div class="legend"><span><i style="background:var(--s1)"></i>Spent</span><span><i style="background:var(--s2)"></i>Income</span></div>`);
}

// ------------------------------------------------------------ rendering

function render() {
  $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === state.tab));
  const titles = { home: 'Dashboard', list: 'Payments', insights: 'Insights', reports: 'Reports', settings: 'Settings' };
  $('#title').textContent = titles[state.tab] || 'Dashboard';
  const hr = new Date().getHours();
  $('#hello').textContent = state.tab === 'home' ? (hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening') + ' 👋' : '';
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
  const v = $('#view');
  v.innerHTML = ({ home: viewHome, list: viewList, insights: viewInsights, reports: viewReports, settings: viewSettings }[state.tab] || viewHome)();
  bindView(v);
}

function txRow(t) {
  const c = catInfo(t.category);
  const isIn = t.type === 'Credit';
  const shifted = effMonth(t) !== t.date.slice(0, 7) ? 'counts for ' + monthName(effMonth(t), true) : '';
  const sub = [c.name, shifted, t.person && (isIn ? 'from ' : 'for ') + t.person, t.bank, t.mode, t.time].filter(Boolean).join(' · ');
  return `<button class="tx" data-open="${esc(t.id)}">
    <span class="emo">${esc(c.emoji || '📦')}</span>
    <span class="mid"><div class="name">${esc(t.payee || (isIn ? 'Money received' : 'Payment'))}</div>
      <div class="sub">${t.review ? '<span class="flag">Needs category</span> · ' : ''}${esc(sub)}</div></span>
    <span class="amt ${isIn ? 'in' : ''}">${isIn ? '+' : '−'}${inr(t.amount, t.amount % 1 !== 0)}</span>
  </button>`;
}

function budgetRows(list) {
  const rows = cats().filter(c => c.kind === 'Expense' && c.budget > 0).map(c => {
    const spent = sum(list.filter(t => isSpend(t) && t.category === c.name));
    return { c, spent, pct: spent / c.budget * 100 };
  }).sort((a, b) => b.pct - a.pct);
  if (!rows.length) return '<p class="muted small">No budgets yet. Set monthly budgets in Settings → Categories.</p>';
  return rows.map(({ c, spent, pct }) => {
    const cls = pct > 100 ? 'crit' : pct >= 80 ? 'warn' : '';
    const status = pct > 100 ? `<span class="status crit">▲ Over by ${inr(spent - c.budget)}</span>`
      : pct >= 100 ? `<span class="status warn">● Budget used up</span>`
      : pct >= 80 ? `<span class="status warn">● Near limit</span>` : `<span class="muted small">${inr(c.budget - spent)} left</span>`;
    return `<div class="budget-row">
      <div class="row between"><span>${esc(c.emoji)} ${esc(c.name)}</span><span class="num small">${inr(spent)} / ${inr(c.budget)}</span></div>
      <div class="meter"><i class="${cls}" style="width:${Math.min(100, pct).toFixed(1)}%"></i></div>
      <div class="row between" style="margin-top:4px">${status}<span class="muted small">${Math.round(pct)}%</span></div>
    </div>`;
  }).join('');
}

function viewHome() {
  if (!state.data) return '<div class="empty">Connecting to your Google Sheet…<br><span class="small">The first time can take up to 10 seconds. After that the app opens instantly.</span></div>';
  const month = monthKey(new Date());
  const mtx = txs().filter(t => inPeriod(t, month, 'month'));
  const spendList = mtx.filter(isSpend);
  const spent = sum(spendList), saved = sum(mtx.filter(isSaving)), income = sum(mtx.filter(isIncome));
  const todaySpend = txs().filter(t => t.date === todayStr() && isSpend(t));
  const budget = cats().filter(c => c.kind === 'Expense').reduce((s, c) => s + (Number(c.budget) || 0), 0);
  const review = txs().filter(t => t.review);
  const unparsed = state.data.unparsed || [];
  const ins = insights();
  const recent = sortDesc(txs()).slice(0, 5);
  const left = income - spent - saved;
  const pct = budget ? spent / budget * 100 : 0;
  const dim = daysInMonth(month), day = new Date().getDate();

  return `
  <section class="card hero">
    <div class="label">Spent in ${esc(monthName(month))}</div>
    <div class="big num">${inr(spent)}</div>
    ${budget ? `<div class="meter"><i class="${pct > 100 ? 'crit' : pct >= 80 ? 'warn' : ''}" style="width:${Math.min(100, pct).toFixed(1)}%"></i></div>
      <div class="note">${spent > budget ? '▲ ' + inr(spent - budget) + ' over your ' + inr(budget) + ' budget' : inr(budget - spent) + ' left of ' + inr(budget) + ' · ' + (dim - day) + ' days to go'}</div>`
      : `<div class="note">${day} of ${dim} days · set budgets in ⚙️ Settings to track your limit</div>`}
    <div class="kpis">
      <div class="kpi"><b>${shortInr(sum(todaySpend))}</b><span>Today</span></div>
      <div class="kpi"><b>${shortInr(income)}</b><span>Income</span></div>
      <div class="kpi"><b>${shortInr(saved)}</b><span>Saved</span></div>
      <div class="kpi"><b>${left < 0 ? '−' : ''}${shortInr(left)}</b><span>Left</span></div>
    </div>
  </section>
  ${review.length ? `<button class="card action" data-act="review"><span class="pill">${review.length}</span>
    <span><b>Payments need a category</b><br><span class="muted small">Sort them in a few taps</span></span><span class="go">›</span></button>` : ''}
  ${unparsed.length ? `<button class="card action" data-act="unparsed"><span class="pill">${unparsed.length}</span>
    <span><b>Messages I could not read</b><br><span class="muted small">Check and add them by hand</span></span><span class="go">›</span></button>` : ''}
  ${ins.length ? `<button class="card action" data-tab-go="insights"><span style="font-size:24px">💡</span>
    <span><b>${ins.length} insight${ins.length > 1 ? 's' : ''}</b><br><span class="muted small">${esc(ins[0].title)}</span></span><span class="go">›</span></button>` : ''}
  ${spendList.length ? donutChart(spendList) : `<section class="card"><h2>Where your money went</h2><div class="empty">No spending yet this month.</div></section>`}
  ${paceChart(month)}
  ${sixMonthChart(month)}
  ${budget ? `<section class="card"><h2>Budgets</h2>${budgetRows(mtx)}</section>` : ''}
  <section class="card"><div class="row between"><h2 style="margin:0">Recent payments</h2><button class="link small" style="justify-self:end" data-tab-go="list">See all ›</button></div>
    ${recent.length ? recent.map(txRow).join('') : '<div class="empty">No payments yet.</div>'}
  </section>`;
}

function viewInsights() {
  if (!state.data) return '<div class="empty">Loading…</div>';
  const ins = insights();
  const groups = [
    ['Needs attention', ins.filter(i => i.w >= 3)],
    ['To do', ins.filter(i => i.w === 2)],
    ['Good to know', ins.filter(i => i.w <= 1)]
  ];
  const label = i => i.drill ? 'See payments' : i.act === 'review' ? 'Sort now' : i.act === 'owed' ? 'See who' : i.open ? 'Open payment' : i.tab === 'settings' ? 'Import statement' : '';
  const card = i => `<section class="card insight w${i.w}"><div class="ico">${esc(i.icon)}</div><div>
      <h3>${esc(i.title)}</h3><p>${esc(i.text)}</p>
      ${label(i) ? `<button class="go-btn" ${i.drill ? `data-drill-cat="${esc(i.drill)}"` : i.act ? `data-act="${esc(i.act)}"` : i.open ? `data-open="${esc(i.open)}"` : `data-tab-go="${esc(i.tab)}"`}>${label(i)} ›</button>` : ''}
    </div></section>`;
  return `
  <div class="ins-summary">
    <div><b style="color:var(--crit)">${groups[0][1].length}</b><span>Need attention</span></div>
    <div><b style="color:var(--accent)">${groups[1][1].length}</b><span>To do</span></div>
    <div><b>${groups[2][1].length}</b><span>Good to know</span></div>
  </div>
  ${ins.length ? groups.filter(g => g[1].length).map(([t, l]) => `<div class="sec-title">${t}</div>${l.map(card).join('')}`).join('')
    : '<div class="card empty">Nothing to flag right now. 🎉<br>Insights appear as your payments come in.</div>'}
  <p class="muted small" style="margin:18px 6px">Insights are patterns found in your own payments for ${esc(monthName(monthKey(new Date())))}, to help you notice things. They are not financial or tax advice.</p>`;
}

function filteredList() {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  return sortDesc(txs().filter(t => inPeriod(t)
    && (!f.type || t.type === f.type || (f.type === 'review' && t.review))
    && (!f.category || t.category === f.category)
    && (!f.bank || t.bank === f.bank)
    && (!f.mode || t.mode === f.mode)
    && (!f.person || t.person === f.person)
    && (!q || [t.payee, t.note, t.person, t.upi, t.category, String(t.amount)].join(' ').toLowerCase().includes(q))));
}

function periodNav() {
  const label = state.period === 'year' ? state.month.slice(0, 4) : monthName(state.month);
  return `<div class="monthnav"><button data-shift="-1" aria-label="Previous">‹</button>
    <div style="text-align:center"><strong>${esc(label)}</strong><br>
    <span class="seg"><button data-period="month" class="${state.period === 'month' ? 'on' : ''}">Month</button><button data-period="year" class="${state.period === 'year' ? 'on' : ''}">Year</button></span></div>
    <button data-shift="1" aria-label="Next">›</button></div>`;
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
  const list = filteredList();
  const byDay = {};
  list.forEach(t => { (byDay[t.date] = byDay[t.date] || []).push(t); });
  const usedBanks = [...new Set(txs().map(t => t.bank).filter(Boolean))];
  return `${periodNav()}
  <input class="search" type="search" placeholder="Search payee, note, person, amount" value="${esc(f.q)}" data-filter="q">
  <div class="filters">
    <select data-filter="type">${options([['Debit', 'Money out'], ['Credit', 'Money in'], ['review', 'Needs category']], f.type, 'All')}</select>
    <select data-filter="category">${options(cats().map(c => [c.name, c.emoji + ' ' + c.name]), f.category, 'Category')}</select>
    <select data-filter="bank">${options(usedBanks, f.bank, 'Bank')}</select>
    <select data-filter="mode">${options(MODES, f.mode, 'Mode')}</select>
    ${persons().length ? `<select data-filter="person">${options(persons(), f.person, 'Person')}</select>` : ''}
  </div>
  <div class="card row between small">
    <span>Out <b class="num">${inr(sum(list.filter(t => t.type === 'Debit')))}</b></span>
    <span>In <b class="num" style="color:var(--credit)">${inr(sum(list.filter(t => t.type === 'Credit')))}</b></span>
    <span class="muted">${list.length} items</span>
    <button class="link small" data-act="csv">Export</button>
  </div>
  ${Object.keys(byDay).length ? Object.entries(byDay).map(([d, l]) => `
    <div class="day-head"><span>${esc(dayLabel(d))}</span><span class="num">${inr(sum(l.filter(isSpend)))}</span></div>
    <div class="card">${l.map(txRow).join('')}</div>`).join('') : '<div class="empty">Nothing here for these filters.</div>'}`;
}

function columnChart(points, labelEvery) {
  const max = Math.max(...points.map(p => p.v), 1);
  const nice = niceMax(max);
  const sel = state.selectedBar;
  const selP = points.find(p => p.k === sel);
  const total = points.reduce((s, p) => s + p.v, 0);
  return `<div class="readout" id="readout">${selP ? `<b>${esc(selP.full)}</b>: ${inr(selP.v)}` : `<span class="muted">Tap a bar to see the amount</span>`}</div>
  <div class="cols">
    <div class="gl" style="bottom:100%"><span>${inr(nice)}</span></div>
    <div class="gl" style="bottom:50%"><span>${inr(nice / 2)}</span></div>
    ${points.map(p => `<button data-bar="${esc(p.k)}" class="${p.k === sel ? 'sel' : ''}" aria-label="${esc(p.full)} ${inr(p.v)}"><i style="height:${(p.v / nice * 100).toFixed(2)}%"></i></button>`).join('')}
  </div>
  <div class="xlabels">${points.map((p, i) => `<span>${i % labelEvery === 0 ? esc(p.short) : ''}</span>`).join('')}</div>
  <div class="muted small" style="margin-top:6px">Average ${inr(total / Math.max(1, points.filter(p => !p.future).length))} per ${state.period === 'year' ? 'month' : 'day'}</div>`;
}
function niceMax(v) {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  return [1, 2, 2.5, 5, 10].map(m => m * p).find(m => m >= v);
}

function viewReports() {
  if (!state.data) return '<div class="empty">Loading…</div>';
  const list = txs().filter(t => inPeriod(t));
  const spend = list.filter(isSpend);
  const spent = sum(spend), saved = sum(list.filter(isSaving)), income = sum(list.filter(isIncome));

  // by category
  const byCat = {};
  spend.forEach(t => { const c = byCat[t.category] = byCat[t.category] || { v: 0, n: 0 }; c.v += t.amount; c.n++; });
  const catRows = Object.entries(byCat).sort((a, b) => b[1].v - a[1].v);
  const top = catRows.length ? catRows[0][1].v : 1;

  // over time
  let points, every;
  if (state.period === 'year') {
    const y = state.month.slice(0, 4);
    points = Array.from({ length: 12 }, (_, i) => {
      const k = y + '-' + pad(i + 1);
      return { k, v: sum(spend.filter(t => t.date.slice(0, 7) === k)), short: monthName(k, true).slice(0, 3), full: monthName(k), future: k > monthKey(new Date()) };
    });
    every = 1;
  } else {
    const [Y, M] = state.month.split('-').map(Number);
    const days = new Date(Y, M, 0).getDate();
    points = Array.from({ length: days }, (_, i) => {
      const k = state.month + '-' + pad(i + 1);
      return { k, v: sum(spend.filter(t => t.date === k)), short: String(i + 1), full: dayLabel(k), future: k > todayStr() };
    });
    every = 7;
  }

  // payees, banks, modes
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

  // people ledger (all time)
  const people = {};
  txs().filter(t => t.person).forEach(t => {
    const p = people[t.person] = people[t.person] || { given: 0, back: 0, pending: 0 };
    if (t.type === 'Debit') { p.given += t.amount; if (t.getBack === 'Yes') p.pending += t.amount; }
    else p.back += t.amount;
  });
  const peopleRows = Object.entries(people).sort((a, b) => b[1].pending - a[1].pending || b[1].given - a[1].given);

  // savings split
  const savingCats = cats().filter(c => c.kind === 'Saving').map(c => [c, sum(list.filter(t => isSaving(t) && t.category === c.name))]).filter(x => x[1] > 0);

  return `${periodNav()}
  <section class="card">
    <div class="tiles" style="margin-top:0;grid-template-columns:1fr 1fr">
      <div class="tile"><b class="num">${inr(spent)}</b><span>Spent</span></div>
      <div class="tile"><b class="num">${inr(saved)}</b><span>Saved / invested (MF, RD, FD, insurance)</span></div>
      <div class="tile"><b class="num">${inr(income)}</b><span>Income</span></div>
      <div class="tile"><b class="num" style="color:${income - spent - saved < 0 ? 'var(--crit)' : 'inherit'}">${income - spent - saved < 0 ? '−' : ''}${inr(income - spent - saved)}</b><span>Left after spend + savings</span></div>
    </div>
  </section>

  <section class="card"><h2>Spending by category</h2>
    ${catRows.length ? catRows.map(([name, o]) => {
      const c = catInfo(name);
      return `<button class="hbar" data-drill-cat="${esc(name)}">
        <span>${esc(c.emoji)} ${esc(name)} <span class="muted small">· ${o.n}</span></span>
        <span class="num"><b>${inr(o.v)}</b> <span class="muted small">${Math.round(o.v / spent * 100)}%</span></span>
        <span class="track"><i style="width:${(o.v / top * 100).toFixed(1)}%"></i></span></button>`;
    }).join('') : '<div class="empty">No spending in this period.</div>'}
  </section>

  <section class="card"><h2>Spending per ${state.period === 'year' ? 'month' : 'day'}</h2>${columnChart(points, every)}</section>

  ${savingCats.length ? `<section class="card"><h2>Savings &amp; investments</h2><table>
    ${savingCats.map(([c, v]) => `<tr><td>${esc(c.emoji)} ${esc(c.name)}</td><td class="r"><b>${inr(v)}</b></td></tr>`).join('')}</table></section>` : ''}

  <section class="card"><h2>Top places you paid</h2>
    ${payees.length ? `<table><tr><th>Paid to</th><th class="r">Times</th><th class="r">Total</th></tr>
    ${payees.map(([p, o]) => `<tr><td>${esc(p)}<div class="muted small">${esc(o.cat)}</div></td><td class="r">${o.n}</td><td class="r"><b>${inr(o.v)}</b></td></tr>`).join('')}</table>` : '<div class="empty">Nothing yet.</div>'}
  </section>

  <section class="card"><h2>By bank account</h2>
    <table><tr><th>Bank</th><th class="r">Out</th><th class="r">In</th></tr>
    ${group('bank', nonTransfer).map(([b, o]) => `<tr><td>${esc(b)}</td><td class="r">${inr(o.out)}</td><td class="r">${inr(o.inn)}</td></tr>`).join('')}</table>
    <p class="muted small">Transfers between your own accounts are left out.</p>
  </section>

  <section class="card"><h2>By payment mode</h2>
    <table><tr><th>Mode</th><th class="r">Count</th><th class="r">Out</th></tr>
    ${group('mode', nonTransfer.filter(t => t.type === 'Debit')).map(([m, o]) => `<tr><td>${esc(m)}</td><td class="r">${o.n}</td><td class="r">${inr(o.out)}</td></tr>`).join('')}</table>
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
  <section class="card"><h2>Tax regime</h2>
    <p class="muted small">Used only to word the tax card and insights. Ask your employer if unsure.</p>
    <div class="seg" style="display:flex"><button style="flex:1" data-regime="new" class="${taxRegime() === 'new' ? 'on' : ''}">New regime</button><button style="flex:1" data-regime="old" class="${taxRegime() === 'old' ? 'on' : ''}">Old regime</button></div>
  </section>
  <section class="card"><h2>Salary month</h2>
    <p class="muted small">Salary credited on or after this day of the month counts as <b>next month's</b> income
      (e.g. 25: salary on 30 Nov counts for December; 31 = last day of each month). 0 = off. Only the <b>💼 Salary</b> category moves.
      Tip: a day a few days before month end (like 25) also catches salary paid early for weekends or holidays.</p>
    <div class="row"><label class="field" style="flex:1;margin:0"><input id="set-salary-day" inputmode="numeric" value="${salaryDay() || ''}" placeholder="0 (off)"></label>
      <button class="btn" style="width:auto;margin:0;padding:11px 18px" data-act="salary-save">Save</button></div>
  </section>
  <section class="card"><h2>Import bank statement</h2>
    <p class="muted small">Download the statement from net banking as <b>Excel or CSV</b> (not PDF) and pick the file here.
      Payments already logged are skipped, so overlapping dates are fine.</p>
    <div class="grid2">
      <label class="field"><span>Bank</span><select id="imp-bank">${['ICICI', 'SBI', 'CUB', 'Other'].map(b => `<option>${b}</option>`).join('')}</select></label>
      <label class="field"><span>Account last digits</span><input id="imp-acct" inputmode="numeric" placeholder="e.g. 546" value="${esc(commonAccount('ICICI'))}"></label>
    </div>
    <label class="field"><span>Statement file</span><input id="imp-file" type="file" accept=".csv,.xls,.xlsx,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>
  </section>
  <section class="card"><h2>Categories and monthly budgets</h2>
    <p class="muted small">Kind: Expense counts as spending. Saving = MF, RD, FD, insurance. Transfer = between your own accounts (and FD withdrawals); not counted.
      Budget 0 = no budget. Last column: tax section used by default for that category.</p>
    <div id="cat-rows">${cats().map(catEditRow).join('')}</div>
    <button class="btn ghost" data-act="cat-add">Add category</button>
    <button class="btn" data-act="cat-save">Save categories</button>
  </section>
  <section class="card"><h2>Data</h2>
    <button class="btn ghost" data-act="csv-all">Export all payments (CSV)</button>
    <button class="btn ghost" data-act="sync">Sync now</button>
    ${connected() ? '' : '<p class="muted small">Sample data is shown until you connect.</p>'}
    <p class="muted small">Last sync: ${state.data?.at ? new Date(state.data.at).toLocaleString('en-IN') : 'never'}</p>
  </section>`;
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
    <label class="field"><span>Bank</span><select id="f-bank">${[...new Set([...BANKS, t.bank].filter(Boolean))].map(b => `<option ${b === t.bank ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select></label>
  </div>
  <label class="field"><span>Tax section</span><select id="f-tax">
    <option value="">${catInfo(t.category).tax ? 'Category default (' + esc(catInfo(t.category).tax) + ')' : 'None (category default)'}</option>
    <option value="none" ${t.tax === 'none' ? 'selected' : ''}>Not for tax</option>
    ${TAX_SECTIONS.map(x => `<option value="${esc(x.id)}" ${t.tax === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
  <label class="field"><span>Note</span><textarea id="f-note" placeholder="Optional">${esc(t.note)}</textarea></label>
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
    if (mode === 'add') {
      const tx = Object.assign({ id: newId(), source: 'Manual', account: '', upi: '', ref: '', raw: '' }, changes);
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
  const t = Object.assign({ type: 'Debit', amount: '', payee: '', category: '', person: '', getBack: '', date: todayStr(), time: nowTime(), mode: 'UPI', bank: 'ICICI', note: '' }, prefill);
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
  $$('[data-filter]', v).forEach(inp => inp.addEventListener(inp.tagName === 'INPUT' ? 'input' : 'change', () => {
    state.filters[inp.dataset.filter] = inp.value;
    if (inp.tagName === 'INPUT') {
      clearTimeout(bindView.t);
      bindView.t = setTimeout(() => { const pos = inp.selectionStart; render(); const n = $('[data-filter="q"]'); n.focus(); n.setSelectionRange(pos, pos); }, 250);
    } else render();
  }));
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

  const el = e.target.closest('[data-open],[data-act],[data-shift],[data-period],[data-bar],[data-drill-cat],[data-drill-person],[data-tab-go],[data-regime]');
  if (!el) return;
  const d = el.dataset;
  if (d.open) openTx(d.open);
  else if (d.tabGo) { state.tab = d.tabGo; window.scrollTo(0, 0); render(); }
  else if (d.shift) {
    state.month = state.period === 'year' ? (Number(state.month.slice(0, 4)) + Number(d.shift)) + state.month.slice(4) : shiftMonth(state.month, Number(d.shift));
    state.selectedBar = null; render();
  } else if (d.period) { state.period = d.period; state.selectedBar = null; render(); }
  else if (d.bar) { state.selectedBar = state.selectedBar === d.bar ? null : d.bar; render(); }
  else if (d.drillCat) { state.filters = { q: '', type: '', category: d.drillCat, bank: '', mode: '', person: '' }; state.tab = 'list'; window.scrollTo(0, 0); render(); }
  else if (d.drillPerson) { state.filters = { q: '', type: '', category: '', bank: '', mode: '', person: d.drillPerson }; state.period = 'year'; state.tab = 'list'; render(); }
  else if (d.regime) {
    mutate('settings', { settings: { taxRegime: d.regime } }, () => { state.data.settings = Object.assign({}, state.data.settings, { taxRegime: d.regime }); });
    toast(d.regime === 'new' ? 'New tax regime' : 'Old tax regime');
  }
  else if (d.act) action(d.act);
});

function action(a) {
  if (a === 'all-insights') { state.tab = 'insights'; window.scrollTo(0, 0); render(); }
  else if (a === 'review') openReview();
  else if (a === 'unparsed') openUnparsed();
  else if (a === 'owed') { state.tab = 'reports'; render(); setTimeout(() => $('#people')?.scrollIntoView({ behavior: 'smooth' }), 50); }
  else if (a === 'sync') refresh();
  else if (a === 'csv') downloadCsv(filteredList(), `payments-${state.period === 'year' ? state.month.slice(0, 4) : state.month}.csv`);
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
  return { transactions: T, categories, rules: [], unparsed: [], at: 0, demo: true };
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
if (['home', 'list', 'insights', 'reports', 'settings'].includes(location.hash.slice(1))) state.tab = location.hash.slice(1);
render();
if (location.hash === '#add') openAdd();
if (location.hash === '#review') openReview();
refresh(true);
