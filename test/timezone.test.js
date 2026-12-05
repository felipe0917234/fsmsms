'use strict';
// Fuso do painel = fuso da conta de anúncio (padrão America/Los_Angeles): o dia do painel é o dia do Gerenciador.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mock = require('./mock-platforms');

const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const r2 = (v) => Math.round(v * 100) / 100;
const LA = 'America/Los_Angeles';
// "Agora": 06/10/2026 16:30 UTC = 09:30 em Los Angeles = 13:30 em São Paulo (o simulador gera cliques até as 13h de SP).
const NOW = Date.parse('2026-10-06T16:30:00Z');
let m; let store; let sync; let metrics; let tzmod; let world; let dir;

test.before(async () => {
  world = mock.buildWorld({ today: '2026-10-06', days: 20, nowHour: 13 });
  // Cenário do padrão: todas as contas de anúncio no mesmo fuso (Los Angeles). Contas em fusos diferentes do
  // painel são cobertas em sync.test.js.
  for (const acc of world.accounts) acc.tz = LA;
  m = await mock.start({ world });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-tz-'));
  Object.assign(process.env, m.env, { DATA_DIR: dir, NO_SCHEDULER: '1', RT_REFILL_MS: '1', RT_BURST: '100' });
  store = require('../server/db');
  sync = require('../server/sync');
  metrics = require('../server/metrics');
  tzmod = require('../server/timezone');
  store.setSecret('redtrack.api_key', m.rtKey);
  store.setSecret('directads.api_key', m.daKey);
  m.state.now = NOW;
});
test.after(async () => { await m.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** Soma dos fatos do simulador cujo instante cai num dia do fuso `tz`. */
const dayTruth = (tz, date, pred = () => true) => world.facts.filter((f) => mock.dateIn(tz, f.t) === date && pred(f))
  .reduce((a, f) => { a.cost += f.cost; a.trueCost += f.trueCost; a.revenue += f.revenue; a.clicks += f.clicks; a.purchases += f.conversions; a.ic += f.convtype1; return a; }, { cost: 0, trueCost: 0, revenue: 0, clicks: 0, purchases: 0, ic: 0 });
const campRow = (id, from, to) => metrics.breakdown({ from, to, dim: 'meta_campaign', filters: { rt_campaign_id: id } }).rows[0];

test('padrão: o painel usa o fuso da conta de anúncio, não o da conta do RedTrack', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  assert.equal(tzmod.current(), LA);
  const r = await sync.runJob('redtrack', { from: '2026-09-25', to: '2026-10-06' });
  assert.equal(r.status, 'ok', r.message);
  assert.equal((await sync.runJob('directads')).status, 'ok');
  // a conta do RedTrack simulada está em São Paulo — e isso não muda o fuso do painel
  assert.equal(store.snapshot('redtrack.account').value.timezone, 'America/Sao_Paulo');
  assert.equal(store.getSetting('general.timezone'), LA);
  assert.equal(store.getSetting('general.timezone_applied'), LA);
});

test('tracking por dia = dia de Los Angeles (cliques, checkouts, compras, receita e conversões)', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  for (const day of ['2026-10-03', '2026-10-04', '2026-10-05']) {
    const truth = dayTruth(LA, day);
    const o = metrics.overview({ from: day, to: day, currency: 'USD' }).totals;
    assert.equal(o.clicks, truth.clicks, day); assert.equal(o.purchases, truth.purchases, day); assert.equal(o.ic, truth.ic, day); near(o.revenue, truth.revenue);
    assert.equal(store.get('SELECT COUNT(*) AS n FROM rt_conversions WHERE is_purchase = 1 AND date = ?', day).n, truth.purchases, `conversões de ${day}`);
    // e NÃO é o dia de São Paulo
    assert.notEqual(o.clicks, dayTruth('America/Sao_Paulo', day).clicks);
  }
});

