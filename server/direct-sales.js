'use strict';
// Vendas que não passam pelo H&W (ex.: ofertas da Everflow): quem avisa o painel é a compra registrada no RedTrack.
// Sem pedido no H&W não há aviso em tempo real, então o painel lê as conversões do dia de minuto em minuto enquanto
// houver tráfego nessas ofertas e manda a notificação de venda pela mesma fila durável das vendas do H&W.
const store = require('./db');
const panelTz = require('./timezone');
const { dateInTz } = require('./util');

const DEFAULT = ['Everflow'];
const WINDOW = 48 * 3600 * 1000;

/** Fontes de oferta (rede, no RedTrack) cujas vendas não chegam pelo H&W. Configuração `direct_sales.networks`. */
function networks() {
  const v = store.getSetting('direct_sales.networks');
  return (Array.isArray(v) ? v : DEFAULT).map((s) => String(s || '').trim()).filter(Boolean).slice(0, 10);
}
const where = (list, col = 'network') => ({ sql: list.map(() => `${col} LIKE ? ESCAPE '\\'`).join(' OR ') || '0', args: list.map((s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`) });
const good = "is_purchase = 1 AND COALESCE(dup, '') = '' AND LOWER(COALESCE(status, '')) NOT IN ('rejected', 'declined', 'canceled', 'cancelled')";

/** Compras do dia nessas fontes (para somar ao total da notificação). */
function dayTotals(date) {
  const list = networks(); if (!list.length) return { count: 0, net: 0 };
  const w = where(list);
  const r = store.get(`SELECT COUNT(*) AS n, COALESCE(SUM(payout), 0) AS net FROM rt_conversions WHERE date = ? AND ${good} AND (${w.sql})`, date, ...w.args) || {};
  const e = store.get(`SELECT COUNT(*) AS n, COALESCE(SUM(payout), 0) AS net FROM direct_events e WHERE date = ? AND kind = 'sale'
    AND NOT EXISTS (SELECT 1 FROM rt_conversions c WHERE c.clickid = e.clickid AND c.is_purchase = 1 AND e.clickid != '')`, date) || {};
  return { count: (r.n || 0) + (e.n || 0), net: (r.net || 0) + (e.net || 0) };
}

/** Compras do dia nessas fontes, uma por linha (para o Ao vivo somar às vendas do H&W). Venda que também é pedido pago do H&W fica de fora. */
function dayPurchases(date) {
  const list = networks(); if (!list.length) return [];
  const w = where(list);
  const rt = store.all(`SELECT conv_time AS at, payout, clickid FROM rt_conversions WHERE date = ? AND ${good} AND (${w.sql})`, date, ...w.args);
  const only = store.all(`SELECT received_at AS at, payout, clickid FROM direct_events e WHERE date = ? AND kind = 'sale'
    AND NOT EXISTS (SELECT 1 FROM rt_conversions c WHERE c.clickid = e.clickid AND c.is_purchase = 1 AND e.clickid != '')`, date);
  return [...rt, ...only].filter((r) => !(r.clickid && store.get("SELECT 1 AS x FROM hw_orders WHERE status = 'PAID' AND clickid = ? LIMIT 1", r.clickid)));
}

/** Há clique, checkout ou compra recente nessas ofertas? Só então vale a leitura de minuto em minuto. */
function active(now = Date.now()) {
  const list = networks(); if (!list.length) return false;
  const w = where(list); const since = new Date(now - WINDOW).toISOString();
  if (store.get(`SELECT 1 AS x FROM rt_conversions WHERE conv_time >= ? AND (${w.sql}) LIMIT 1`, since, ...w.args)) return true;
  // Sem conversão ainda: vale o clique nas ofertas dessas fontes (a fonte de cada oferta fica no cadastro lido do RedTrack).
  const e = where(list, "json_extract(e.extra, '$.network')"); const day = dateInTz(new Date(now - 86400000), panelTz.current());
  return !!store.get(`SELECT 1 AS x FROM rt_daily d JOIN rt_entities e ON e.kind = 'offer' AND e.id = d.offer_id WHERE d.date >= ? AND d.clicks > 0 AND (${e.sql}) LIMIT 1`, day, ...e.args);
}

/** Coloca na fila de notificações as compras novas dessas fontes. Uma por conversão; venda que também está no H&W fica de fora. */
function notifyNew({ now = Date.now() } = {}) {
  const list = networks(); if (!list.length) return 0;
  if (!store.getSetting('notify.enabled') || (store.getSetting('notify.kinds') || {}).sale === false) return 0;
  const w = where(list);
  const rows = store.all(`SELECT id, conv_time, payout, offer, rt_campaign, clickid FROM rt_conversions c WHERE conv_time >= ? AND ${good} AND (${w.sql})
    AND NOT EXISTS (SELECT 1 FROM push_queue q WHERE q.key = 'sale:rt:' || c.id) ORDER BY conv_time LIMIT 20`, new Date(now - WINDOW).toISOString(), ...w.args);
  if (!rows.length) return 0;
  const notify = require('./notify'); const queue = require('./push-queue');
  let n = 0;
  for (const r of rows) {
    if (r.clickid && store.get("SELECT 1 AS x FROM hw_orders WHERE status = 'PAID' AND (clickid = ? OR utm_term = ?) LIMIT 1", r.clickid, r.clickid)) continue;
    if (r.clickid && store.get("SELECT 1 AS x FROM direct_events e JOIN push_queue q ON q.key = 'sale:' || e.key WHERE e.clickid = ? AND e.kind = 'sale' LIMIT 1", r.clickid)) continue;
    const product = String(r.offer || '').trim().split(/\s+/)[0] || 'produto';
    const msg = notify.compose({ id: `rt:${r.id}`, order_number: '', net: r.payout || 0, currency: 'USD', product, utm_campaign: r.rt_campaign || '', paid_at: r.conv_time }, 'sale');
    if (queue.enqueue(`sale:rt:${r.id}`, 'sale', `rt:${r.id}`, msg, { now })) n++;
  }
  if (n) queue.wake();
  return n;
}

/** Roda de minuto em minuto: lê as conversões do dia (se houver tráfego nessas ofertas) e avisa as compras novas. */
async function tick({ pull } = {}) {
  if (!networks().length) return { skipped: 'sem fontes' };
  let read = false;
  if (active()) { await (pull || ((o) => require('./live').pull(o)))({}); read = true; }
  return { read, queued: notifyNew() };
}

// ---- aviso direto da Everflow (postback para o painel) -------------------------------------------------------------
// A Everflow chama o painel na hora da venda e do checkout, com o clique do RedTrack (sub2), o valor e o pedido. Assim o
// aviso de venda não depende de o RedTrack listar a compra. Só entram campos da venda: nada de IP nem dados do comprador.
const crypto = require('node:crypto');
const text = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const unfilled = (v) => /^\{[^}]*\}$/.test(v) ? '' : v; // macro que a Everflow não preencheu

function postbackToken() {
  let t = store.getSecret('everflow.postback_token');
  if (!t) { t = crypto.randomBytes(18).toString('base64url'); store.setSecret('everflow.postback_token', t); }
  return t;
}
/** Endereços prontos para colar na Everflow (venda e eventos). */
function postbackUrls(origin) {
  const base = `${origin}/hooks/everflow/${postbackToken()}`;
  const common = 'clickid={sub2}&tid={transaction_id}&cid={conversion_id}&offer_id={offer_id}&offer={offer_name}&url_id={offer_url_id}&order={order_id}&country={geo_country_code}&os={device_platform}&ts={timestamp}';
  return { sale: `${base}?kind=sale&payout={payout_amount}&currency={offer_currency}&${common}`, event: `${base}?kind=event&event={event_name}&${common}` };
}
const campaignOf = (clickid) => {
  if (!clickid) return '';
  const c = store.get("SELECT rt_campaign FROM rt_conversions WHERE clickid = ? AND COALESCE(rt_campaign, '') != '' ORDER BY conv_time DESC LIMIT 1", clickid);
  if (c) return c.rt_campaign;
  try { const k = store.get("SELECT rt_campaign FROM rt_clicks WHERE clickid = ? AND COALESCE(rt_campaign, '') != '' LIMIT 1", clickid); return k ? k.rt_campaign : ''; } catch { return ''; }
};

/** Recebe um postback. Devolve o que foi feito; repetição do mesmo aviso não grava nem avisa de novo. */
function receive(q, { now = Date.now(), source = 'everflow' } = {}) {
  const f = (k, n = 120) => unfilled(text(q && q[k], n));
  const kind = f('kind', 10) === 'sale' ? 'sale' : 'event';
  const clickid = /^[a-zA-Z0-9_-]{8,128}$/.test(f('clickid', 128)) ? f('clickid', 128) : '';
  const tid = f('tid', 80), cid = f('cid', 80), event = kind === 'sale' ? 'Purchase' : f('event', 80) || 'evento';
  const payout = Math.max(0, Math.min(100000, Number(f('payout', 20)) || 0));
  const ref = cid || tid; if (!ref && !clickid) return { ok: false, reason: 'sem identificador' };
  const key = `${source}:${kind}:${kind === 'sale' ? ref || clickid : `${event}:${ref || clickid}`}`;
  if (store.get('SELECT 1 AS x FROM direct_events WHERE key = ?', key)) return { ok: true, repeated: true, kind };
  const at = new Date(now).toISOString();
  const row = { key, received_at: at, date: dateInTz(new Date(now), panelTz.current()), source, kind, event, clickid, transaction_id: tid, conversion_id: cid,
    payout: kind === 'sale' ? payout : 0, currency: (f('currency', 6) || 'USD').toUpperCase(), offer_id: f('offer_id', 40), offer: f('offer', 160), url_id: f('url_id', 40), order_id: f('order', 80),
    country: f('country', 4).toUpperCase(), os: f('os', 30) };
  store.upsert('direct_events', [row]);
  let queued = false;
  if (kind === 'sale' && store.getSetting('notify.enabled') && (store.getSetting('notify.kinds') || {}).sale !== false && !alreadyNotified(clickid)) {
    const notify = require('./notify'); const queue = require('./push-queue');
    const msg = notify.compose({ id: key, order_number: row.order_id, net: row.payout, currency: row.currency, product: row.offer.split(/\s+/)[0] || 'produto', utm_campaign: campaignOf(clickid), paid_at: at }, 'sale');
    queued = queue.enqueue(`sale:${key}`, 'sale', key, msg, { now }); if (queued) queue.wake();
  }
  return { ok: true, kind, event, queued, clickid };
}
// O mesmo clique já teve aviso de venda (pela compra lida no RedTrack ou por outro postback)?
function alreadyNotified(clickid) {
  if (!clickid) return false;
  if (store.get("SELECT 1 AS x FROM rt_conversions c JOIN push_queue q ON q.key = 'sale:rt:' || c.id WHERE c.clickid = ? LIMIT 1", clickid)) return true;
  return !!store.get("SELECT 1 AS x FROM direct_events e JOIN push_queue q ON q.key = 'sale:' || e.key WHERE e.clickid = ? AND e.kind = 'sale' LIMIT 1", clickid);
}
const recent = (limit = 30) => store.all('SELECT received_at, source, kind, event, clickid, payout, currency, offer, order_id, country, os FROM direct_events ORDER BY received_at DESC LIMIT ?', Math.min(200, limit));

// ---- tela Everflow: vendas e checkouts das ofertas fora do H&W ----------------------------------------------------
const kitOf = (offer) => { const m = /(\d+)\s*(BOTTLES?|POTES?)/i.exec(String(offer || '')); return m ? `${m[1]} potes` : ''; };
const productOf = (offer) => String(offer || '').trim().split(/\s+/)[0] || '';
/** Vendas (compra no RedTrack casada com o aviso direto pelo clique), checkouts e resumo do período. Só leitura. */
function report({ from, to }) {
  const list = networks(); const w = where(list);
  const conv = list.length ? store.all(`SELECT id, conv_time, date, type, is_purchase, payout, offer, rt_campaign_id, rt_campaign, rt_adgroup, rt_ad, placement, country, os, clickid, COALESCE(dup, '') AS dup, status
    FROM rt_conversions WHERE date >= ? AND date <= ? AND (${w.sql}) ORDER BY conv_time DESC LIMIT 3000`, from, to, ...w.args) : [];
  const direct = store.all('SELECT * FROM direct_events WHERE date >= ? AND date <= ? ORDER BY received_at DESC LIMIT 3000', from, to);
  const accounts = new Map();
  const accountOf = (id) => {
    if (!id) return '';
    if (!accounts.has(id)) { let n = ''; try { const r = store.get('SELECT a.name FROM da_campaigns c JOIN da_accounts a ON a.id = c.account_id WHERE c.id = ? LIMIT 1', String(id)); n = r ? r.name : ''; } catch { n = ''; } accounts.set(id, n); }
    return accounts.get(id);
  };
  const contextOf = (clickid) => (clickid && conv.find((c) => c.clickid === clickid && c.rt_campaign)) || null;
  const bad = (c) => c.dup || /^(rejected|declined|cancel)/i.test(c.status || '');
  const sales = []; const seen = new Set();
  for (const c of conv.filter((x) => x.is_purchase && !bad(x))) {
    const e = direct.find((d) => d.kind === 'sale' && d.clickid && d.clickid === c.clickid); if (e) seen.add(e.key);
    sales.push({ at: e ? e.received_at : c.conv_time, date: c.date, product: productOf(c.offer), kit: kitOf(c.offer), offer: c.offer, payout: c.payout || (e ? e.payout : 0), order: e ? e.order_id : '',
      campaign: c.rt_campaign || '', account: accountOf(c.rt_campaign_id), adset: c.rt_adgroup || '', ad: c.rt_ad || '', placement: c.placement || '', country: c.country || (e ? e.country : ''), os: c.os || (e ? e.os : ''),
      clickid: c.clickid, via: e ? 'Everflow e RedTrack' : 'RedTrack' });
  }
  for (const e of direct.filter((d) => d.kind === 'sale' && !seen.has(d.key))) {
    const c = contextOf(e.clickid);
    sales.push({ at: e.received_at, date: e.date, product: productOf(e.offer), kit: c ? kitOf(c.offer) : '', offer: e.offer, payout: e.payout, order: e.order_id, campaign: c ? c.rt_campaign : '', account: c ? accountOf(c.rt_campaign_id) : '',
      adset: c ? c.rt_adgroup || '' : '', ad: c ? c.rt_ad || '' : '', placement: c ? c.placement || '' : '', country: e.country, os: e.os, clickid: e.clickid, via: 'Everflow (o RedTrack ainda não listou)' });
  }
  sales.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  // checkouts: um por clique (o RedTrack e o aviso direto contam o mesmo checkout)
  const checkouts = new Map();
  for (const c of conv.filter((x) => !x.is_purchase && /checkout/i.test(x.type || '') && !x.dup)) if (!checkouts.has(c.clickid || c.id)) checkouts.set(c.clickid || c.id, { at: c.conv_time, kit: kitOf(c.offer), campaign: c.rt_campaign || '', account: accountOf(c.rt_campaign_id), ad: c.rt_ad || '', country: c.country || '', os: c.os || '', clickid: c.clickid, via: 'RedTrack' });
  for (const e of direct.filter((d) => d.kind === 'event' && /checkout/i.test(d.event))) {
    const k = e.clickid || e.key; const had = checkouts.get(k);
    if (had) had.via = 'Everflow e RedTrack'; else { const c = contextOf(e.clickid); checkouts.set(k, { at: e.received_at, kit: '', campaign: c ? c.rt_campaign : '', account: c ? accountOf(c.rt_campaign_id) : '', ad: c ? c.rt_ad || '' : '', country: e.country, os: e.os, clickid: e.clickid, via: 'Everflow' }); }
  }
  const bought = new Set(sales.map((s) => s.clickid).filter(Boolean));
  const checkoutRows = [...checkouts.values()].map((c) => ({ ...c, bought: bought.has(c.clickid) })).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const sum = (rows, f) => rows.reduce((t, r) => t + (f(r) || 0), 0);
  const group = (key) => { const m = new Map(); for (const s of sales) { const k = s[key] || '(não identificado)'; const g = m.get(k) || { label: k, sales: 0, payout: 0 }; g.sales++; g.payout += s.payout || 0; m.set(k, g); } return [...m.values()].sort((a, b) => b.payout - a.payout); };
  const last = store.get('SELECT received_at, kind, event FROM direct_events ORDER BY received_at DESC LIMIT 1') || null;
  return { from, to, networks: list, totals: { sales: sales.length, payout: sum(sales, (s) => s.payout), checkouts: checkoutRows.length, checkout_to_sale: checkoutRows.length ? sales.length / checkoutRows.length : null, avg: sales.length ? sum(sales, (s) => s.payout) / sales.length : null },
    sales: sales.slice(0, 500), checkouts: checkoutRows.slice(0, 300), by_kit: group('kit'), by_day: group('date').sort((a, b) => String(b.label).localeCompare(String(a.label))), by_account: group('account'), last_notice: last };
}

module.exports = { networks, dayPurchases, dayTotals, active, notifyNew, tick, postbackToken, postbackUrls, receive, recent, report };
