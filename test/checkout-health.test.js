'use strict';
// Alerta de checkout que parou de registrar eventos.
// Cenário: depois do último checkout de um produto vieram cliques no botão de compra
// e compras, sem nenhum InitiateCheckout. Outro produto, em outro checkout, seguiu normal.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
let dir, store, health, notify, originalDeliver; let sent = [];
const NOW = Date.parse('2026-11-16T03:00:00Z'); const MIN = 60000; const HOUR = 60 * MIN;
const PH = 'PrimeHoney 6 potes - VSL Buygoods', PH3 = 'PrimeHoney 3 potes - VSL Buygoods', CC = 'CogniClear - Checkout Novo';
const PAGE = { PrimeHoney: 'https://loja-exemplo.com/pr1m3ml02/', CogniClear: 'https://loja-exemplo.com/c0gn1/' };
let seq = 0;
const iso = (ms) => new Date(ms).toISOString();
/** Lê as conversões "agora" (ou no instante dado): é o que o painel considera já sincronizado. */
const synced = (at = NOW) => store.run('UPDATE rt_conversions SET synced_at = ?', iso(at));
function conv(type, offer, at, { clickid = `c${++seq}`, key = '', dup = '0' } = {}) {
  store.run(`INSERT INTO rt_conversions (id, conv_time, track_time, date, type, is_purchase, offer, clickid, synced_at, checkout_key, dup) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    `id${++seq}`, iso(at), iso(at - 5000), iso(at).slice(0, 10), type, type === 'Purchase' ? 1 : 0, offer, clickid, iso(NOW), key, dup);
  return clickid;
}
/** Uma pessoa clica no botão de compra da página do produto; com ok=true o checkout registra o evento segundos depois. */
function exit(product, at, { ok = true, offer = product === 'PrimeHoney' ? PH : CC, visit = `v${++seq}` } = {}) {
  const key = `dtc1_${visit}_${++seq}`; // uma chave por clique, como o page-live gera
  store.run('INSERT INTO page_checkouts (visit_id, n, site, page, kind, from_page, clickid, kit, at, entry_at, checkout_key) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    visit, ++seq, 'site', PAGE[product], 'page', '', `p${++seq}`, '1', at, at - 60000, key);
  return ok ? conv('InitiateCheckout', offer, at + 8000, { key }) : null;
}
/**
 * Checkout marcado pelo botão da página (checkout-ic.js): o InitiateCheckout chega no clique da PÁGINA, sem referência.
 * Devolve a referência da saída, que é o que a compra traz depois (em outro clique, o da saída para o checkout).
 */
function button(product, at, { ic = true, visit = `v${++seq}`, icAt = at - 400 } = {}) {
  const key = `dtc1_${visit}_${++seq}`, page = `p${++seq}`;
  store.run('INSERT INTO page_checkouts (visit_id, n, site, page, kind, from_page, clickid, kit, at, entry_at, checkout_key) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    visit, ++seq, 'site', PAGE[product], 'page', '', page, '1', at, at - 60000, key);
  if (ic) conv('InitiateCheckout', product === 'PrimeHoney' ? PH : CC, icAt, { clickid: page });
  return key;
}
function reset() {
  store.run('DELETE FROM rt_conversions'); store.run('DELETE FROM page_checkouts'); store.run("DELETE FROM snapshots WHERE key = 'checkout_health.state'"); sent = [];
  // Três dias normais dos dois produtos: cada clique no botão vira checkout; parte vira compra.
  for (const product of ['PrimeHoney', 'CogniClear']) {
    for (let h = 72; h >= 6; h -= 3) { const c = exit(product, NOW - h * HOUR); if (h % 9 === 0) conv('Purchase', product === 'PrimeHoney' ? PH : CC, NOW - h * HOUR + 4 * MIN, { clickid: c }); }
  }
  synced();
}
const names = () => health.evaluate(NOW).map((i) => i.product);

test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-checkout-health-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1' });
  store = require('../server/db'); health = require('../server/checkout-health'); notify = require('../server/notify');
  originalDeliver = notify.deliver; notify.deliver = async (kind, msg) => { sent.push({ kind, ...msg }); return []; };
  store.setSetting('notify.enabled', true);
});
test.after(() => { notify.deliver = originalDeliver; store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
test.beforeEach(reset);

test('tudo normal: cliques viram checkout, nenhum aviso; clique sem checkout isolado e compra sem checkout isolada não alarmam', () => {
  assert.deepEqual(names(), []);
  // O normal: ~20% dos cliques não viram checkout, e de vez em quando chega uma compra sem checkout.
  exit('PrimeHoney', NOW - 5 * HOUR, { ok: false }); exit('PrimeHoney', NOW - 4 * HOUR, { ok: false });
  conv('Purchase', PH, NOW - 3 * HOUR);
  exit('PrimeHoney', NOW - 2 * HOUR, { ok: false });
  exit('PrimeHoney', NOW - 100 * MIN); // chegou um checkout depois: a contagem recomeça dele
  exit('PrimeHoney', NOW - 30 * MIN, { ok: false });
  assert.deepEqual(names(), []);
  assert.deepEqual(health.alerts(NOW), []);
});

test('duas compras seguidas sem checkout registrado: avisa o produto certo, com os números e a hora de Brasília', () => {
  conv('Purchase', PH, NOW - 2 * HOUR); assert.deepEqual(names(), [], 'uma só ainda não');
  conv('Purchase', PH3, NOW - 1 * HOUR); // outro kit do mesmo produto conta junto
  const [i] = health.evaluate(NOW);
  assert.equal(i.product, 'PrimeHoney'); assert.equal(i.purchases, 2); assert.equal(i.visits, 0);
  assert.equal(i.last_ic, iso(NOW - 6 * HOUR + 8000));
  const [a] = health.alerts(NOW);
  assert.equal(a.level, 'danger'); assert.equal(a.title, 'Checkout do PrimeHoney parou de registrar'); assert.equal(a.id, `checkout_silent_PrimeHoney_${i.last_ic}`);
  assert.match(a.detail, /Último checkout registrado em 15\/11 às 18:00 \(horário de Brasília\)\. Depois disso 2 compras chegaram, sem nenhum checkout nem pagamento registrado\./);
  assert.match(a.detail, /As vendas continuam entrando/);
});

test('uma compra sem checkout mais três pessoas que clicaram no botão: avisa (o caso real de 15/11)', () => {
  exit('PrimeHoney', NOW - 4 * HOUR, { ok: false }); exit('PrimeHoney', NOW - 2 * HOUR, { ok: false });
  conv('Purchase', PH, NOW - 60 * MIN); assert.deepEqual(names(), [], 'uma compra e duas pessoas ainda não');
  exit('PrimeHoney', NOW - 10 * MIN, { ok: false });
  const [i] = health.evaluate(NOW);
  assert.deepEqual([i.product, i.purchases, i.visits], ['PrimeHoney', 1, 3]);
  assert.match(health.alerts(NOW)[0].detail, /Depois disso 3 pessoas clicaram no botão de compra e 1 compra chegou, sem nenhum checkout/);
  assert.deepEqual(names(), ['PrimeHoney'], 'o CogniClear, que segue registrando, não entra');
});

test('só cliques no botão: seis pessoas espalhadas por 15 minutos ou mais; rajada, repetição da mesma pessoa e clique recente não contam', () => {
  for (let k = 0; k < 8; k++) exit('CogniClear', NOW - 30 * MIN + k * 4000, { ok: false }); // 8 pessoas em 30 segundos
  assert.deepEqual(names(), [], 'rajada não é checkout parado');
  reset();
  for (let k = 0; k < 9; k++) exit('CogniClear', NOW - 3 * HOUR + k * 10 * MIN, { ok: false, visit: 'mesma-pessoa' });
  assert.deepEqual(names(), [], 'a mesma visita clicando várias vezes conta como uma pessoa');
  reset();
  for (let k = 0; k < 5; k++) exit('CogniClear', NOW - 3 * HOUR + k * 20 * MIN, { ok: false });
  assert.deepEqual(names(), [], 'cinco ainda não');
  exit('CogniClear', NOW - 2 * MIN, { ok: false });
  assert.deepEqual(names(), [], 'o sexto clique foi há 2 minutos: o checkout dele ainda pode chegar');
  exit('CogniClear', NOW - 20 * MIN, { ok: false });
  const [i] = health.evaluate(NOW);
  assert.deepEqual([i.product, i.visits, i.purchases], ['CogniClear', 6, 0]);
  assert.match(health.alerts(NOW)[0].detail, /6 pessoas clicaram no botão de compra, sem nenhum checkout/);
});

test('sem condições de julgar: leitura do RedTrack velha, clique depois da última leitura e produto que nunca registra checkout', () => {
  conv('Purchase', PH, NOW - 2 * HOUR); conv('Purchase', PH, NOW - 1 * HOUR);
  synced(NOW - 3 * HOUR); assert.deepEqual(names(), [], 'conversões lidas há 3 horas: o painel não acusa nada');
  synced(); assert.deepEqual(names(), ['PrimeHoney']);
  reset();
  // Produto novo, com compras e sem nenhum histórico de checkout registrado: não há padrão para comparar.
  for (let k = 0; k < 4; k++) conv('Purchase', 'OutroProduto - Checkout X', NOW - (k + 1) * HOUR);
  assert.deepEqual(names(), []);
  // Compra duplicada (marcada pelo RedTrack) não conta.
  conv('Purchase', PH, NOW - 2 * HOUR); conv('Purchase', PH, NOW - 1 * HOUR, { dup: '1' });
  assert.deepEqual(names(), []);
});

test('checkout marcado pelo botão da página: a compra é ligada ao checkout pela referência da saída e não alarma (caso real de 19/11)', () => {
  // Cinco pessoas clicam no botão; o checkout de cada uma fica no clique da página. Duas compram, em outro clique.
  const keys = []; for (let k = 0; k < 5; k++) keys.push(button('PrimeHoney', NOW - 3 * HOUR + k * 20 * MIN));
  conv('Purchase', PH, NOW - 60 * MIN, { key: keys[3] }); conv('Purchase', PH, NOW - 50 * MIN, { key: keys[4] });
  conv('Purchase', PH3, NOW - 40 * MIN, { key: keys[1] });
  assert.deepEqual(names(), [], 'três compras seguidas, todas com checkout no clique da página');
  assert.deepEqual(health.alerts(NOW), []);
});

test('checkout pelo botão: compra sem referência, ou com referência de um clique que não teve checkout, continua contando', () => {
  button('PrimeHoney', NOW - 3 * HOUR);
  const semIc = button('PrimeHoney', NOW - 2 * HOUR, { ic: false });
  conv('Purchase', PH, NOW - 90 * MIN, { key: semIc }); assert.deepEqual(names(), [], 'uma só ainda não');
  conv('Purchase', PH, NOW - 60 * MIN); // sem referência (aba antiga, página sem o script)
  const [i] = health.evaluate(NOW);
  assert.deepEqual([i.product, i.purchases], ['PrimeHoney', 2]);
  // Referência que não existe no painel não liga a nada.
  reset(); button('PrimeHoney', NOW - 3 * HOUR);
  conv('Purchase', PH, NOW - 2 * HOUR, { key: 'dtc1_desconhecida_1' }); conv('Purchase', PH, NOW - HOUR, { key: 'dtc1_desconhecida_2' });
  assert.deepEqual(names(), ['PrimeHoney']);
});

test('checkout pelo botão: quem clicou e teve o checkout registrado no clique da página não conta como "clicou sem checkout"', () => {
  // O último checkout é o de um clique no botão; a saída dele é gravada 400 ms depois do evento.
  button('PrimeHoney', NOW - 3 * HOUR);
  button('PrimeHoney', NOW - 2 * HOUR, { ic: false }); button('PrimeHoney', NOW - 90 * MIN, { ic: false });
  conv('Purchase', PH, NOW - 30 * MIN);
  assert.deepEqual(names(), [], 'uma compra e duas pessoas sem checkout: a pessoa do último checkout não é a terceira');
  button('PrimeHoney', NOW - 20 * MIN, { ic: false });
  const [i] = health.evaluate(NOW);
  assert.deepEqual([i.product, i.purchases, i.visits], ['PrimeHoney', 1, 3]);
});

test('checkout pelo botão: a página continua ligada ao produto pelas compras que trazem a referência', () => {
  // Histórico só com checkout pelo botão: nenhum InitiateCheckout traz a referência da saída; as compras trazem.
  store.run('DELETE FROM rt_conversions'); store.run('DELETE FROM page_checkouts');
  for (let h = 72; h >= 6; h -= 3) { const key = button('CogniClear', NOW - h * HOUR); if (h % 9 === 0) conv('Purchase', CC, NOW - h * HOUR + 4 * MIN, { key }); }
  synced(); assert.deepEqual(names(), []);
  for (let k = 0; k < 6; k++) button('CogniClear', NOW - 3 * HOUR + k * 20 * MIN, { ic: false });
  const [i] = health.evaluate(NOW);
  assert.deepEqual([i.product, i.visits, i.purchases], ['CogniClear', 6, 0]);
});

test('aviso no celular: uma vez por ocorrência; quando volta a registrar, avisa uma vez e esquece', async () => {
  conv('Purchase', PH, NOW - 2 * HOUR); conv('Purchase', PH, NOW - 1 * HOUR);
  const first = await health.check(NOW);
  assert.equal(first.messages.length, 1); assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].kind, sent[0].title, sent[0].url], ['alert', 'Checkout do PrimeHoney parou de registrar', '/#/alertas']);
  assert.match(sent[0].body, /Depois disso 2 compras chegaram.*As vendas continuam entrando\./);
  conv('Purchase', PH, NOW - 30 * MIN);
  await health.check(NOW); await health.check(NOW + 5 * MIN);
  assert.equal(sent.length, 1, 'a mesma ocorrência não avisa de novo');
  // O checkout volta: chega um InitiateCheckout novo.
  exit('PrimeHoney', NOW - 5 * MIN); synced();
  assert.deepEqual(names(), []);
  await health.check(NOW);
  assert.equal(sent.length, 2); assert.equal(sent[1].title, 'Checkout do PrimeHoney voltou a registrar');
  assert.match(sent[1].body, /Um checkout foi registrado em 15\/11 às 23:55 \(horário de Brasília\)/);
  await health.check(NOW); assert.equal(sent.length, 2);
  // Outra parada, mais tarde, é outra ocorrência.
  const later = NOW + 6 * HOUR;
  conv('Purchase', PH, later - 2 * HOUR); conv('Purchase', PH, later - HOUR); store.run('UPDATE rt_conversions SET synced_at = ?', iso(later));
  await health.check(later);
  assert.equal(sent.length, 3); assert.equal(sent[2].title, 'Checkout do PrimeHoney parou de registrar');
});

test('com as notificações desligadas nada é enviado, mas o aviso da tela continua', async () => {
  store.setSetting('notify.enabled', false);
  try {
    conv('Purchase', PH, NOW - 2 * HOUR); conv('Purchase', PH, NOW - 1 * HOUR);
    await health.check(NOW);
    assert.equal(sent.length, 0); assert.equal(health.alerts(NOW).length, 1);
  } finally { store.setSetting('notify.enabled', true); }
});

test('a tela Alertas recebe o aviso (ligação com metrics.alerts)', () => {
  // metrics.alerts usa o relógio real: monta o mesmo cenário em relação a agora.
  const real = Date.now();
  store.run('DELETE FROM rt_conversions'); store.run('DELETE FROM page_checkouts');
  for (let h = 40; h >= 6; h -= 2) store.run(`INSERT INTO rt_conversions (id, conv_time, track_time, date, type, is_purchase, offer, clickid, synced_at, checkout_key, dup) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    `r${h}`, iso(real - h * HOUR), iso(real - h * HOUR), iso(real - h * HOUR).slice(0, 10), 'InitiateCheckout', 0, PH, `rc${h}`, iso(real), '', '0');
  for (const h of [2, 1]) store.run(`INSERT INTO rt_conversions (id, conv_time, track_time, date, type, is_purchase, offer, clickid, synced_at, checkout_key, dup) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    `rp${h}`, iso(real - h * HOUR), iso(real - h * HOUR), iso(real - h * HOUR).slice(0, 10), 'Purchase', 1, PH, `rpc${h}`, iso(real), '', '0');
  const list = require('../server/metrics').alerts();
  assert.ok(list.some((a) => a.title === 'Checkout do PrimeHoney parou de registrar' && a.link === '#/ao-vivo'));
});
