'use strict';
// H&W Hub (plataforma de afiliação). A plataforma não oferece API pública; os dados entram por:
//  1) "Sincronizador" (botão que roda no navegador logado no H&W e envia os dados para este painel);
//  2) Webhook/postback do H&W em tempo real (com o painel publicado na internet) — ver receive();
//  3) Postbacks que o H&W já manda ao RedTrack (receita em tempo real — isso já funciona sozinho).
const crypto = require('node:crypto');
const store = require('../db');
const panelTz = require('../timezone');
const { num, HttpError } = require('../util');

const cents = (v) => num(v) / 100;
const localDate = (iso, tz) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
};

function orderRow(o, now, tz) {
  const products = Array.isArray(o.products) ? o.products : [];
  const main = products.find((p) => !p.isUpsell) || products[0] || {};
  const commission = products.reduce((acc, p) => {
    const c = p.affiliateCommission || {};
    acc.gross += num(c.valueGross); acc.net += num(c.valueNet); acc.fee += num(c.valueFee);
    return acc;
  }, { gross: 0, net: 0, fee: 0 });
  const v = o.values || {};
  const gross = v.totalGross !== undefined ? num(v.totalGross) : commission.gross;
  const net = v.totalNet !== undefined ? num(v.totalNet) : commission.net;
  const fee = v.totalFee !== undefined ? num(v.totalFee) : commission.fee;
  const utm = o.utm || {};
  // O webhook manda os horários com fuso (2026-11-20T05:15:01-08:00); o painel guarda tudo em UTC para poder ordenar e comparar.
  const utc = (v) => toIso(v) || (v ? String(v) : '');
  const when = utc(o.paidAt || o.externalCreatedAt || o.createdAt);
  return {
    id: String(o.id), order_number: o.orderNumber || '', status: o.status || '', type: o.type || '', currency: o.currency || 'USD', is_test: o.isTest ? 1 : 0,
    paid_at: utc(o.paidAt), created_at: utc(o.externalCreatedAt || o.createdAt), updated_at: utc(o.updatedAt), date: localDate(when, tz),
    product: products.map((p) => p.name).filter(Boolean).join(' + ') || '', sku: main.sku || '', offer_code: main.offerInternalId || '',
    customer: (o.customer && o.customer.name) || '', gross: cents(gross), net: cents(net), fee: cents(fee),
    commission_type: (main.affiliateCommission && main.affiliateCommission.commissionType) || '',
    clickid: utm.sub1 || utm.subid1 || utm.subid || '', utm_source: utm.utm_source || '', utm_campaign: utm.utm_campaign || '', utm_content: utm.utm_content || '',
    utm_term: utm.utm_term || '', utm_id: utm.utm_id || '', synced_at: now,
    // Só o webhook completo traz: onde o pagamento foi processado, o kit (link de compra) e quando a comissão libera.
    platform: String(o.paymentPlatform || ''), kit: kitOf(o), release_at: releaseOf(o),
  };
}
const kitOf = (o) => { const l = (Array.isArray(o.buyLinks) ? o.buyLinks : []).find((b) => b && b.title); return l ? String(l.title).slice(0, 120) : ''; };
function releaseOf(o) {
  const list = (Array.isArray(o.commissions) ? o.commissions : []).filter((c) => c && c.releaseAt);
  const mine = list.find((c) => /AFFILIATE/i.test(String(c.platformRole || ''))) || list[0];
  if (!mine) return '';
  const d = new Date(mine.releaseAt);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

function financeRow(f, now) {
  return {
    id: String(f.id), code: f.code || '', category: f.category || '', type: f.type || '', status: f.status || '', currency: f.currency || 'USD',
    gross: cents(f.grossValue), net: cents(f.netValue), fee: cents(f.feeValue), order_id: f.orderId || '',
    created_at: f.createdAt || '', paid_at: f.paidAt || '', release_at: f.releaseAt || '', canceled_at: f.canceledAt || '',
    is_retention: f.isRetention ? 1 : 0, synced_at: now,
  };
}

/** Recebe o pacote do sincronizador: { orders, finances, balance, fee }. */
function ingest(payload, source = 'sincronizador') {
  if (!payload || typeof payload !== 'object') throw new HttpError(400, 'Pacote do H&W vazio ou inválido.');
  const now = new Date().toISOString();
  const tz = panelTz.current();
  const previousFinance = financeStatus(Date.parse(now));
  const available = payload.balance && payload.balance.balance && payload.balance.balance.available;
  const hasBalance = available !== null && available !== undefined && available !== '' && Number.isFinite(Number(available));
  const orders = (Array.isArray(payload.orders) ? payload.orders : []).filter((o) => o && o.id).map((o) => orderRow(o, now, tz));
  const finances = (Array.isArray(payload.finances) ? payload.finances : []).filter((f) => f && f.id).map((f) => financeRow(f, now));
  store.tx(() => {
    // Preserva a data do extrato legado antes de uma eventual importação parcial.
    if (!store.snapshot('hwhub.finance_sync')) store.snapshot('hwhub.finance_sync', { at: previousFinance.last_import_at });
    // Um pedido que chegou antes por evento (webhook/postback) com outro identificador dá lugar ao registro oficial.
    for (const o of orders) {
      if (!o.platform || !o.kit || !o.release_at) {
        const old = store.get('SELECT platform, kit, release_at FROM hw_orders WHERE id = ?', o.id) || (o.order_number ? store.get('SELECT platform, kit, release_at FROM hw_orders WHERE order_number = ?', o.order_number) : null);
        if (old) { o.platform = o.platform || old.platform || ''; o.kit = o.kit || old.kit || ''; o.release_at = o.release_at || old.release_at || ''; }
      }
      if (o.order_number) store.run('DELETE FROM hw_orders WHERE order_number = ? AND id != ?', o.order_number, o.id);
    }
    store.upsert('hw_orders', orders);
    store.upsert('hw_finance', finances);
    if (hasBalance) {
      const b = payload.balance;
      store.snapshot('hwhub.balance', {
        available: cents(b.balance.available), pending_release: cents(b.balance.pending && b.balance.pending.release),
        pending_retention: cents(b.balance.pending && b.balance.pending.retention),
        withdraw_approved: cents(b.withdraws && b.withdraws.approved), withdraw_pending: cents(b.withdraws && b.withdraws.pending),
      });
    }
    if (payload.fee && payload.fee.amount !== undefined) store.snapshot('hwhub.fee', { pct: num(payload.fee.amount) });
    store.snapshot('hwhub.last_sync', { at: now, source, orders: orders.length, finances: finances.length });
    if (Array.isArray(payload.finances) && hasBalance) {
      store.snapshot('hwhub.finance_sync', { at: now });
    }
  });
  return { orders: orders.length, finances: finances.length };
}

// ---- eventos em tempo real (webhook ou postback do H&W) ---------------------------------------------
const norm = (s) => String(s === null || s === undefined ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
/** Achata um objeto em { chave normalizada → valor }; as chaves do nível de cima têm prioridade sobre as de dentro. */
function flatten(obj, prefix = '', out = new Map(), depth = 0) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || depth > 5) return out;
  const nested = [];
  for (const [k, v] of Object.entries(obj)) {
    const key = norm(k);
    if (v && typeof v === 'object') { if (!Array.isArray(v)) nested.push([key, v]); continue; }
    if (v === null || v === undefined || v === '') continue;
    if (typeof v === 'string' && /^\s*\{\{[^}]*\}\}\s*$/.test(v)) continue; // campo do postback que o H&W não preencheu
    if (!out.has(prefix + key)) out.set(prefix + key, v);
    if (!out.has(key)) out.set(key, v);
  }
  for (const [key, v] of nested) flatten(v, prefix + key, out, depth + 1);
  return out;
}
const pick = (flat, ...names) => { for (const n of names) { const v = flat.get(norm(n)); if (v !== undefined) return v; } return ''; };
function amount(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  let s = String(v || '').trim().replace(/[^\d,.\-]/g, '');
  if (!s) return 0;
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = s.replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}
function toIso(v) {
  if (v === '' || v === null || v === undefined) return '';
  if (typeof v === 'number' || /^\d{10,13}$/.test(String(v))) { const n = Number(v); const d = new Date(n < 1e12 ? n * 1000 : n); return Number.isNaN(d.getTime()) ? '' : d.toISOString(); }
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

/** Pedido a partir de campos soltos (postback por querystring ou JSON simples). Valores em unidade da moeda. */
function flatRow(obj, now, tz) {
  const f = flatten(obj);
  const id = pick(f, 'order_id', 'orderid', 'id', 'transaction_id', 'transaction', 'order_number', 'ordernumber', 'order', 'sale_id', 'code');
  if (id === '') return null;
  const when = toIso(pick(f, 'paid_at', 'paidat', 'order_paid_at', 'approved_at', 'approvedat', 'date', 'datetime', 'created_at', 'createdat', 'order_created_at', 'timestamp', 'time')) || now;
  const net = amount(pick(f, 'commission', 'affiliate_commission', 'affiliatecommission', 'payout', 'order_payout', 'net', 'value_net', 'total_net', 'totalnet', 'amount', 'value', 'total', 'price', 'revenue'));
  const gross = amount(pick(f, 'gross', 'total_gross', 'totalgross', 'order_value', 'ordervalue', 'total', 'price')) || net;
  return {
    id: String(id), order_number: String(pick(f, 'order_number', 'ordernumber', 'number') || ''), status: String(pick(f, 'status', 'order_status', 'orderstatus') || '').toUpperCase(),
    type: String(pick(f, 'order_type', 'ordertype') || '').toUpperCase(), currency: String(pick(f, 'currency', 'order_currency', 'moeda') || 'USD').toUpperCase().slice(0, 3), is_test: /^(1|true|yes|sim)$/i.test(String(pick(f, 'is_test', 'istest', 'test'))) ? 1 : 0,
    paid_at: when, created_at: when, updated_at: now, date: localDate(when, tz),
    product: String(pick(f, 'product', 'product_name', 'productname', 'offer_name', 'offername', 'offer', 'item', 'name') || ''), sku: String(pick(f, 'sku', 'product_sku') || ''), offer_code: String(pick(f, 'offer_id', 'offerid', 'offer_code', 'offercode') || ''),
    customer: String(pick(f, 'customer_name', 'customername', 'customer', 'buyer') || ''), gross, net, fee: amount(pick(f, 'fee', 'total_fee', 'totalfee')),
    commission_type: String(pick(f, 'commission_type', 'commissiontype') || ''),
    clickid: String(pick(f, 'sub1', 'clickid', 'click_id', 'rtclickid', 'cid', 'subid1', 'subid') || ''), utm_source: String(pick(f, 'utm_source') || ''), utm_campaign: String(pick(f, 'utm_campaign') || ''),
    utm_content: String(pick(f, 'utm_content') || ''), utm_term: String(pick(f, 'utm_term') || ''), utm_id: String(pick(f, 'utm_id') || ''), synced_at: now,
    platform: String(pick(f, 'payment_platform', 'paymentplatform') || ''), kit: '', release_at: toIso(pick(f, 'release_at', 'releaseat')),
  };
}

const PAID_RE = /paid|pago|approv|aprov|complet|conclu/;
/** Que tipo de acontecimento é: sale | upsell | renewal | refund | cancel | failed | other. */
function classify(eventName, row) {
  const e = norm(eventName); const st = norm(row && row.status);
  const recurring = !!row && /RECURR|RENEW/.test(String(row.type || ''));
  let kind;
  if (/refund|reembols|chargeback|estorn/.test(e + st)) kind = 'refund';
  else if (/cancel/.test(e)) kind = 'cancel';
  else if (/fail|falh|refus|recus|declin/.test(e + st)) kind = 'failed';
  else if (/pend|waiting|aguard|created|criad|updated|atualiz/.test(e)) kind = 'other';
  else if (/upsell/.test(e)) kind = 'upsell';
  else if (/renew|renov|recurr|recorr/.test(e)) kind = 'renewal';
  else if (e) kind = PAID_RE.test(e) || /sale|venda|purchase|compra/.test(e) ? (recurring ? 'renewal' : 'sale') : 'other';
  else kind = !st || PAID_RE.test(st) ? (recurring ? 'renewal' : 'sale') : 'other';
  // Um "pedido" que ainda não está pago não é venda (ex.: evento genérico com status pendente).
  if (['sale', 'upsell', 'renewal'].includes(kind) && st && !PAID_RE.test(st)) kind = 'other';
  return kind;
}

/** Lê um evento do H&W (JSON do webhook ou campos do postback) sem gravar nada. */
function parseEvent(input, now = new Date().toISOString(), tz = panelTz.current()) {
  const body = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const inner = [body.order, body.data && body.data.order, body.data, body.payload && body.payload.order, body.payload, body.sale, body.object]
    .find((c) => c && typeof c === 'object' && !Array.isArray(c));
  const candidate = inner || body;
  const envelope = flatten(Object.fromEntries(Object.entries(body).filter(([, v]) => !v || typeof v !== 'object')));
  const event = String(pick(envelope, 'event', 'event_type', 'eventtype', 'event_name', 'eventname', 'trigger', 'action', 'topic', ...(inner ? ['type', 'name'] : [])) || '');
  const complete = Array.isArray(candidate.products) || (candidate.values && typeof candidate.values === 'object');
  let row = null;
  if (complete && candidate.id !== undefined && candidate.id !== null && candidate.id !== '') row = orderRow(candidate, now, tz);
  else row = flatRow(candidate, now, tz);
  const kind = classify(event, row);
  if (row && !row.status && ['sale', 'upsell', 'renewal'].includes(kind)) row.status = 'PAID';
  if (row && !row.status && kind === 'refund') row.status = 'REFUNDED';
  return { event, kind, row, complete, raw: candidate, sent_at: toIso(body.createdAt || body.created_at || body.timestamp) };
}

const FINAL_STATUS = /PAID|REFUND|CHARGEBACK/;
/** Grava o pedido vindo de um evento sem apagar o que já se sabia dele (o evento pode trazer só parte dos campos). */
function saveEventOrder(row) {
  let existing = store.get('SELECT * FROM hw_orders WHERE id = ?', row.id);
  if (!existing && row.order_number) existing = store.get('SELECT * FROM hw_orders WHERE order_number = ?', row.order_number);
  if (existing) {
    const merged = { ...row, id: existing.id };
    for (const k of Object.keys(merged)) if (merged[k] === '' || merged[k] === 0 || merged[k] === null || merged[k] === undefined) merged[k] = existing[k];
    if (FINAL_STATUS.test(existing.status || '') && !FINAL_STATUS.test(row.status || '')) merged.status = existing.status; // evento atrasado não "despaga"
    if (existing.paid_at && existing.date) { merged.paid_at = existing.paid_at; merged.date = existing.date; merged.created_at = existing.created_at || merged.created_at; }
    store.upsert('hw_orders', [merged]);
    return { row: merged, isNew: false, before: existing };
  }
  store.upsert('hw_orders', [row]);
  return { row, isNew: true, before: null };
}

/**
 * O pacote do webhook tem o mesmo formato das telas do H&W, que mandam os valores em centavos — mas isso não está
 * documentado. Na primeira venda real, o painel confere contra o histórico (pedidos trazidos pelo sincronizador, já
 * em dólares): se o valor só faz sentido lido como dólares inteiros, passa a ler assim dali em diante.
 */
function calibrate(row) {
  let mode = store.getSetting('hwhub.webhook_units');
  if (!mode && !row.is_test && row.net > 0) {
    const refs = store.all("SELECT net FROM hw_orders WHERE is_test = 0 AND status = 'PAID' AND net > 0 AND id != ? ORDER BY synced_at DESC LIMIT 200", row.id).map((r) => r.net).sort((a, b) => a - b);
    if (refs.length >= 5) {
      const ref = refs[Math.floor(refs.length / 2)];
      mode = Math.abs(Math.log((row.net * 100) / ref)) < Math.abs(Math.log(row.net / ref)) ? 'units' : 'cents';
      store.setSetting('hwhub.webhook_units', mode);
    }
  }
  if (mode === 'units') { row.net *= 100; row.gross *= 100; row.fee *= 100; }
  return row;
}

/** O mesmo para o postback de campos soltos: o valor pode vir em dólares (97.00) ou em centavos (9700). */
function calibrateFlat(row) {
  let mode = store.getSetting('hwhub.postback_units');
  if (!mode && !row.is_test && row.net > 0) {
    const refs = store.all("SELECT net FROM hw_orders WHERE is_test = 0 AND status = 'PAID' AND net > 0 AND id != ? AND order_number != ? ORDER BY synced_at DESC LIMIT 200", row.id, row.order_number || row.id).map((r) => r.net).sort((a, b) => a - b);
    if (refs.length >= 5) {
      const ref = refs[Math.floor(refs.length / 2)];
      mode = Math.abs(Math.log(row.net / 100 / ref)) < Math.abs(Math.log(row.net / ref)) ? 'cents' : 'units';
      store.setSetting('hwhub.postback_units', mode);
    }
  }
  if (mode === 'cents') { row.net /= 100; row.gross /= 100; row.fee /= 100; }
  return row;
}

// O registro de avisos guarda o pacote para conferência, mas sem os dados pessoais do comprador (endereço, cartão, contato).
const PRIVATE_KEYS = /^(shippingaddress|billingaddress|address|card|email|phone|phonenumber|cellphone|document|documentnumber|cpf|cnpj|ip|ipaddress)$/;
function scrub(v, depth = 0) {
  if (!v || typeof v !== 'object' || depth > 8) return v;
  if (Array.isArray(v)) return v.map((x) => scrub(x, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = PRIVATE_KEYS.test(norm(k)) ? (x === null || x === undefined || x === '' ? x : '[omitido]') : scrub(x, depth + 1);
  return out;
}

// ---- pagamento que falhou -----------------------------------------------------------------------------
const bracket = (s) => { const m = /^\s*\[([^\]]{2,40})\]/.exec(String(s || '')); return m ? m[1].trim() : ''; };
/** Endereço de onde o comprador veio, só domínio e caminho (sem parâmetros). */
function cleanReferrer(v) {
  try { const u = new URL(String(v || '')); return /^https?:$/.test(u.protocol) ? (u.host + u.pathname).slice(0, 160) : ''; } catch { return ''; }
}
/** Linha de hw_failed a partir do pedido que falhou. Não guarda nome, contato nem endereço do comprador. */
function failedRow(ev, source, now, tz) {
  const o = ev.raw && typeof ev.raw === 'object' ? ev.raw : {};
  const utm = o.utm && typeof o.utm === 'object' ? o.utm : {};
  const r = ev.row;
  const at = ev.sent_at && Math.abs(Date.parse(ev.sent_at) - Date.parse(now)) < 2 * 86400000 ? ev.sent_at : now;
  const offers = (Array.isArray(o.offers) ? o.offers : []).map((x) => x && x.name).filter(Boolean);
  return {
    order_id: String(r.id), order_number: r.order_number || '', failed_at: at, created_at: toIso(r.created_at) || '', date: localDate(at, tz),
    platform: r.platform || String(o.paymentPlatform || ''), product: r.product || offers.join(' + ') || bracket(r.utm_campaign) || '', currency: r.currency || 'USD', is_test: r.is_test ? 1 : 0,
    clickid: r.clickid || '', utm_source: r.utm_source || '', utm_campaign: r.utm_campaign || '', utm_term: r.utm_term || '', utm_content: r.utm_content || '', utm_id: String(r.utm_id || ''),
    referrer: cleanReferrer(utm.referrer || utm.referer), event: String(ev.event || '').slice(0, 60), source: String(source || '').slice(0, 20),
  };
}
function saveFailed(f) {
  const before = store.get('SELECT order_id FROM hw_failed WHERE order_id = ?', f.order_id);
  if (before) store.run('UPDATE hw_failed SET tries = tries + 1, failed_at = ?, date = ? WHERE order_id = ?', f.failed_at, f.date, f.order_id);
  else store.upsert('hw_failed', [{ ...f, tries: 1 }]);
  return !before;
}
/** Pedidos gravados com horário em outro fuso (antes desta correção) passam para UTC. O instante não muda. Pode rodar mais de uma vez. */
function normalizeOrderTimes() {
  let n = 0;
  for (const o of store.all("SELECT id, paid_at, created_at, updated_at FROM hw_orders WHERE (paid_at != '' AND paid_at NOT LIKE '%Z') OR (created_at != '' AND created_at NOT LIKE '%Z') OR (updated_at != '' AND updated_at NOT LIKE '%Z')")) {
    const fix = (v) => (v && !/Z$/.test(v) ? (toIso(v) || v) : v);
    const p = fix(o.paid_at); const c = fix(o.created_at); const u = fix(o.updated_at);
    if (p !== o.paid_at || c !== o.created_at || u !== o.updated_at) { store.run('UPDATE hw_orders SET paid_at = ?, created_at = ?, updated_at = ? WHERE id = ?', p, c, u, o.id); n++; }
  }
  return n;
}
/** Plataforma, kit e liberação de pedidos cujo aviso completo chegou antes de o painel guardar esses campos. Pode rodar mais de uma vez. */
function backfillOrderExtras() {
  let n = 0;
  for (const e of store.all("SELECT payload FROM hw_events WHERE source = 'webhook' AND kind IN ('sale', 'upsell', 'renewal') AND payload LIKE '%\"paymentPlatform\"%' ORDER BY id")) {
    let input; try { input = JSON.parse(e.payload); } catch { continue; }
    const ev = parseEvent(input);
    if (!ev.row || !ev.complete) continue;
    const { platform, kit, release_at: rel } = ev.row;
    if (!platform && !kit && !rel) continue;
    const o = store.get('SELECT id, platform, kit, release_at FROM hw_orders WHERE id = ?', ev.row.id) || (ev.row.order_number ? store.get('SELECT id, platform, kit, release_at FROM hw_orders WHERE order_number = ?', ev.row.order_number) : null);
    if (!o || (o.platform && o.kit && o.release_at)) continue;
    store.run('UPDATE hw_orders SET platform = ?, kit = ?, release_at = ? WHERE id = ?', o.platform || platform, o.kit || kit, o.release_at || rel, o.id); n++;
  }
  return n;
}
/** Avisos de falha que já estavam no registro de eventos antes de a tabela existir. Pode rodar mais de uma vez. */
function backfillFailed() {
  const tz = panelTz.current(); let n = 0;
  for (const e of store.all("SELECT id, received_at, source, payload FROM hw_events WHERE kind = 'failed' ORDER BY id")) {
    let input; try { input = JSON.parse(e.payload); } catch { continue; }
    const ev = parseEvent(input, e.received_at, tz);
    if (!ev.row || ev.kind !== 'failed' || store.get('SELECT 1 AS x FROM hw_failed WHERE order_id = ?', String(ev.row.id))) continue;
    store.upsert('hw_failed', [{ ...failedRow(ev, e.source, e.received_at, tz), tries: 1 }]); n++;
  }
  return n;
}

/**
 * Entrada em tempo real: guarda o evento bruto, atualiza o pedido e devolve o que mudou.
 * `source` = 'webhook' (JSON) ou 'postback' (campos na URL). Quem chama decide se avisa o celular.
 */
function receive(input, source = 'webhook') {
  const now = new Date().toISOString();
  const ev = parseEvent(input, now);
  let saved = null;
  // Só vira pedido o que é pedido: o pacote completo do H&W (data.order) ou um aviso de venda/reembolso.
  // Carrinho abandonado, falha de pagamento e afins ficam apenas no registro de avisos.
  const isOrder = !!ev.row && ev.kind !== 'failed' && (ev.complete || ['sale', 'upsell', 'renewal', 'refund'].includes(ev.kind));
  store.tx(() => {
    if (isOrder && ev.complete) calibrate(ev.row);
    if (isOrder && !ev.complete) calibrateFlat(ev.row);
    if (isOrder) saved = saveEventOrder(ev.row);
    // Pagamento que não foi aprovado: não vira pedido, mas fica contado (tela H&W Hub e Ao vivo).
    let failed = null;
    if (ev.kind === 'failed' && ev.row) failed = saveFailed(failedRow(ev, source, now, panelTz.current())) ? 'recusa:nova' : 'recusa:repetida';
    const result = saved ? `${saved.isNew ? 'novo' : 'atualizado'}:${saved.row.status || '-'}` : failed || (ev.row ? 'ignorado' : 'sem pedido');
    store.run('INSERT INTO hw_events (received_at, source, payload, event, kind, order_id, result) VALUES (?, ?, ?, ?, ?, ?, ?)',
      now, source, JSON.stringify(input === undefined ? null : scrub(input)).slice(0, 200000), ev.event.slice(0, 120), ev.kind, saved ? saved.row.id : (ev.row ? ev.row.id : ''), result);
    store.run('DELETE FROM hw_events WHERE id <= (SELECT MAX(id) FROM hw_events) - 5000');
    store.snapshot('hwhub.last_event', { at: now, source, kind: ev.kind, event: ev.event });
  });
  return { ok: true, stored: true, kind: ev.kind, event: ev.event, order: saved ? saved.row : null, is_new: saved ? saved.isNew : false, previous_net: saved && saved.before ? saved.before.net || 0 : 0,
    // o painel já conhecia este pedido como pago / reembolsado? (evento repetido ou de assinatura não é venda nova)
    was_paid: !!(saved && saved.before && /PAID/.test(saved.before.status || '')), was_refunded: !!(saved && saved.before && /REFUND|CHARGEBACK/.test(saved.before.status || '')), order_label: saved ? (saved.row.order_number || saved.row.id) : undefined };
}

/** Já avisamos sobre isto? (o H&W pode repetir o mesmo evento; webhook e postback podem estar ligados juntos.) */
function firstTime(kind, row) {
  const key = `${kind}:${row.id}${kind === 'upsell' ? `:${Math.round((row.net || 0) * 100)}` : ''}`;
  if (store.get('SELECT 1 AS x FROM hw_notified WHERE key = ?', key)) return false;
  store.run('INSERT INTO hw_notified (key, at) VALUES (?, ?)', key, new Date().toISOString());
  store.run("DELETE FROM hw_notified WHERE at < ?", new Date(Date.now() - 120 * 86400000).toISOString());
  return true;
}

/** Pedidos pagos de um dia do painel (o que a notificação chama de "hoje"). */
function dayTotals(date) {
  const r = store.get("SELECT COUNT(*) AS n, COALESCE(SUM(net), 0) AS net FROM hw_orders WHERE is_test = 0 AND date = ? AND status = 'PAID'", date) || {};
  return { count: r.n || 0, net: r.net || 0 };
}

function webhookToken() {
  let t = store.getSecret('hwhub.webhook_token');
  if (!t) { t = crypto.randomBytes(18).toString('base64url'); store.setSecret('hwhub.webhook_token', t); }
  return t;
}

function financeStatus(now = Date.now()) {
  return require('../hw-freshness').freshness({
    lastSync: (store.snapshot('hwhub.last_sync') || {}).value,
    financeSync: (store.snapshot('hwhub.finance_sync') || {}).value,
    balanceAt: (store.snapshot('hwhub.balance') || {}).updated_at,
    now,
  });
}

module.exports = { ingest, receive, parseEvent, classify, firstTime, dayTotals, webhookToken, orderRow, financeRow, flatRow, financeStatus, backfillFailed, normalizeOrderTimes, backfillOrderExtras };
