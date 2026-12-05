'use strict';
const store = require('./db');

// Uma linha por conversão Purchase do RedTrack. Releituras usam a mesma PK e não criam vendas.
// O pedido H&W só é ligado quando há número explícito ou relação 1:1 pelo clique.
function report(from, to) {
  const players = new Map(store.all('SELECT id, name, product, pitch_time FROM vt_players').map((p) => [p.id, p]));
  const purchases = store.all(`SELECT id, conv_time, date, payout, clickid, order_id, offer, rt_campaign,
    vsl_player_id, vsl_key_status FROM rt_conversions WHERE is_purchase = 1 AND date >= ? AND date <= ? ORDER BY conv_time DESC, id`, from, to);
  const clicks = new Set(purchases.map((c) => c.clickid).filter(Boolean));
  const counts = new Map();
  // Inclui compras de outros dias para não criar vínculo falso em um clique reutilizado.
  for (const c of store.all("SELECT clickid, COUNT(*) AS n FROM rt_conversions WHERE is_purchase = 1 AND clickid != '' GROUP BY clickid")) counts.set(c.clickid, c.n);
  const byClick = new Map(); const byOrder = new Map();
  for (const o of store.all(`SELECT o.id, o.order_number, o.status, COALESCE(NULLIF(o.clickid, ''), a.clickid) AS clickid
    FROM hw_orders o LEFT JOIN hw_attrib a ON a.order_id = o.id WHERE o.is_test = 0`)) {
    for (const k of new Set([o.id, o.order_number].filter(Boolean))) {
      const list = byOrder.get(k) || []; list.push(o); byOrder.set(k, list);
    }
    if (!o.clickid || !clicks.has(o.clickid)) continue;
    const list = byClick.get(o.clickid) || []; list.push(o); byClick.set(o.clickid, list);
  }
  const byPlayer = new Map();
  const vslPage = require('./vsl-page'); const byPage = vslPage.lookup(purchases.map((c) => c.id));
  // identified_by_page = sem a chave da VTurb (sub12), ligada pelo clique da página que levou ao checkout
  const summary = { total: purchases.length, identified: 0, identified_by_page: 0, unassigned: 0, pending: 0, missing: 0, invalid: 0, unknown_player: 0, source: 'redtrack_sub12' };
  const rows = purchases.map((c) => {
    const found = vslPage.playerOf(c, byPage);
    const p = found.id ? players.get(found.id) : null;
    if (p && found.source === 'page') summary.identified_by_page++;
    const status = p ? 'identified' : c.vsl_key_status === 'identified' ? 'unknown_player' : ['pending', 'missing', 'invalid'].includes(c.vsl_key_status) ? c.vsl_key_status : 'invalid';
    summary[status]++;
    if (p) {
      const total = byPlayer.get(p.id) || { purchases: 0, revenue: 0 };
      total.purchases++; total.revenue += c.payout || 0; byPlayer.set(p.id, total);
    } else summary.unassigned++;
    const direct = c.order_id ? byOrder.get(c.order_id) || [] : [];
    const linked = byClick.get(c.clickid) || [];
    const order = direct.length === 1 ? direct[0] : !c.order_id && counts.get(c.clickid) === 1 && linked.length === 1 ? linked[0] : null;
    return { id: c.id, at: c.conv_time, date: c.date, revenue: c.payout, clickid: c.clickid,
      order: order ? order.order_number || order.id : c.order_id || '', order_status: order ? order.status : '',
      order_match: order ? (direct.length === 1 ? 'order_id' : 'unique_click') : '',
      player_id: p ? p.id : c.vsl_player_id, player_name: p ? p.name : '', pitch_time: p ? p.pitch_time : null, vsl_source: p ? found.source : '',
      status, product: p ? p.product : '', offer: c.offer, campaign: c.rt_campaign };
  });
  summary.coverage = summary.total ? summary.identified / summary.total : null;
  return { summary, rows, byPlayer };
}

module.exports = { report };
