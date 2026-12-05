'use strict';
// Pagamentos que falharam no checkout.
//
// O H&W avisa (evento ORDER_FAILED do webhook) quando um pedido é criado no checkout e o pagamento não é aprovado.
// O aviso não traz o motivo nem o valor; traz o número do pedido, a hora e os dados de rastreamento (clique, campanha,
// conjunto, anúncio). O painel guarda isso em hw_failed (sem nome nem contato do comprador) e cruza com o RedTrack pelo
// clique para saber país, aparelho e se a pessoa acabou comprando depois.
//
// A taxa de recusa só faz sentido a partir do primeiro aviso recebido: antes disso o painel não era avisado.
const store = require('./db');

const productOf = (name) => String(name || '').trim().split(/\s+/)[0] || '';
const round = (v, d = 4) => (v === null || v === undefined ? null : Math.round(v * 10 ** d) / 10 ** d);

/** Primeiro aviso de falha que o painel recebeu (ISO) ou null. */
function since() {
  const r = store.get('SELECT MIN(failed_at) AS t FROM hw_failed WHERE is_test = 0');
  return r && r.t ? r.t : null;
}

/** Junta a cada recusa o que o RedTrack sabe do clique e se houve compra depois. */
function enrich(rows) {
  if (!rows.length) return [];
  const clicks = [...new Set(rows.map((r) => r.clickid).filter(Boolean))];
  const convs = new Map();
  for (let i = 0; i < clicks.length; i += 400) {
    const part = clicks.slice(i, i + 400);
    for (const c of store.all(`SELECT clickid, conv_time, type, is_purchase, offer, rt_campaign, rt_campaign_id, rt_adgroup, rt_ad, placement, country, region, os, device, dup
      FROM rt_conversions WHERE clickid IN (${part.map(() => '?').join(',')}) ORDER BY conv_time`, ...part)) {
      if (!convs.has(c.clickid)) convs.set(c.clickid, []);
      convs.get(c.clickid).push(c);
    }
  }
  const accounts = new Map(store.all('SELECT c.id, a.name FROM da_campaigns c JOIN da_accounts a ON a.id = c.account_id').map((c) => [c.id, c.name]));
  const paidById = (r) => store.get("SELECT paid_at, net FROM hw_orders WHERE status = 'PAID' AND (id = ? OR (order_number != '' AND order_number = ?))", r.order_id, r.order_number || r.order_id);
  // instante, não texto: o horário do pedido pode ter sido gravado em outro formato
  const paidByClick = (r) => (r.clickid ? store.all("SELECT paid_at, net FROM hw_orders WHERE status = 'PAID' AND is_test = 0 AND clickid = ?", r.clickid).find((o) => Date.parse(o.paid_at) >= Date.parse(r.created_at || r.failed_at) - 60000) || null : null);
  return rows.map((r) => {
    const cs = convs.get(r.clickid) || [];
    const first = cs.find((c) => c.country) || cs[0] || {};
    const base = Date.parse(r.created_at || r.failed_at) - 60000;
    const bought = cs.find((c) => c.is_purchase && String(c.dup || '0') === '0' && Date.parse(c.conv_time) >= base);
    const order = paidById(r) || paidByClick(r);
    const campaignId = first.rt_campaign_id || r.utm_id || '';
    return {
      order: r.order_number || r.order_id, failed_at: r.failed_at, created_at: r.created_at, date: r.date, tries: r.tries, platform: r.platform,
      product: productOf(r.product) || productOf(first.offer) || '', offer: first.offer || '',
      clickid: r.clickid, campaign: first.rt_campaign || r.utm_campaign || '', campaign_id: campaignId, account: accounts.get(campaignId) || '',
      adset: first.rt_adgroup || r.utm_term || '', ad: first.rt_ad || r.utm_content || '', placement: first.placement || '',
      country: first.country || '', region: first.region || '', os: first.os || '', device: first.device || '', referrer: r.referrer,
      recovered: !!(bought || order), recovered_at: bought ? bought.conv_time : order ? order.paid_at : null,
    };
  });
}

function group(rows, key, paid) {
  const out = new Map();
  const at = (k) => { if (!out.has(k)) out.set(k, { key: k, failed: 0, recovered: 0, lost: 0, paid: 0 }); return out.get(k); };
  for (const r of rows) { const g = at(key(r) || ''); g.failed++; if (r.recovered) g.recovered++; else g.lost++; }
  for (const p of paid || []) at(key(p) || '').paid++;
  return [...out.values()].map((g) => ({ ...g, rate: g.lost + g.paid ? round(g.lost / (g.lost + g.paid)) : null }))
    .sort((a, b) => b.failed - a.failed || b.paid - a.paid || String(a.key).localeCompare(String(b.key)));
}

/**
 * Recusas de um período (dias do painel), com a taxa sobre as tentativas com resposta (pagas + recusadas que não pagaram depois).
 * A taxa geral considera só os produtos que já tiveram algum aviso de falha: os outros podem simplesmente não avisar.
 */
function report({ from, to } = {}) {
  const first = since();
  const rows = enrich(store.all('SELECT * FROM hw_failed WHERE is_test = 0 AND date >= ? AND date <= ? ORDER BY failed_at DESC LIMIT 2000', from, to));
  // Pedidos pagos do mesmo período, só de quando o painel já recebia os avisos de falha.
  const firstMs = first ? Date.parse(first) : NaN;
  let paid = first ? store.all("SELECT id, product, clickid, paid_at, date FROM hw_orders WHERE status = 'PAID' AND is_test = 0 AND date >= ? AND date <= ?", from, to).filter((o) => Date.parse(o.paid_at) >= firstMs) : [];
  const country = new Map();
  const clicks = [...new Set(paid.map((p) => p.clickid).filter(Boolean))];
  for (let i = 0; i < clicks.length; i += 400) {
    const part = clicks.slice(i, i + 400);
    for (const c of store.all(`SELECT clickid, country, rt_campaign FROM rt_conversions WHERE clickid IN (${part.map(() => '?').join(',')}) AND country != ''`, ...part)) if (!country.has(c.clickid)) country.set(c.clickid, c);
  }
  paid = paid.map((p) => ({ product: productOf(p.product), country: (country.get(p.clickid) || {}).country || '', campaign: (country.get(p.clickid) || {}).rt_campaign || '', date: p.date }));
  const reporting = new Set(store.all("SELECT DISTINCT product FROM hw_failed WHERE is_test = 0").map((r) => productOf(r.product)).filter(Boolean));
  for (const r of rows) if (r.product) reporting.add(r.product);
  const paidReporting = paid.filter((p) => reporting.has(p.product));
  const lost = rows.filter((r) => !r.recovered).length;
  const recovered = rows.length - lost;
  return {
    from, to, since: first, products_reporting: [...reporting].sort(),
    totals: { failed: rows.length, recovered, lost, paid: paidReporting.length, attempts: lost + paidReporting.length, rate: lost + paidReporting.length ? round(lost / (lost + paidReporting.length)) : null },
    by_day: group(rows, (r) => r.date, paidReporting).sort((a, b) => String(b.key).localeCompare(String(a.key))),
    // só os produtos que já tiveram algum aviso: os demais podem simplesmente não avisar, e zero ali enganaria
    by_product: group(rows, (r) => r.product, paidReporting),
    by_country: group(rows, (r) => r.country, paidReporting),
    by_campaign: group(rows, (r) => r.campaign, paidReporting).filter((g) => g.failed > 0).slice(0, 40),
    rows: rows.slice(0, 300),
  };
}

module.exports = { report, enrich, since, productOf };
