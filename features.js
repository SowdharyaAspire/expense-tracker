'use strict';
/* Redesign + money features (2026-12-07). Loaded after app.js; replaces render() and the Home screen, adds the
   Plan and Wealth tabs. Everything is computed from the same transactions; new choices (goals, annual expenses,
   splits, links, loan directions, other assets) live in settings.prefs, never in the transaction columns. */

// ------------------------------------------------------------ prefs (settings.prefs on the sheet)
function prefs() { return state.data?.settings?.prefs || {}; }
function savePrefs(patch, msg) {
  mutate('settings', { settings: { prefs: patch } }, () => {
    const st = state.data.settings = Object.assign({}, state.data.settings);
    st.prefs = Object.assign({}, st.prefs);
    Object.entries(patch).forEach(([k, v]) => { if (v === null) delete st.prefs[k]; else st.prefs[k] = v; });
  });
  if (msg) toast(msg);
}
function saveTxExtras(id, amount, splitText, link) {
  const p = prefs(), patch = {};
  const people = splitText.split(',').map(s => s.trim()).filter(Boolean);
  const splits = Object.assign({}, p.splits || {});
  const had = JSON.stringify(splits[id] || null);
  if (people.length) splits[id] = { people, each: Math.round(amount / (people.length + 1) * 100) / 100,
                                    settled: (splits[id] || {}).settled || [] };
  else delete splits[id];
  if (JSON.stringify(splits[id] || null) !== had) patch.splits = splits;
  const links = Object.assign({}, p.links || {});
  const url = link.trim();
  if ((links[id] || '') !== url) { if (url) links[id] = url; else delete links[id]; patch.links = links; }
  if (Object.keys(patch).length) savePrefs(patch);
}
function goTab(t) { state.tab = t; window.scrollTo(0, 0); render(); }
window.goTab = goTab;

// ------------------------------------------------------------ shared numbers
const MS_DAY = 864e5;
function monthsBack(n, from = monthKey(new Date())) { return Array.from({ length: n }, (_, i) => shiftMonth(from, i - n + 1)); }
function monthEnd(m) { return m + '-' + pad(daysInMonth(m)); }
function txIn(m) { return txs().filter(t => effMonth(t) === m); }
function avgOver(months, f) { return months.length ? months.reduce((a, m) => a + sum(txIn(m).filter(f)), 0) / months.length : 0; }
function fullMonths(n) { return monthsBack(n + 1).slice(0, n).filter(m => txs().some(t => effMonth(t) === m)); }
const isInsurance = t => /insurance/i.test(t.category);
const isInvest = t => t.type === 'Debit' && kindOf(t) === 'Saving' && !isInsurance(t);
const isRedeem = t => t.type === 'Credit' && /redemption|fd withdrawal|maturity/i.test(t.category);
const isLoan = t => /loan/i.test(t.category);

function bankTotalNow() { return bankBalances().reduce((a, b) => a + b.amount, 0); }
/** Money in the banks at the end of month m: today's total minus everything that moved after that day. */
function bankTotalAt(m) {
  const banks = new Set(bankBalances().map(b => b.bank));
  const end = monthEnd(m);
  const after = txs().filter(t => banks.has(t.bank) && t.date > end);
  return bankTotalNow() - after.reduce((a, t) => a + (t.type === 'Credit' ? t.amount : -t.amount), 0);
}
function investedUpTo(date) {
  const l = txs().filter(t => t.date <= date);
  return Math.max(0, sum(l.filter(isInvest)) - sum(l.filter(isRedeem)));
}
function loanLedger(upTo = '9999') {
  const dir = prefs().loanDir || {};
  const people = {};
  txs().filter(t => isLoan(t) && t.date <= upTo).forEach(t => {
    const name = (t.person || t.payee || 'Unknown').trim();
    const p = people[name] = people[name] || { name, out: 0, inn: 0, last: t.date };
    if (t.type === 'Debit') p.out += t.amount; else p.inn += t.amount;
    if (t.date > p.last) p.last = t.date;
  });
  return Object.values(people).map(p => {
    const d = dir[p.name] || (p.out >= p.inn ? 'lent' : 'borrowed');
    const owed = d === 'lent' ? p.out - p.inn : p.inn - p.out;     // lent: they owe me; borrowed: I owe them
    return Object.assign(p, { dir: d, outstanding: Math.max(0, Math.round(owed)) });
  }).sort((a, b) => b.outstanding - a.outstanding || b.out - a.out);
}
function splitsOwed() {
  const splits = prefs().splits || {};
  const out = [];
  Object.entries(splits).forEach(([id, s]) => {
    const t = txs().find(x => x.id === id);
    (s.people || []).forEach(p => { if (!(s.settled || []).includes(p)) out.push({ id, person: p, amount: s.each, t }); });
  });
  return out;
}
function otherAssets() { return (prefs().assets || []).reduce((a, x) => a + (Number(x.amount) || 0), 0); }
function netWorthAt(m) {
  const end = m ? monthEnd(m) : '9999';
  const banks = m ? bankTotalAt(m) : bankTotalNow();
  const ledger = loanLedger(end);
  const lent = ledger.filter(p => p.dir === 'lent').reduce((a, p) => a + p.outstanding, 0);
  const owe = ledger.filter(p => p.dir === 'borrowed').reduce((a, p) => a + p.outstanding, 0);
  return { banks, invested: investedUpTo(end), lent, owe, other: otherAssets(),
           total: banks + investedUpTo(end) + lent - owe + otherAssets() };
}

// ------------------------------------------------------------ upcoming money (cash-flow calendar)
function upcoming(days = 30) {
  const today = todayStr(), end = shiftDate(today, days);
  const events = [];
  const dates = [];
  for (let d = shiftDate(today, 1); d <= end; d = shiftDate(d, 1)) dates.push(d);
  // monthly auto-debits
  (state.data?.settings?.recurring || []).filter(r => r.active !== false).forEach(r => {
    dates.forEach(d => {
      const m = d.slice(0, 7), day = Math.min(Number(r.day), daysInMonth(m));
      if (+d.slice(8, 10) === day) events.push({ date: d, name: r.name, amount: -Number(r.amount), bank: r.bank, kind: 'auto' });
    });
  });
  // salary: last working day, about the last salary amount
  const sal = sortDesc(txs().filter(t => t.category === 'Salary' && t.type === 'Credit'))[0];
  if (sal) dates.forEach(d => {
    const m = d.slice(0, 7);
    if (+d.slice(8, 10) === lastWorkingDay(m)) events.push({ date: d, name: 'Salary (expected)', amount: sal.amount, bank: sal.bank, kind: 'salary' });
  });
  // annual expenses this window
  (prefs().annual || []).forEach(a => {
    dates.forEach(d => { if (+d.slice(5, 7) === Number(a.month) && d.slice(8, 10) === '01') events.push({ date: d, name: a.name + ' (yearly)', amount: -Number(a.amount), kind: 'annual' }); });
  });
  return events.sort((a, b) => a.date.localeCompare(b.date));
}

