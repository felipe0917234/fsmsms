'use strict';
// Seleção por cobertura, nunca pelo maior valor entre duas fontes.
const store = require('./db');
const panelTz = require('./timezone');
const { dateInTz, addDays } = require('./util');
const enabled = () => store.getSetting('spend.source') === 'meta';
function campaigns() {
  return store.all(`SELECT c.id,c.name,a.da_id AS account_id,'USD' AS currency,a.name AS account_name,
    a.timezone AS account_tz,a.id AS fb_account_id FROM meta_spend_campaigns c JOIN meta_spend_accounts a ON a.id=c.account_id`);
}
function adjustments(from, to, fallback) {
  const tz = panelTz.current();
  const map = new Map([...fallback].map(([k, v]) => [k, { ...v, source: 'directads' }]));
  const scopes = store.all('SELECT * FROM meta_spend_days WHERE panel_tz=? AND date>=? AND date<=?', tz, from, to);
  const byAccount = new Map();
  const add = (account, campaign) => { if (!byAccount.has(account)) byAccount.set(account, new Set()); byAccount.get(account).add(campaign); };
  for (const r of store.all('SELECT id,account_id FROM meta_spend_campaigns')) add(r.account_id, r.id);
  for (const r of store.all("SELECT c.id,a.fb_id FROM da_campaigns c JOIN da_accounts a ON a.id=c.account_id WHERE a.fb_id!=''")) add(String(r.fb_id).replace(/^act_/, ''), r.id);
  const sums = new Map(store.all(`SELECT date,campaign_id,SUM(spend) AS spend FROM meta_spend_hourly WHERE panel_tz=? AND date>=? AND date<=? GROUP BY date,campaign_id`, tz, from, to).map(r => [`${r.date}|${r.campaign_id}`, r.spend]));
  const accounts = new Map(store.all('SELECT id,da_id FROM meta_spend_accounts').map(a => [a.id, a.da_id]));
  for (const s of scopes) for (const id of byAccount.get(s.account_id) || []) {
    const k = `${s.date}|${id}`;
    map.set(k, { date: s.date, rt_campaign_id: id, spend: sums.get(k) || 0, source: 'meta', account_id: accounts.get(s.account_id), updated_at: s.fetched_at, open: 0 });
  }
  return map;
}
function isMeta(source, aliases) { return ['', 'facebook', 'meta'].includes(aliases.get(source) || ''); }
function dayDetail(date, adj) {
  const aliases = new Map(store.all("SELECT id,extra FROM rt_entities WHERE kind='source'").map(r => { let a = ''; try { a = JSON.parse(r.extra || '{}').alias || ''; } catch {} return [r.id, String(a).toLowerCase()]; }));
  const groups = new Map();
  for (const r of store.all('SELECT hour,rt_campaign_id,source_id,cost,clicks FROM rt_hourly WHERE date=?', date)) {
    if (!isMeta(r.source_id, aliases)) continue;
    if (!groups.has(r.rt_campaign_id)) groups.set(r.rt_campaign_id, new Map());
    const g = groups.get(r.rt_campaign_id), h = g.get(r.hour) || { cost: 0, clicks: 0 };
    h.cost += r.cost; h.clicks += r.clicks; g.set(r.hour, h);
  }
  const official = new Map();
  for (const r of store.all('SELECT campaign_id,hour,SUM(spend) spend FROM meta_spend_hourly WHERE date=? AND panel_tz=? GROUP BY campaign_id,hour', date, panelTz.current())) {
    if (!official.has(r.campaign_id)) official.set(r.campaign_id, new Map()); official.get(r.campaign_id).set(r.hour, r.spend);
  }
  const deltas = new Map(), covered = new Map();
  for (const a of adj.values()) {
    const g = groups.get(a.rt_campaign_id) || new Map(), total = [...g.values()].reduce((s, h) => s + h.cost, 0), clicks = [...g.values()].reduce((s, h) => s + h.clicks, 0);
    covered.set(a.rt_campaign_id, new Set(Array.from({ length: 24 }, (_, h) => h)));
    for (let hour = 0; hour < 24; hour++) {
      const h = g.get(hour) || { cost: 0, clicks: 0 };
      const value = a.source === 'meta' ? (official.get(a.rt_campaign_id)?.get(hour) || 0)
        : a.spend * (total > 0 ? h.cost / total : clicks > 0 ? h.clicks / clicks : 1 / 24);
      deltas.set(hour, (deltas.get(hour) || 0) + value - h.cost);
    }
  }
  return { deltas, covered, byAccDate: new Map() };
}
function info(from, to) {
  const today = dateInTz(new Date(), panelTz.current()); from = from || today; to = to || today;
  const accounts = store.all(`SELECT a.*,MIN(d.fetched_at) AS oldest_read,MAX(d.fetched_at) AS latest_read,
    MIN(CASE WHEN d.date=? THEN d.fetched_at END) AS today_read,COUNT(d.date) AS days
    FROM meta_spend_accounts a LEFT JOIN meta_spend_days d ON d.account_id=a.id AND d.panel_tz=? AND d.date>=? AND d.date<=? GROUP BY a.id`, today, panelTz.current(), from, to);
  const expected = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
  const recent = store.get('SELECT MIN(date) since,MAX(fetched_at) updated_at,COUNT(*) n FROM meta_spend_days WHERE panel_tz=?', panelTz.current()) || {};
  return { source: 'meta', since: recent.since || null, rows: recent.n || 0,
    meta_synced_at: store.snapshot('meta_spend.last_sync')?.updated_at || null,
    accounts: accounts.map(a => ({ id: a.id, da_id: a.da_id, name: a.name, days: a.days, expected_days: expected, complete: a.days === expected, updated_at: (to >= today ? a.today_read : a.oldest_read) || null,
      stale: to >= today && (!a.today_read || Date.now() - Date.parse(a.today_read) > 15 * 60000), error: a.error || null })),
    last_sync: store.snapshot('meta_spend.last_sync')?.value || null };
}
function nativeSummary() {
  const rows = [];
  for (const a of store.all('SELECT * FROM meta_spend_accounts WHERE timezone IS NOT NULL')) {
    const today = dateInTz(new Date(), a.timezone);
    const d = store.get('SELECT daily_spend,fetched_at FROM meta_spend_checks WHERE account_id=? AND date=?', a.id, today);
    const y = store.get('SELECT daily_spend FROM meta_spend_checks WHERE account_id=? AND date=?', a.id, addDays(today, -1));
    rows.push({ id: a.id, timezone: a.timezone, currency: 'USD', today: d?.daily_spend || 0, yesterday: y?.daily_spend || 0, fetched_at: d?.fetched_at || null });
  }
  return rows;
}
module.exports = { enabled, campaigns, adjustments, dayDetail, info, nativeSummary };
