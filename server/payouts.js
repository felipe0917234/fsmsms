'use strict';
// Agenda de liberações do H&W Hub: quando cada comissão fica disponível para saque e quanto cai em cada dia de pagamento.
//
// Regra do H&W (comunicado de 08/10/2026): liberação em D+5 DIAS ÚTEIS ("vendeu dia 5, libera dia 12"), sem antecipação
// automática; o saque precisa ser pedido na plataforma e os pagamentos saem às segundas, quartas e sextas.
// Antes da mudança, o extrato mostrava liberação em D+7 corridos.
//
// De onde vêm as comissões:
//  - extrato do H&W (sincronizador): data de liberação oficial de cada comissão pendente;
//  - pedidos que chegaram pelo webhook depois da última sincronização: data calculada pela regra acima.
// Pedido reembolsado/chargeback (o webhook avisa) sai da agenda. O saldo "disponível agora" parte do último saldo
// sincronizado e soma o que liberou desde então — saques feitos depois da sincronização só aparecem na próxima.
const store = require('./db');
const fx = require('./fx');
const { addDays, isDate, dateInTz } = require('./util');

const DAY_MS = 86400000;
const WEEKDAY_PT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();

function rule() {
  const n = Number(store.getSetting('hwhub.release_business_days'));
  const wd = store.getSetting('hwhub.payout_weekdays');
  const since = store.getSetting('hwhub.release_rule_since');
  return {
    business_days: Number.isInteger(n) && n >= 0 && n <= 60 ? n : 5,
    since: isDate(since) ? since : '2026-10-08',
    old_calendar_days: 7,
    timezone: store.getSetting('hwhub.timezone') || 'America/Sao_Paulo',
    br_holidays: !!store.getSetting('hwhub.br_holidays'),
    extra_holidays: (store.getSetting('hwhub.holidays') || []).filter(isDate),
    payout_weekdays: Array.isArray(wd) && wd.length ? wd.map(Number).filter((x) => x >= 0 && x <= 6) : [1, 3, 5],
  };
}

// ---- calendário ---------------------------------------------------------------------------------------
function easter(y) { // algoritmo de Meeus/Jones/Butcher (gregoriano)
  const a = y % 19; const b = Math.floor(y / 100); const c = y % 100; const d = Math.floor(b / 4); const e = b % 4; const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3); const h = (19 * a + b - d - g + 15) % 30; const i = Math.floor(c / 4); const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7; const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
/** Feriados nacionais (e bancários) do Brasil no ano: os fixos + Carnaval, Sexta-feira Santa e Corpus Christi. */
function brHolidays(y) {
  const e = easter(y);
  return [...['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'].map((md) => `${y}-${md}`),
    addDays(e, -48), addDays(e, -47), addDays(e, -2), addDays(e, 60)];
}
function holidaySet(r, years) {
  const s = new Set(r.extra_holidays);
  if (r.br_holidays) for (const y of years) for (const d of brHolidays(y)) s.add(d);
  return s;
}
const isBusiness = (date, hol) => { const w = weekday(date); return w !== 0 && w !== 6 && !hol.has(date); };
/** Soma n dias úteis a partir do dia seguinte: seg 05 + 5 = seg 12; sáb 10 + 5 = sex 16. */
function addBusinessDays(date, n, hol) {
  let d = date; let k = 0;
  while (k < n) { d = addDays(d, 1); if (isBusiness(d, hol)) k++; }
  return d;
}
/** Primeiro dia de pagamento (seg/qua/sex por padrão, útil) a partir de `date` (inclusive). */
function nextPayoutDay(date, r, hol) {
  let d = date;
  for (let i = 0; i < 30; i++) { if (r.payout_weekdays.includes(weekday(d)) && !hol.has(d)) return d; d = addDays(d, 1); }
  return date;
}

/** Dia (no fuso do H&W) em que a comissão de uma venda paga em `paidAt` libera. */
function releaseDay(paidAt, r = rule(), hol = null) {
  const t = new Date(paidAt);
  if (Number.isNaN(t.getTime())) return null;
  const sale = dateInTz(t, r.timezone);
  if (sale < r.since) return addDays(sale, r.old_calendar_days);
  return addBusinessDays(sale, r.business_days, hol || holidaySet(r, [Number(sale.slice(0, 4)), Number(sale.slice(0, 4)) + 1]));
}