// ------------------------------------------------------------ subscriptions
function subscriptions() {
  const since = shiftMonth(monthKey(new Date()), -5) + '-01';
  const g = {};
  txs().filter(t => t.type === 'Debit' && t.date >= since && kindOf(t) === 'Expense' && t.payee && !/rent|cash/i.test(t.category))
    .forEach(t => { const k = t.payee.toLowerCase().replace(/[^a-z]+/g, ' ').trim().split(' ').slice(0, 2).join(' '); (g[k] = g[k] || []).push(t); });
  return Object.values(g).map(l => {
    const months = new Set(l.map(t => t.date.slice(0, 7)));
    l = sortDesc(l);
    const amounts = l.map(t => t.amount);
    const typical = median(amounts);
    const steady = l.filter(t => Math.abs(t.amount - typical) <= Math.max(10, typical * 0.12)).length >= Math.max(2, months.size - 1);
    if (months.size < 3 || !steady || l.length > months.size * 2) return null;
    const first = l[l.length - 1].date;
    return { name: l[0].payee, category: l[0].category, monthly: l[0].amount, yearly: l[0].amount * 12, months: months.size,
             priceUp: l.length > 1 && l[0].amount > l[1].amount * 1.05, isNew: first >= shiftDate(todayStr(), -75) };
  }).filter(Boolean).sort((a, b) => b.yearly - a.yearly);
}

// ------------------------------------------------------------ in-app alerts (joined into insights())
window.extraInsights = function () {
  const out = [];
  const recent = txs().filter(t => t.date >= shiftDate(todayStr(), -14) && t.type === 'Debit');
  // duplicate charges: same payee and amount on the same day
  const seen = {};
  recent.forEach(t => { const k = t.date + '|' + (t.payee || '').toLowerCase() + '|' + t.amount; (seen[k] = seen[k] || []).push(t); });
  Object.values(seen).filter(l => l.length > 1 && l[0].amount >= 100 && kindOf(l[0]) === 'Expense').forEach(l => out.push({
    w: 3, icon: '🔁', title: `Charged twice? ${inr(l[0].amount)} to ${l[0].payee}`, text: `${l.length} identical payments on ${dayLabel(l[0].date)}. If it is a mistake, ask the shop for a refund.`, open: l[1].id }));
  // late-night card payments
  recent.filter(t => t.mode === 'Card' && t.time && +t.time.slice(0, 2) < 5).forEach(t => out.push({
    w: 3, icon: '🌙', title: `Card payment at ${t.time}`, text: `${inr(t.amount)} to ${t.payee || 'unknown'} on ${dayLabel(t.date)}. Check it was you.`, open: t.id }));
  // a new place with a big payment
  const before = new Set(txs().filter(t => t.date < shiftDate(todayStr(), -14)).map(t => (t.payee || '').toLowerCase()));
  recent.filter(t => kindOf(t) === 'Expense' && t.amount >= 3000 && t.payee && !before.has(t.payee.toLowerCase())).forEach(t => out.push({
    w: 2, icon: '🆕', title: `New place: ${inr(t.amount)} to ${t.payee}`, text: `First payment to them (${dayLabel(t.date)}). Just checking it is right.`, open: t.id }));
  // a subscription went up
  subscriptions().filter(s => s.priceUp).forEach(s => out.push({ w: 2, icon: '📈', title: `${s.name} costs more now`, text: `Now ${inr(s.monthly)} a month. Still worth it?`, tab: 'plan' }));
  // money others owe from splits for over 2 weeks
  const owed = splitsOwed().filter(s => s.t && s.t.date <= shiftDate(todayStr(), -14));
  if (owed.length) out.push({ w: 2, icon: '🤝', title: `${inr(owed.reduce((a, s) => a + s.amount, 0))} still to collect from splits`, text: [...new Set(owed.map(s => s.person))].join(', ') + '.', tab: 'wealth' });
  return out;
};

// ------------------------------------------------------------ quick add ("250 swiggy icici")
function quickParse(text) {
  const low = text.trim().toLowerCase();
  const m = low.match(/(^|\s)(\+)?₹?([\d,]+(?:\.\d{1,2})?)(\s|$)/);
  if (!m) return null;
  const amount = parseFloat(m[3].replace(/,/g, ''));
  if (!(amount > 0)) return null;
  let words = low.replace(m[0], ' ').split(/\s+/).filter(Boolean);
  let bank = '', mode = 'UPI';
  words = words.filter(w => {
    if (w === 'cash') { bank = 'Cash'; mode = 'Cash'; return false; }
    const b = bankNames().find(x => x.toLowerCase() === w);
    if (b) { bank = b; return false; }
    if (w === 'card') { mode = 'Card'; return false; }
    return true;
  });
  const type = m[2] || words.some(w => /^(received|income|refund|got)$/.test(w)) ? 'Credit' : 'Debit';
  const payee = words.join(' ').replace(/\b\w/g, c => c.toUpperCase());
  const hay = (payee + ' ').toLowerCase();
  const rule = (state.data?.rules || []).find(r => (r.type || 'Debit') === type && hay.includes(String(r.keyword).toLowerCase()));
  const named = cats().find(c => c.name !== 'Uncategorised' && hay.includes(c.name.toLowerCase()));
  const last = sortDesc(txs()).find(t => t.payee && t.payee.toLowerCase() === payee.toLowerCase() && t.type === type && !t.review);
  const category = (rule && rule.category) || (last && last.category) || (named && named.name) || (type === 'Credit' ? 'Received' : 'Uncategorised');
  return { type, amount, payee: payee || 'Quick entry', bank: bank || (last && last.bank) || bankNames()[0] || 'Cash', mode, category };
}
function quickAdd(text) {
  const q = quickParse(text);
  if (!q) { toast('Type an amount, e.g. 250 swiggy'); return false; }
  const tx = Object.assign({ id: newId(), source: 'Manual', account: '', upi: '', ref: '', raw: '', person: '', getBack: '',
                             note: '', tax: '', date: todayStr(), time: nowTime(), review: q.category === 'Uncategorised' }, q);
  mutate('add', { tx }, () => { state.data.transactions.push(tx); });
  toast(`Added ${q.type === 'Credit' ? '+' : ''}${inr(q.amount)} ${q.payee} · ${q.category} · ${q.bank}` + (tx.review ? ' (pick a category)' : ''));
  return true;
}

