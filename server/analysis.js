'use strict';
// Raio-x de campanhas: tudo o que o painel sabe sobre uma ou várias campanhas do Meta, num pacote só —
// números do período, dia a dia, veredito, conjuntos, anúncios, público (país, sistema, posicionamento),
// hora do clique e o caminho dentro da VSL.
const store = require('./db');
const metrics = require('./metrics');
const insights = require('./insights');
const panelTz = require('./timezone');
const { dateInTz, addDays, safeDiv } = require('./util');

const NUM = ['spend', 'revenue', 'clicks', 'ic', 'payinfo', 'purchases'];
const derive = (t) => ({
  ...t, profit: t.revenue - t.spend, roas: safeDiv(t.revenue, t.spend), cpa: safeDiv(t.spend, t.purchases), cpc: safeDiv(t.spend, t.clicks),
  cpic: safeDiv(t.spend, t.ic), cr: safeDiv(t.purchases, t.clicks), ic_to_purchase: safeDiv(t.purchases, t.ic), epc: safeDiv(t.revenue, t.clicks),
});
const pickDay = (r) => ({ date: r.key, spend: r.spend, revenue: r.revenue, profit: r.revenue - r.spend, purchases: r.purchases, clicks: r.clicks, ic: r.ic, roas: safeDiv(r.revenue, r.spend) });
const pickRow = (r) => ({ key: r.key, label: r.label, spend: r.spend, revenue: r.revenue, profit: r.revenue - r.spend, purchases: r.purchases, clicks: r.clicks, ic: r.ic, roas: r.roas, cpa: r.cpa, cr: r.cr });

/** Público de uma campanha pelo registro de cliques: cliques, checkouts e vendas por país, sistema, posicionamento. */
function audience(id, from, to, icType) {
  const out = {};
  const dims = { country: 'c.country', os: "CASE WHEN c.os IN ('iOS', 'iPadOS') THEN 'iPhone / iPad' WHEN c.os = 'Android' THEN 'Android' ELSE 'Outros' END", placement: 'c.placement', device: 'c.device' };
  for (const [name, col] of Object.entries(dims)) {
    const k = `COALESCE(NULLIF(${col}, ''), '(vazio)')`;
    const clicks = store.all(`SELECT ${k} AS k, COUNT(*) AS clicks FROM rt_clicks c WHERE c.rt_campaign_id = ? AND c.date >= ? AND c.date <= ? GROUP BY k`, id, from, to);
    const conv = new Map(store.all(`SELECT ${k} AS k, SUM(x.is_purchase) AS purchases, SUM(CASE WHEN x.type = ? THEN 1 ELSE 0 END) AS ic
      FROM rt_conversions x JOIN rt_clicks c ON c.id = x.clickid WHERE c.rt_campaign_id = ? AND c.date >= ? AND c.date <= ? GROUP BY k`, icType, id, from, to).map((r) => [r.k, r]));
    out[name] = clicks.map((r) => { const v = conv.get(r.k) || {}; return { label: r.k, clicks: r.clicks, ic: v.ic || 0, purchases: v.purchases || 0, cr: safeDiv(v.purchases || 0, r.clicks) }; })
      .sort((a, b) => b.clicks - a.clicks).slice(0, 10);
  }
  return out;
}

function hours(id, from, to) {
  const clicks = new Array(24).fill(0); const purchases = new Array(24).fill(0);
  for (const r of store.all('SELECT hour, COUNT(*) AS n FROM rt_clicks WHERE rt_campaign_id = ? AND date >= ? AND date <= ? GROUP BY hour', id, from, to)) if (r.hour >= 0 && r.hour < 24) clicks[r.hour] = r.n;
  for (const r of store.all('SELECT c.hour, COUNT(*) AS n FROM rt_conversions x JOIN rt_clicks c ON c.id = x.clickid WHERE x.is_purchase = 1 AND c.rt_campaign_id = ? AND c.date >= ? AND c.date <= ? GROUP BY c.hour', id, from, to)) if (r.hour >= 0 && r.hour < 24) purchases[r.hour] = r.n;
  return { clicks, purchases };
}

function vslOf(id, from, to) {
  const v = store.get(`SELECT COUNT(*) AS visitors, SUM(CASE WHEN v.started > 0 THEN 1 ELSE 0 END) AS players, SUM(CASE WHEN v.over_pitch > 0 THEN 1 ELSE 0 END) AS over_pitch,
      SUM(CASE WHEN v.clicked > 0 THEN 1 ELSE 0 END) AS clickers, SUM(CASE WHEN v.started > 0 THEN v.watched ELSE 0 END) AS watched
    FROM vt_clicks v JOIN rt_clicks c ON c.id = v.clickid WHERE c.rt_campaign_id = ? AND v.date >= ? AND v.date <= ?`, id, from, to);
  if (!v || !v.visitors) return null;
  const rt = store.get('SELECT COUNT(*) AS n FROM rt_clicks WHERE rt_campaign_id = ? AND date >= ? AND date <= ?', id, from, to).n || 0;
  return { rt_clicks: rt, visitors: v.visitors, players: v.players || 0, over_pitch: v.over_pitch || 0, clickers: v.clickers || 0,
    arrive_rate: safeDiv(v.visitors, rt), play_rate: safeDiv(v.players, v.visitors), pitch_rate: safeDiv(v.over_pitch, v.players), click_rate: safeDiv(v.clickers, v.over_pitch),
    watch_avg: v.players ? v.watched / v.players / 100 : null };
}

