'use strict';
// Pagamentos recusados (aviso ORDER_FAILED do webhook do H&W): gravação sem dados do comprador, relatório, sessão do
// Ao vivo e os campos que só o webhook completo traz (plataforma, kit e data de liberação).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let store; let hwhub; let failedReport; let live; let dir; let today;
let NOW = Date.now(); // trocado no início por meio-dia do dia do painel: o teste não depende da hora em que roda
const at = (minAgo) => new Date(NOW - minAgo * 60000).toISOString();
let seq = 0;
function conv(clickid, type, when, over = {}) {
  store.upsert('rt_conversions', [{
    id: `c${++seq}`, conv_time: when, date: today, type, is_purchase: type === 'Purchase' ? 1 : 0, payout: type === 'Purchase' ? 120 : 0,
    offer_id: 'of_c', offer: over.offer || 'CogniClear - Checkout Novo', clickid, rt_campaign: over.camp || '[CogniClear][CA][1-1-3][BIDCAP][AD01-03-05][20/11]LIA-CA01', rt_campaign_id: '1202',
    rt_adgroup: '[CA][50-65+][H+M]', rt_ad: 'AD03', placement: 'Facebook_Mobile_Feed', country: over.country || 'CA', region: 'Ontario', city: 'Toronto',
    device: 'Samsung', os: over.os || 'Android', browser: 'Chrome', isp: 'Rogers', conn: '', dup: '0',
  }]);
}
/** Aviso do webhook completo do H&W, no formato real (com dados do comprador que o painel não pode guardar na tabela de recusas). */
const failedEvent = (over = {}) => ({
  event: 'ORDER_FAILED', createdAt: over.sent || at(3),
  data: { order: {
    id: over.id || 'fail-1', orderNumber: over.number || 'ORD-261120-02042-WP', status: 'PENDING', paymentPlatform: 'INTERNAL_PAYMENTS', currency: 'USD', type: 'INITIAL', isTest: false,
    paidAt: null, externalCreatedAt: over.created || at(7), createdAt: over.created || at(7), updatedAt: at(7),
    utm: { sub1: over.clickid === undefined ? 'clk_fail' : over.clickid, hcid: 'h1', affid: 'aff_1', fbclid: 'IwSEGREDO', utm_id: '1202', referrer: 'https://www.exemplo-anuncio.com/cc-01/?x=1&email=a@b.c',
      utm_term: '[CA][50-65+][H+M]', utm_source: 'facebook', utm_content: 'AD03', utm_campaign: '[CogniClear][CA][1-1-3][BIDCAP][AD01-03-05][20/11]LIA-CA01' },
    products: [], offers: [], buyLinks: [], commissions: [], values: { totalGross: 0, totalNet: 0, totalFee: 0 },
    customer: { id: 'cus_9', name: 'Maria Compradora', email: 'maria@exemplo.com', phone: '+1 555 0100' },
    affiliate: { code: 'aff_1', user: { name: 'Dono', email: 'dono@exemplo.com' } },
  } },
});
const paidEvent = (over = {}) => ({
  event: 'ORDER_PAID', createdAt: at(1),
  data: { order: {
    id: over.id || 'paid-1', orderNumber: over.number || '140514:off_8697401', status: 'PAID', paymentPlatform: 'BUY_GOODS', currency: 'USD', type: 'INITIAL', isTest: false,
    paidAt: over.paidAt || at(2), externalCreatedAt: over.paidAt || at(2), createdAt: over.paidAt || at(2), updatedAt: at(2),
    utm: { subid1: over.clickid || 'clk_paid', offer: 'off_8697401' },
    products: [{ sku: 'off_8697401', name: over.product || 'PrimeHoney HT', isUpsell: false, quantity: 1, unitPrice: 25000, offerInternalId: 'of-1', affiliateCommission: { valueGross: 24000, valueFee: 0, valueNet: 24000, commissionType: 'CPA' } }],
    offers: [{ code: 'off_8697401', name: 'PrimeHoney HT' }], buyLinks: [{ code: 'bl_1', title: 'PrimeHoney HT - 6 Bottles', cpa: 24000 }],
    commissions: [{ platformRole: 'AFFILIATE', netValue: 24000, daysToRelease: 5, releaseAt: '2026-11-27T13:15:01.476Z', status: 'PENDING' }],
    values: { totalGross: 24000, totalNet: 24000, totalFee: 0 }, customer: { id: 'cus_1', name: 'João Comprador' },
  } },
});

