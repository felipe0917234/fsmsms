'use strict';
const STALE_HOURS = 24;

// Uma venda nova ou uma importação só de pedidos não atualiza a idade do extrato/saldo.
function freshness({ lastSync, financeSync, balanceAt, now = Date.now() } = {}) {
  const valid = (s) => typeof s === 'string' && Number.isFinite(Date.parse(s)) && Date.parse(s) <= now;
  const candidates = financeSync ? [financeSync.at, balanceAt] : [lastSync && lastSync.at, balanceAt];
  if (candidates.some((s) => !valid(s))) return { status: 'missing', last_import_at: null, age_hours: null, stale_after_hours: STALE_HOURS };
  const at = Math.min(...candidates.map(Date.parse));
  const age = (now - at) / 3600000;
  return { status: age >= STALE_HOURS ? 'stale' : 'fresh', last_import_at: new Date(at).toISOString(), age_hours: Math.floor(age), stale_after_hours: STALE_HOURS };
}
module.exports = { freshness };
