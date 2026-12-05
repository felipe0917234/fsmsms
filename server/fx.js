'use strict';
// Câmbio USD -> BRL. Fonte automática (Frankfurter/BCE, com AwesomeAPI de reserva) ou cotação fixa manual.
const config = require('./config');
const store = require('./db');
const { fetchJson, addDays, dateInTz } = require('./util');

const FALLBACK_RATE = 5.4;
let cache = null; // [{date, rate}] ordenado

function load() {
  cache = store.all("SELECT date, rate FROM fx_rates WHERE base = 'USD' AND quote = 'BRL' ORDER BY date");
  return cache;
}
function invalidate() { cache = null; }

/** Reais por 1 dólar na data (última cotação conhecida até a data). */
function rate(date) {
  const manual = Number(store.getSetting('general.fx_manual'));
  if (manual > 0) return manual;
  const rows = cache || load();
  if (!rows.length) return FALLBACK_RATE;
  let lo = 0; let hi = rows.length - 1; let best = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].date <= date) { best = rows[mid]; lo = mid + 1; } else hi = mid - 1;
  }
  return (best || rows[0]).rate;
}

function info() {
  const manual = Number(store.getSetting('general.fx_manual'));
  const rows = cache || load();
  const last = rows[rows.length - 1];
  if (manual > 0) return { rate: manual, source: 'manual', date: null };
  if (!last) return { rate: FALLBACK_RATE, source: 'padrão (sem cotação baixada)', date: null };
  return { rate: last.rate, source: 'automática', date: last.date };
}

const toCurrency = (usd, date, currency) => (currency === 'BRL' ? usd * rate(date) : usd);
const toUsd = (amount, currency, date) => (currency === 'BRL' ? amount / rate(date) : amount);

async function sync({ days = 120 } = {}) {
  const today = dateInTz(new Date(), 'UTC');
  const have = store.get("SELECT MIN(date) AS first, MAX(date) AS last FROM fx_rates WHERE base = 'USD' AND quote = 'BRL'") || {};
  // A cotação precisa cobrir todo o histórico de dados (e de despesas), não só os últimos dias.
  const oldest = [store.get('SELECT MIN(date) AS d FROM rt_daily'), store.get('SELECT MIN(date) AS d FROM expenses')].map((r) => r && r.d).filter(Boolean).sort()[0];
  let from = have.last ? addDays(have.last, -3) : addDays(today, -days);
  const need = oldest ? addDays(oldest, -5) : null;
  if (need && (!have.first || need < have.first) && need < from) from = need;
  if (from < addDays(today, -1500)) from = addDays(today, -1500);
  const rows = [];
  const errors = [];
  try {
    const base = config.FX_API || 'https://api.frankfurter.dev/v1';
    const j = await fetchJson(`${base}/${from}..${today}?base=USD&symbols=BRL`, { timeout: 20000 });
    for (const [date, v] of Object.entries(j.rates || {})) if (v && v.BRL > 0) rows.push({ date, base: 'USD', quote: 'BRL', rate: v.BRL, source: 'frankfurter' });
  } catch (e) { errors.push(e.message); }
  if (!rows.length && !config.FX_API) {
    try {
      const j = await fetchJson(`https://economia.awesomeapi.com.br/json/daily/USD-BRL/${Math.min(Math.max(days, Math.ceil((Date.parse(today) - Date.parse(from)) / 86400000) + 2), 360)}`, { timeout: 20000 });
      for (const r of Array.isArray(j) ? j : []) {
        const date = new Date(Number(r.timestamp) * 1000).toISOString().slice(0, 10);
        const v = Number(r.bid);
        if (v > 0 && date >= from) rows.push({ date, base: 'USD', quote: 'BRL', rate: v, source: 'awesomeapi' });
      }
    } catch (e) { errors.push(e.message); }
  }
  if (!rows.length) throw new Error(`Não foi possível baixar a cotação do dólar (${errors.join(' | ')}). O painel segue com a última cotação conhecida.`);
  store.upsert('fx_rates', rows);
  invalidate();
  return { rows: rows.length, message: `${rows.length} cotações USD→BRL (última: ${info().rate.toFixed(4)})` };
}

module.exports = { rate, info, toCurrency, toUsd, sync, invalidate, FALLBACK_RATE };