test('gasto por campanha por dia = exatamente o número do DirectAds/Gerenciador (contas em Los Angeles)', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  for (const c of world.meta.filter((x) => x.account.tz === LA)) {
    // ontem (05/10): dia fechado
    const closed = r2(mock.metaSpend(world, c.id, '2026-10-05', LA, NOW));
    const y = campRow(c.id, '2026-10-05', '2026-10-05');
    if (closed > 0) near(y.spend, closed, 0.005);
    // hoje (06/10): parcial — o que o DirectAds mostra agora (nunca abaixo do custo já registrado no RedTrack)
    const partial = r2(mock.metaSpend(world, c.id, '2026-10-06', LA, NOW));
    const rtToday = dayTruth(LA, '2026-10-06', (f) => f.rt_campaign_id === c.id).cost;
    const row = campRow(c.id, '2026-10-06', '2026-10-06');
    if (partial > 0 || rtToday > 0) near(row.spend, Math.max(partial, rtToday), 0.005);
  }
  // total do dia fechado das contas de Los Angeles = soma do "ontem" dessas contas no DirectAds
  const laAccounts = world.accounts.filter((a) => a.tz === LA);
  const metaYesterday = laAccounts.reduce((a, acc) => a + mock.accountSpend(world, acc, '2026-10-05', NOW), 0);
  const panel = metrics.breakdown({ from: '2026-10-05', to: '2026-10-05', dim: 'account' }).rows.filter((r) => laAccounts.some((a) => a.name === r.label)).reduce((a, r) => a + r.spend, 0);
  near(panel, metaYesterday, 0.05);
});

test('hoje: sem recorte de madrugada — o "hoje" do painel é o "hoje" do Gerenciador', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const l = metrics.live('USD');
  assert.equal(l.date, '2026-10-06');
  assert.equal(l.account_day.start_hour, 0, 'o dia da conta começa à meia-noite do painel');
  assert.equal(l.account_day.timezone, LA);
  // gasto de hoje das campanhas de Los Angeles = o que o DirectAds mostra como "hoje" para elas
  const laToday = world.accounts.filter((a) => a.tz === LA).reduce((a, acc) => a + mock.accountSpend(world, acc, '2026-10-06', NOW), 0);
  const panelLa = metrics.breakdown({ from: '2026-10-06', to: '2026-10-06', dim: 'meta_campaign' }).rows.filter((r) => { const c = world.meta.find((x) => x.id === r.rt_campaign_id) || (r.rt_campaign_id === world.ghost.id ? world.ghost : null); return c && c.account.tz === LA; }).reduce((a, r) => a + r.spend, 0);
  near(panelLa, laToday, 0.1);
  // receita de hoje = vendas desde a meia-noite de Los Angeles
  near(l.revenue, dayTruth(LA, '2026-10-06').revenue);
});

test('conversão de fuso é feita no painel: fontes, anúncios, horas e Explorador batem com o dia de Los Angeles', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const day = '2026-10-05';
  const truth = dayTruth(LA, day);
  // o RedTrack simulado (conta em São Paulo) ignora o parâmetro de fuso, como o real: nenhum pedido usa outro fuso
  assert.equal(store.getSetting('redtrack.account_timezone'), 'America/Sao_Paulo');
  // por fonte (a fonte vem do cadastro da campanha quando há conversão de fuso)
  const bySource = metrics.breakdown({ from: day, to: day, dim: 'source' });
  assert.equal(bySource.total.clicks, truth.clicks);
  const meta = bySource.rows.find((r) => /Meta/.test(r.label)); const org = bySource.rows.find((r) => /Organic/.test(r.label));
  assert.equal(meta.clicks, dayTruth(LA, day, (f) => f.source_id === 'src_meta').clicks);
  assert.equal(org.clicks, dayTruth(LA, day, (f) => f.source_id === 'src_org').clicks);
  // por anúncio
  const ads = metrics.breakdown({ from: day, to: day, dim: 'ad' });
  assert.equal(ads.total.clicks, truth.clicks); assert.equal(ads.total.purchases, truth.purchases);
  // hora a hora: as horas são as de Los Angeles
  const hours = store.all('SELECT hour, SUM(clicks) AS clicks FROM rt_hourly WHERE date = ? GROUP BY hour ORDER BY hour', day);
  for (const h of hours) assert.equal(h.clicks, world.facts.filter((f) => { const l = mock.localOf(LA, f.t); return l.date === day && l.hour === h.hour; }).reduce((a, f) => a + f.clicks, 0), `hora ${h.hour}`);
  // Explorador (consulta ao vivo): também no dia do painel
  const redtrack = require('../server/integrations/redtrack');
  const byCountry = await redtrack.explore({ from: day, to: day, group: ['country'] });
  assert.equal(byCountry.rows.reduce((a, r) => a + r.clicks, 0), truth.clicks);
  const us = byCountry.rows.find((r) => r.country === 'US');
  assert.equal(us.clicks, dayTruth(LA, day, (f) => f.country === 'US').clicks);
  const byHour = await redtrack.explore({ from: day, to: day, group: ['hour_of_day'] });
  assert.equal(byHour.rows.length, 24); assert.equal(byHour.rows.reduce((a, r) => a + r.purchases, 0), truth.purchases);
  // nenhuma chamada ao RedTrack envia o parâmetro de fuso (ele não converte os dias; a conversão é feita aqui)
  assert.equal(m.state.reportTimezones.size, 0, [...m.state.reportTimezones].join());
});