// ------------------------------------------------------------ small chart helpers
function bars(items, opts = {}) {
  // items: [{label, value, color?}] -> simple vertical bars (one axis, values on top of the bars)
  const max = opts.pct ? Math.max(40, ...items.map(i => Math.abs(i.value))) : Math.max(1, ...items.map(i => Math.abs(i.value)));
  return `<div class="mini-bars">${items.map(i => `<div class="mb"><span class="mb-v num">${opts.pct ? Math.round(i.value) + '%' : shortInr(i.value)}</span>
    <i style="height:${Math.max(3, Math.abs(i.value) / max * 100).toFixed(1)}%;${i.color ? 'background:' + i.color : ''}" class="${i.value < 0 ? 'neg' : ''}"></i>
    <span class="mb-l">${esc(i.label)}</span></div>`).join('')}</div>`;
}
function meter(pct, cls = '') { return `<span class="meter"><i class="${cls}" style="width:${Math.max(0, Math.min(100, pct)).toFixed(1)}%"></i></span>`; }
const mShort = m => new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1).toLocaleDateString('en-IN', { month: 'short' });

// ------------------------------------------------------------ HOME
function safeToSpend() {
  const month = monthKey(new Date());
  const mtx = txIn(month);
  const spent = sum(mtx.filter(isSpend)), saved = sum(mtx.filter(isSaving)), income = sum(mtx.filter(isIncome));
  const plan = budgetPlan();
  const dim = daysInMonth(month), day = new Date().getDate(), left = dim - day + 1;
  const pool = plan.total ? plan.total - spent : income - saved - spent;
  return { perDay: Math.max(0, pool / left), pool, left, spent, saved, income, budget: plan.total,
           today: sum(txs().filter(t => t.date === todayStr() && isSpend(t))) };
}

function weekCard() {
  const from = shiftDate(todayStr(), -6);
  const l = txs().filter(t => t.date >= from && t.date <= todayStr());
  const spend = l.filter(isSpend);
  if (!spend.length) return '';
  const prev = txs().filter(t => t.date >= shiftDate(from, -7) && t.date < from && isSpend(t));
  const by = {};
  spend.forEach(t => { by[t.category] = (by[t.category] || 0) + t.amount; });
  const top = Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const diff = sum(prev) ? Math.round((sum(spend) / sum(prev) - 1) * 100) : null;
  return `<div class="slide"><span class="slide-ico">🗓️</span><div><b>Your week: ${inr(sum(spend))}</b>
    <p>${diff === null ? '' : (diff >= 0 ? `${diff}% more` : `${-diff}% less`) + ' than the week before. '}Top: ${top.map(([c, v]) => `${esc(c)} ${shortInr(v)}`).join(', ')}.</p></div></div>`;
}
function monthStoryCard() {
  if (new Date().getDate() > 7) return '';
  const m = shiftMonth(monthKey(new Date()), -1), mm = shiftMonth(m, -1);
  const a = txIn(m), b = txIn(mm);
  if (!a.length) return '';
  const sa = sum(a.filter(isSpend)), sb = sum(b.filter(isSpend));
  const by = l => { const o = {}; l.filter(isSpend).forEach(t => { o[t.category] = (o[t.category] || 0) + t.amount; }); return o; };
  const ca = by(a), cb = by(b);
  const changes = Object.keys(ca).map(c => [c, ca[c] - (cb[c] || 0)]).sort((x, y) => Math.abs(y[1]) - Math.abs(x[1])).slice(0, 2);
  return `<div class="slide"><span class="slide-ico">📖</span><div><b>${esc(monthName(m).split(' ')[0])} in a sentence</b>
    <p>You spent ${inr(sa)}${sb ? ` (${sa >= sb ? 'up' : 'down'} ${inr(Math.abs(sa - sb))} on ${esc(monthName(mm).split(' ')[0])})` : ''}${changes.length ? '; biggest changes: ' + changes.map(([c, d]) => `${esc(c)} ${d >= 0 ? '+' : '−'}${shortInr(Math.abs(d))}`).join(', ') : ''}.</p></div></div>`;
}