function campaigns({ ids, from, to, currency = 'USD' }) {
  const tz = panelTz.current(); const today = dateInTz(new Date(), tz);
  const all = metrics.breakdown({ from, to, dim: 'meta_campaign', currency }).rows;
  const byId = new Map(all.map((r) => [String(r.rt_campaign_id), r]));
  const icType = (store.getSetting('redtrack.conversion_types') || {})[store.getSetting('redtrack.ic_type')] || 'InitiateCheckout';
  const hasClicks = !!store.get('SELECT 1 AS x FROM rt_clicks WHERE date >= ? AND date <= ? LIMIT 1', from, to);
  const ecoCache = new Map();
  const ecoOf = (product) => {
    if (!ecoCache.has(product)) {
      const ref = metrics.breakdown({ from: addDays(today, -29), to: today, dim: 'date', filters: product ? { product } : {} }).total;
      ecoCache.set(product, ref.purchases ? insights.economics(ref.revenue / ref.purchases) : null);
    }
    return ecoCache.get(product);
  };
  const out = [];
  for (const id of ids) {
    const r = byId.get(String(id));
    if (!r) continue;
    const filters = { rt_campaign_id: String(id) };
    const daily = metrics.breakdown({ from, to, dim: 'date', currency, filters }).rows.map(pickDay).sort((a, b) => (a.date < b.date ? -1 : 1));
    // O veredito usa dólares e a comissão média do produto (mesma régua da tela Decisões).
    const usd = currency === 'USD' ? r : (metrics.breakdown({ from, to, dim: 'meta_campaign' }).rows.find((x) => String(x.rt_campaign_id) === String(id)) || r);
    const eco = ecoOf(r.product);
    const j = eco ? insights.judge(usd, eco) : null;
    const m = r.meta || {};
    const vsl = hasClicks ? vslOf(String(id), from, to) : null;
    const t = derive(Object.fromEntries(NUM.map((k) => [k, r[k] || 0])));
    const funnel = [
      { step: 'Cliques no anúncio', value: r.clicks }, ...(vsl ? [{ step: 'Abriram a página', value: vsl.visitors }, { step: 'Deram play', value: vsl.players }, { step: 'Chegaram ao pitch', value: vsl.over_pitch }, { step: 'Clicaram no botão', value: vsl.clickers }] : []),
      { step: 'Iniciaram checkout', value: r.ic }, { step: 'Dados de pagamento', value: r.payinfo }, { step: 'Compraram', value: r.purchases },
    ];
    out.push({
      id: String(id), label: r.label, account: r.account, product: r.product, strategy: r.strategy, structure: r.structure, untracked: !!r.untracked,
      status: m.status || null, account_id: m.account_id || null, daily_budget: m.daily_budget || null, budget_remaining: m.budget_remaining ?? null,
      bid_min: m.bid_min || null, bid_max: m.bid_max || null, bid_strategy: m.bid_strategy || null, cpm: m.cpm || null,
      totals: t, daily, funnel, vsl,
      verdict: j ? { verdict: j.verdict, label: j.verdict_label, need: j.need, p_low: j.p_low, p_high: j.p_high, cut_after: j.cut_after ?? null, why: insights.whyText(j, usd, eco), breakeven_cpa: eco.breakeven_cpa, target_cpa: eco.breakeven_cpa / eco.target_roas } : null,
      adsets: metrics.breakdown({ from, to, dim: 'adset', currency, filters }).rows.filter((x) => x.spend > 0 || x.purchases > 0).sort((a, b) => b.spend - a.spend).slice(0, 60).map((x) => ({ ...pickRow(x), bid: x.bid ?? null, status: x.adset_status || null })),
      ads: metrics.breakdown({ from, to, dim: 'creative', currency, filters }).rows.filter((x) => x.spend > 0 || x.purchases > 0).sort((a, b) => b.spend - a.spend).slice(0, 30).map(pickRow),
      audience: hasClicks ? audience(String(id), from, to, icType) : null,
      hours: hasClicks ? hours(String(id), from, to) : null,
    });
  }
  // A seleção somada, dia a dia, e a referência: todas as campanhas do período.
  const dates = [...new Set(out.flatMap((c) => c.daily.map((d) => d.date)))].sort();
  const combinedDaily = dates.map((date) => {
    const s = { date, spend: 0, revenue: 0, purchases: 0, clicks: 0, ic: 0 };
    for (const c of out) { const d = c.daily.find((x) => x.date === date); if (d) for (const k of ['spend', 'revenue', 'purchases', 'clicks', 'ic']) s[k] += d[k] || 0; }
    return { ...s, profit: s.revenue - s.spend, roas: safeDiv(s.revenue, s.spend) };
  });
  const sum = (rows) => derive(rows.reduce((a, r) => { for (const k of NUM) a[k] += r[k] || 0; return a; }, Object.fromEntries(NUM.map((k) => [k, 0]))));
  return { from, to, currency, today, has_clicks: hasClicks, campaigns: out, combined: { totals: sum(out.map((c) => c.totals)), daily: combinedDaily },
    benchmark: sum(all), missing: ids.filter((id) => !byId.has(String(id))) };
}

module.exports = { campaigns };