// ---- agenda -------------------------------------------------------------------------------------------
function forecast({ currency = 'USD', now = Date.now(), horizon = 21 } = {}) {
  const r = rule();
  const today = dateInTz(new Date(now), r.timezone);
  const hol = holidaySet(r, [Number(today.slice(0, 4)) - 1, Number(today.slice(0, 4)), Number(today.slice(0, 4)) + 1]);
  const rate = currency === 'BRL' ? fx.rate(dateInTz(new Date(now), 'America/Sao_Paulo')) : 1;
  const lastSync = (store.snapshot('hwhub.last_sync') || {}).value || null;
  const bal = store.snapshot('hwhub.balance');
  const syncAt = lastSync && lastSync.at ? Date.parse(lastSync.at) : null;
  const dead = new Set(store.all("SELECT id FROM hw_orders WHERE status IN ('REFUNDED', 'CHARGEBACK', 'CANCELED', 'FAILED')").map((o) => o.id));

  const items = [];
  // 1) extrato: comissões pendentes com data oficial de liberação
  for (const f of store.all("SELECT * FROM hw_finance WHERE type = 'IN' AND status = 'PENDING' AND (canceled_at IS NULL OR canceled_at = '') AND release_at != ''")) {
    if (f.order_id && dead.has(f.order_id)) continue;
    const at = Date.parse(f.release_at); if (Number.isNaN(at)) continue;
    items.push({ source: 'extrato', order: f.order_id, amount: f.net, sale_day: f.paid_at ? dateInTz(new Date(f.paid_at), r.timezone) : null, release_day: dateInTz(new Date(at), r.timezone), release_at: at });
  }
  // 2) pedidos pagos depois da última sincronização (chegaram pelo webhook; o extrato ainda não os tem).
  //    O que foi pago antes dela já veio no extrato. Sem nenhuma sincronização: últimos 30 dias.
  const floor = syncAt ? new Date(syncAt - 10 * 60000).toISOString() : new Date(now - 30 * DAY_MS).toISOString();
  for (const o of store.all(`SELECT o.* FROM hw_orders o WHERE o.status = 'PAID' AND o.is_test = 0 AND o.net > 0
                             AND NOT EXISTS (SELECT 1 FROM hw_finance f WHERE f.order_id = o.id) AND o.paid_at != ''`)) {
    const paid = Date.parse(o.paid_at); if (Number.isNaN(paid) || new Date(paid).toISOString() < floor) continue;
    const sale = dateInTz(new Date(paid), r.timezone);
    const official = o.release_at ? Date.parse(o.release_at) : NaN; // data de liberação que o próprio H&W mandou no aviso da venda
    if (Number.isFinite(official) && official > paid) { items.push({ source: 'webhook', order: o.order_number || o.id, amount: o.net, sale_day: sale, release_day: dateInTz(new Date(official), r.timezone), release_at: official }); continue; }
    const rel = releaseDay(paid, r, hol);
    const days = Math.round((Date.parse(`${rel}T12:00:00Z`) - Date.parse(`${sale}T12:00:00Z`)) / DAY_MS);
    items.push({ source: 'webhook', order: o.order_number || o.id, amount: o.net, sale_day: sale, release_day: rel, release_at: paid + days * DAY_MS });
  }

  const released = items.filter((i) => i.release_at <= now);
  const pending = items.filter((i) => i.release_at > now);
  const releasedSince = released.reduce((a, i) => a + i.amount, 0);
  const baseAvailable = bal && bal.value ? Number(bal.value.available) || 0 : null;
  const availableNow = (baseAvailable || 0) + releasedSince;

  // dia a dia: de hoje até a última liberação (e pelo menos até o próximo dia de pagamento)
  const byDay = new Map();
  for (const i of pending) { const g = byDay.get(i.release_day) || { amount: 0, count: 0, sales: new Set(), sources: new Set() }; g.amount += i.amount; g.count++; if (i.sale_day) g.sales.add(i.sale_day); g.sources.add(i.source); byDay.set(i.release_day, g); }
  const lastRelease = [...byDay.keys()].sort().pop() || today;
  const end = [lastRelease, nextPayoutDay(addDays(today, 1), r, hol), addDays(today, Math.min(horizon, 7))].sort().pop();
  const days = []; let cum = availableNow; let toWithdraw = availableNow; const payouts = [];
  let pendingSinceLastPayout = [];
  for (let d = today; d <= end; d = addDays(d, 1)) {
    const g = byDay.get(d);
    if (g) { cum += g.amount; toWithdraw += g.amount; pendingSinceLastPayout.push(d); }
    const isPayout = r.payout_weekdays.includes(weekday(d)) && !hol.has(d);
    days.push({ date: d, weekday: WEEKDAY_PT[weekday(d)], release_amount: g ? g.amount * rate : 0, release_count: g ? g.count : 0, sales_days: g ? [...g.sales].sort() : [],
      from: g ? [...g.sources] : [], available_est: cum * rate, payout_day: isPayout, business_day: isBusiness(d, hol), holiday: hol.has(d) });
    if (isPayout && toWithdraw > 0.005) { payouts.push({ date: d, weekday: WEEKDAY_PT[weekday(d)], amount: toWithdraw * rate, releases: pendingSinceLastPayout.slice() }); toWithdraw = 0; pendingSinceLastPayout = []; }
  }
  if (toWithdraw > 0.005) { const p = nextPayoutDay(addDays(end, 1), r, hol); payouts.push({ date: p, weekday: WEEKDAY_PT[weekday(p)], amount: toWithdraw * rate, releases: pendingSinceLastPayout }); }

  const schedule = [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, g]) => ({ date, amount: g.amount * rate, count: g.count, paid_on: nextPayoutDay(date, r, hol) }));
  return {
    currency, today, timezone: r.timezone, rule: { ...r, holidays_in_view: [...hol].filter((x) => x >= today && x <= end).sort() },
    last_sync: lastSync, balance_at_sync: bal ? { ...Object.fromEntries(Object.entries(bal.value).map(([k, v]) => [k, v * rate])), at: bal.updated_at } : null,
    finance_freshness: require('./integrations/hwhub').financeStatus(now),
    available_now_est: availableNow * rate, released_since_sync: releasedSince * rate, pending_total: pending.reduce((a, i) => a + i.amount, 0) * rate,
    counts: { extrato: items.filter((i) => i.source === 'extrato').length, webhook: items.filter((i) => i.source === 'webhook').length, pending: pending.length, released_since_sync: released.length },
    schedule, days, payouts,
    next_release: schedule[0] || null, next_payout: payouts[0] || null,
  };
}

module.exports = { forecast, releaseDay, addBusinessDays, nextPayoutDay, brHolidays, holidaySet, rule, easter };
