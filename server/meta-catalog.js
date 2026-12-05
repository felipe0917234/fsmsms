'use strict';
// Configuração oficial das campanhas descobertas pelo relatório de gasto antes do DirectAds.
const store = require('./db');
const meta = require('./integrations/meta');
const { readAdsets } = require('./meta-controls');
const prefix = 'meta_campaign_config:';
const ttl = 15 * 60000;
const source = `FROM meta_spend_campaigns c JOIN meta_spend_accounts a ON a.id=c.account_id
  LEFT JOIN snapshots s ON s.key='meta_campaign_config:'||c.id
  LEFT JOIN da_campaigns d ON d.id=c.id`;
const incomplete = ` WHERE (d.id IS NULL OR (d.status='ACTIVE' AND NOT EXISTS
  (SELECT 1 FROM da_adsets x WHERE x.campaign_id=c.id)))`;
const select = `SELECT c.id,c.name,a.id AS fb_account_id,a.da_id AS account_id,
  a.name AS account_name,a.currency,a.timezone AS account_tz`;
function identityForEditor(id) {
  return store.get(select + ',c.id AS campaign_id ' + source + ' WHERE d.id IS NULL AND c.id=?', id);
}
function campaigns(id) {
  const query = select + ',s.value AS config ' + source + incomplete;
  const rows = id ? store.all(query + ' AND c.id=?', id) : store.all(query);
  return rows.map(({config, ...c}) => {
    const p = config && JSON.parse(config);
    const age = Date.now() - Date.parse(p?.checked_at);
    if (!p || p.fb_account_id !== c.fb_account_id || !(age >= 0 && age <= ttl) || !p.status)
      return { ...c, status: 'UNKNOWN', status_source: 'unconfirmed', status_reason: 'Aguardando confirmação atual da Meta.' };
    return { ...c, ...p, status_source: 'meta', status_checked_at: p.checked_at, status_reason: 'Configuração consultada na Meta.' };
  });
}
function dollars(value) {
  if (value == null || value === '') return null;
  const cents = Number(value);
  if (!Number.isSafeInteger(cents) || cents < 0) throw Error('Valor de configuração inválido.');
  return cents / 100;
}
async function refresh(c) {
  const key = prefix + c.id;
  const previous = store.snapshot(key);
  const p = { fb_account_id: c.fb_account_id, checked_at: new Date().toISOString() };
  for (const token of meta.tokens()) {
    try {
      const data = await meta.graph('GET', c.id, { token, params: { fields: 'id,account_id,status,effective_status,daily_budget,lifetime_budget,bid_strategy' } });
      if (data.id !== c.id || meta.accountId(data.account_id) !== c.fb_account_id || !data.status) continue;
      Object.assign(p, { status: data.status, effective_status: data.effective_status, daily_budget: dollars(data.daily_budget),
        lifetime_budget: dollars(data.lifetime_budget), bid_strategy: data.bid_strategy || '' });
      const rows = await readAdsets(c.id, { id: c.fb_account_id }, token);
      p.adsets = rows.map(r => ({ id: r.id, campaign_id: c.id, status: r.status, bid_amount: dollars(r.bid_amount),
        daily_budget: dollars(r.daily_budget), lifetime_budget: dollars(r.lifetime_budget), currency: c.currency }));
      break;
    } catch { /* outro token pode ter acesso à lista completa */ }
  }
  // Uma edição confirmada enquanto o GET estava em andamento tem precedência.
  if (store.snapshot(key)?.updated_at === previous?.updated_at) store.snapshot(key, p);
}
async function sync() {
  if (!meta.configured()) return;
  const rows = store.all(select + ',s.updated_at AS attempted_at ' + source + incomplete +
    " AND a.currency='USD' ORDER BY s.updated_at ASC,c.id DESC LIMIT 30");
  for (const c of rows) if (!(Date.now() - Date.parse(c.attempted_at) < 4 * 60000)) await refresh(c);
}
function updateConfirmed(campaignId, targetId, patch) {
  const key = prefix + campaignId;
  const p = store.snapshot(key)?.value;
  const row = targetId === campaignId ? p : p?.adsets?.find(r => r.id === targetId);
  if (row) { Object.assign(row, patch); store.snapshot(key, p); }
}
module.exports = { campaigns, identityForEditor, sync, updateConfirmed };
