'use strict';
const store = require('./db');
const meta = require('./integrations/meta');

// last_sync_at é a leitura do perfil pelo DirectAds. updated_at é a importação pelo painel.
const priority = `a.listed DESC, a.archived ASC,
  COALESCE(julianday(a.last_sync_at), julianday(a.updated_at)) DESC, julianday(a.updated_at) DESC, a.id`;

/** Identidade da conta: ID numérico da Meta quando existe; cadastros sem ID continuam distintos. */
function keyOf(row) {
  const id = meta.accountId(row.fb_id);
  return /^\d+$/.test(id) ? 'meta:' + id : 'local:' + row.id;
}

function groups() {
  const accounts = new Map();
  for (const row of store.all('SELECT a.* FROM da_accounts a ORDER BY ' + priority)) {
    const key = keyOf(row);
    if (!accounts.has(key)) accounts.set(key, []);
    accounts.get(key).push(row);
  }
  return [...accounts.values()];
}

function dailySpend(ids, today, yesterday) {
  const slots = ids.map(() => '?').join(',');
  const rows = store.all(`SELECT s.date,s.spend FROM da_account_daily s JOIN da_accounts a ON a.id=s.account_id
    WHERE s.account_id IN (${slots}) AND s.date IN (?,?)
    ORDER BY julianday(s.updated_at) DESC, ${priority}`, ...ids, today, yesterday);
  const byDate = new Map();
  for (const row of rows) if (!byDate.has(row.date)) byDate.set(row.date, row.spend);
  return byDate;
}
module.exports = { groups, dailySpend, keyOf };