function viewHomeNew() {
  if (!state.data) return '<div class="empty">Connecting to your Google Sheet…<br><span class="small">The first time can take up to 10 seconds. After that the app opens instantly.</span></div>';
  const s = safeToSpend();
  const bal = bankBalances(), total = bankTotalNow();
  const nw = netWorthAt();
  const ev = upcoming(14).slice(0, 5);
  const ins = insights().filter(i => i.w >= 2 && i.act !== 'review').slice(0, 4);   // review has its own card
  const review = txs().filter(t => t.review);
  const recent = sortDesc(txs()).slice(0, 5);
  const pct = s.budget ? s.spent / s.budget * 100 : 0;
  const slides = [weekCard(), monthStoryCard(),
    ...ins.map(i => `<button class="slide" ${i.drill ? `data-drill-cat="${esc(i.drill)}"` : i.open ? `data-open="${esc(i.open)}"` : i.act ? `data-act="${esc(i.act)}"` : `data-tab-go="${esc(i.tab || 'insights')}"`}>
      <span class="slide-ico">${esc(i.icon)}</span><div><b>${esc(i.title)}</b><p>${esc(i.text)}</p></div></button>`)].filter(Boolean);
  return `
  <section class="hero2">
    <div class="h2-top"><span class="eyebrow">Safe to spend today</span><button class="chip-btn" data-act="safe-explain">How? ${ic('right')}</button></div>
    <div class="h2-big num">${inr(s.perDay)}</div>
    <div class="h2-sub">${s.pool >= 0 ? `${inr(s.pool)} left for ${s.left} day${s.left > 1 ? 's' : ''}` : `${inr(-s.pool)} over this month's plan`} · spent today ${inr(s.today)}</div>
    <div class="h2-bar">${meter(pct, s.spent > s.budget && s.budget ? 'crit' : pct > 85 ? 'warn' : '')}<span>${s.budget ? `${inr(s.spent)} of ${inr(s.budget)} this month` : `${inr(s.spent)} spent this month`}</span></div>
  </section>

  <form class="quick" data-quick><span class="q-plus">＋</span><input name="q" placeholder="Quick add: 250 swiggy icici" autocomplete="off" enterkeyhint="done"><button class="q-go">Add</button></form>

  ${review.length ? `<button class="card action" data-act="review"><span class="pill">${review.length}</span>
    <span><b>Payment${review.length > 1 ? 's' : ''} need a category</b><br><span class="muted small">Sort them in a few taps</span></span>${ic('right', 'go')}</button>` : ''}

  <div class="sec-row"><span class="sec-title">Accounts</span><button class="link small" data-tab-go="wealth">Net worth ${shortInr(nw.total)} ${ic('right')}</button></div>
  <div class="acct-strip">
    <button class="acct total" data-act="left-explain"><span>All banks</span><b class="num">${inr(total)}</b><em>tap for how it adds up</em></button>
    ${bal.map(b => `<button class="acct" data-drill-bank="${esc(b.bank)}"><span>${ic('bank')} ${esc(b.bank)}</span><b class="num">${b.amount < 0 ? '−' : ''}${inr(b.amount)}</b><em>${b.after ? `+${b.after} new` : 'as per statement'}</em></button>`).join('')}
  </div>

  ${slides.length ? `<div class="sec-row"><span class="sec-title">For you</span></div><div class="slides">${slides.join('')}</div>` : ''}

  ${ev.length ? `<section class="card"><div class="card-head"><div><h2>Coming up</h2><div class="card-sub">Next 14 days</div></div><button class="link small" data-tab-go="plan">Calendar ${ic('right')}</button></div>
    ${ev.map(e => `<div class="ev"><span class="ev-d"><b>${e.date.slice(8)}</b>${mShort(e.date.slice(0, 7))}</span><span class="ev-n">${esc(e.name)}<em>${esc(e.bank || '')}</em></span><b class="num ${e.amount > 0 ? 'in' : ''}">${e.amount > 0 ? '+' : '−'}${inr(Math.abs(e.amount))}</b></div>`).join('')}
  </section>` : ''}

  ${incomeFlowChart()}

  <section class="card"><div class="card-head"><h2>Recent</h2><button class="link small" data-tab-go="list">All activity ${ic('right')}</button></div>
    ${recent.length ? recent.map(txRow).join('') : '<div class="empty">No payments yet.</div>'}
  </section>`;
}

function viewGlance() {
  if (!state.data) return '<div class="empty">Loading…</div>';
  const s = safeToSpend();
  return `<section class="hero2 glance"><span class="eyebrow">Safe to spend today</span><div class="h2-big num">${inr(s.perDay)}</div>
    <div class="h2-sub">Spent today ${inr(s.today)} · this month ${inr(s.spent)}${s.budget ? ' of ' + inr(s.budget) : ''}</div>
    <div class="h2-sub">In your banks ${inr(bankTotalNow())}</div></section>
    <form class="quick" data-quick><span class="q-plus">＋</span><input name="q" placeholder="Quick add: 250 swiggy" autocomplete="off"><button class="q-go">Add</button></form>
    <button class="btn ghost" data-tab-go="home">Open the full app</button>`;
}

// ------------------------------------------------------------ PLAN
function viewPlan() {
  if (!state.data) return '<div class="empty">Loading…</div>';
  const month = monthKey(new Date());
  const p = prefs();
  const ev = upcoming(30);
  const low = Number(p.lowBalance || 5000);
  let running = bankTotalNow();
  const evRows = ev.map(e => { running += e.amount; return Object.assign({}, e, { after: running }); });
  const lowHit = evRows.find(e => e.after < low);
  const goals = p.goals || [];
  const annual = p.annual || [];
  const subs = subscriptions();
  return `
  <section class="card"><div class="card-head"><div><h2>Budgets</h2><div class="card-sub">Automatic, from your usual months</div></div><button class="link small" data-tab-go="insights">Insights ${ic('right')}</button></div>
    ${budgetRows(txIn(month))}</section>

  <section class="card" id="cashflow"><div class="card-head"><div><h2>Cash-flow calendar</h2><div class="card-sub">Next 30 days, starting from ${inr(bankTotalNow())} in your banks</div></div></div>
    ${lowHit ? `<div class="warn-box">⚠️ Around ${dayLabel(lowHit.date)} your banks may drop to ${inr(lowHit.after)}, below your ${inr(low)} comfort level.</div>` : ''}
    ${evRows.length ? evRows.map(e => `<div class="ev"><span class="ev-d"><b>${e.date.slice(8)}</b>${mShort(e.date.slice(0, 7))}</span><span class="ev-n">${esc(e.name)}<em>after: ${inr(e.after)}</em></span><b class="num ${e.amount > 0 ? 'in' : ''}">${e.amount > 0 ? '+' : '−'}${inr(Math.abs(e.amount))}</b></div>`).join('')
      : '<p class="muted small">Nothing scheduled. Add monthly auto-debits in Settings and yearly expenses below.</p>'}
    <p class="muted small">Your day-to-day spending comes on top of these. Comfort level: <button class="link small" data-act="set-low">${inr(low)} ${ic('right')}</button></p></section>

  <section class="card"><div class="card-head"><div><h2>Can I afford it?</h2><div class="card-sub">Based on your banks, usual spending and what is scheduled</div></div></div>
    <form class="afford" data-afford><input name="amt" inputmode="decimal" placeholder="Amount, e.g. 15000"><select name="when">${[0, 1, 2, 3].map(n => `<option value="${n}">${n ? monthName(shiftMonth(month, n)) : 'This month'}</option>`).join('')}</select><button class="btn" style="margin:0">Check</button></form>
    <div id="afford-out"></div></section>

  <section class="card"><div class="card-head"><div><h2>Goals</h2><div class="card-sub">Progress from the savings you already record</div></div><button class="link small" data-act="goal-add">Add ${ic('right')}</button></div>
    ${goals.length ? goals.map(g => { const got = goalProgress(g); const pc = got / g.target * 100; const mLeft = g.by ? Math.max(1, monthsBetween(monthKey(new Date()), g.by)) : 0;
      return `<button class="goal" data-goal="${esc(g.id)}"><span class="g-top"><b>${esc(g.name)}</b><span class="num">${inr(got)} / ${inr(g.target)}</span></span>${meter(pc, pc >= 100 ? 'ok' : '')}
        <span class="muted small">${pc >= 100 ? 'Reached! 🎉' : g.by ? `${inr(Math.max(0, (g.target - got) / mLeft))} a month to reach it by ${monthName(g.by)}` : `${Math.round(pc)}%`}</span></button>`; }).join('')
      : '<p class="muted small">For example "Emergency fund ₹2,00,000 by June 2027", counted from your RD and mutual fund payments.</p>'}</section>

  <section class="card"><div class="card-head"><div><h2>Yearly expenses</h2><div class="card-sub">Set aside a little every month so they never surprise you</div></div><button class="link small" data-act="annual-add">Add ${ic('right')}</button></div>
    ${annual.length ? annual.map(a => `<button class="ev" data-annual="${esc(a.id)}"><span class="ev-d"><b>${mShort(month.slice(0, 5) + pad(a.month))}</b>yearly</span><span class="ev-n">${esc(a.name)}<em>${inr(a.amount / 12)} a month</em></span><b class="num">${inr(a.amount)}</b></button>`).join('')
      + `<p class="small"><b>Set aside ${inr(annual.reduce((x, a) => x + Number(a.amount), 0) / 12)} a month</b> for these.</p>`
      : '<p class="muted small">Insurance renewals, school fees, festivals, travel, gifts: add them once.</p>'}</section>

  <section class="card"><div class="card-head"><div><h2>Subscriptions</h2><div class="card-sub">Payments that repeat every month</div></div></div>
    ${subs.length ? subs.map(s => `<div class="ev"><span class="ev-d"><b>${shortInr(s.monthly).replace('₹', '')}</b>/mo</span><span class="ev-n">${esc(s.name)}<em>${esc(s.category)}${s.isNew ? ' · new' : ''}${s.priceUp ? ' · price went up' : ''}</em></span><b class="num">${inr(s.yearly)}/yr</b></div>`).join('')
      + `<p class="small">All together: <b>${inr(subs.reduce((a, s) => a + s.yearly, 0))} a year</b>. Cancel the ones you no longer use.</p>`
      : '<p class="muted small">None found yet: a payment counts once it repeats for 3 months.</p>'}</section>`;
}
function monthsBetween(a, b) { const [y1, m1] = a.split('-').map(Number), [y2, m2] = b.split('-').map(Number); return (y2 - y1) * 12 + (m2 - m1); }
function goalProgress(g) {
  const from = g.start || '0000';
  const linked = txs().filter(t => t.date >= from && t.type === 'Debit' && (g.cats || []).includes(t.category));
  return Math.round(sum(linked) + Number(g.saved || 0));
}
function affordCheck(amount, inMonths) {
  const months = fullMonths(3);
  const inc = avgOver(months, isIncome), spend = avgOver(months, isSpend), save = avgOver(months, isSaving);
  const s = safeToSpend();
  const stillThisMonth = Math.max(0, (s.budget || spend) - s.spent);
  const day = new Date().getDate();
  const autos = (state.data?.settings?.recurring || []).filter(r => r.active !== false && Number(r.day) > day).reduce((a, r) => a + Number(r.amount), 0);
  const annualNext = (prefs().annual || []).filter(a => { const m = +a.month, now = new Date().getMonth() + 1; const k = (m - now + 12) % 12; return k <= inMonths && k > 0; })
    .reduce((a, x) => a + Number(x.amount), 0);
  const free = bankTotalNow() - stillThisMonth - autos + inMonths * (inc - spend - save) - annualNext;
  const keep = Number(prefs().lowBalance || 5000);
  const verdict = free - amount >= keep ? ['ok', 'Yes, comfortably'] : free - amount >= 0 ? ['warn', 'Possible, but tight'] : ['crit', 'Not yet'];
  return { free, verdict, inc, spend, save, stillThisMonth, autos, annualNext, keep };
}

// ------------------------------------------------------------ WEALTH
function viewWealth() {
  if (!state.data) return '<div class="empty">Loading…</div>';
  const nw = netWorthAt();
  const months = monthsBack(6);
  const first = txs().map(t => t.date.slice(0, 7)).sort()[0] || monthKey(new Date());
  const series = months.filter(m => m >= first).map(m => ({ label: mShort(m), value: Math.max(0, netWorthAt(m).total) }));
  const rate = months.filter(m => m >= first).map(m => { const inc = sum(txIn(m).filter(isIncome)); return { label: mShort(m), value: inc ? sum(txIn(m).filter(isSaving)) / inc * 100 : 0, color: 'var(--s3)' }; });
  const essential = avgOver(fullMonths(3), isSpend) || 1;
  const efMonths = bankTotalNow() / essential, efTarget = Number(prefs().efTarget || 6);
  const side = sideIncome();
  const ledger = loanLedger().filter(p => p.out || p.inn);
  const splits = splitsOwed();
  const merchants = topMerchants();
  const cash = cashOut();
  return `
  <section class="hero2 wealth"><div class="h2-top"><span class="eyebrow">Net worth (what you put in)</span><button class="chip-btn" data-act="assets">Other assets ${ic('right')}</button></div>
    <div class="h2-big num">${nw.total < 0 ? '−' : ''}${inr(nw.total)}</div>
    <div class="nw-split">
      <span><em>Banks</em><b class="num">${shortInr(nw.banks)}</b></span><span><em>Invested</em><b class="num">${shortInr(nw.invested)}</b></span>
      <span><em>Lent out</em><b class="num">${shortInr(nw.lent)}</b></span><span><em>You owe</em><b class="num">${shortInr(nw.owe)}</b></span>
      ${nw.other ? `<span><em>Other</em><b class="num">${shortInr(nw.other)}</b></span>` : ''}</div>
    ${bars(series)}
    <p class="h2-note">Investments are counted at the amount you paid in (MF, RD, gold, NPS, FD), not today's market value.</p></section>

  <section class="card"><div class="card-head"><div><h2>Savings rate</h2><div class="card-sub">Share of each month's income saved or invested</div></div></div>${bars(rate, { pct: true })}</section>

  <section class="card"><div class="card-head"><div><h2>Emergency fund</h2><div class="card-sub">How long your bank money would cover your usual spending</div></div><button class="link small" data-act="ef-target">Target ${efTarget} mo ${ic('right')}</button></div>
    <div class="big num">${efMonths.toFixed(1)} months</div>${meter(efMonths / efTarget * 100, efMonths >= efTarget ? 'ok' : efMonths < 3 ? 'crit' : 'warn')}
    <p class="muted small">${inr(bankTotalNow())} in banks ÷ ${inr(essential)} usual monthly spending. ${efMonths >= efTarget ? 'You are covered.' : `About ${inr((efTarget - efMonths) * essential)} more reaches ${efTarget} months.`}</p></section>

  <section class="card"><div class="card-head"><div><h2>Side income</h2><div class="card-sub">Books, YouTube, freelance: category "Side Income"</div></div><button class="link small" data-act="side-goal">Goal ${prefs().sideGoal ? inr(prefs().sideGoal) : ''} ${ic('right')}</button></div>
    ${side.total ? bars(side.months.map(x => ({ label: x.label, value: x.value, color: 'var(--s6)' }))) +
      (prefs().sideGoal ? `<p class="small">This month ${inr(side.thisMonth)} of your ${inr(prefs().sideGoal)} goal.</p>${meter(side.thisMonth / prefs().sideGoal * 100, 'ok')}` : '')
      : `<p class="muted small">No side income recorded yet. When KDP royalties or YouTube payments arrive, set their category to "Side Income".${side.suggest.length ? ` These look like side income: ${side.suggest.map(t => esc(t.payee)).slice(0, 3).join(', ')}.` : ''}</p>`}
    ${cats().some(c => c.name === 'Side Income') ? '' : '<button class="btn ghost" data-act="side-cat">Add the "Side Income" category</button>'}</section>

  <section class="card"><div class="card-head"><div><h2>Loans and people</h2><div class="card-sub">Tap a name to switch "lent" / "borrowed"</div></div></div>
    ${ledger.length ? ledger.map(p => `<button class="ev" data-loan="${esc(p.name)}"><span class="ev-d"><b>${p.dir === 'lent' ? '↗' : '↙'}</b>${p.dir}</span><span class="ev-n">${esc(p.name)}<em>out ${inr(p.out)} · in ${inr(p.inn)}</em></span><b class="num ${p.dir === 'lent' ? 'in' : 'neg'}">${p.outstanding ? (p.dir === 'lent' ? 'gets ' : 'owe ') + inr(p.outstanding) : 'settled'}</b></button>`).join('')
      : '<p class="muted small">Payments in the "Loan" category show up here.</p>'}
    ${splits.length ? `<div class="sec-title" style="margin:14px 0 4px">From split bills</div>${splits.map(s => `<button class="ev" data-settle="${esc(s.id)}|${esc(s.person)}"><span class="ev-d"><b>${s.t ? s.t.date.slice(8) : ''}</b>${s.t ? mShort(s.t.date.slice(0, 7)) : ''}</span><span class="ev-n">${esc(s.person)}<em>${esc(s.t ? s.t.payee : '')} · tap when paid back</em></span><b class="num in">${inr(s.amount)}</b></button>`).join('')}` : ''}</section>

  <section class="card"><div class="card-head"><div><h2>Where you spend most</h2><div class="card-sub">Last 3 months, vs the 3 before</div></div></div>
    ${merchants.map(m => `<div class="ev"><span class="ev-d"><b>${m.n}×</b>visits</span><span class="ev-n">${esc(m.name)}<em>avg ${inr(m.avg)}${m.trend ? ` · ${m.trend > 0 ? '▲' : '▼'} ${Math.abs(m.trend)}%` : ''}</em></span><b class="num">${inr(m.total)}</b></div>`).join('') || '<p class="muted small">Not enough data yet.</p>'}</section>

  ${cash.length ? `<section class="card"><div class="card-head"><div><h2>Cash taken out</h2><div class="card-sub">Tell the app what the cash was for, so nothing is a blind spot</div></div></div>
    ${cash.map(txRow).join('')}</section>` : ''}

  <section class="card"><h2>Reports and tax</h2>
    <button class="btn ghost" data-act="year-review">${new Date().getFullYear()} in review</button>
    <button class="btn ghost" data-act="tax-pack">Download tax pack (FY ${fyOf(todayStr())})</button>
    <button class="btn ghost" data-tab-go="reports">All reports</button></section>`;
}
function sideIncome() {
  const months = monthsBack(6);
  const l = txs().filter(t => t.type === 'Credit' && t.category === 'Side Income');
  const re = /kindle direct|kdp|amazon.*(royalt|digital|payments)|adsense|youtube|google.*(llc|asia)|upwork|fiverr|freelanc/i;
  return { total: sum(l), thisMonth: sum(l.filter(t => effMonth(t) === monthKey(new Date()))),
           months: months.map(m => ({ label: mShort(m), value: sum(l.filter(t => effMonth(t) === m)) })),
           suggest: txs().filter(t => t.type === 'Credit' && t.category !== 'Side Income' && re.test((t.payee || '') + ' ' + (t.raw || ''))) };
}
function topMerchants() {
  const a = shiftMonth(monthKey(new Date()), -2) + '-01', b = shiftMonth(monthKey(new Date()), -5) + '-01';
  const g = {};
  txs().filter(t => isSpend(t) && t.payee && t.date >= b && !/rent/i.test(t.category)).forEach(t => {
    const k = t.payee.toLowerCase().split(/\s+/).slice(0, 2).join(' ');
    const o = g[k] = g[k] || { name: t.payee, n: 0, total: 0, prev: 0 };
    if (t.date >= a) { o.n++; o.total += t.amount; } else o.prev += t.amount;
  });
  return Object.values(g).filter(o => o.n).sort((x, y) => y.total - x.total).slice(0, 8)
    .map(o => Object.assign(o, { avg: o.total / o.n, trend: o.prev ? Math.round((o.total / o.prev - 1) * 100) : 0 }));
}
function cashOut() {
  const since = shiftMonth(monthKey(new Date()), -2) + '-01';
  return sortDesc(txs().filter(t => t.type === 'Debit' && t.date >= since && (t.category === 'Cash Withdrawal' || (t.mode === 'ATM' && !/rent/i.test(t.category)))));
}

// ------------------------------------------------------------ sheets (forms)
function sheetForm(title, fields, onSave, extra = '') {
  openSheet(title, fields.map(f => f.type === 'select'
    ? `<label class="field"><span>${esc(f.label)}</span><select id="sf-${f.id}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(f.value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`
    : f.type === 'multi'
      ? `<div class="field"><span>${esc(f.label)}</span><div class="chips">${f.options.map(o => `<label class="chip ${f.value.includes(o) ? 'on' : ''}"><input type="checkbox" value="${esc(o)}" ${f.value.includes(o) ? 'checked' : ''} hidden data-multi="${f.id}">${esc(o)}</label>`).join('')}</div></div>`
      : `<label class="field"><span>${esc(f.label)}</span><input id="sf-${f.id}" ${f.num ? 'inputmode="decimal"' : ''} type="${f.type || 'text'}" value="${esc(f.value ?? '')}" placeholder="${esc(f.ph || '')}"></label>`).join('')
    + `<button class="btn" id="sf-save">Save</button>${extra}`, el => {
    el.addEventListener('change', e => { const c = e.target.closest('[data-multi]'); if (c) c.parentElement.classList.toggle('on', c.checked); });
    $('#sf-save', el).addEventListener('click', () => {
      const v = {};
      fields.forEach(f => { v[f.id] = f.type === 'multi' ? $$(`[data-multi="${f.id}"]`, el).filter(x => x.checked).map(x => x.value) : $('#sf-' + f.id, el).value.trim(); });
      if (onSave(v, el) !== false) closeSheet();
    });
    $('#sf-delete', el)?.addEventListener('click', () => { onSave(null, el); closeSheet(); });
  });
}
const del = '<button class="btn danger" id="sf-delete">Delete</button>';
const num = v => parseFloat(String(v).replace(/[₹,\s]/g, ''));