test('pedidos do H&W entram no dia do fuso do painel', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const hw = require('../server/integrations/hwhub');
  // pago às 01:30 de 06/10 em São Paulo = 21:30 de 05/10 em Los Angeles
  hw.ingest({ orders: [{ id: 'o-madrugada', orderNumber: 'ORD-1', status: 'PAID', type: 'INITIAL', currency: 'USD', paidAt: '2026-10-06T01:30:00-03:00', products: [], values: { totalNet: 12000, totalGross: 12000 }, utm: {} }], finances: [] });
  assert.equal(store.get("SELECT date FROM hw_orders WHERE id = 'o-madrugada'").date, '2026-10-05');
});

test('trocar o fuso: dados por dia são refeitos no novo fuso, sem misturar', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const day = '2026-10-04';
  const before = metrics.overview({ from: day, to: day, currency: 'USD' }).totals;
  const convCount = () => store.get("SELECT COUNT(*) AS n FROM rt_conversions WHERE date >= '2026-09-25' AND date <= '2026-10-06'").n;
  const convBefore = convCount();
  store.setSetting('general.timezone', 'America/Sao_Paulo');
  // a próxima sincronização percebe a troca, limpa o que estava no fuso antigo e recarrega tudo
  const r = await sync.runJob('redtrack');
  assert.equal(r.status, 'ok', r.message);
  assert.equal(store.getSetting('general.timezone_applied'), 'America/Sao_Paulo');
  await sync.runJob('directads');
  const sp = metrics.overview({ from: day, to: day, currency: 'USD' }).totals;
  const truthSp = dayTruth('America/Sao_Paulo', day);
  assert.equal(sp.clicks, truthSp.clicks); assert.equal(sp.purchases, truthSp.purchases);
  assert.notEqual(sp.clicks, before.clicks, `antes ${before.clicks} depois ${sp.clicks}`);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM rt_conversions WHERE is_purchase = 1 AND date = ?', day).n, truthSp.purchases);
  assert.equal(store.get("SELECT date FROM hw_orders WHERE id = 'o-madrugada'").date, '2026-10-06', 'data do pedido recalculada');
  assert.ok(metrics.live('USD').account_day.start_hour > 0, 'com o painel em São Paulo volta a existir o recorte de madrugada');
  // e de volta para o padrão
  store.setSetting('general.timezone', LA);
  assert.equal((await sync.runJob('redtrack')).status, 'ok');
  await sync.runJob('directads');
  const back = metrics.overview({ from: day, to: day, currency: 'USD' }).totals;
  assert.equal(back.clicks, before.clicks); assert.equal(back.purchases, before.purchases); near(back.spend, before.spend, 0.01);
  assert.equal(convCount(), convBefore, 'mesmas conversões, sem duplicar nem perder');
  assert.equal(store.get("SELECT date FROM hw_orders WHERE id = 'o-madrugada'").date, '2026-10-05');
});

test('troca de fuso com a recarga caindo no meio: a próxima sincronização recomeça a carga completa', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  store.setSetting('general.timezone', 'America/New_York');
  m.state.report200Error = true; // o RedTrack falha logo depois de o fuso ser aplicado
  const bad = await sync.runJob('redtrack', { from: '2026-10-05', to: '2026-10-06' });
  m.state.report200Error = false;
  assert.equal(bad.status, 'error');
  assert.equal(store.getSetting('redtrack.backfill_pending'), true);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM rt_daily').n, 0, 'nada do fuso antigo ficou para trás');
  // a rotina seguinte (ou um pedido de período curto) faz a carga completa
  const ok = await sync.runJob('redtrack', { from: '2026-10-05', to: '2026-10-06' });
  assert.equal(ok.status, 'ok', ok.message);
  assert.match(ok.message, /^2026-08-07 → 2026-10-06/, 'período completo, não só os 2 dias pedidos');
  assert.equal(store.getSetting('redtrack.backfill_pending'), false);
  const day = '2026-09-28';
  assert.equal(metrics.overview({ from: day, to: day, currency: 'USD' }).totals.clicks, dayTruth('America/New_York', day).clicks);
  store.setSetting('general.timezone', LA);
  assert.equal((await sync.runJob('redtrack')).status, 'ok');
  await sync.runJob('directads');
});