test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-failed-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0' });
  store = require('../server/db');
  hwhub = require('../server/integrations/hwhub');
  failedReport = require('../server/hw-failed');
  live = require('../server/live');
  today = require('../server/util').dateInTz(new Date(), require('../server/timezone').current());
  NOW = Date.parse(today + 'T20:00:00.000Z'); // 12h (ou 13h) em Los Angeles, longe da virada do dia
});
test.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('aviso de falha vira recusa contada, sem pedido e sem dados do comprador', () => {
  conv('clk_fail', 'InitiateCheckout', at(9)); conv('clk_fail', 'AddPaymentInfo', at(5));
  const r = hwhub.receive(failedEvent(), 'webhook');
  assert.equal(r.kind, 'failed'); assert.equal(r.order, null, 'pagamento que falhou não vira pedido');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM hw_orders').n, 0);
  const f = store.get("SELECT * FROM hw_failed WHERE order_id = 'fail-1'");
  assert.equal(f.order_number, 'ORD-261120-02042-WP'); assert.equal(f.clickid, 'clk_fail'); assert.equal(f.platform, 'INTERNAL_PAYMENTS');
  assert.equal(f.product, 'CogniClear', 'sem produto no aviso, vem do nome da campanha'); assert.equal(f.utm_content, 'AD03'); assert.equal(f.utm_id, '1202');
  assert.equal(f.referrer, 'www.exemplo-anuncio.com/cc-01/', 'referência sem parâmetros'); assert.equal(f.date, today); assert.equal(f.tries, 1);
  const dump = JSON.stringify(store.all('SELECT * FROM hw_failed'));
  for (const secret of ['Maria', 'maria@', '555', 'IwSEGREDO', 'email=']) assert.ok(!dump.includes(secret), `não guarda ${secret}`);
  assert.equal(store.get('SELECT result FROM hw_events ORDER BY id DESC LIMIT 1').result, 'recusa:nova');
  // o mesmo pedido avisado de novo não vira outra recusa
  hwhub.receive(failedEvent(), 'webhook');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM hw_failed').n, 1);
  assert.equal(store.get("SELECT tries FROM hw_failed WHERE order_id = 'fail-1'").tries, 2);
  assert.equal(store.get('SELECT result FROM hw_events ORDER BY id DESC LIMIT 1').result, 'recusa:repetida');
});

test('relatório: taxa sobre tentativas com resposta, país pelo clique e quem comprou depois', () => {
  // outra pessoa recusada que tentou de novo e comprou no mesmo clique
  conv('clk_back', 'InitiateCheckout', at(40), { country: 'NZ', os: 'iOS' });
  hwhub.receive(failedEvent({ id: 'fail-2', number: 'ORD-261120-03229-WP', clickid: 'clk_back', sent: at(30), created: at(34) }), 'webhook');
  conv('clk_back', 'Purchase', at(20), { country: 'NZ', os: 'iOS' });
  // uma venda paga do mesmo produto, no mesmo período
  store.upsert('hw_orders', [{ id: 'ok-1', order_number: 'ORD-OK-1', status: 'PAID', paid_at: at(1), created_at: at(1), date: today, product: 'CogniClear 3 Bottles', net: 120, clickid: 'clk_ok', is_test: 0, currency: 'USD' }]);
  conv('clk_ok', 'Purchase', at(1), { country: 'CA' });
  // e uma de outro produto, que nunca avisou falha: não entra na taxa geral
  store.upsert('hw_orders', [{ id: 'ph-1', order_number: 'PH-1', status: 'PAID', paid_at: at(1), created_at: at(1), date: today, product: 'PrimeHoney HT', net: 240, clickid: 'clk_ph', is_test: 0, currency: 'USD' }]);

  const d = failedReport.report({ from: today, to: today });
  assert.ok(d.since); assert.deepEqual(d.products_reporting, ['CogniClear']);
  assert.deepEqual(d.totals, { failed: 2, recovered: 1, lost: 1, paid: 1, attempts: 2, rate: 0.5 });
  const ca = d.by_country.find((g) => g.key === 'CA'); const nz = d.by_country.find((g) => g.key === 'NZ');
  assert.deepEqual([ca.failed, ca.lost, ca.paid, ca.rate], [1, 1, 1, 0.5]);
  assert.deepEqual([nz.failed, nz.recovered, nz.lost, nz.rate], [1, 1, 0, null]);
  assert.deepEqual(d.by_product.map((g) => g.key), ['CogniClear'], 'produto que nunca avisou falha fica de fora');
  const row = d.rows.find((x) => x.order === 'ORD-261120-02042-WP');
  assert.equal(row.country, 'CA'); assert.equal(row.os, 'Android'); assert.equal(row.ad, 'AD03'); assert.equal(row.recovered, false);
  assert.equal(d.rows.find((x) => x.order === 'ORD-261120-03229-WP').recovered, true);
  assert.ok(!JSON.stringify(d).includes('Maria'));
  // período sem recusas: nada, mas continua informando desde quando há avisos
  const empty = failedReport.report({ from: '2026-01-01', to: '2026-01-02' });
  assert.equal(empty.totals.failed, 0); assert.equal(empty.totals.rate, null); assert.ok(empty.since);
});