function openGoal(id) {
  const goals = prefs().goals || [];
  const g = goals.find(x => x.id === id) || { name: '', target: '', by: '', cats: ['RD', 'Mutual Fund'], saved: '' };
  const savingCats = cats().filter(c => c.kind === 'Saving').map(c => c.name);
  sheetForm(id ? 'Edit goal' : 'New goal', [
    { id: 'name', label: 'Goal', value: g.name, ph: 'Emergency fund' },
    { id: 'target', label: 'Target amount', value: g.target, num: true, ph: '200000' },
    { id: 'by', label: 'Reach it by (month)', type: 'month', value: g.by },
    { id: 'cats', label: 'Count payments in these categories', type: 'multi', options: savingCats, value: g.cats || [] },
    { id: 'saved', label: 'Already saved before today', value: g.saved, num: true, ph: '0' }], v => {
    let list = goals.filter(x => x.id !== id);
    if (v) {
      if (!v.name || !(num(v.target) > 0)) { toast('Add a name and a target'); return false; }
      list.push({ id: id || newId(), name: v.name, target: num(v.target), by: v.by, cats: v.cats, saved: num(v.saved) || 0, start: g.start || todayStr() });
    }
    savePrefs({ goals: list }, v ? 'Goal saved' : 'Goal deleted');
  }, id ? del : '');
}
function openAnnual(id) {
  const list0 = prefs().annual || [];
  const a = list0.find(x => x.id === id) || { name: '', amount: '', month: new Date().getMonth() + 2 };
  sheetForm(id ? 'Edit yearly expense' : 'New yearly expense', [
    { id: 'name', label: 'What', value: a.name, ph: 'Car insurance, school fees, Diwali…' },
    { id: 'amount', label: 'Amount per year', value: a.amount, num: true },
    { id: 'month', label: 'Month it is due', type: 'select', value: a.month,
      options: Array.from({ length: 12 }, (_, i) => [i + 1, new Date(2026, i, 1).toLocaleDateString('en-IN', { month: 'long' })]) }], v => {
    let list = list0.filter(x => x.id !== id);
    if (v) {
      if (!v.name || !(num(v.amount) > 0)) { toast('Add a name and an amount'); return false; }
      list.push({ id: id || newId(), name: v.name, amount: num(v.amount), month: +v.month });
    }
    savePrefs({ annual: list }, v ? 'Saved' : 'Deleted');
  }, id ? del : '');
}
function openAssets() {
  const list = prefs().assets || [];
  openSheet('Other assets', `<p class="muted small">Things you own that the app cannot see in your bank payments, e.g. an FD opened before you started tracking, gold at home, PF balance. Update the amounts now and then.</p>
    ${list.map(x => `<div class="ev"><span class="ev-n">${esc(x.name)}</span><b class="num">${inr(x.amount)}</b><button class="link small danger-link" data-asset-del="${esc(x.id)}">Remove</button></div>`).join('')}
    <label class="field"><span>Name</span><input id="as-name" placeholder="PF balance"></label>
    <label class="field"><span>Amount</span><input id="as-amt" inputmode="decimal"></label>
    <button class="btn" id="as-add">Add</button>`, el => {
    $('#as-add', el).addEventListener('click', () => {
      const n = $('#as-name', el).value.trim(), amt = num($('#as-amt', el).value);
      if (!n || !(amt > 0)) { toast('Add a name and an amount'); return; }
      savePrefs({ assets: list.concat([{ id: newId(), name: n, amount: amt }]) }, 'Added'); closeSheet();
    });
    el.addEventListener('click', e => { const b = e.target.closest('[data-asset-del]'); if (b) { savePrefs({ assets: list.filter(x => x.id !== b.dataset.assetDel) }, 'Removed'); closeSheet(); } });
  });
}
function askNumber(title, label, value, key, msg) {
  sheetForm(title, [{ id: 'v', label, value, num: true }], v => { const n = num(v.v); if (!(n >= 0)) { toast('Enter a number'); return false; } savePrefs({ [key]: n }, msg); });
}
function openSafeExplain() {
  const s = safeToSpend();
  openSheet('Safe to spend today', `<section class="card">
    <div class="flowrow"><span>Monthly plan (automatic budgets)</span><b class="num">${inr(s.budget || 0)}</b><em></em></div>
    <div class="flowrow"><span>Spent so far this month</span><b class="num">−${inr(s.spent)}</b><em></em></div>
    <div class="flowrow total"><span>Left for ${s.left} day${s.left > 1 ? 's' : ''}</span><b class="num">${inr(s.pool)}</b><em></em></div>
    <div class="flowrow total"><span>Safe to spend per day</span><b class="num in">${inr(s.perDay)}</b><em></em></div></section>
    <p class="muted small">Savings, SIPs, rent and loans are planned separately, so this is your everyday spending money. Spend less today and tomorrow's number goes up.</p>`);
}
function openYearReview() {
  const y = String(new Date().getFullYear());
  const l = txs().filter(t => effMonth(t).startsWith(y));
  const spend = l.filter(isSpend), months = [...new Set(l.map(t => effMonth(t)))].sort();
  const by = {}; spend.forEach(t => { by[t.category] = (by[t.category] || 0) + t.amount; });
  const top = Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const per = months.map(m => [m, sum(txIn(m).filter(isSpend))]).sort((a, b) => b[1] - a[1]);
  const places = new Set(spend.map(t => (t.payee || '').toLowerCase())).size;
  openSheet(`${y} in review`, `<section class="hero2 review"><span class="eyebrow">${y} in numbers</span>
      <div class="h2-big num">${inr(sum(spend))}</div><div class="h2-sub">spent across ${spend.length} payments at ${places} places</div></section>
    <section class="card">
      <div class="flowrow"><span>Earned</span><b class="num in">${inr(sum(l.filter(isIncome)))}</b><em></em></div>
      <div class="flowrow"><span>Saved and invested</span><b class="num">${inr(sum(l.filter(isSaving)))}</b><em></em></div>
      <div class="flowrow"><span>Biggest month</span><b class="num">${per[0] ? monthName(per[0][0]).split(' ')[0] + ' · ' + inr(per[0][1]) : '—'}</b><em></em></div>
      <div class="flowrow"><span>Lightest month</span><b class="num">${per.length ? monthName(per[per.length - 1][0]).split(' ')[0] + ' · ' + inr(per[per.length - 1][1]) : '—'}</b><em></em></div></section>
    <section class="card"><h2>Top categories</h2>${top.map(([c, v]) => `<div class="flowrow"><span>${esc(catInfo(c).emoji)} ${esc(c)}</span><b class="num">${inr(v)}</b><em>${Math.round(v / sum(spend) * 100)}%</em></div>`).join('')}</section>
    <p class="muted small">Take a screenshot to share it.</p>`);
}
function taxPack() {
  const fy = fyOf(todayStr());
  const l = txs().filter(t => fyOf(t.date) === fy);
  const rows = [['Section', 'Item', 'Amount']];
  TAX_SECTIONS.forEach(sec => { const v = sum(l.filter(t => taxOf(t) === sec.id && t.type === sec.side)); if (v) rows.push(['Deduction', sec.name, v]); });
  rows.push(['Income', 'Salary', sum(l.filter(t => t.category === 'Salary'))]);
  rows.push(['Income', 'Interest (bank and FD)', sum(l.filter(t => t.category === 'Interest'))]);
  rows.push(['Income', 'Dividends', sum(l.filter(t => t.category === 'Dividend'))]);
  rows.push(['Income', 'Side income', sum(l.filter(t => t.category === 'Side Income'))]);
  rows.push(['Check', 'MF redemptions (capital gains: get the statement from the fund house)', sum(l.filter(t => /redemption/i.test(t.category)))]);
  rows.push(['Rent', 'Rent paid (keep receipts for HRA)', sum(l.filter(t => t.category === 'Rent'))]);
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const detail = sortDesc(l.filter(t => taxOf(t) || ['Interest', 'Dividend', 'Rent', 'Side Income', 'Salary'].includes(t.category) || /redemption/i.test(t.category)));
  const csv = rows.map(r => r.map(q).join(',')).join('\n') + '\n\nDate,Type,Amount,Category,Payee,Bank,Tax section\n' +
    detail.map(t => [t.date, t.type, t.amount, t.category, t.payee, t.bank, taxOf(t)].map(q).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `tax-pack-FY${fy}.csv`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('Tax pack downloaded. Not tax advice: check with a tax advisor before filing.');
}

// ------------------------------------------------------------ render (replaces app.js render)
const TITLES = { home: 'Overview', list: 'Activity', plan: 'Plan', wealth: 'Wealth', insights: 'Insights', reports: 'Reports', settings: 'Settings', glance: 'Today' };
function render() {
  if (state.tab === 'home' && prefs().start === 'glance' && !render.opened) state.tab = 'glance';
  render.opened = true;
  $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === state.tab || (b.dataset.tab === 'plan' && state.tab === 'insights') || (b.dataset.tab === 'wealth' && state.tab === 'reports')));
  $('#title').textContent = TITLES[state.tab] || 'Overview';
  const hr = new Date().getHours();
  $('#hello').textContent = state.tab === 'home' ? (hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening') : new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
  const urgent = state.data ? insights().filter(i => i.w >= 3).length : 0;
  $('#ins-dot').hidden = !urgent; $('#ins-dot').textContent = urgent;
  const banner = $('#banner');
  const outbox = (load(LS.outbox) || []).length;
  if (!connected()) { banner.hidden = false; banner.innerHTML = 'Showing <b>sample data</b>. Connect your Google Sheet in Settings to see your real payments.'; }
  else if (outbox) { banner.hidden = false; banner.textContent = `${outbox} entry waiting to sync.`; }
  else banner.hidden = true;
  unmountSpendChart();
  const v = $('#view');
  v.innerHTML = ({ home: viewHomeNew, list: viewList, plan: viewPlan, wealth: viewWealth, insights: viewInsights, reports: viewReports,
                   settings: viewSettingsNew, glance: viewGlance }[state.tab] || viewHomeNew)();
  v.classList.remove('fade'); void v.offsetWidth; v.classList.add('fade');
  bindView(v);
  $$('.hscroll', v).forEach(h => { h.scrollLeft = h.scrollWidth; });
  if ($('#tv')) mountSpendChart();
}
function viewSettingsNew() {
  const p = prefs();
  return `<section class="card"><h2>Start screen</h2><div class="seg" style="display:flex">
      <button style="flex:1" data-start="home" class="${p.start !== 'glance' ? 'on' : ''}">Full overview</button>
      <button style="flex:1" data-start="glance" class="${p.start === 'glance' ? 'on' : ''}">Today at a glance</button></div>
      <p class="muted small">"Today at a glance" opens on a tiny screen with safe-to-spend and quick add: handy from the iPhone home screen.</p></section>` + viewSettings();
}