test('conta do RedTrack desde sempre no fuso do painel: relatórios vêm direto (mesmos números)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const day = '2026-10-05';
  const before = metrics.overview({ from: day, to: day, currency: 'USD' }).totals;
  const beforeAds = metrics.breakdown({ from: day, to: day, dim: 'ad' }).total;
  const convBefore = store.get('SELECT COUNT(*) AS n FROM rt_conversions WHERE is_purchase = 1 AND date = ?', day).n;
  world.accountTz = LA; // conta do RedTrack criada já em Los Angeles
  store.setSetting('redtrack.account_timezone', null); store.setSetting('redtrack.tz_changes', []);
  m.state.calls.length = 0;
  store.setSetting('redtrack.backfill_pending', true);
  assert.equal((await sync.runJob('redtrack')).status, 'ok');
  await sync.runJob('directads');
  assert.equal(store.getSetting('redtrack.account_timezone'), LA);
  assert.deepEqual(store.getSetting('redtrack.tz_changes'), []);
  const after = metrics.overview({ from: day, to: day, currency: 'USD' }).totals;
  assert.equal(after.clicks, before.clicks); assert.equal(after.purchases, before.purchases); near(after.revenue, before.revenue); near(after.spend, before.spend, 0.01);
  assert.equal(metrics.breakdown({ from: day, to: day, dim: 'ad' }).total.clicks, beforeAds.clicks);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM rt_conversions WHERE is_purchase = 1 AND date = ?', day).n, convBefore);
  // volta: conta em São Paulo desde sempre
  world.accountTz = null;
  store.setSetting('redtrack.account_timezone', null); store.setSetting('redtrack.tz_changes', []);
  store.setSetting('redtrack.backfill_pending', true);
  assert.equal((await sync.runJob('redtrack')).status, 'ok');
  await sync.runJob('directads');
  assert.equal(store.getSetting('redtrack.account_timezone'), 'America/Sao_Paulo');
});