test('Ao vivo: sessão recusada, recusa seguida de compra e recusa sem clique', () => {
  hwhub.receive(failedEvent({ id: 'fail-3', number: 'ORD-SEM-CLIQUE', clickid: '', sent: at(2) }), 'webhook');
  const f = live.feed({ date: today, now: NOW });
  const s = f.sessions.find((x) => x.id === 'clk_fail');
  assert.equal(s.stage, 'recusado'); assert.equal(s.refusal.number, 'ORD-261120-02042-WP'); assert.equal(s.refusal.recovered, false);
  assert.deepEqual(s.events.map((e) => e.kind), ['ic', 'pay', 'failed']);
  const back = f.sessions.find((x) => x.id === 'clk_back');
  assert.equal(back.stage, 'venda', 'quem comprou depois conta como venda'); assert.equal(back.refusal.recovered, true);
  const solo = f.sessions.find((x) => x.id === 'recusa:fail-3');
  assert.equal(solo.no_click, true); assert.equal(solo.stage, 'recusado'); assert.equal(solo.campaign, '[CogniClear][CA][1-1-3][BIDCAP][AD01-03-05][20/11]LIA-CA01');
  assert.equal(f.funnel.recusados, 1); assert.ok(f.funnel.qualificados >= 1);
  assert.equal(f.kpis.refused, 2, 'com clique e sem clique'); assert.equal(f.kpis.refused_recovered, 1);
  assert.ok(f.kpis.refusal_rate > 0 && f.kpis.refusal_rate < 1);
  assert.ok(f.kpis.ic_qualified >= 2);
});

test('webhook completo traz plataforma, kit e liberação; postback e sincronizador não apagam', () => {
  const r = hwhub.receive(paidEvent(), 'webhook');
  assert.equal(r.kind, 'sale'); assert.equal(r.order.net, 240);
  let o = store.get("SELECT * FROM hw_orders WHERE order_number = '140514:off_8697401'");
  assert.equal(o.platform, 'BUY_GOODS'); assert.equal(o.kit, 'PrimeHoney HT - 6 Bottles'); assert.equal(o.release_at, '2026-11-27T13:15:01.476Z');
  // o postback do mesmo pedido chega 2 s depois, com menos campos
  hwhub.receive({ clickid: 'clk_paid', order_paid_at: at(2), product_sku: 'off_8697401', product_name: 'PrimeHoney HT', order_currency: 'USD', order_payout: 240, order_type: 'UNIQUE', order_status: 'PAID', order_number: '140514:off_8697401', event_type: 'ORDER_COMPLETED' }, 'webhook');
  o = store.get("SELECT * FROM hw_orders WHERE order_number = '140514:off_8697401'");
  assert.equal(store.get("SELECT COUNT(*) AS n FROM hw_orders WHERE order_number = '140514:off_8697401'").n, 1, 'não duplica');
  assert.equal(o.kit, 'PrimeHoney HT - 6 Bottles'); assert.equal(o.platform, 'BUY_GOODS'); assert.equal(o.release_at, '2026-11-27T13:15:01.476Z'); assert.equal(o.net, 240);
  // o sincronizador (telas do H&W) não manda esses campos
  hwhub.ingest({ orders: [{ id: 'paid-1', orderNumber: '140514:off_8697401', status: 'PAID', type: 'INITIAL', currency: 'USD', paidAt: at(2), createdAt: at(2), values: { totalGross: 24000, totalNet: 24000, totalFee: 0 }, products: [{ sku: 'off_8697401', name: 'PrimeHoney HT' }], utm: { subid1: 'clk_paid' } }] });
  o = store.get("SELECT * FROM hw_orders WHERE id = 'paid-1'");
  assert.equal(o.kit, 'PrimeHoney HT - 6 Bottles'); assert.equal(o.release_at, '2026-11-27T13:15:01.476Z');
});