// ------------------------------------------------------------ events for the new screens
document.addEventListener('submit', e => {
  const f = e.target;
  if (f.matches('[data-quick]')) {
    e.preventDefault();
    if (quickAdd(f.q.value)) f.q.value = '';
  } else if (f.matches('[data-afford]')) {
    e.preventDefault();
    const amount = num(f.amt.value), when = +f.when.value;
    if (!(amount > 0)) { toast('Enter an amount'); return; }
    const r = affordCheck(amount, when);
    $('#afford-out').innerHTML = `<div class="verdict ${r.verdict[0]}"><b>${r.verdict[1]}</b>
      <p>About <b>${inr(r.free)}</b> is free ${when ? 'by ' + monthName(shiftMonth(monthKey(new Date()), when)) : 'this month'}: ${inr(bankTotalNow())} in banks − ${inr(r.stillThisMonth)} usual spending still to come − ${inr(r.autos)} auto-debits${when ? ` + ${when} × ${inr(r.inc - r.spend - r.save)} usually left each month` : ''}${r.annualNext ? ` − ${inr(r.annualNext)} yearly expenses due` : ''}. After ${inr(amount)} you keep ${inr(r.free - amount)} (comfort level ${inr(r.keep)}).</p></div>`;
  }
});
document.addEventListener('click', e => {
  if (e.target.closest('#sheet')) {
    return;
  }
  const el = e.target.closest('[data-goal],[data-annual],[data-loan],[data-settle],[data-start],[data-act]');
  if (!el) return;
  const d = el.dataset;
  if (d.goal) openGoal(d.goal);
  else if (d.annual) openAnnual(d.annual);
  else if (d.loan) {
    const cur = loanLedger().find(p => p.name === d.loan);
    savePrefs({ loanDir: Object.assign({}, prefs().loanDir, { [d.loan]: cur && cur.dir === 'lent' ? 'borrowed' : 'lent' }) }, 'Switched');
  } else if (d.settle) {
    const [id, person] = d.settle.split('|');
    const splits = Object.assign({}, prefs().splits);
    if (splits[id]) { splits[id] = Object.assign({}, splits[id], { settled: (splits[id].settled || []).concat([person]) }); savePrefs({ splits }, `${person} paid back`); }
  } else if (d.start) savePrefs({ start: d.start === 'glance' ? 'glance' : null }, d.start === 'glance' ? 'Opens on Today at a glance' : 'Opens on the full overview');
  else if (d.act) {
    const a = d.act;
    if (a === 'goal-add') openGoal('');
    else if (a === 'annual-add') openAnnual('');
    else if (a === 'assets') openAssets();
    else if (a === 'safe-explain') openSafeExplain();
    else if (a === 'year-review') openYearReview();
    else if (a === 'tax-pack') taxPack();
    else if (a === 'set-low') askNumber('Comfort level', 'Warn me when my banks may go below', prefs().lowBalance || 5000, 'lowBalance', 'Saved');
    else if (a === 'ef-target') askNumber('Emergency fund target', 'Months of spending to keep', prefs().efTarget || 6, 'efTarget', 'Saved');
    else if (a === 'side-goal') askNumber('Side income goal', 'Monthly side income goal (₹)', prefs().sideGoal || '', 'sideGoal', 'Goal saved');
    else if (a === 'side-cat') {
      const list = cats().concat([{ name: 'Side Income', kind: 'Income', budget: 0, emoji: '🌱', tax: '' }]);
      mutate('categories', { categories: list }, () => { state.data.categories = list; });
      toast('"Side Income" category added');
    }
  }
});

startApp();
