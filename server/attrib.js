'use strict';
// Vendas do H&W que chegam sem o clique do RedTrack (sub1).
//
// Acontece nas ofertas com checkout de terceiros (ex.: BuyGoods): a página do checkout registra no RedTrack o
// InitiateCheckout e o AddPaymentInfo com o clique (ela lê o sub1 do link), mas a venda volta ao H&W pela BuyGoods
// sem ele — e o postback do H&W para o RedTrack sai sem clique, ou seja, a venda some do RedTrack.
//
// O painel casa a venda com o checkout da MESMA oferta que aconteceu pouco antes do pagamento (de preferência o
// AddPaymentInfo, que vem segundos antes da compra) e manda a compra ao RedTrack pelo postback da rede do H&W.
// Só lança quando o casamento é claro: dois checkouts perto demais um do outro ficam como "ambíguo" para conferir.
// Clique que já tem compra no RedTrack nunca recebe outra.
//
// Desde 11/10/2026 o H&W também manda a compra da BuyGoods com o clique (postback com o campo subid1) e o aviso
// ao painel traz o clique. Por isso o painel primeiro confere se a compra já chegou ao RedTrack:
//  - venda com clique: compra no RedTrack → só anota ("pelo H&W"); sem compra depois de 4 min → o painel lança;
//  - venda sem clique: compra no RedTrack logo depois do pagamento, num clique que nenhuma outra venda usa → é dela.
const store = require('./db');
const { redact } = require('./util');

const WINDOW_PAY_MIN = 45;   // AddPaymentInfo até 45 min antes do pagamento
const WINDOW_IC_MIN = 90;    // InitiateCheckout até 90 min antes (quando não há AddPaymentInfo)
const SKEW_MIN = 3;          // relógios diferentes: aceita o evento até 3 min depois do pagamento
const TIE_S = 180;           // dois candidatos com menos de 3 min de diferença entre si: ambíguo
const GIVE_UP_H = 12;        // sem checkout depois de 12 h: desiste ("sem checkout")
const GRACE_S = 90;          // espera 1,5 min depois do pagamento: dá tempo de a compra do H&W chegar ao RedTrack
const HW_WAIT_MIN = 4;       // venda com clique: espera a compra do H&W por 4 min antes de o painel lançar
const NEAR_BEFORE_MIN = 2;   // compra do H&W no RedTrack: de 2 min antes...
const NEAR_AFTER_MIN = 20;   // ...até 20 min depois do pagamento

const iso = (ms) => new Date(ms).toISOString();
const enabled = () => store.getSetting('hwhub.auto_postback') !== false;

/** Nomes dos eventos de checkout no RedTrack (o painel descobre na sincronização da conta). */
function convNames() {
  const types = store.getSetting('redtrack.conversion_types') || {};
  return { ic: types[store.getSetting('redtrack.ic_type')] || 'InitiateCheckout', pay: types[store.getSetting('redtrack.payinfo_type')] || 'AddPaymentInfo' };
}

/** Ofertas do RedTrack que vendem o produto do pedido: pelo código da oferta do H&W no link; senão, pelo nome. */
function offersFor(order) {
  const all = store.all("SELECT id, title, extra FROM rt_entities WHERE kind = 'offer'").map((r) => { let x = {}; try { x = JSON.parse(r.extra || '{}'); } catch { x = {}; } return { ...r, x }; });
  const sku = String(order.sku || '').trim();
  let hit = sku ? all.filter((o) => o.x.hw_oid && o.x.hw_oid === sku) : [];
  if (!hit.length) {
    const word = String(order.product || '').trim().split(/\s+/)[0] || '';
    if (word.length >= 4) hit = all.filter((o) => String(o.title || '').toLowerCase().startsWith(word.toLowerCase()));
  }
  return hit;
}

/** URL de postback da rede da oferta (a mesma que o H&W usaria). */
function postbackBase(offer) {
  const net = offer && offer.x.program_id ? store.get("SELECT extra FROM rt_entities WHERE kind = 'network' AND id = ?", String(offer.x.program_id)) : null;
  let x = {}; try { x = JSON.parse((net && net.extra) || '{}'); } catch { x = {}; }
  return x.postback_url || store.getSetting('redtrack.postback_url') || '';
}

