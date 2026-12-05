'use strict';
// Aviso direto da Everflow: postback para o painel (venda e eventos), pelo servidor HTTP de verdade.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let store; let direct; let dir; let server; let base;
const queued = () => store.all("SELECT key FROM push_queue WHERE key LIKE 'sale:%' ORDER BY key").map((r) => r.key);
const hit = (pathname) => fetch(base + pathname).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-everflow-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0' });
  store = require('../server/db');
  direct = require('../server/direct-sales');
  store.setSetting('notify.enabled', true);
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { try { server.close(); } catch { /* já fechado */ } store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('endereços prontos trazem a chave e as macros; chave errada é recusada', async () => {
  const u = direct.postbackUrls('https://painel.exemplo');
  assert.match(u.sale, /^https:\/\/painel\.exemplo\/hooks\/everflow\/[\w-]{20,}\?kind=sale&payout=\{payout_amount\}/); assert.match(u.sale, /clickid=\{sub2\}/);
  assert.match(u.event, /kind=event&event=\{event_name\}/);
  assert.equal((await hit('/hooks/everflow/chave-errada-000000000000?kind=sale&clickid=abcdefgh1234')).status, 403);
  assert.equal(store.all('SELECT 1 FROM direct_events').length, 0);
});

test('venda avisa na hora, uma vez; repetição e a compra lida depois no RedTrack não avisam de novo', async () => {
  const t = direct.postbackToken();
  store.upsert('rt_conversions', [{ id: 'ic1', conv_time: new Date().toISOString(), date: '2026-11-27', type: 'InitiateCheckout', is_purchase: 0, network: 'Everflow', offer: 'Neurotamine - 6 BOTTLES', clickid: 'clickSALE0001', rt_campaign: '[Neurotamine][USA]CA07' }]);
  const url = `/hooks/everflow/${t}?kind=sale&payout=245&currency=USD&clickid=clickSALE0001&tid=tx1&cid=conv1&offer_id=1247&offer=Neurotamine%20VSL%20-%20US&order=ORD9&country=us&os=iOS&ts=1`;
  const a = await hit(url); assert.equal(a.status, 200); assert.equal(a.body.ok, true);
  const row = store.get("SELECT * FROM direct_events WHERE kind = 'sale'");
  assert.equal(row.payout, 245); assert.equal(row.clickid, 'clickSALE0001'); assert.equal(row.country, 'US'); assert.equal(row.order_id, 'ORD9'); assert.equal(row.offer, 'Neurotamine VSL - US');
  assert.deepEqual(queued(), ['sale:everflow:sale:conv1']);
  const msg = JSON.parse(store.get("SELECT message FROM push_queue WHERE key = 'sale:everflow:sale:conv1'").message); assert.match(msg.title + msg.body, /245/);
  await hit(url); assert.equal(store.all("SELECT 1 FROM direct_events WHERE kind = 'sale'").length, 1); assert.equal(queued().length, 1, 'repetição não avisa');
  // a mesma compra chega depois pela leitura do RedTrack
  store.upsert('rt_conversions', [{ id: 'p1', conv_time: new Date().toISOString(), date: row.date, type: 'Purchase', is_purchase: 1, payout: 245, network: 'Everflow', offer: 'Neurotamine - 6 BOTTLES', clickid: 'clickSALE0001' }]);
  assert.equal(direct.notifyNew(), 0); assert.equal(queued().length, 1);
  assert.deepEqual(direct.dayTotals(row.date), { count: 1, net: 245 }, 'não soma a mesma venda duas vezes');
});

test('o contrário: compra já avisada pelo RedTrack não avisa de novo quando o postback chega; evento só registra', async () => {
  const t = direct.postbackToken();
  store.upsert('rt_conversions', [{ id: 'p2', conv_time: new Date().toISOString(), date: '2026-11-27', type: 'Purchase', is_purchase: 1, payout: 245, network: 'Everflow', offer: 'Neurotamine - 3 BOTTLES', clickid: 'clickSALE0002' }]);
  assert.equal(direct.notifyNew(), 1);
  await hit(`/hooks/everflow/${t}?kind=sale&payout=245&clickid=clickSALE0002&cid=conv2`);
  assert.equal(queued().length, 2); assert.ok(!queued().includes('sale:everflow:sale:conv2'));
  const e = await hit(`/hooks/everflow/${t}?kind=event&event=Initiate%20Checkout&clickid=clickEVT00001&cid=ev1&payout={payout_amount}&order={order_id}`);
  assert.equal(e.status, 200);
  const ev = store.get("SELECT * FROM direct_events WHERE kind = 'event'"); assert.equal(ev.event, 'Initiate Checkout'); assert.equal(ev.payout, 0); assert.equal(ev.order_id, '', 'macro não preenchida fica vazia');
  assert.equal(queued().length, 2, 'evento não é venda');
  assert.equal((await hit(`/hooks/everflow/${t}?kind=sale`)).body.ok, false, 'sem identificador não grava');
});

test('tela Everflow: vendas juntam o aviso direto e a compra do RedTrack pelo clique; checkouts contam uma vez por pessoa', () => {
  const day = store.get("SELECT date FROM direct_events WHERE kind = 'sale' LIMIT 1").date;
  store.run('UPDATE rt_conversions SET date = ?', day);
  const r = direct.report({ from: day, to: day });
  assert.equal(r.totals.sales, 2); assert.equal(r.totals.payout, 490);
  const a = r.sales.find((s) => s.clickid === 'clickSALE0001'); assert.equal(a.via, 'Everflow e RedTrack'); assert.equal(a.kit, '6 potes'); assert.equal(a.order, 'ORD9'); assert.equal(a.product, 'Neurotamine');
  assert.equal(r.sales.find((s) => s.clickid === 'clickSALE0002').kit, '3 potes');
  assert.equal(r.totals.checkouts, 2, 'um do RedTrack (clique da venda 1) e um avisado só pela Everflow');
  assert.equal(r.checkouts.find((c) => c.clickid === 'clickSALE0001').bought, true);
  assert.deepEqual(r.by_kit.map((k) => k.label).sort(), ['3 potes', '6 potes']);
  assert.equal(direct.report({ from: '2020-01-01', to: '2020-01-02' }).totals.sales, 0);
});
