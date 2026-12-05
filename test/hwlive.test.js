'use strict';
// Vendas do H&W em tempo real (webhook/postback), notificações push do painel e a comparação H&W × RedTrack.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

let base; let server; let store; let dir; let push; let hwhub; let notify; let pushSvc; let hook;
const received = []; // o que o "serviço de push" simulado recebeu
let pushStatus = 201;
let failTimes = 0; // quantas das próximas entregas o serviço de push recusa com 503 (falha passageira)

const j = async (method, p, body, headers = {}) => {
  const res = await fetch(base + p, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};
const b64u = (b) => Buffer.from(b).toString('base64url');
const hkdf = (salt, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));

/** O lado do aparelho: decifra uma mensagem aes128gcm (RFC 8291) — implementação independente da do painel. */
function decrypt(body, ua, authSecret) {
  const salt = body.subarray(0, 16); const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen); const data = body.subarray(21 + idlen);
  const shared = ua.computeSecret(asPublic);
  const ikm = hkdf(authSecret, shared, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]), 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, 'último registro termina com o delimitador 0x02');
  return plain.subarray(0, plain.length - 1).toString('utf8');
}
function device() {
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ua, auth, keys: { p256dh: b64u(ua.getPublicKey()), auth: b64u(auth) } };
}
const waitFor = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 20)); } return false; };

const order = (over = {}) => ({
  id: 'ord_1', orderNumber: 'HW-1001', status: 'PAID', type: 'INITIAL', currency: 'USD', isTest: false,
  paidAt: new Date().toISOString(), createdAt: new Date().toISOString(),
  values: { totalGross: 12900, totalNet: 9700, totalFee: 3200 }, customer: { name: 'Fulano' },
  products: [{ sku: 'CF1', name: 'CardioFlush', isUpsell: false, offerInternalId: 'of1', affiliateCommission: { valueGross: 12900, valueNet: 9700, valueFee: 3200, commissionType: 'CPA' } }],
  utm: { sub1: 'click-abc', utm_campaign: '[Cardio][ABO][1-1-1][V1]CA01' }, ...over,
});