const DONE = "('sent', 'manual', 'hw')";
const hasPurchase = (clickid) => !!store.get('SELECT 1 AS x FROM rt_conversions WHERE clickid = ? AND is_purchase = 1 LIMIT 1', clickid);
const purchasesOn = (clickid) => store.get('SELECT COUNT(*) AS n FROM rt_conversions WHERE clickid = ? AND is_purchase = 1', clickid).n;
const usedByOther = (clickid, orderId) => !!store.get(`SELECT 1 AS x FROM hw_attrib WHERE clickid = ? AND order_id != ? AND status IN ${DONE} LIMIT 1`, clickid, orderId)
  || !!store.get("SELECT 1 AS x FROM hw_orders WHERE clickid = ? AND id != ? AND status = 'PAID' LIMIT 1", clickid, orderId);
const usedCount = (clickid, orderId) => store.get(`SELECT COUNT(*) AS n FROM hw_attrib WHERE clickid = ? AND order_id != ? AND status IN ${DONE}`, clickid, orderId).n;
/** Clique do RedTrack com cara de clique (o H&W às vezes devolve o nome do campo, ex.: "{{sub1}}", quando não tem o valor). */
const validClick = (c) => /^[A-Za-z0-9_-]{10,64}$/.test(String(c || ''));

/** Compra que o H&W já lançou no RedTrack para esta venda: logo depois do pagamento, numa oferta do produto e num clique livre. */
function purchaseNear(order, offers) {
  const paid = Date.parse(order.paid_at);
  const ids = offers.map((o) => o.id);
  if (!ids.length || !Number.isFinite(paid)) return null;
  const rows = store.all(`SELECT clickid, MIN(conv_time) AS t FROM rt_conversions WHERE is_purchase = 1 AND clickid IS NOT NULL AND clickid != ''
    AND offer_id IN (${ids.map(() => '?').join(',')}) AND conv_time >= ? AND conv_time <= ? GROUP BY clickid`,
  ...ids, iso(paid - NEAR_BEFORE_MIN * 60000), iso(paid + NEAR_AFTER_MIN * 60000));
  const free = rows.filter((r) => !usedByOther(r.clickid, order.id)).map((r) => ({ clickid: r.clickid, t: r.t, gap_s: Math.round((paid - Date.parse(r.t)) / 1000) }));
  free.sort((a, b) => Math.abs(a.gap_s) - Math.abs(b.gap_s));
  return free[0] || null;
}

/** Procura o checkout da venda. Devolve { status: 'match' | 'ambiguous' | 'none', best, candidates }. */
function findCheckout(order, offers) {
  const paid = Date.parse(order.paid_at);
  const names = convNames();
  const ids = offers.map((o) => o.id);
  if (!ids.length || !Number.isFinite(paid)) return { status: 'none', candidates: 0 };
  const rows = store.all(`SELECT clickid, type, MIN(conv_time) AS t FROM rt_conversions WHERE clickid IS NOT NULL AND clickid != '' AND offer_id IN (${ids.map(() => '?').join(',')})
    AND type IN (?, ?) AND conv_time >= ? AND conv_time <= ? GROUP BY clickid, type`, ...ids, names.pay, names.ic, iso(paid - WINDOW_IC_MIN * 60000), iso(paid + SKEW_MIN * 60000));
  const scored = rows.filter((r) => !hasPurchase(r.clickid) && !usedByOther(r.clickid, order.id)).map((r) => {
    const t = Date.parse(r.t);
    return { clickid: r.clickid, type: r.type, t: r.t, gap_s: Math.round((paid - t) / 1000), score: t <= paid ? (paid - t) / 1000 : ((t - paid) / 1000) * 3 };
  });
  // AddPaymentInfo (segundos antes da compra) vale mais que InitiateCheckout; cada um na sua janela.
  const pay = scored.filter((c) => c.type === names.pay && c.gap_s <= WINDOW_PAY_MIN * 60);
  const pool = (pay.length ? pay : scored.filter((c) => c.type === names.ic)).sort((a, b) => a.score - b.score);
  const uniq = []; for (const c of pool) if (!uniq.some((u) => u.clickid === c.clickid)) uniq.push(c);
  if (!uniq.length) return { status: 'none', candidates: 0 };
  if (uniq.length > 1 && uniq[1].score - uniq[0].score < TIE_S) return { status: 'ambiguous', best: uniq[0], candidates: uniq.length };
  return { status: 'match', best: uniq[0], candidates: uniq.length };
}

