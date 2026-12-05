'use strict';
// Vendas do H&W sem o clique do RedTrack (checkout de terceiros): o painel casa com o checkout e lança no RedTrack.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

let store; let attrib; let rt; let dir; let pbServer; let pbStatus = 200;
const hits = []; // postbacks que o "RedTrack" recebeu
const T0 = Date.parse('2026-10-11T00:39:27.000Z');
const iso = (ms) => new Date(ms).toISOString();
const MIN = 60000;

let convSeq = 0;
function conv(clickid, type, at, offer = 'of_3') {
  store.run('INSERT INTO rt_conversions (id, conv_time, date, type, is_purchase, offer_id, clickid) VALUES (?, ?, ?, ?, ?, ?, ?)',
    `cv${++convSeq}`, iso(at), iso(at).slice(0, 10), type, type === 'Purchase' ? 1 : 0, offer, clickid);
}
function order(id, at, over = {}) {
  store.run('INSERT OR REPLACE INTO hw_orders (id, order_number, status, paid_at, date, sku, product, net, clickid, is_test, currency) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, id, over.status || 'PAID', iso(at), iso(at).slice(0, 10), over.sku ?? 'off_8697401', over.product || 'PrimeHoney HT', over.net ?? 240, over.clickid ?? '', over.is_test ?? 0, 'USD');
}
const attribOf = (id) => store.get('SELECT * FROM hw_attrib WHERE order_id = ?', id);

test.before(async () => {
  pbServer = http.createServer((req, res) => { hits.push(new URL(req.url, 'http://x')); res.writeHead(pbStatus, { 'Content-Type': 'application/json' }); res.end(pbStatus === 200 ? '{"status":1,"message":"OK"}' : '{"error":"x"}'); });
  await new Promise((r) => pbServer.listen(0, '127.0.0.1', r));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-attrib-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0' });
  store = require('../server/db');
  attrib = require('../server/attrib');
  rt = require('../server/integrations/redtrack');
  const pb = `http://127.0.0.1:${pbServer.address().port}/postback`;
  store.upsert('rt_entities', [
    { kind: 'network', id: 'net_hw', title: 'H&W Affiliate', status: 'active', extra: JSON.stringify({ postback_url: pb, clickid: '{sub1}' }), updated_at: iso(T0) },
    { kind: 'offer', id: 'of_2', title: 'PrimeHoney 2 potes - VSL Buygoods', status: '1', extra: JSON.stringify({ program_id: 'net_hw', hw_oid: 'off_8697401' }), updated_at: iso(T0) },
    { kind: 'offer', id: 'of_3', title: 'PrimeHoney 3 potes - VSL Buygoods', status: '1', extra: JSON.stringify({ program_id: 'net_hw', hw_oid: 'off_8697401' }), updated_at: iso(T0) },
    { kind: 'offer', id: 'of_memo', title: 'MemoFlow - VSL', status: '1', extra: JSON.stringify({ program_id: 'net_hw', hw_oid: 'off_1511530' }), updated_at: iso(T0) },
    { kind: 'offer', id: 'of_cardio', title: 'CardioFlush - VSL', status: '1', extra: JSON.stringify({ program_id: 'net_hw' }), updated_at: iso(T0) },
  ]);
  store.setSetting('hwhub.auto_postback_since', iso(T0 - 60 * MIN));
});
test.after(async () => { await new Promise((r) => pbServer.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('código da oferta do H&W no link: subid5 (BuyGoods) e hid (checkout do H&W)', () => {
  assert.equal(rt.hwOfferCode('https://buygoods.com/secure/checkout.html?account_id=10001&aff_id=99&&subid5=b2lkPW9mZl84Njk3NDAxJmFpZD1hZmZfMjIzOTE1MyZ1aWQ9YmxfMTA0NjE5MQ%3D%3D&sub1={clickid}&subid={clickid}'), 'off_8697401');
  assert.equal(rt.hwOfferCode('https://order.wealthpay.io/checkoutdemo02?hid=b2lkPW9mZl8xNTExNTMwJmFpZD1hZmZfMjIzOTE1MyZ1aWQ9YmxfMTc0MDA0Ng%3D%3D&affid=aff_2239153&sub1={clickid}'), 'off_1511530');
  assert.equal(rt.hwOfferCode('https://www.jvzoo.com/b/118161/450941/99?aid=3644009&tid={clickid}'), '');
  assert.equal(rt.hwOfferCode('não é url'), '');
});

test('casa pelo pagamento no checkout e lança a compra no RedTrack uma vez só', async () => {
  // a compradora: início do checkout 3 min antes, pagamento 7 s antes; outra pessoa começou um checkout 40 min antes
  conv('clk_buyer', 'InitiateCheckout', T0 - 3 * MIN); conv('clk_buyer', 'AddPaymentInfo', T0 - 7000);
  conv('clk_other', 'InitiateCheckout', T0 - 40 * MIN, 'of_2');
  order('124418:off_8697401', T0);
  const r = await attrib.run({ now: T0 + 5 * MIN });
  assert.equal(r.sent, 1, JSON.stringify(r));
  assert.equal(hits.length, 1);
  assert.equal(hits[0].pathname, '/postback'); assert.equal(hits[0].searchParams.get('clickid'), 'clk_buyer');
  assert.equal(hits[0].searchParams.get('sum'), '240.00'); assert.equal(hits[0].searchParams.get('type'), 'Purchase');
  const a = attribOf('124418:off_8697401');
  assert.equal(a.status, 'sent'); assert.equal(a.method, 'checkout_pagamento'); assert.equal(a.gap_s, 7); assert.equal(a.tries, 1);
  assert.equal(store.get('SELECT clickid FROM hw_orders WHERE id = ?', '124418:off_8697401').clickid, 'clk_buyer', 'o pedido fica com o clique');
  await attrib.run({ now: T0 + 20 * MIN });
  assert.equal(hits.length, 1, 'não lança de novo');
});

test('upsell da BuyGoods (mesmo número de pedido) vai no clique da venda principal', async () => {
  order('124418:off_up01', T0 + 2 * MIN, { sku: 'off_up01', product: 'PrimeHoney Upsell', net: 90 });
  const before = hits.length;
  await attrib.run({ now: T0 + 6 * MIN });
  assert.equal(hits.length, before + 1);
  assert.equal(hits.at(-1).searchParams.get('clickid'), 'clk_buyer'); assert.equal(hits.at(-1).searchParams.get('sum'), '90.00');
  assert.equal(attribOf('124418:off_up01').method, 'mesmo_pedido');
});

test('dois checkouts quase juntos: não lança, marca como ambíguo', async () => {
  const t = T0 + 60 * MIN;
  conv('clk_a', 'AddPaymentInfo', t - 50 * 1000); conv('clk_b', 'AddPaymentInfo', t - 80 * 1000);
  order('124500:off_8697401', t);
  const before = hits.length;
  const r = await attrib.run({ now: t + 5 * MIN });
  assert.equal(r.ambiguous, 1); assert.equal(hits.length, before);
  const a = attribOf('124500:off_8697401');
  assert.equal(a.status, 'ambiguous'); assert.equal(a.candidates, 2);
});

test('clique que já tem compra não recebe outra; sem checkout fica aguardando e casa quando o evento chega', async () => {
  const t = T0 + 120 * MIN;
  // clk_done comprou num pedido anterior (já registrado): nem a compra nem o checkout dele servem para esta venda
  conv('clk_done', 'AddPaymentInfo', t - 30 * 1000); conv('clk_done', 'Purchase', t + 1000);
  order('124599:off_8697401', t - 10 * MIN); attrib.markManual('124599:off_8697401', 'clk_done');
  order('124600:off_8697401', t);
  const before = hits.length;
  await attrib.run({ now: t + 3 * MIN });
  assert.equal(hits.length, before); assert.equal(attribOf('124600:off_8697401').status, 'waiting');
  // o checkout desta venda chega na sincronização seguinte (por um clique de outra oferta do mesmo produto)
  conv('clk_late', 'AddPaymentInfo', t - 15 * 1000, 'of_2');
  await attrib.run({ now: t + 18 * MIN });
  assert.equal(hits.length, before + 1); assert.equal(hits.at(-1).searchParams.get('clickid'), 'clk_late');
  assert.equal(attribOf('124600:off_8697401').status, 'sent');
});

test('só usa ofertas do mesmo produto; pelo nome quando o link não tem o código do H&W', async () => {
  const t = T0 + 180 * MIN;
  conv('clk_memo', 'AddPaymentInfo', t - 20 * 1000, 'of_memo'); // checkout de outro produto, na mesma hora
  order('124700:off_8697401', t);
  conv('clk_cardio', 'AddPaymentInfo', t - 40 * 1000, 'of_cardio');
  order('CF-1', t, { sku: 'CFX99', product: 'CardioFlush 6 Bottles', net: 120 });
  const before = hits.length;
  await attrib.run({ now: t + 4 * MIN });
  assert.equal(attribOf('124700:off_8697401').status, 'waiting', 'checkout do MemoFlow não serve para venda do PrimeHoney');
  assert.equal(attribOf('CF-1').status, 'sent'); assert.equal(hits.length, before + 1); assert.equal(hits.at(-1).searchParams.get('clickid'), 'clk_cardio');
});

test('RedTrack fora do ar: fica com erro e tenta de novo; vendas antigas, de teste ou com clique são ignoradas', async () => {
  const t = T0 + 240 * MIN;
  conv('clk_err', 'AddPaymentInfo', t - 10 * 1000);
  order('124800:off_8697401', t);
  pbStatus = 500;
  await attrib.run({ now: t + 2 * MIN });
  assert.equal(attribOf('124800:off_8697401').status, 'error');
  pbStatus = 200;
  await attrib.run({ now: t + 17 * MIN });
  assert.equal(attribOf('124800:off_8697401').status, 'sent'); assert.equal(attribOf('124800:off_8697401').tries, 2);
  order('OLD-1', T0 - 3 * 60 * MIN); order('TEST-1', t, { is_test: 1 }); order('CLICK-1', t, { clickid: 'tem_clique' });
  conv('tem_clique', 'Purchase', t + 2000); // a venda veio com o clique e o H&W já lançou a compra
  const before = hits.length;
  await attrib.run({ now: t + 20 * MIN });
  for (const id of ['OLD-1', 'TEST-1']) assert.equal(attribOf(id), undefined, id);
  assert.equal(attribOf('CLICK-1').status, 'hw'); assert.equal(hits.length, before, 'compra que o H&W lançou não é lançada de novo');
});

test('venda que veio com o clique (subid1): espera a compra do H&W e só lança se ela não chegar em 4 min', async () => {
  const t = T0 + 360 * MIN;
  order('HW-1', t, { clickid: 'clk_hw_ok_01' }); conv('clk_hw_ok_01', 'Purchase', t + 3000);
  order('HW-2', t, { clickid: 'clk_hw_miss1' });
  order('HW-3', t + 90 * 1000, { clickid: 'clk_hw_new01' }); // paga há 30 s: ainda não olha
  order('HW-4', t, { clickid: '{{subid1}}' }); // o H&W mandou o nome do campo: não é clique
  const before = hits.length;
  await attrib.run({ now: t + 2 * MIN });
  assert.equal(attribOf('HW-1').status, 'hw'); assert.equal(attribOf('HW-1').method, 'postback_hw');
  assert.equal(attribOf('HW-2').status, 'waiting'); assert.equal(attribOf('HW-3'), undefined);
  assert.notEqual(attribOf('HW-4').clickid, '{{subid1}}');
  assert.equal(hits.length, before, 'nada lançado antes de 4 min');
  await attrib.run({ now: t + 5 * MIN });
  assert.equal(attribOf('HW-2').status, 'sent'); assert.equal(attribOf('HW-2').method, 'clique_do_pedido');
  assert.equal(hits.at(-1).searchParams.get('clickid'), 'clk_hw_miss1');
  assert.equal(attribOf('HW-1').status, 'hw', 'continua só anotada');
  assert.ok(!hits.slice(before).some((u) => u.searchParams.get('clickid') === 'clk_hw_ok_01'));
});

test('venda sem clique cuja compra o H&W já lançou: anota o clique dela e não lança em outro checkout', async () => {
  const t = T0 + 420 * MIN;
  conv('clk_x_pay', 'AddPaymentInfo', t - 40 * 1000); conv('clk_x_pay', 'Purchase', t + 4000);
  conv('clk_x_other', 'AddPaymentInfo', t - 70 * 1000); // outra pessoa no checkout na mesma hora
  order('125000:off_8697401', t);
  const before = hits.length;
  const r = await attrib.run({ now: t + 3 * MIN });
  assert.equal(r.hw >= 1, true, JSON.stringify(r));
  const a = attribOf('125000:off_8697401');
  assert.equal(a.status, 'hw'); assert.equal(a.clickid, 'clk_x_pay'); assert.equal(a.gap_s, -4);
  assert.equal(store.get('SELECT clickid FROM hw_orders WHERE id = ?', '125000:off_8697401').clickid, 'clk_x_pay');
  assert.ok(!hits.slice(before).some((u) => ['clk_x_pay', 'clk_x_other'].includes(u.searchParams.get('clickid'))), 'não lança no checkout da outra pessoa nem repete a do H&W');
});

test('aviso do H&W com o clique no subid1 (BuyGoods)', () => {
  const hw = require('../server/integrations/hwhub');
  const row = hw.flatRow({ order_number: '124700:off_8697401', order_status: 'PAID', order_payout: 240, sub1: '{{sub1}}', subid1: '6144cc75c6f800ab2b25d321' }, iso(T0), 'America/Los_Angeles');
  assert.equal(row.clickid, '6144cc75c6f800ab2b25d321');
  assert.equal(hw.orderRow({ id: 'x', utm: { subid1: '6144cc75c6f800ab2b25d321' } }, iso(T0), 'America/Los_Angeles').clickid, '6144cc75c6f800ab2b25d321');
});

test('desligado nas configurações: não faz nada; registro manual marca a venda', async () => {
  const t = T0 + 300 * MIN;
  conv('clk_off', 'AddPaymentInfo', t - 10 * 1000);
  order('124900:off_8697401', t);
  store.setSetting('hwhub.auto_postback', false);
  const before = hits.length;
  const r = await attrib.run({ now: t + 2 * MIN });
  assert.equal(r.checked, 0); assert.equal(hits.length, before);
  store.setSetting('hwhub.auto_postback', true);
  assert.equal(attrib.markManual('124900:off_8697401', 'clk_manual'), true);
  assert.equal(attribOf('124900:off_8697401').status, 'manual');
  await attrib.run({ now: t + 4 * MIN });
  assert.equal(hits.length, before, 'venda lançada à mão não é lançada de novo');
});