test.before(async () => {
  pushSvc = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      const st = failTimes > 0 ? (failTimes--, 503) : pushStatus;
      res.writeHead(st); res.end(st === 201 ? '' : '{"reason":"Unregistered"}');
    });
  });
  await new Promise((r) => pushSvc.listen(0, '127.0.0.1', r));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-hw-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', PUSH_TEST_HOST: `127.0.0.1:${pushSvc.address().port}`, PUSH_RETRY_MS: '30,30' });
  store = require('../server/db');
  push = require('../server/push'); hwhub = require('../server/integrations/hwhub'); notify = require('../server/notify');
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  hook = `/hooks/hwhub/${hwhub.webhookToken()}`;
});
test.after(async () => { await new Promise((r) => server.close(r)); await new Promise((r) => pushSvc.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('cifra do push bate com o exemplo oficial da RFC 8291', () => {
  // Apêndice A da RFC 8291: mesmas chaves e mesmo salt têm de dar exatamente a mesma mensagem.
  const local = crypto.createECDH('prime256v1');
  local.setPrivateKey(Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'));
  const out = push.encrypt('When I grow up, I want to be a watermelon', {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }, { localKey: local, salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url') });
  assert.equal(b64u(out), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('cifra: o aparelho consegue ler; chave errada não lê', () => {
  const d = device();
  const text = JSON.stringify({ title: 'Venda aprovada!', body: 'Comissão: US$ 97,00 · ação' });
  assert.equal(decrypt(push.encrypt(text, d.keys), d.ua, d.auth), text);
  assert.throws(() => decrypt(push.encrypt(text, d.keys), d.ua, crypto.randomBytes(16)));
  assert.throws(() => push.encrypt('x', { p256dh: 'AAAA', auth: d.keys.auth }), /inválidas/);
});

test('VAPID: assinatura ES256 válida, para a origem do serviço de push', () => {
  const header = push.vapidHeader('https://web.push.apple.com/abc/def');
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
  assert.ok(m, header);
  const claims = JSON.parse(Buffer.from(m[2], 'base64url').toString());
  assert.equal(claims.aud, 'https://web.push.apple.com'); assert.ok(claims.exp > Date.now() / 1000 && claims.exp < Date.now() / 1000 + 86400); assert.match(claims.sub, /^https:\/\//);
  const raw = Buffer.from(m[4], 'base64url'); assert.equal(raw.length, 65); assert.equal(m[4], push.vapid().publicKey);
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(raw.subarray(1, 33)), y: b64u(raw.subarray(33)) }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url')));
});

test('só serviços de push conhecidos são aceitos como endereço de entrega', async () => {
  assert.ok(push.endpointAllowed('https://web.push.apple.com/QAbc')); assert.ok(push.endpointAllowed('https://fcm.googleapis.com/fcm/send/x'));
  assert.ok(!push.endpointAllowed('https://evil.example/push')); assert.ok(!push.endpointAllowed('http://web.push.apple.com/x')); assert.ok(!push.endpointAllowed('https://push.apple.com.evil.io/x'));
  const d = device();
  const r = await j('POST', '/api/push/subscribe', { subscription: { endpoint: 'https://evil.example/push', keys: d.keys } });
  assert.equal(r.status, 400);
});

test('webhook: token errado é recusado; venda paga entra, notifica uma vez e aparece na comparação', async () => {
  const d = device();
  const endpoint = `http://${process.env.PUSH_TEST_HOST}/push/iphone`;
  const sub = await j('POST', '/api/push/subscribe', { subscription: { endpoint, keys: d.keys } }, { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Version/17.5 Mobile/15E148 Safari/604.1' });
  assert.equal(sub.status, 200);
  assert.equal((await j('POST', '/hooks/hwhub/token-errado-000000000000', order())).status, 403);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM hw_orders').n, 0);

  received.length = 0;
  const r = await j('POST', hook, { event: 'order.paid', data: order() });
  assert.equal(r.status, 200); assert.deepEqual(r.data, { ok: true });
  const row = store.get("SELECT * FROM hw_orders WHERE id = 'ord_1'");
  assert.equal(row.status, 'PAID'); assert.equal(row.net, 97); assert.equal(row.clickid, 'click-abc'); assert.equal(row.product, 'CardioFlush');
  assert.ok(await waitFor(() => received.length === 1), 'o aviso chegou ao serviço de push');
  const got = received[0];
  assert.equal(got.url, '/push/iphone'); assert.equal(got.headers['content-encoding'], 'aes128gcm'); assert.match(got.headers.authorization, /^vapid t=/); assert.equal(got.headers.urgency, 'high');
  const msg = JSON.parse(decrypt(got.body, d.ua, d.auth));
  // texto padrão: simples, igual ao do Pushcut
  assert.equal(msg.title, 'Venda Aprovada!');
  assert.equal(msg.body, 'Valor: USD $97.00');

  // O H&W repete o evento (e o postback pode estar ligado junto): nada de notificação em dobro.
  await j('POST', hook, { event: 'order.paid', data: order() });
  await j('GET', `${hook}?order_id=ord_1&status=paid&commission=97.00`);
  await new Promise((res) => setTimeout(res, 150));
  assert.equal(received.length, 1);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM hw_orders').n, 1);

  const p = await j('GET', '/api/push');
  assert.equal(p.data.devices.length, 1); assert.equal(p.data.devices[0].label, 'iPhone · Safari'); assert.ok(p.data.devices[0].last_ok); assert.equal(p.data.recent[0].sent, 1);
  const hw = await j('GET', '/api/hwhub');
  assert.equal(hw.data.events.length, 3); assert.equal(hw.data.events[2].kind, 'sale'); assert.ok(hw.data.last_event);
  const today = hw.data.compare.rows[0];
  assert.equal(today.hw_count, 1); assert.equal(today.hw_revenue, 97); assert.equal(today.rt_count, 0); assert.equal(today.diff_count, 1);
});

test('pedido pendente não notifica; quando é pago, notifica; reembolso avisa e mantém a data', async () => {
  received.length = 0;
  await j('POST', hook, { event: 'Pedido pendente', order: order({ id: 'ord_2', orderNumber: 'HW-1002', status: 'PENDING', paidAt: null }) });
  await new Promise((res) => setTimeout(res, 120));
  assert.equal(received.length, 0);
  assert.equal(store.get("SELECT status FROM hw_orders WHERE id = 'ord_2'").status, 'PENDING');
  await j('POST', hook, { event: 'Pedido pago', order: order({ id: 'ord_2', orderNumber: 'HW-1002' }) });
  assert.ok(await waitFor(() => received.length === 1));
  const paid = store.get("SELECT * FROM hw_orders WHERE id = 'ord_2'");
  assert.equal(paid.status, 'PAID');
  // evento atrasado de "pendente" não desfaz o pagamento
  await j('POST', hook, { event: 'Pedido pendente', order: order({ id: 'ord_2', orderNumber: 'HW-1002', status: 'PENDING', paidAt: null }) });
  assert.equal(store.get("SELECT status FROM hw_orders WHERE id = 'ord_2'").status, 'PAID');
  // reembolso: evento parcial (só id e status)
  await j('POST', hook, { event: 'order.refunded', data: { id: 'ord_2', status: 'REFUNDED' } });
  assert.ok(await waitFor(() => received.length === 2));
  const ref = store.get("SELECT * FROM hw_orders WHERE id = 'ord_2'");
  assert.equal(ref.status, 'REFUNDED'); assert.equal(ref.net, 97); assert.equal(ref.date, paid.date); assert.equal(ref.product, 'CardioFlush');
});

test('postback por querystring (campos soltos) vira pedido; upsell e renovação são reconhecidos', async () => {
  received.length = 0;
  const r = await j('GET', `${hook}?order_id=PB-77&commission=49,90&product=MemoFlow&sub1=click-xyz&currency=usd`);
  assert.equal(r.status, 200);
  const row = store.get("SELECT * FROM hw_orders WHERE id = 'PB-77'");
  assert.equal(row.status, 'PAID'); assert.equal(row.net, 49.9); assert.equal(row.product, 'MemoFlow'); assert.equal(row.clickid, 'click-xyz'); assert.equal(row.currency, 'USD');
  assert.ok(await waitFor(() => received.length === 1));
  assert.equal(hwhub.classify('Pedido de upsell', { status: 'PAID' }), 'upsell');
  assert.equal(hwhub.classify('Renovação de assinatura', { status: 'PAID' }), 'renewal');
  assert.equal(hwhub.classify('Assinatura criada', { status: '' }), 'other');
  assert.equal(hwhub.classify('Assinatura cancelada', {}), 'cancel');
  assert.equal(hwhub.classify('Falha no pagamento', { status: 'FAILED' }), 'failed');
  assert.equal(hwhub.classify('Pedido concluído', { status: '' }), 'sale');
  assert.equal(hwhub.classify('', { status: 'PAID', type: 'RECURRING' }), 'renewal');
  assert.equal(hwhub.classify('order.paid', { status: 'PENDING' }), 'other');
  // corpo que não é JSON nem formulário não derruba nada
  const raw = await fetch(base + hook, { method: 'POST', body: 'ping' });
  assert.equal(raw.status, 200);
  assert.equal((await fetch(base + hook, { method: 'DELETE' })).status, 405);
});

test('pacote real do H&W (ORDER_PAID): vira venda, não guarda dados pessoais; carrinho abandonado não vira pedido', async () => {
  received.length = 0;
  const pkg = { id: 'evt-1', event: 'ORDER_PAID', createdAt: new Date().toISOString(), data: { order: order({ id: 'ord_real', orderNumber: 'ORD-261007-0001',
    card: { bin: '411111', last4: '1111', brand: 'visa' }, shippingAddress: { street: 'Rua Exemplo, 123', city: 'Cidade' }, billingAddress: { street: 'Rua Exemplo, 123' },
    customer: { id: 'c1', name: 'Fulana', email: 'fulana@example.com', phone: '+15550100' }, transactions: [{ id: 't1', card: { last4: '1111' } }] }) } };
  assert.equal((await j('POST', hook, pkg)).status, 200);
  const row = store.get("SELECT * FROM hw_orders WHERE id = 'ord_real'");
  assert.equal(row.status, 'PAID'); assert.equal(row.net, 97); assert.equal(row.order_number, 'ORD-261007-0001');
  const ev = store.get("SELECT * FROM hw_events WHERE order_id = 'ord_real'");
  assert.equal(ev.event, 'ORDER_PAID'); assert.equal(ev.kind, 'sale');
  assert.ok(!/Rua Exemplo|411111|fulana@example|15550100/.test(ev.payload), 'endereço, cartão e contato não ficam guardados');
  assert.match(ev.payload, /ORD-261007-0001/);
  assert.ok(await waitFor(() => received.length === 1));
  // upsell: o mesmo pedido volta com valor maior; o aviso fala só do que entrou a mais
  const up = order({ id: 'ord_real', orderNumber: 'ORD-261007-0001', values: { totalGross: 20000, totalNet: 14700, totalFee: 0 } });
  await j('POST', hook, { event: 'ORDER_UPSELL', data: { order: up } });
  assert.ok(await waitFor(() => received.length === 2));
  assert.equal(store.get("SELECT net FROM hw_orders WHERE id = 'ord_real'").net, 147);
  assert.match(store.get('SELECT title, body FROM push_log ORDER BY id DESC LIMIT 1').body, /^Valor: USD \$50\.00$/);
  // carrinho abandonado / falha de pagamento: ficam no registro, não viram pedido nem aviso
  const before = store.get('SELECT COUNT(*) AS n FROM hw_orders').n;
  await j('POST', hook, { event: 'CART_ABANDONED', data: { cart: { id: 'cart-9', totalAmount: 99, customer: { name: 'X', email: 'x@example.com' } } } });
  await j('POST', hook, { event: 'PAYMENT_FAILED', data: { order: order({ id: 'ord_fail', orderNumber: 'ORD-F', status: 'FAILED', paidAt: null }) } });
  assert.equal(store.get('SELECT COUNT(*) AS n FROM hw_orders').n, before);
  assert.equal(store.get("SELECT kind FROM hw_events WHERE event = 'CART_ABANDONED'").kind, 'other');
  await new Promise((res) => setTimeout(res, 120));
  assert.equal(received.length, 2);
});

test('aviso de upsell do H&W com a mesma comissão: uma notificação só, como Venda, em qualquer ordem de chegada', async () => {
  received.length = 0;
  const logs = () => store.all("SELECT kind, title FROM push_log WHERE body LIKE '%' ORDER BY id");
  const start = logs().length;
  const flat = (event, n) => ({ event_type: event, order_number: n, order_status: 'PAID', order_payout: 120, order_currency: 'USD', product_sku: 'CGNC03FE', product_name: 'CogniClear 3 Bottles',
    order_type: 'UNIQUE', order_paid_at: new Date().toISOString(), order_created_at: new Date().toISOString(), sub1: 'click-' + n });
  // 1) o upsell chega ANTES do pedido concluído (acontece em 1 de cada 3 pedidos reais)
  assert.equal((await j('POST', hook, flat('ORDER_UPSELL', 'ORD-UP-1'))).status, 200);
  assert.equal((await j('POST', hook, flat('ORDER_COMPLETED', 'ORD-UP-1'))).status, 200);
  assert.ok(await waitFor(() => received.length === 1), 'a venda avisa uma vez');
  let mine = logs().slice(start);
  assert.equal(mine.length, 1); assert.equal(mine[0].kind, 'sale'); assert.ok(!/upsell/i.test(mine[0].title), mine[0].title);
  // 2) o pedido concluído chega primeiro e o upsell depois, com o mesmo valor; e de novo minutos depois
  assert.equal((await j('POST', hook, flat('ORDER_COMPLETED', 'ORD-UP-2'))).status, 200);
  assert.equal((await j('POST', hook, flat('ORDER_UPSELL', 'ORD-UP-2'))).status, 200);
  assert.equal((await j('POST', hook, flat('ORDER_UPSELL', 'ORD-UP-2'))).status, 200);
  assert.ok(await waitFor(() => received.length === 2));
  await new Promise((res) => setTimeout(res, 150));
  assert.equal(received.length, 2, 'upsell sem comissão a mais não avisa');
  mine = logs().slice(start);
  assert.deepEqual(mine.map((x) => x.kind), ['sale', 'sale']);
  // um pedido só de cada, com a comissão da venda
  assert.equal(store.get("SELECT COUNT(*) AS n, SUM(net) AS net FROM hw_orders WHERE order_number LIKE 'ORD-UP-%'").n, 2);
  assert.equal(store.get("SELECT SUM(net) AS net FROM hw_orders WHERE order_number LIKE 'ORD-UP-%'").net, 240);
  // 3) upsell de verdade: o mesmo pedido volta com comissão maior e avisa só a diferença, como Upsell
  assert.equal((await j('POST', hook, { ...flat('ORDER_UPSELL', 'ORD-UP-2'), order_payout: 150 })).status, 200);
  assert.ok(await waitFor(() => received.length === 3));
  const last = store.get('SELECT kind, title, body FROM push_log ORDER BY id DESC LIMIT 1');
  assert.equal(last.kind, 'upsell'); assert.match(last.title, /^Upsell · /); assert.match(last.body, /30\.00/);
  // com Venda desligada, o upsell que chega primeiro não avisa (ele é a venda)
  await j('PUT', '/api/settings', { settings: { 'notify.kinds': { sale: false } } });
  assert.equal((await j('POST', hook, flat('ORDER_UPSELL', 'ORD-UP-3'))).status, 200);
  await new Promise((res) => setTimeout(res, 150));
  assert.equal(received.length, 3);
  await j('PUT', '/api/settings', { settings: { 'notify.kinds': { sale: true } } });
});

test('texto personalizado e tipos desligados são respeitados; teste manual envia', async () => {
  received.length = 0;
  const d = device();
  await j('POST', '/api/push/subscribe', { subscription: { endpoint: `http://${process.env.PUSH_TEST_HOST}/push/pc`, keys: d.keys } }, { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36' });
  const put = await j('PUT', '/api/settings', { settings: { 'notify.title': '{tipo} de {valor}', 'notify.body': '{produto} · pedido {pedido}', 'notify.kinds': { refund: false } } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.deepEqual(store.getSetting('notify.kinds'), { sale: true, upsell: true, renewal: true, refund: false });
  await j('POST', hook, { event: 'Pedido de upsell', order: order({ id: 'ord_3', orderNumber: 'HW-1003' }) });
  assert.ok(await waitFor(() => received.length === 2), 'os dois aparelhos recebem');
  const mine = received.find((x) => x.url === '/push/pc');
  const msg = JSON.parse(decrypt(mine.body, d.ua, d.auth));
  // aviso de upsell de um pedido que o painel ainda não conhecia é a própria venda: sai como Venda
  assert.match(msg.title, /^Venda de US\$\s?97,00$/); assert.equal(msg.body, 'CardioFlush · pedido HW-1003');
  assert.equal(store.get('SELECT kind FROM push_log ORDER BY id DESC LIMIT 1').kind, 'sale');
  received.length = 0;
  await j('POST', hook, { event: 'order.refunded', data: { id: 'ord_3', status: 'REFUNDED' } });
  await new Promise((res) => setTimeout(res, 150));
  assert.equal(received.length, 0, 'reembolso desligado não avisa');
  const t = await j('POST', '/api/push/test', {});
  assert.equal(t.status, 200); assert.equal(t.data.results.filter((x) => x.ok).length, 2);
  assert.equal((await j('PUT', '/api/settings', { settings: { 'notify.title': '   ' } })).status, 400);
});

test('falha passageira do serviço de push: a venda tenta de novo e chega; o botão de teste não fica esperando', async () => {
  received.length = 0; failTimes = 2;
  await j('POST', hook, { event: 'order.paid', order: order({ id: 'ord_retry', orderNumber: 'HW-1099' }) });
  assert.ok(await waitFor(() => received.length === 4), `2 recusas + 2 entregas (${received.length})`);
  assert.ok(await waitFor(() => { const l = store.get('SELECT sent, failed FROM push_log ORDER BY id DESC LIMIT 1'); return l && l.sent === 2; }), 'registro: entregue nos dois aparelhos');
  assert.ok(push.devices().every((d) => !d.last_error && d.fails === 0));
  failTimes = 2; received.length = 0;
  const t = await j('POST', '/api/push/test', {});
  assert.ok(t.data.results.every((r) => !r.ok && r.status === 503 && r.attempts === 1), JSON.stringify(t.data.results));
  assert.equal(received.length, 2, 'teste manual: uma tentativa por aparelho');
  failTimes = 0;
});

test('aparelho que cancelou a inscrição (410) sai da lista sozinho', async () => {
  pushStatus = 410; received.length = 0;
  const t = await j('POST', '/api/push/test', {});
  assert.equal(t.data.ok, false);
  assert.equal(push.devices().length, 0);
  pushStatus = 201;
  assert.equal((await j('POST', '/api/push/test', {})).status, 400);
});

test('sincronizador substitui o pedido que entrou por evento com outro identificador', () => {
  hwhub.receive({ order_number: 'HW-2000', id: 'evt-abc', commission: 50, status: 'paid' }, 'postback');
  assert.equal(store.get("SELECT COUNT(*) AS n FROM hw_orders WHERE order_number = 'HW-2000'").n, 1);
  hwhub.ingest({ orders: [order({ id: 'ord_official', orderNumber: 'HW-2000' })] });
  const rows = store.all("SELECT id, net FROM hw_orders WHERE order_number = 'HW-2000'");
  assert.equal(rows.length, 1); assert.equal(rows[0].id, 'ord_official'); assert.equal(rows[0].net, 97);
  // e o contrário: evento com outro id para um pedido já conhecido atualiza o mesmo registro
  hwhub.receive({ order_number: 'HW-2000', id: 'evt-zzz', status: 'refunded' }, 'postback');
  const after = store.all("SELECT id, status, net FROM hw_orders WHERE order_number = 'HW-2000'");
  assert.equal(after.length, 1); assert.equal(after[0].id, 'ord_official'); assert.equal(after[0].status, 'REFUNDED'); assert.equal(after[0].net, 97);
});

test('unidade dos valores do webhook é conferida contra o histórico (centavos x dólares inteiros)', () => {
  const tz = 'America/Los_Angeles'; void tz;
  // histórico confiável (sincronizador): comissões por volta de US$ 120
  hwhub.ingest({ orders: Array.from({ length: 8 }, (_, i) => order({ id: `hist_${i}`, orderNumber: `H-${i}`, values: { totalGross: 12000, totalNet: 12000, totalFee: 0 } })) });
  store.run("DELETE FROM settings WHERE key = 'hwhub.webhook_units'");
  // webhook mandando 120 (dólares inteiros): lido como centavos daria US$ 1,20 — o painel percebe e corrige
  const a = hwhub.receive({ event: 'ORDER_PAID', data: { order: order({ id: 'u1', orderNumber: 'U-1', values: { totalGross: 120, totalNet: 120, totalFee: 0 } }) } });
  assert.equal(a.order.net, 120); assert.equal(store.getSetting('hwhub.webhook_units'), 'units');
  assert.equal(hwhub.receive({ event: 'ORDER_PAID', data: { order: order({ id: 'u2', orderNumber: 'U-2', values: { totalGross: 49, totalNet: 49, totalFee: 0 } }) } }).order.net, 49);
  // e o caso normal: webhook em centavos
  store.run("DELETE FROM settings WHERE key = 'hwhub.webhook_units'");
  const b = hwhub.receive({ event: 'ORDER_PAID', data: { order: order({ id: 'c1', orderNumber: 'C-1', values: { totalGross: 3000, totalNet: 3000, totalFee: 0 } }) } });
  assert.equal(b.order.net, 30); assert.equal(store.getSetting('hwhub.webhook_units'), 'cents');
  // pedido de teste do H&W não decide a unidade
  store.run("DELETE FROM settings WHERE key = 'hwhub.webhook_units'");
  hwhub.receive({ event: 'ORDER_PAID', data: { order: order({ id: 't1', orderNumber: 'T-1', isTest: true, values: { totalGross: 99, totalNet: 94, totalFee: 5 } }) } });
  assert.equal(store.getSetting('hwhub.webhook_units'), null);
});

test('postback do H&W com os campos mapeados: vira venda com valor, produto e click id; evento de pedido antigo não avisa', async () => {
  const d = device();
  await j('POST', '/api/push/subscribe', { subscription: { endpoint: `http://${process.env.PUSH_TEST_HOST}/push/pb`, keys: d.keys } });
  store.run("DELETE FROM settings WHERE key = 'hwhub.postback_units'");
  await j('PUT', '/api/settings', { settings: { 'notify.title': 'Venda aprovada!', 'notify.body': '{valor} · {produto}', 'notify.kinds': { refund: true } } });
  received.length = 0;
  const body = { customer_address_country: 'GB', utm_source: 'facebook', utm_term: '[AD05]', utm_content: 'AD05', utm_campaign: '[MemoFlow][BIDCAP][1-10-10]CA01 - USD',
    order_created_at: new Date(Date.now() - 120000).toISOString(), order_paid_at: new Date().toISOString(), product_sku: 'MF6', product_name: 'MemoFlow 3 + 3 Bottles',
    order_currency: 'USD', order_payout: '12000', order_type: 'INITIAL', order_status: 'PAID', order_number: 'ORD-261007-00700-WP', sub1: 'click-pb-1' };
  assert.equal((await j('POST', hook, body)).status, 200);
  const row = store.get("SELECT * FROM hw_orders WHERE order_number = 'ORD-261007-00700-WP'");
  assert.equal(row.status, 'PAID'); assert.equal(row.net, 120, 'valor em centavos é reconhecido pelo histórico'); assert.equal(store.getSetting('hwhub.postback_units'), 'cents');
  assert.equal(row.product, 'MemoFlow 3 + 3 Bottles'); assert.equal(row.sku, 'MF6'); assert.equal(row.clickid, 'click-pb-1'); assert.equal(row.utm_content, 'AD05'); assert.equal(row.type, 'INITIAL');
  assert.ok(await waitFor(() => received.length === 1));
  assert.match(store.get('SELECT body FROM push_log ORDER BY id DESC LIMIT 1').body, /US\$\s?120,00 · MemoFlow 3 \+ 3 Bottles/);
  // o mesmo pedido volta por outro gatilho (assinatura criada/atualizada): nada de aviso novo
  await j('POST', hook, body);
  // um pedido que o painel já conhecia como pago (veio pelo sincronizador) recebe um evento de assinatura: não é venda nova
  hwhub.ingest({ orders: [order({ id: 'old-uuid-1', orderNumber: 'ORD-OLD-1' })] });
  await j('POST', hook, { ...body, order_number: 'ORD-OLD-1', sub1: 'x' });
  // campo que o H&W não preencheu chega como "{{...}}": é ignorado, não vira texto
  await j('POST', hook, { ...body, order_number: 'ORD-261007-00701-WP', product_name: '{{products.[].name}}', order_payout: 120, sub1: '{{sub1}}' });
  assert.ok(await waitFor(() => received.length === 2));
  await new Promise((res) => setTimeout(res, 150));
  assert.equal(received.length, 2, 'só as duas vendas novas avisam');
  const r2 = store.get("SELECT * FROM hw_orders WHERE order_number = 'ORD-261007-00701-WP'");
  assert.equal(r2.product, ''); assert.equal(r2.clickid, ''); assert.equal(r2.net, 1.2, 'unidade já decidida (centavos) vale para os próximos');
  // postback vazio (sem campos) fica só no registro
  const n = store.get('SELECT COUNT(*) AS n FROM hw_orders').n;
  assert.equal((await j('POST', hook, {})).status, 200);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM hw_orders').n, n);
  await j('POST', '/api/push/unsubscribe', { endpoint: `http://${process.env.PUSH_TEST_HOST}/push/pb` });
});

test('arquivos do aplicativo (manifest, service worker, ícones) são servidos sem login', async () => {
  const man = await fetch(`${base}/manifest.webmanifest`);
  assert.equal(man.status, 200); assert.match(man.headers.get('content-type'), /manifest\+json/);
  const m = await man.json(); assert.equal(m.display, 'standalone');
  for (const icon of m.icons) assert.equal((await fetch(base + icon.src)).status, 200, icon.src);
  const sw = await fetch(`${base}/sw.js`); assert.equal(sw.status, 200); assert.match(sw.headers.get('content-type'), /javascript/);
  assert.equal((await fetch(`${base}/icons/apple-touch-icon.png`)).status, 200);
  assert.ok(notify.KINDS.sale);
});
