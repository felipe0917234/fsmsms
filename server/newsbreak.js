'use strict';
// NewsBreak já integra custos e eventos no RedTrack. Uma única origem evita somar o gasto duas vezes.
const store = require('./db');
const metrics = require('./metrics');
const fx = require('./fx');
const nbSpend = require('./integrations/newsbreak-spend');
const { HttpError } = require('./util');
const setup = require('../integrations/newsbreak/primehoney.json');
const cogni = require('../integrations/newsbreak/cogniclear.json');
const linkPages = [...setup.pages, ...cogni.pages];
const fields = ['spend', 'revenue', 'clicks', 'unique_clicks', 'lp_views', 'lp_clicks', 'ic', 'payinfo', 'purchases'];
const zero = () => Object.fromEntries(fields.map(k => [k, 0]));
const extraOf = x => { try { return JSON.parse(x.extra || '{}'); } catch { return {}; } };

function landingUrl(page) {
  if (!/^[a-f0-9]{24}$/.test(page.campaign_id) || !linkPages.some(p => p.slug === page.slug && p.campaign_id === page.campaign_id)) return null;
  const parts = { rtkcmpid: page.campaign_id, ref_id: '__CALLBACK_PARAM__', sub1: '__CAMPAIGN_ID__', sub2: '__CAMPAIGN_NAME__', sub3: '__FLIGHT_ID__', sub4: '__FLIGHT_NAME__', sub5: '__CREATIVE_ID__', sub6: '__CREATIVE_NAME__', sub7: '__OS__', sub8: '__IS_LAT__', utm_source: 'newsbreak', utm_medium: 'native', utm_campaign: '__CAMPAIGN_NAME__', utm_content: '__CREATIVE_NAME__', utm_term: '__FLIGHT_NAME__', utm_id: '__CAMPAIGN_ID__' };
  return `https://loja-exemplo.com/${page.slug}/?${new URLSearchParams(parts)}`;
}

function snapshot({ from, to, currency = 'USD', campaign = 'all', dim = 'campaign' }) {
  if (!['campaign', 'ad_campaign', 'offer', 'date'].includes(dim)) throw new HttpError(400, 'Agrupamento NewsBreak inválido.');
  const sources = store.all("SELECT id,title,extra,updated_at FROM rt_entities WHERE kind='source'").filter(s => extraOf(s).alias === 'newsbreak');
  const sourceIds = new Set(sources.map(s => s.id));
  const campaigns = store.all("SELECT id,title,status,extra FROM rt_entities WHERE kind='campaign'").filter(c => sourceIds.has(extraOf(c).source_id));
  if (!['all', 'primehoney'].includes(campaign) && !campaigns.some(c => c.id === campaign)) throw new HttpError(400, 'Campanha fora da fonte NewsBreak.');
  const primeIds = new Set(setup.pages.map(p => p.campaign_id));
  const rows = metrics.loadDaily(from, to).filter(r => sourceIds.has(r.source_id) && (campaign === 'all' || (campaign === 'primehoney' ? primeIds.has(r.campaign_id) : r.campaign_id === campaign)));
  const groups = new Map(); const total = zero(); let official = 0; let tracker = 0;
  for (const r of rows) {
    const key = dim === 'date' ? r.date : dim === 'offer' ? r.offer_id : dim === 'ad_campaign' ? `${r.source_id}:${r.rt_campaign_id || r.campaign_id}` : r.campaign_id;
    const label = dim === 'date' ? r.date : dim === 'offer' ? r.offer : dim === 'ad_campaign' ? r.meta_campaign : r.rt_campaign;
    const g = groups.get(key) || { key, label, source: r.source, ...zero() };
    const rate = currency === 'BRL' ? fx.rate(r.date) : 1;
    for (const k of fields) { const v = k === 'spend' ? r.spend * rate : k === 'revenue' ? r.revenue * rate : r[k] || 0; g[k] += v; total[k] += v; }
    groups.set(key, g);
    if (r.spend_src === 'newsbreak') official += r.spend; else tracker += r.spend;
  }
  return { from, to, currency, dim, campaign, configured: !!store.getSecret('redtrack.api_key') && sources.length > 0,
    sources: sources.map(s => ({ id: s.id, title: s.title, cost_level: extraOf(s).cost_level, updated_at: s.updated_at })),
    campaigns: campaigns.map(c => ({ id: c.id, title: c.title, cost_update: extraOf(c).cost_update === true })),
    links: linkPages.map(p => { const c = campaigns.find(c => c.id === p.campaign_id && extraOf(c).source_id === setup.source_id); return { ...p, url: c && String(c.status) === '1' ? landingUrl(p) : null, cost_update: c ? extraOf(c).cost_update === true : false }; }),
    rows: [...groups.values()].map(metrics.derive).sort((a,b) => dim === 'date' ? b.key.localeCompare(a.key) : b.spend-a.spend || b.revenue-a.revenue), total: metrics.derive(total),
    synced_at: rows.map(r => r.synced_at).filter(Boolean).sort().at(-1) || null,
    spend_official: official, spend_redtrack: tracker, official: nbSpend.status(),
  };
}
module.exports = { snapshot, landingUrl };
