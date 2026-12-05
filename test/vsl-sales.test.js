'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { identify } = require('../server/vturb-key');
const A = '64506a47a4d9d85f9f3cfe3f'; const B = '61e7aec733ae04db81c731c3';
const key = (id) => `v3_12345678-abcd-4abc-8abc-123456789012_${id}_3154_t-test_s-test`;
let dir; let store; let mock; let world;
test.before(async () => {
  const platform = require('./mock-platforms');
  world = platform.buildWorld({ today: '2026-10-06', days: 1, nowHour: 20 });
  world.conversions = world.conversions.slice(0, 3);
  for (const [i, c] of world.conversions.entries()) { c.sub12 = i === 0 ? key(A) : i === 1 ? key(B) : '{sub12}'; c.default_type = 1; c.type = 'Purchase'; }
  world.conversions[0].sub13 = 'dtc1_' + 'a'.repeat(32) + '_1';
  world.conversions[1].sub13 = 'private-invalid-value';
  mock = await platform.start({ world });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-vsl-sales-'));
  Object.assign(process.env, mock.env, { DATA_DIR: dir, NO_SCHEDULER: '1', RT_REFILL_MS: '1', RT_BURST: '100' });
  store = require('../server/db');
  store.setSecret('redtrack.api_key', mock.rtKey); store.setSetting('redtrack.transport', 'rest');
  store.setSetting('general.timezone', 'America/Sao_Paulo');
  store.upsert('vt_players', [{ id: A, name: 'PrimeHoney ML01', product: 'PrimeHoney', pitch_time: 3154, duration: 3569 }, { id: B, name: 'PrimeHoney ML02', product: 'PrimeHoney', pitch_time: 3324, duration: 3742 }]);
});
test.after(async () => { store.close(); await mock.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('chave v3: valida o formato e guarda só o player, sem sessão ou chave completa', () => {
  assert.deepEqual(identify(key(A)), { vsl_player_id: A, vsl_key_status: 'identified' });
  assert.equal(identify(key(B).toUpperCase()).vsl_player_id, B);
  for (const value of ['', null, undefined]) assert.equal(identify(value).vsl_key_status, 'missing');
  for (const value of ['{sub12}', A, `prefix_${key(A)}`, key(A).replace('_3154_', '_x_'), 'v3_bad_' + A, {}, key(A) + ' injected', 'x'.repeat(3000)]) assert.equal(identify(value).vsl_key_status, 'invalid');
  assert.equal(JSON.stringify(identify(key(A))).includes('12345678-abcd'), false);
});

test('ingestão regular e releitura recuperam VSL sem duplicar nem alterar compras e horários', async () => {
  const rt = require('../server/integrations/redtrack');
  await rt.syncConversionsDay('2026-10-06');
  const first = store.all('SELECT * FROM rt_conversions ORDER BY id');
  assert.equal(first.length, 3);
  assert.equal(first.filter((c) => c.vsl_key_status === 'identified').length, 2);
  assert.equal(first.filter(c => c.checkout_key_status === 'valid').length, 1);
  assert.equal(first.filter(c => c.checkout_key_status === 'invalid').length, 1);
  assert.equal(first.find(c => c.checkout_key_status === 'valid').checkout_key, world.conversions[0].sub13);
  assert.ok(!JSON.stringify(first).includes('private-invalid-value'));
  const before = first.map(({ vsl_player_id, vsl_key_status, ...r }) => r);
  store.run("UPDATE rt_conversions SET vsl_player_id = '', vsl_key_status = 'pending'");
  mock.state.calls.length = 0;
  mock.state.maxPer = 1;
  const out = await rt.backfillVslAttribution('2026-10-06', '2026-10-06');
  assert.equal(out.reviewed, 3); assert.equal(out.identified, 2);
  assert.equal(mock.state.calls.length, 3, 'relê todas as páginas mesmo quando menores que o per pedido');
  assert.deepEqual(store.all('SELECT * FROM rt_conversions ORDER BY id').map(({ vsl_player_id, vsl_key_status, ...r }) => r), before);
  assert.ok(mock.state.calls.every((c) => c === 'REST /rt/conversions'), JSON.stringify(mock.state.calls));
  await rt.backfillVslAttribution('2026-10-06', '2026-10-06');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM rt_conversions').n, 3);
  await assert.rejects(rt.backfillVslAttribution('2026-02-30', '2026-03-02'), /período/);
  mock.state.maxPer = undefined;
  store.run('DELETE FROM rt_conversions');
});

test('vendas por chave: não rateia campanha, não depende de visitas, não adivinha pedido com clique reutilizado', async () => {
  const conv = (id, player, status = 'identified', extra = {}) => ({ id, conv_time: '2026-10-06T15:00:00Z', date: '2026-10-06', is_purchase: 1, payout: 100, clickid: id, rt_campaign: '[PrimeHoney] mesma campanha', vsl_player_id: player, vsl_key_status: status, ...extra });
  store.upsert('rt_conversions', [conv('a1', A), conv('a2', A), conv('b1', B), conv('missing', '', 'missing'), conv('pending', '', 'pending'), conv('invalid', '', 'invalid'), conv('unknown', '000000000000000000000000'), conv('ic', A, 'identified', { is_purchase: 0 }), conv('old', B, 'identified', { date: '2026-10-05' })]);
  store.upsert('hw_orders', [{ id: 'hw1', order_number: '125074', clickid: 'a1', status: 'PAID', is_test: 0 }, { id: 'hw2', order_number: '125086', clickid: 'a2', status: 'PAID', is_test: 0 }, { id: 'hw3', order_number: '125087', clickid: 'a2', status: 'PAID', is_test: 0 }]);
  const sales = require('../server/vsl-sales');
  let r = sales.report('2026-10-06', '2026-10-06');
  assert.deepEqual(r.byPlayer.get(A), { purchases: 2, revenue: 200 }); assert.equal(r.byPlayer.get(B).purchases, 1);
  assert.equal(r.summary.total, 7); assert.equal(r.summary.identified, 3); assert.equal(r.summary.unassigned, 4);
  assert.equal(r.rows.find((x) => x.id === 'a1').order, '125074');
  assert.equal(r.rows.find((x) => x.id === 'a2').order, '', 'dois pedidos no clique: não escolhe um');
  store.upsert('rt_conversions', [conv('a1-second', B, 'identified', { clickid: 'a1' })]);
  r = sales.report('2026-10-06', '2026-10-06');
  assert.equal(r.rows.find((x) => x.id === 'a1').order, '', 'duas compras no clique: não associa o mesmo pedido às duas');
  const live = require('../server/live').feed({ date: '2026-10-06' });
  const session = live.sessions.find((s) => s.id === 'a1');
  assert.equal(session.vsl_status, 'multiple'); assert.equal(session.events.filter((e) => e.kind === 'purchase').length, 2, 'compras no mesmo segundo não somem');
  assert.deepEqual(new Set(session.events.filter((e) => e.kind === 'purchase').map((e) => e.vsl_player_id)), new Set([A, B]));
  const vt = require('../server/integrations/vturb'); const oldRetention = vt.retention;
  vt.retention = async () => ({ points: [] });
  try {
    const c = await require('../server/vsl').compare({ from: '2026-10-06', to: '2026-10-06', ids: `${A},${B}` });
    assert.deepEqual(c.videos.map((v) => v.money.purchases), [2, 2]);
    assert.ok(c.videos.every((v) => v.money.spend === null), 'conta vendas mesmo sem visitas/gasto sincronizados');
    assert.ok(c.videos.every((v) => v.money.conversion_rate === null), 'sem plays únicos, a taxa é indisponível mesmo com vendas');
    assert.deepEqual(c.conversion, { purchases: 4, unique_plays: 0, rate: null });
    assert.deepEqual(c.videos.map((v) => v.pitch_time), [3154, 3324]);
    assert.equal(c.candidates.length, 2, 'vídeo com venda pode ser selecionado mesmo sem visita no período');
    const one = require('../server/vsl').overview({ from: '2026-10-06', to: '2026-10-06', playerId: A });
    assert.equal(one.panel.purchases, 2); assert.equal(one.panel.cpa, null);
    assert.equal(one.panel.conversion_rate, null);
    assert.equal(one.days[0].purchases, 2, 'dia com compras e sem visita também entra no histórico');
  } finally { vt.retention = oldRetention; }
});

test('conversão da VSL: usa plays únicos, soma ponderada, seleção e período, sem depender das conversões VTurb', async () => {
  store.run('DELETE FROM rt_conversions'); store.run('DELETE FROM vt_daily');
  const C = 'aaaaaaaaaaaaaaaaaaaaaaaa';
  store.upsert('vt_players', [{ id: C, name: 'Outro vídeo', product: 'Outro produto' }]);
  const day = (date, player_id, players) => ({ date, player_id, players, plays: players * 3, visitors: players * 2, conversions: 99 });
  store.upsert('vt_daily', [day('2026-10-06', A, 100), day('2026-10-06', B, 300), day('2026-10-06', C, 800), day('2026-10-07', A, 50), day('2026-10-07', B, 100), day('2026-10-08', A, 100), day('2026-10-05', A, 9000)]);
  const sale = (id, date, player, extra = {}) => ({ id, date, conv_time: `${date}T15:00:00Z`, is_purchase: 1, payout: 100, vsl_player_id: player, vsl_key_status: player ? 'identified' : 'missing', ...extra });
  store.upsert('rt_conversions', [sale('a1', '2026-10-06', A), sale('a2', '2026-10-06', A), sale('b1', '2026-10-06', B), sale('c1', '2026-10-06', C), sale('missing', '2026-10-06', ''), sale('ic', '2026-10-06', A, { is_purchase: 0 }), sale('old', '2026-10-05', A), sale('a3', '2026-10-07', A), ...[2, 3, 4].map((n) => sale(`b${n}`, '2026-10-07', B))]);
  const vsl = require('../server/vsl');
  const vt = require('../server/integrations/vturb'); const oldRetention = vt.retention;
  vt.retention = async () => ({ points: [] });
  try {
    const range = { from: '2026-10-06', to: '2026-10-07' };
    const one = vsl.overview({ ...range, playerId: A });
    assert.equal(one.player.players, 150); assert.equal(one.panel.purchases, 3);
    assert.equal(one.panel.conversion_rate, 3 / 150);
    const both = await vsl.compare({ ...range, ids: `${A},${B},${A}` });
    assert.deepEqual(both.selected, [A, B], 'não duplica uma VSL repetida na seleção');
    assert.deepEqual(both.videos.map((v) => v.money.conversion_rate), [3 / 150, 4 / 400]);
    assert.deepEqual(both.conversion, { purchases: 7, unique_plays: 550, rate: 7 / 550 });
    assert.notEqual(both.conversion.rate, (3 / 150 + 4 / 400) / 2, 'não calcula média simples das taxas');
    assert.equal(both.sales.total, 9, 'outra VSL e venda sem chave existem, mas não entram na taxa da seleção');
    const single = await vsl.compare({ ...range, ids: A });
    assert.deepEqual(single.conversion, { purchases: 3, unique_plays: 150, rate: one.panel.conversion_rate });
    const firstDay = await vsl.compare({ from: range.from, to: range.from, ids: `${A},${B}` });
    assert.deepEqual(firstDay.conversion, { purchases: 3, unique_plays: 400, rate: 3 / 400 });
    const noSales = vsl.overview({ from: '2026-10-08', to: '2026-10-08', playerId: A });
    assert.equal(noSales.panel.conversion_rate, 0, 'com plays e sem vendas, mostra zero');
    const empty = await vsl.compare({ from: '2026-10-09', to: '2026-10-09' });
    assert.deepEqual(empty.videos, []);
    assert.deepEqual(empty.conversion, { purchases: 0, unique_plays: 0, rate: null });
    assert.equal(vsl.overview({ from: '2026-10-09', to: '2026-10-09', playerId: A }).panel.conversion_rate, null);
  } finally { vt.retention = oldRetention; }
});