async function sendPostback(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  const text = (await res.text().catch(() => '')).slice(0, 200);
  return { ok: res.ok && !/"status"\s*:\s*0/.test(text), status: res.status, text };
}

/** Manda a compra ao RedTrack pelo postback da rede. Sem a URL, devolve a falha (vira "erro ao lançar"). */
async function post(base, order, clickid, send) {
  if (!base) return { ok: false, status: 0, text: 'Sem a URL de postback da rede no RedTrack.' };
  const url = `${base}${base.includes('?') ? '&' : '?'}clickid=${encodeURIComponent(clickid)}&sum=${encodeURIComponent((Math.round(order.net * 100) / 100).toFixed(2))}&type=Purchase`;
  return send(url);
}

function save(order, fields) {
  const now = new Date().toISOString();
  const prev = store.get('SELECT first_at, tries FROM hw_attrib WHERE order_id = ?', order.id);
  store.run(`INSERT OR REPLACE INTO hw_attrib (order_id, first_at, at, status, clickid, method, conv_type, conv_time, gap_s, candidates, amount, response, tries)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, order.id, prev ? prev.first_at : now, now, fields.status, fields.clickid || null, fields.method || null,
  fields.conv_type || null, fields.conv_time || null, fields.gap_s ?? null, fields.candidates || 0, fields.amount ?? null, fields.response || null, (prev ? prev.tries : 0) + (fields.tried ? 1 : 0));
}

/**
 * Passa pelas vendas pagas sem clique (das últimas 12 h, e só depois que o recurso foi ligado) e lança no RedTrack as
 * que tiverem um checkout claro. Roda depois de cada sincronização do RedTrack. Nunca lança erro.
 */
async function run({ now = Date.now(), send = sendPostback } = {}) {
  const out = { checked: 0, sent: 0, hw: 0, ambiguous: 0, waiting: 0, errors: 0 };
  if (!enabled()) return out;
  let since = store.getSetting('hwhub.auto_postback_since');
  if (!since) { since = iso(now); store.setSetting('hwhub.auto_postback_since', since); } // só vendas daqui para a frente
  const floor = [since, iso(now - GIVE_UP_H * 3600000)].sort().pop();
  const orders = store.all(`SELECT o.* FROM hw_orders o LEFT JOIN hw_attrib a ON a.order_id = o.id
    WHERE o.status = 'PAID' AND o.is_test = 0 AND o.net > 0 AND o.paid_at >= ?
      AND (a.status IS NULL OR a.status IN ('waiting', 'ambiguous', 'error'))
    ORDER BY o.paid_at`, floor);
  for (const order of orders) {
    const age = now - Date.parse(order.paid_at);
    if (age < GRACE_S * 1000) continue; // cedo demais: a compra do H&W pode estar a caminho do RedTrack
    out.checked++;
    try {
      if (validClick(order.clickid)) {
        // A venda já veio com o clique (H&W). A compra está no RedTrack? Conta as compras do clique contra as vendas que
        // já usam esse clique (upsell vai no mesmo clique da venda principal).
        if (purchasesOn(order.clickid) > usedCount(order.clickid, order.id)) {
          save(order, { status: 'hw', clickid: order.clickid, method: 'postback_hw', candidates: 1, amount: order.net }); out.hw++; continue;
        }
        if (age < HW_WAIT_MIN * 60000) { save(order, { status: 'waiting', clickid: order.clickid, candidates: 1, amount: order.net }); out.waiting++; continue; }
        const r = await post(postbackBase(offersFor(order)[0]), order, order.clickid, send);
        const fields = { clickid: order.clickid, method: 'clique_do_pedido', candidates: 1, amount: order.net, response: redact(`${r.status} ${r.text}`), tried: true };
        if (r.ok) { save(order, { ...fields, status: 'sent' }); out.sent++; } else { save(order, { ...fields, status: 'error' }); out.errors++; }
        continue;
      }
      // Upsell da BuyGoods chega como outro pedido com o mesmo número antes do ":" — vai no clique da venda principal.
      const prefix = String(order.order_number || order.id).split(':')[0];
      const sibling = prefix && /:/.test(order.order_number || order.id)
        ? store.get(`SELECT a.clickid FROM hw_attrib a JOIN hw_orders o ON o.id = a.order_id WHERE a.status IN ${DONE} AND a.order_id != ? AND (o.order_number LIKE ? OR o.id LIKE ?) LIMIT 1`, order.id, `${prefix}:%`, `${prefix}:%`) : null;
      const offers = offersFor(order);
      // O H&W já lançou a compra no RedTrack (com o clique do subid1) e o aviso ao painel veio sem ele: só anota.
      const hw = sibling && sibling.clickid ? null : purchaseNear(order, offers);
      if (hw) {
        save(order, { status: 'hw', clickid: hw.clickid, method: 'postback_hw', conv_type: 'Purchase', conv_time: hw.t, gap_s: hw.gap_s, candidates: 1, amount: order.net });
        store.run("UPDATE hw_orders SET clickid = ? WHERE id = ? AND (clickid IS NULL OR clickid = '')", hw.clickid, order.id);
        out.hw++; continue;
      }
      let m;
      if (sibling && sibling.clickid) m = { status: 'match', best: { clickid: sibling.clickid, type: 'mesmo pedido', t: null, gap_s: null }, candidates: 1, method: 'mesmo_pedido' };
      else m = findCheckout(order, offers);
      if (m.status === 'none') {
        save(order, { status: age > GIVE_UP_H * 3600000 - 15 * 60000 ? 'not_found' : 'waiting', candidates: 0, amount: order.net });
        out.waiting++; continue;
      }
      if (m.status === 'ambiguous') { save(order, { status: 'ambiguous', clickid: m.best.clickid, conv_type: m.best.type, conv_time: m.best.t, gap_s: m.best.gap_s, candidates: m.candidates, amount: order.net }); out.ambiguous++; continue; }
      const r = await post(postbackBase(offers[0]), order, m.best.clickid, send);
      const fields = { clickid: m.best.clickid, method: m.method || (m.best.type === convNames().pay ? 'checkout_pagamento' : 'checkout_inicio'), conv_type: m.best.type, conv_time: m.best.t, gap_s: m.best.gap_s, candidates: m.candidates, amount: order.net, response: redact(`${r.status} ${r.text}`), tried: true };
      if (r.ok) {
        save(order, { ...fields, status: 'sent' });
        store.run("UPDATE hw_orders SET clickid = ? WHERE id = ? AND (clickid IS NULL OR clickid = '')", m.best.clickid, order.id);
        out.sent++;
      } else { save(order, { ...fields, status: 'error' }); out.errors++; }
    } catch (e) {
      save(order, { status: 'error', response: redact(e.message), amount: order.net, tried: true }); out.errors++;
    }
  }
  return out;
}

/** Registro feito à mão (ex.: postback mandado antes de o recurso existir). */
function markManual(orderId, clickid, note = 'lançada à mão') {
  const order = store.get('SELECT * FROM hw_orders WHERE id = ?', orderId);
  if (!order) return false;
  save(order, { status: 'manual', clickid, method: 'manual', amount: order.net, response: note });
  store.run("UPDATE hw_orders SET clickid = ? WHERE id = ? AND (clickid IS NULL OR clickid = '')", clickid, orderId);
  return true;
}

const recent = (limit = 50) => store.all('SELECT * FROM hw_attrib ORDER BY at DESC LIMIT ?', limit);

module.exports = { run, findCheckout, offersFor, postbackBase, markManual, recent, enabled, WINDOW_PAY_MIN, WINDOW_IC_MIN };