test('horário com fuso do webhook é guardado em UTC, e o que já estava gravado é corrigido', () => {
  hwhub.receive(paidEvent({ id: 'tz-1', number: 'TZ-1', clickid: 'clk_tz', paidAt: '2026-11-20T05:15:01-08:00' }), 'webhook');
  const o = store.get("SELECT paid_at, created_at FROM hw_orders WHERE id = 'tz-1'");
  assert.equal(o.paid_at, '2026-11-20T13:15:01.000Z'); assert.equal(o.created_at, '2026-11-20T13:15:01.000Z');
  store.upsert('hw_orders', [{ id: 'tz-old', order_number: 'TZ-OLD', status: 'PAID', paid_at: '2026-11-19T15:05:33-08:00', created_at: '2026-11-19T15:05:33-08:00', date: '2026-11-19', product: 'PrimeHoney HT', net: 240, clickid: 'y', is_test: 0, currency: 'USD' }]);
  assert.equal(hwhub.normalizeOrderTimes(), 1); assert.equal(hwhub.normalizeOrderTimes(), 0);
  assert.equal(store.get("SELECT paid_at FROM hw_orders WHERE id = 'tz-old'").paid_at, '2026-11-19T23:05:33.000Z');
});

test('previsão de caixa usa a data de liberação informada pelo H&W', () => {
  // relógio real: a previsão só olha pedidos pagos depois da última importação do extrato (feita no teste anterior)
  const payouts = require('../server/payouts'); const { dateInTz } = require('../server/util');
  const now = Date.now(); const paidAt = new Date(now - 30000).toISOString(); const rule = payouts.rule();
  const informed = new Date(now + 2 * 86400000 + 3600000).toISOString();
  const before = payouts.forecast({ now }).schedule.reduce((t, d) => t + d.amount, 0);
  store.upsert('hw_orders', [{ id: 'rel-1', order_number: 'REL-1', status: 'PAID', paid_at: paidAt, created_at: paidAt, date: today, product: 'PrimeHoney HT', net: 777, clickid: 'x', is_test: 0, currency: 'USD', release_at: informed }]);
  store.upsert('hw_orders', [{ id: 'rel-2', order_number: 'REL-2', status: 'PAID', paid_at: paidAt, created_at: paidAt, date: today, product: 'PrimeHoney HT', net: 333, clickid: 'y', is_test: 0, currency: 'USD' }]);
  const fc = payouts.forecast({ now });
  assert.equal(Math.round(fc.schedule.reduce((t, d) => t + d.amount, 0) - before), 1110);
  const day = (date) => fc.schedule.find((d) => d.date === date) || { amount: 0 };
  const informedDay = dateInTz(new Date(informed), rule.timezone); const ruleDay = payouts.releaseDay(Date.parse(paidAt), rule);
  assert.notEqual(informedDay, ruleDay);
  assert.ok(day(informedDay).amount >= 777 && day(informedDay).amount < 1110, 'o pedido com data informada libera no dia que o H&W disse');
  assert.ok(day(ruleDay).amount >= 333, 'o pedido sem data segue a regra de dias úteis');
});

test('pedido que o webhook mandou antes de o painel guardar kit e liberação é completado na carga inicial', () => {
  hwhub.receive(paidEvent({ id: 'ext-1', number: 'EXT-1', clickid: 'clk_ext' }), 'webhook');
  store.run("UPDATE hw_orders SET platform = '', kit = '', release_at = '' WHERE id = 'ext-1'");
  assert.ok(hwhub.backfillOrderExtras() >= 1);
  const o = store.get("SELECT platform, kit, release_at FROM hw_orders WHERE id = 'ext-1'");
  assert.deepEqual([o.platform, o.kit, o.release_at], ['BUY_GOODS', 'PrimeHoney HT - 6 Bottles', '2026-11-27T13:15:01.476Z']);
  assert.equal(hwhub.backfillOrderExtras(), 0, 'segunda vez não muda nada');
});

test('avisos de falha antigos entram pela carga inicial, uma vez só', () => {
  const ev = failedEvent({ id: 'old-1', number: 'ORD-ANTIGO', clickid: 'clk_old' });
  store.run("INSERT INTO hw_events (received_at, source, payload, event, kind, order_id, result) VALUES (?, 'webhook', ?, 'ORDER_FAILED', 'failed', 'old-1', 'ignorado')", at(600), JSON.stringify(ev));
  assert.equal(hwhub.backfillFailed(), 1);
  assert.equal(hwhub.backfillFailed(), 0);
  const f = store.get("SELECT * FROM hw_failed WHERE order_id = 'old-1'");
  assert.equal(f.order_number, 'ORD-ANTIGO'); assert.equal(f.clickid, 'clk_old');
});

test('consulta livre enxerga hw_failed e o conector tem a ferramenta', () => {
  assert.ok(require('../server/sql-policy').TABLES.includes('hw_failed'));
  const { TOOLS } = require('../server/mcp/server');
  const tool = TOOLS.find((t) => t.name === 'pagamentos_recusados');
  assert.ok(tool && tool.readOnly);
  const out = tool.run({ de: today, ate: today });
  assert.equal(out.total.recusados >= 3, true); assert.ok(Array.isArray(out.pedidos)); assert.ok(!JSON.stringify(out).includes('Maria'));
});