test('fuso da conta do RedTrack trocado no meio do dia: o passado fica no fuso antigo e os dias do painel continuam certos', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const days = ['2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06'];
  const expected = Object.fromEntries(days.map((d) => [d, dayTruth(LA, d)]));
  // 15:00 UTC = 12h em São Paulo = 08h em Los Angeles: a conta do RedTrack passa de São Paulo para Los Angeles.
  // Como no RedTrack real, o que entrou antes continua gravado nas horas de São Paulo; o que entra depois, nas de LA.
  world.tzChange = { at: Date.parse('2026-10-06T15:00:00Z'), from: 'America/Sao_Paulo' };
  world.accountTz = LA;
  const check = (label) => {
    for (const d of days) {
      const o = metrics.overview({ from: d, to: d, currency: 'USD' }).totals;
      assert.equal(o.clicks, expected[d].clicks, `${label}: cliques de ${d}`); assert.equal(o.purchases, expected[d].purchases, `${label}: compras de ${d}`); near(o.revenue, expected[d].revenue);
      assert.equal(store.get('SELECT COUNT(*) AS n FROM rt_conversions WHERE is_purchase = 1 AND date = ?', d).n, expected[d].purchases, `${label}: conversões de ${d}`);
      assert.equal(metrics.breakdown({ from: d, to: d, dim: 'ad' }).total.clicks, expected[d].clicks, `${label}: anúncios de ${d}`);
    }
  };
  // 1) o painel percebe a troca sozinho na sincronização seguinte (16:30 UTC = 09h30 em LA)
  assert.equal((await sync.runJob('redtrack')).status, 'ok');
  await sync.runJob('directads');
  const changes = store.getSetting('redtrack.tz_changes');
  assert.equal(changes.length, 1); assert.equal(changes[0].from, 'America/Sao_Paulo'); assert.equal(changes[0].date, '2026-10-06'); assert.equal(changes[0].hour, 9);
  check('troca detectada');
  // horários das conversões: o rótulo de fuso que o RedTrack manda está errado para as antigas; o painel corrige.
  // Inclusive as da faixa em que a mesma hora existe nos dois fusos: como já estavam gravadas aqui, o horário fica.
  const instants = () => { let bad = 0; let n = 0; for (const c of world.conversions.filter((x) => mock.dateIn(LA, x.t) >= '2026-10-04')) { const r = store.get('SELECT conv_time FROM rt_conversions WHERE id = ?', c.id); n++; if (!r || Date.parse(r.conv_time) !== c.t) bad++; } return [bad, n]; };
  let [bad, n] = instants();
  // Só não dá para acertar o horário das que entraram entre a troca real (08h) e a hora em que o painel percebeu (09h):
  // elas ficam 4 h deslocadas, mas no dia certo (conferido acima).
  // (o simulador também tem conversões "do futuro" — o mundo fictício vai até o fim da hora corrente; ficam de fora)
  const gap = world.conversions.filter((c) => (c.t >= world.tzChange.at && c.t < Date.parse('2026-10-06T16:00:00Z')) || c.t > NOW + 120000).length;
  assert.ok(n > 100); assert.ok(gap > 0 && gap < 30); assert.equal(bad, gap, `${bad} de ${n} conversões com horário errado (esperado: só as ${gap} do intervalo)`);
  assert.ok(store.all("SELECT conv_time FROM rt_conversions WHERE date = '2026-10-06'").every((r) => Date.parse(r.conv_time) <= NOW + 120000), 'nenhuma conversão no futuro');
  // 2) registrando a hora exata da troca (08h) o resultado por dia é o mesmo
  store.setSetting('redtrack.tz_changes', [{ date: '2026-10-06', hour: 8, from: 'America/Sao_Paulo' }]);
  store.setSetting('redtrack.backfill_pending', true);
  assert.equal((await sync.runJob('redtrack')).status, 'ok');
  await sync.runJob('directads');
  check('troca registrada');
  [bad, n] = instants(); assert.ok(bad <= gap, `depois de registrar: ${bad} de ${n} conversões com horário errado`);
  // 2b) conversões gravadas com o horário certo antes da troca (ex.: restauradas de um backup) não são mexidas
  //     pelas sincronizações seguintes, mesmo na faixa em que a hora existe nos dois fusos
  const band = world.conversions.filter((c) => c.t < world.tzChange.at && mock.dateIn('America/Sao_Paulo', c.t) === '2026-10-06' && mock.localOf('America/Sao_Paulo', c.t).hour >= 8);
  assert.ok(band.length > 0);
  for (const c of band) store.run('UPDATE rt_conversions SET conv_time = ? WHERE id = ?', new Date(c.t).toISOString(), c.id);
  assert.equal((await sync.runJob('redtrack')).status, 'ok');
  for (const c of band) assert.equal(Date.parse(store.get('SELECT conv_time FROM rt_conversions WHERE id = ?', c.id).conv_time), c.t);
  // 3) gasto: continua sendo o do DirectAds por dia da conta
  const c = world.meta[0];
  near(campRow(c.id, '2026-10-05', '2026-10-05').spend, r2(mock.metaSpend(world, c.id, '2026-10-05', LA, NOW)), 0.005);
  // 4) hoje não sobra "hora no futuro" (não inventa custo estimado)
  const l = metrics.live('USD');
  assert.ok(l.hours.every((h) => h.hour <= 9), `horas de hoje: ${l.hours.map((h) => h.hour).join()}`);
  assert.equal(l.estimated_missing, 0);
  near(l.revenue, expected['2026-10-06'].revenue);
  // desfaz
  world.tzChange = null; world.accountTz = null;
  store.setSetting('redtrack.account_timezone', null); store.setSetting('redtrack.tz_changes', []);
  store.setSetting('redtrack.backfill_pending', true);
  assert.equal((await sync.runJob('redtrack')).status, 'ok');
  await sync.runJob('directads');
});

test('fuso inválido nas configurações não derruba o painel: vale o padrão', () => {
  store.setSetting('general.timezone', 'Horario de Brasilia');
  assert.equal(tzmod.current(), LA);
  store.setSetting('general.timezone', LA);
});
