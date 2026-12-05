'use strict';
// Vendas da Explodely sem RedTrack: o n8n (ou o próprio postback da Explodely) avisa o painel a cada venda.
// A venda traz o ID da campanha do NewsBreak (macro __CAMPAIGN_ID__ do anúncio, repassada pela página ao link da
// Explodely). Com ele, o faturamento entra na mesma campanha do gasto oficial do NewsBreak (newsbreak-spend.js).
// Nada do comprador é guardado: só o ID da venda, o valor, os IDs de campanha/conjunto/anúncio e o rastreio.
const crypto = require('node:crypto');
const store = require('./db');
const panelTz = require('./timezone');
const { dateInTz } = require('./util');

const SOURCE = 'explodely';

function postbackToken() {
  let t = store.getSecret('explodely.postback_token');
  if (!t) { t = crypto.randomBytes(18).toString('base64url'); store.setSecret('explodely.postback_token', t); }
  return t;
}
/** Endereço para o n8n (ou a Explodely) chamar a cada venda. Os campos vão na URL (GET) ou no corpo (POST). */
function postbackUrl(origin) {
  return `${origin}/hooks/explodely/${postbackToken()}?tid={tid}&payout={adv1}&campaign_id={campanha}&adset_id={conjunto}&ad_id={anuncio}&ref={affp1}`;
}

// Macro que ninguém preencheu ({tid}, [sub1], __CAMPAIGN_ID__…) conta como vazio.
const unfilled = (v) => (/^(\{[^}]*\}|\[[^\]]*\]|__[A-Z_]+__|undefined|null)$/i.test(v) ? '' : v);
const text = (v, n) => unfilled(String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim()).slice(0, n);
const pick = (q, keys, n) => { for (const k of keys) { const v = text(q && q[k], n); if (v) return v; } return ''; };
// IDs do NewsBreak são números longos (passam de 2^53): ficam como texto, só dígitos.
const nbId = (v) => (/^\d{6,30}$/.test(v) ? v : '');

const REFUND = /refund|chargeback|reembols|estorn|cancel/i;

/**
 * Recebe uma venda (ou reembolso). Campos aceitos (aliases para facilitar o n8n):
 * - venda: `tid` | `transaction_id` | `order`   (obrigatório)
 * - valor: `payout` | `adv1` | `commission` | `amount`
 * - campanha do NewsBreak: `campaign_id` | `nb_campaign_id` | `sub1`; conjunto: `adset_id` | `sub3`; anúncio: `ad_id` | `sub5`
 * - rastreio: `ref` | `affp1`; produto: `product` | `offer`; moeda: `currency`; tipo: `status` | `type` (refund/chargeback = reembolso)
 */
function receive(q, { now = Date.now() } = {}) {
  const tid = pick(q, ['tid', 'transaction_id', 'order', 'order_id'], 80);
  if (!/^[\w.:-]{3,80}$/.test(tid)) return { ok: false, reason: 'sem identificador da venda' };
  const status = pick(q, ['status', 'type', 'event', 'kind'], 40);
  const at = new Date(now).toISOString();
  const existing = store.get('SELECT * FROM explodely_sales WHERE tid = ?', tid);
  if (REFUND.test(status)) {
    if (!existing) return { ok: true, kind: 'refund', unknown: true };
    if (!existing.refunded_at) store.run('UPDATE explodely_sales SET refunded_at = ? WHERE tid = ?', at, tid);
    return { ok: true, kind: 'refund', repeated: !!existing.refunded_at };
  }
  if (existing) return { ok: true, kind: 'sale', repeated: true };
  const amount = Number(String(pick(q, ['payout', 'adv1', 'commission', 'amount'], 20)).replace(',', '.'));
  const row = {
    tid, received_at: at, date: dateInTz(new Date(now), panelTz.current()),
    payout: Number.isFinite(amount) ? Math.max(0, Math.min(100000, amount)) : 0,
    currency: (pick(q, ['currency'], 6) || 'USD').toUpperCase(),
    nb_campaign_id: nbId(pick(q, ['campaign_id', 'nb_campaign_id', 'sub1', 'cid'], 30)),
    nb_adset_id: nbId(pick(q, ['adset_id', 'nb_adset_id', 'sub3'], 30)),
    nb_ad_id: nbId(pick(q, ['ad_id', 'nb_ad_id', 'creative_id', 'sub5'], 30)),
    ref: pick(q, ['ref', 'affp1', 'sub15'], 160),
    product: pick(q, ['product', 'offer', 'product_name'], 160),
  };
  store.upsert('explodely_sales', [row]);
  let queued = false;
  if (store.getSetting('notify.enabled') && (store.getSetting('notify.kinds') || {}).sale !== false) {
    const notify = require('./notify'); const queue = require('./push-queue');
    const msg = notify.compose({ id: tid, order_number: tid, net: row.payout, currency: row.currency, product: row.product || 'Explodely',
      utm_campaign: campaignName(row.nb_campaign_id), paid_at: at }, 'sale');
    queued = queue.enqueue(`sale:${SOURCE}:${tid}`, 'sale', tid, msg, { now }); if (queued) queue.wake();
  }
  return { ok: true, kind: 'sale', queued, campaign: !!row.nb_campaign_id };
}

/** Nome da campanha do NewsBreak (lido da API de anúncios ou do relatório de gasto). */
function campaignName(id) {
  if (!id) return '';
  try { const c = store.get('SELECT name FROM nb_campaigns WHERE id = ?', id); if (c && c.name) return c.name; } catch { /* sem a tabela */ }
  try { const s = store.get("SELECT campaign FROM nb_spend_hourly WHERE campaign_id = ? AND campaign != '' LIMIT 1", id); if (s) return s.campaign; } catch { /* idem */ }
  return '';
}

const VALID = 'refunded_at IS NULL';
/** Vendas válidas (sem reembolso) do período. */
const sales = (from, to) => store.all(`SELECT * FROM explodely_sales WHERE date >= ? AND date <= ? AND ${VALID} ORDER BY received_at`, from, to);
/** Total do dia, para a notificação. */
function dayTotals(date) {
  const r = store.get(`SELECT COUNT(*) AS n, COALESCE(SUM(payout), 0) AS net FROM explodely_sales WHERE date = ? AND ${VALID}`, date) || {};
  return { count: r.n || 0, net: r.net || 0 };
}
/** As vendas entram no faturamento do painel? Desligue (`explodely.revenue = false`) se elas já chegam por outro caminho (ex.: RedTrack). */
const countsRevenue = () => store.getSetting('explodely.revenue') !== false;
const recent = (limit = 30) => store.all('SELECT received_at, tid, payout, currency, nb_campaign_id, refunded_at FROM explodely_sales ORDER BY received_at DESC LIMIT ?', Math.min(200, limit))
  .map((r) => ({ ...r, campaign: campaignName(r.nb_campaign_id) }));

module.exports = { postbackToken, postbackUrl, receive, sales, dayTotals, countsRevenue, recent, campaignName, SOURCE };
