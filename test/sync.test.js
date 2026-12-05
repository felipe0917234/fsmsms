'use strict';
// Teste de ponta a ponta: simulador das plataformas -> sincronização -> números do painel.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mock = require('./mock-platforms');

const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
let m; let store; let sync; let metrics; let redtrack; let directads; let world; let dir;

test.before(async () => {
  world = mock.buildWorld({ today: '2026-10-06', days: 30 });
  m = await mock.start({ world });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-test-'));
  Object.assign(process.env, m.env, { DATA_DIR: dir, NO_SCHEDULER: '1', RT_REFILL_MS: '1', RT_BURST: '100' });
  store = require('../server/db');
  sync = require('../server/sync');
  metrics = require('../server/metrics');
  redtrack = require('../server/integrations/redtrack');
  directads = require('../server/integrations/directads');
  store.setSecret('redtrack.api_key', m.rtKey);
  store.setSecret('directads.api_key', m.daKey);
  // Este arquivo cobre o caso geral "painel num fuso, contas de anúncio em outro" (painel em São Paulo, contas em
  // Los Angeles/Nova York). O padrão do painel — mesmo fuso das contas — é testado em timezone.test.js.
  store.setSetting('general.timezone', 'America/Sao_Paulo');
  // "agora" do simulador e do painel: 06/10/2026 03:30 em São Paulo
  m.state.now = Date.parse('2026-10-06T06:30:00Z');
});
test.after(async () => { await m.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const truth = (pred = () => true) => world.facts.filter(pred).reduce((a, f) => { a.cost += f.cost; a.revenue += f.revenue; a.clicks += f.clicks; a.purchases += f.conversions; a.ic += f.convtype1; return a; }, { cost: 0, revenue: 0, clicks: 0, purchases: 0, ic: 0 });

test('RedTrack: MCP bloqueado no plano -> cai para a API REST e sincroniza tudo', async () => {
  const r = await sync.runJob('redtrack', { from: '2026-09-07', to: '2026-10-06' });
  assert.equal(r.status, 'ok', r.message);
  assert.equal(r.transport, 'rest');
  const st = store.getSetting('redtrack.mcp_state');
  assert.equal(st.enabled, false);
  assert.match(st.message, /não está habilitado/);
  const db = store.get('SELECT SUM(cost) AS cost, SUM(revenue) AS revenue, SUM(clicks) AS clicks, SUM(purchases) AS purchases, SUM(ic) AS ic FROM rt_daily');
  const t = truth();
  near(db.cost, t.cost, 0.05); near(db.revenue, t.revenue); assert.equal(db.clicks, t.clicks); assert.equal(db.purchases, t.purchases); assert.equal(db.ic, t.ic);
  const ad = store.get('SELECT SUM(cost) AS cost, SUM(purchases) AS purchases FROM rt_ad_daily');
  near(ad.cost, t.cost - 0, 0.05); assert.equal(ad.purchases, t.purchases);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM rt_conversions').n, world.conversions.length);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM rt_conversions WHERE is_purchase = 1').n, t.purchases);
});

test('Ressincronizar não duplica nada', async () => {
  const before = store.get('SELECT COUNT(*) AS n, SUM(cost) AS c FROM rt_daily');
  const r = await sync.runJob('redtrack', { from: '2026-10-01', to: '2026-10-06' });
  assert.equal(r.status, 'ok', r.message);
  const after = store.get('SELECT COUNT(*) AS n, SUM(cost) AS c FROM rt_daily');
  assert.equal(after.n, before.n); near(after.c, before.c, 0.001);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM rt_conversions').n, world.conversions.length);
});

test('RedTrack via MCP quando o plano libera (mesmos números)', async () => {
  m.state.rtMcpEnabled = true;
  store.setSetting('redtrack.mcp_state', null);
  m.state.calls.length = 0;
  const r = await sync.runJob('redtrack', { from: '2026-09-07', to: '2026-10-06' });
  assert.equal(r.status, 'ok', r.message);
  assert.equal(r.transport, 'mcp');
  assert.ok(m.state.calls.some((c) => c === 'RTMCP tools/call:getAnalyticsReport'));
  assert.ok(!m.state.calls.some((c) => c === 'REST /rt/report'), 'não deveria usar REST para relatórios');
  const db = store.get('SELECT SUM(cost) AS cost, SUM(revenue) AS revenue, SUM(purchases) AS p FROM rt_daily');
  const t = truth();
  near(db.cost, t.cost, 0.05); near(db.revenue, t.revenue); assert.equal(db.p, t.purchases);
  m.state.rtMcpEnabled = false; store.setSetting('redtrack.mcp_state', null);
});

test('DirectAds via MCP: contas, gasto do dia e campanhas', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  const r = await sync.runJob('directads');
  assert.equal(r.status, 'ok', r.message);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM da_accounts').n, world.accounts.length);
  const camp = store.get("SELECT * FROM da_campaigns WHERE name LIKE '%AD05img%'");
  assert.ok(camp, 'campanha do Meta gravada'); assert.equal(camp.account_id, 'acc-lunar');
  // 03:30 em São Paulo = 23:30 de 05/10 em Los Angeles: o "hoje" da conta ainda é 05/10.
  const la = store.get("SELECT spend FROM da_account_daily WHERE account_id = 'acc-lunar' AND date = '2026-10-05'");
  near(la.spend, mock.accountSpend(world, world.accounts[0], '2026-10-05', m.state.now), 0.01);
  // Por campanha: "hoje" da conta (parcial) e "ontem" (dia fechado, valor definitivo).
  const days = store.all('SELECT date, final, spend FROM da_campaign_daily WHERE campaign_id = ? ORDER BY date', world.meta[0].id);
  assert.deepEqual(days.map((d) => [d.date, d.final]), [['2026-10-04', 1], ['2026-10-05', 0]]);
  near(days[0].spend, mock.metaSpend(world, world.meta[0].id, '2026-10-04', 'America/Los_Angeles', m.state.now), 0.01);
  assert.ok(store.snapshot('directads.dashboard').value.accounts.total === 23);
});

test('Painel: visão geral, quebra por dimensão e moeda', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  await sync.runJob('fx');
  // Dias anteriores ao alcance do DirectAds (ele só dá o dia de hoje e o de ontem de cada conta): vale o custo do RedTrack.
  const o = metrics.overview({ from: '2026-09-28', to: '2026-10-03', currency: 'USD' });
  const tr = truth((f) => f.date >= '2026-09-28' && f.date <= '2026-10-03');
  near(o.totals.spend, tr.cost, 0.05); near(o.totals.revenue, tr.revenue); assert.equal(o.totals.purchases, tr.purchases);
  near(o.totals.gross_profit, tr.revenue - tr.cost, 0.05);
  assert.equal(o.series.length, 6);
  assert.equal(o.prev_from, '2026-09-22'); assert.equal(o.prev_to, '2026-09-27');
  for (const dim of ['meta_campaign', 'offer', 'product', 'account', 'strategy', 'adset', 'ad', 'creative', 'date', 'source', 'rt_campaign']) {
    const b = metrics.breakdown({ from: '2026-09-28', to: '2026-10-03', dim });
    near(b.total.spend, tr.cost, 0.05); near(b.total.revenue, tr.revenue); assert.equal(b.total.purchases, tr.purchases, dim);
  }
  const byAcc = metrics.breakdown({ from: '2026-09-28', to: '2026-10-03', dim: 'account' }).rows.map((r) => r.label);
  assert.ok(byAcc.includes('CA01 - BM Lunar 07'));
  const prod = metrics.breakdown({ from: '2026-09-28', to: '2026-10-03', dim: 'product' }).rows.map((r) => r.label).sort();
  assert.deepEqual(prod, ['CardioFlush', 'LeafTide', 'MemoFlow', 'SlimSoda']);
  // BRL: cada dia convertido pela cotação do dia
  const brl = metrics.overview({ from: '2026-09-28', to: '2026-10-03', currency: 'BRL' });
  const fx = require('../server/fx');
  const expectedBrl = metrics.dailySeries('2026-09-28', '2026-10-03', 'USD').reduce((s, d) => s + d.revenue * fx.rate(d.date), 0);
  near(brl.totals.revenue, expectedBrl, 0.01);
  assert.ok(brl.totals.revenue > o.totals.revenue * 5);
});


// ---- gasto mesclado: tracking do RedTrack + gasto do DirectAds ------------------------------
const rtCost = (id, pred) => world.facts.filter((f) => f.rt_campaign_id === id && pred(f)).reduce((s, f) => s + f.cost, 0);
const r2 = (v) => Math.round(v * 100) / 100;
const campRow = (id, from, to) => metrics.breakdown({ from, to, dim: 'meta_campaign', filters: { rt_campaign_id: id } }).rows[0];

test('Gasto mesclado: o dia da conta (fuso do Meta) bate com o DirectAds; o tracking continua o do RedTrack', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  const now = m.state.now;
  // Conta em Los Angeles (SP - 4 h): o dia 04/10 da conta vai de 04/10 04:00 a 05/10 04:00 em São Paulo.
  const la = world.meta[0];
  const laStart = mock.spHour('2026-10-04', 4); const laToday = mock.spHour('2026-10-05', 4);
  const before = rtCost(la.id, (f) => f.date >= '2026-10-04' && f.t < laStart);        // horas sem número do DirectAds: RedTrack
  const closed = r2(mock.metaSpend(world, la.id, '2026-10-04', 'America/Los_Angeles', now)); // dia fechado: DirectAds
  const partialDa = r2(mock.metaSpend(world, la.id, '2026-10-05', 'America/Los_Angeles', now));
  const partialRt = rtCost(la.id, (f) => f.t >= laToday);
  assert.ok(partialDa > partialRt, 'o RedTrack está atrasado em relação ao Meta');
  const row = campRow(la.id, '2026-10-04', '2026-10-06');
  near(row.spend, before + closed + partialDa, 0.02);
  const rtAll = rtCost(la.id, (f) => f.date >= '2026-10-04');
  near(row.rt_cost, rtAll, 0.02); assert.ok(row.spend > rtAll + 1, 'o gasto mesclado é maior que o custo atrasado do RedTrack');
  // Tracking intocado: cliques, checkouts, compras e receita são os do RedTrack.
  const tr = truth((f) => f.rt_campaign_id === la.id && f.date >= '2026-10-04');
  assert.equal(row.clicks, tr.clicks); assert.equal(row.ic, tr.ic); assert.equal(row.purchases, tr.purchases); near(row.revenue, tr.revenue);
  // Conta em Nova York (SP - 1 h): ontem (05/10) fechado + hoje (06/10) parcial.
  const ny = world.meta[3];
  const nyStart = mock.spHour('2026-10-05', 1); const nyToday = mock.spHour('2026-10-06', 1);
  const nyExpected = rtCost(ny.id, (f) => f.date >= '2026-10-05' && f.t < nyStart)
    + r2(mock.metaSpend(world, ny.id, '2026-10-05', 'America/New_York', now))
    + Math.max(r2(mock.metaSpend(world, ny.id, '2026-10-06', 'America/New_York', now)), rtCost(ny.id, (f) => f.t >= nyToday));
  near(campRow(ny.id, '2026-10-05', '2026-10-06').spend, nyExpected, 0.02);
  // Cada hora cai no dia certo do painel: a soma dia a dia é igual ao total do período.
  const perDay = ['2026-10-04', '2026-10-05', '2026-10-06'].map((d) => campRow(la.id, d, d).spend);
  near(perDay.reduce((a, b) => a + b, 0), row.spend, 1e-6);
  // 06/10 em São Paulo (00h-03h) pertence ao dia 05/10 da conta: as 2 horas sem custo no RedTrack recebem o que falta.
  const trueToday = world.facts.filter((f) => f.rt_campaign_id === la.id && f.date === '2026-10-06').reduce((s, f) => s + f.trueCost, 0);
  const rtToday = rtCost(la.id, (f) => f.date === '2026-10-06');
  assert.ok(perDay[2] > rtToday * 1.3, 'horas atrasadas de hoje entram no gasto');
  assert.ok(Math.abs(perDay[2] - trueToday) / trueToday < 0.35, `gasto de hoje perto do real (${perDay[2]} x ${trueToday})`);
});

test('Gasto mesclado: anúncios somam o mesmo que a campanha, em qualquer visão', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  const range = { from: '2026-10-03', to: '2026-10-06' };
  const camp = metrics.breakdown({ ...range, dim: 'meta_campaign' });
  for (const dim of ['adset', 'ad', 'creative', 'product', 'account', 'offer', 'source', 'date', 'strategy']) near(metrics.breakdown({ ...range, dim }).total.spend, camp.total.spend, 0.01);
  near(metrics.totalsOf(metrics.dailySeries(range.from, range.to, 'USD')).spend, camp.total.spend, 0.01);
  const one = camp.rows.find((r) => r.rt_campaign_id === world.meta[2].id);
  near(metrics.breakdown({ ...range, dim: 'ad', filters: { rt_campaign_id: one.rt_campaign_id } }).total.spend, one.spend, 0.01);
  // Nenhum anúncio fica com gasto negativo nem perde o custo que o RedTrack já tinha atribuído a ele num dia parcial.
  for (const r of metrics.breakdown({ ...range, dim: 'ad' }).rows) assert.ok(r.spend >= 0);
});

test('Gasto mesclado: campanha que gasta no Meta sem nenhum clique no RedTrack aparece (e vira alerta)', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  const g = world.ghost;
  const row = campRow(g.id, '2026-10-05', '2026-10-06');
  assert.ok(row, 'linha criada só com o gasto do DirectAds');
  near(row.spend, mock.metaSpend(world, g.id, '2026-10-05', 'America/Los_Angeles', m.state.now), 0.02);
  assert.equal(row.clicks, 0); assert.equal(row.revenue, 0); assert.equal(row.untracked, true);
  assert.equal(row.label, g.name); assert.equal(row.account, 'CA01 - BM Lunar 07'); assert.equal(row.product, 'NervoCalm');
  assert.ok(metrics.alerts().some((a) => /sem nenhum clique no RedTrack/.test(a.title)));
  const total = metrics.totalsOf(metrics.dailySeries('2026-10-05', '2026-10-06', 'USD'));
  const withoutGhost = metrics.breakdown({ from: '2026-10-05', to: '2026-10-06', dim: 'meta_campaign' }).rows.filter((r) => r.rt_campaign_id !== g.id).reduce((s, r) => s + r.spend, 0);
  near(total.spend, withoutGhost + row.spend, 0.01);
});

test('Gasto mesclado: dia parcial nunca fica abaixo do RedTrack; dia fechado segue o DirectAds; dá para desligar', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  const spend = require('../server/spend');
  const c = world.meta[0];
  const orig = store.all('SELECT * FROM da_campaign_daily WHERE campaign_id = ?', c.id);
  const laToday = mock.spHour('2026-10-05', 4);
  const rtPartial = rtCost(c.id, (f) => f.t >= laToday);
  const at = (d) => campRow(c.id, d, d).spend;
  // DirectAds devolveu um parcial menor que o RedTrack (cache velho): não derruba o gasto.
  store.run("UPDATE da_campaign_daily SET spend = 1 WHERE campaign_id = ? AND date = '2026-10-05'", c.id);
  spend.rebuild();
  near(at('2026-10-06'), rtCost(c.id, (f) => f.date === '2026-10-06'), 0.01); // 00h-03h de 06/10 = fim do dia 05/10 da conta
  near(campRow(c.id, '2026-10-05', '2026-10-06').spend, rtCost(c.id, (f) => f.date === '2026-10-05' && f.t < laToday) * (r2(mock.metaSpend(world, c.id, '2026-10-04', 'America/Los_Angeles', m.state.now)) / rtCost(c.id, (f) => f.t >= mock.spHour('2026-10-04', 4) && f.t < laToday)) + rtPartial, 0.05);
  // Dia fechado com valor menor que o RedTrack: o DirectAds manda (o Meta é a fonte da cobrança).
  store.run("UPDATE da_campaign_daily SET spend = 10, final = 1 WHERE campaign_id = ? AND date = '2026-10-05'", c.id);
  spend.rebuild();
  const closedShare = at('2026-10-06') / 10; // horas 00h-03h de 06/10 = fatia do dia 05/10 da conta
  assert.ok(closedShare > 0 && closedShare < 1);
  // Dia fechado com ZERO no DirectAds e custo no RedTrack: leitura falha, fica o RedTrack.
  store.run("UPDATE da_campaign_daily SET spend = 0, final = 1 WHERE campaign_id = ? AND date = '2026-10-05'", c.id);
  spend.rebuild();
  near(at('2026-10-06'), rtCost(c.id, (f) => f.date === '2026-10-06'), 0.01);
  // Fonte = RedTrack: tudo volta a ser o custo do tracker.
  store.setSetting('spend.source', 'redtrack'); spend.rebuild();
  const tr = truth((f) => f.date >= '2026-10-04' && f.date <= '2026-10-06');
  near(metrics.breakdown({ from: '2026-10-04', to: '2026-10-06', dim: 'meta_campaign' }).total.spend, tr.cost, 0.05);
  assert.equal(campRow(world.ghost.id, '2026-10-05', '2026-10-06'), undefined);
  store.setSetting('spend.source', 'directads');
  store.run('DELETE FROM da_campaign_daily WHERE campaign_id = ?', c.id); store.upsert('da_campaign_daily', orig);
  spend.rebuild();
  assert.ok(campRow(c.id, '2026-10-04', '2026-10-06').spend > rtCost(c.id, (f) => f.date >= '2026-10-04') + 1);
});

test('Gasto mesclado: leitura parcial que ficou velha não segura o gasto; horas depois da leitura voltam a ser estimadas', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  const spend = require('../server/spend');
  const c = world.meta[0];
  // 04/10 (horas 00h-03h sem número do DirectAds) e 05/10 (parte parcial) estão "abertos": se o RedTrack passar a ter
  // mais custo para o dia (ele alcançou o Meta depois, com o painel fechado), o gasto acompanha.
  const before = campRow(c.id, '2026-10-05', '2026-10-05').spend;
  const rows = store.all("SELECT * FROM rt_daily WHERE rt_campaign_id = ? AND date = '2026-10-05'", c.id);
  store.run("UPDATE rt_daily SET cost = cost * 3 WHERE rt_campaign_id = ? AND date = '2026-10-05'", c.id);
  const rt3 = rows.reduce((a, r) => a + r.cost * 3, 0);
  assert.ok(rt3 > before);
  near(campRow(c.id, '2026-10-05', '2026-10-05').spend, rt3, 0.01);
  near(metrics.breakdown({ from: '2026-10-05', to: '2026-10-05', dim: 'ad', filters: { rt_campaign_id: c.id } }).total.spend, rt3, 0.01);
  store.upsert('rt_daily', rows);
  near(campRow(c.id, '2026-10-05', '2026-10-05').spend, before, 1e-9);

  // DirectAds lido pela última vez à 01:10 (São Paulo): cobre as horas 00h e 01h; 02h e 03h voltam para a estimativa.
  const readAt = Date.parse('2026-10-06T04:10:00Z');
  const orig = store.all('SELECT * FROM da_campaign_daily WHERE final = 0');
  for (const r of orig) {
    const acc = store.get('SELECT a.timezone AS tz FROM da_campaigns c JOIN da_accounts a ON a.id = c.account_id WHERE c.id = ?', r.campaign_id);
    store.run('UPDATE da_campaign_daily SET spend = ?, updated_at = ? WHERE campaign_id = ? AND date = ?', r2(mock.metaSpend(world, r.campaign_id, r.date, acc.tz, readAt)), new Date(readAt).toISOString(), r.campaign_id, r.date);
  }
  spend.rebuild();
  const l = metrics.live('USD');
  assert.ok(l.estimated_missing > 0 && l.lag_hours >= 1, 'horas depois da última leitura do DirectAds são estimadas');
  const trueToday = world.facts.filter((f) => f.date === '2026-10-06').reduce((a, f) => a + f.trueCost, 0) + world.ghost.perHour * 3;
  assert.ok(Math.abs(l.spend - trueToday) / trueToday < 0.3, `gasto de hoje perto do real (${l.spend} x ${trueToday})`);
  near(l.hours.reduce((a, h) => a + h.spend, 0), l.spend - l.estimated_missing, 0.01);
  // o total de um período que inclui hoje soma a mesma estimativa: o "Gasto" da faixa principal bate com o do quadro "Hoje"
  const ov = metrics.overview({ from: l.date, to: l.date });
  near(ov.totals.spend, l.spend, 0.01); near(ov.totals.spend_pending, l.estimated_missing, 0.01);
  near(ov.series[0].gross_profit, ov.series[0].revenue - l.spend, 0.01);
  const dayBefore = metrics.overview({ from: '2026-10-04', to: '2026-10-04' });
  assert.equal(dayBefore.totals.spend_pending, 0, 'dias fechados não levam estimativa');
  // contas agrupadas por fuso: cada grupo com o seu "hoje" e a hora do seu dia em que ele começou
  assert.ok(l.account_groups.length >= 1 && l.account_groups.every((g) => g.accounts > 0 && g.start_hour >= 0 && g.start_hour <= 23));
  near(l.account_groups.reduce((a, g) => a + g.today, 0), l.directads_today, 0.01);
  store.upsert('da_campaign_daily', orig); spend.rebuild();
  assert.equal(metrics.live('USD').estimated_missing, 0);
});

test('Gasto mesclado: fuso estranho numa conta não derruba nada; tráfego sem anúncio não se mistura com "sem tracking"', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  const spend = require('../server/spend');
  store.run("UPDATE da_accounts SET timezone = 'Pacific Time' WHERE id = 'acc-lunar'");
  assert.doesNotThrow(() => spend.rebuild()); assert.doesNotThrow(() => metrics.live('USD')); assert.doesNotThrow(() => metrics.overview({ from: '2026-10-04', to: '2026-10-06', currency: 'USD' }));
  store.run("UPDATE da_accounts SET timezone = 'America/Los_Angeles' WHERE id = 'acc-lunar'"); spend.rebuild();
  const cr = metrics.breakdown({ from: '2026-10-05', to: '2026-10-06', dim: 'creative' }).rows;
  const untracked = cr.find((r) => r.label === '(sem tracking no RedTrack)'); const noAd = cr.find((r) => r.label === '(sem anúncio)');
  assert.ok(untracked && untracked.clicks === 0 && untracked.spend > 0, 'gasto só do DirectAds fica na própria linha');
  assert.ok(noAd && noAd.clicks === 5 && noAd.spend === 0, 'cliques orgânicos ficam em "(sem anúncio)"');
});

test('Hoje: o recorte do Gerenciador (dia da conta) aparece ao lado do gasto desde a meia-noite', async (t) => {
  // 16:30Z = 13:30 em São Paulo e 09:30 em Los Angeles: o "hoje" do Meta começou às 04h de Brasília.
  const now = Date.parse('2026-10-06T16:30:00Z');
  t.mock.timers.enable({ apis: ['Date'], now }); m.state.now = now;
  assert.equal((await sync.runJob('directads')).status, 'ok');
  const l = metrics.live('USD');
  // A conta que mais gastou "hoje" dá a referência. No simulador os cliques acabam às 03h, então a de Nova York
  // (dia começa à 01h de Brasília) lidera; na vida real, com contas em Los Angeles, a virada é às 04h.
  const lead = world.accounts.map((acc) => [acc, mock.accountSpend(world, acc, mock.dateIn(acc.tz, now), now)]).sort((x, y) => y[1] - x[1])[0][0];
  assert.equal(l.account_day.timezone, lead.tz); assert.equal(l.account_day.start_hour, lead.tz === 'America/New_York' ? 1 : 4); assert.equal(l.account_day.started_today, true);
  // Gasto de hoje (desde 00h) = parte que o Meta conta como ontem + parte do "hoje" do Meta.
  near(l.account_day.spend_prev_day + l.account_day.spend_same_day, l.spend_directads, 0.01);
  assert.ok(l.account_day.spend_prev_day > 0, 'as horas de 00h às 04h pertencem ao dia anterior da conta');
  // O número "hoje no Gerenciador" é a soma do dia de cada conta — o que o DirectAds/Meta mostram.
  const metaToday = world.accounts.reduce((a, acc) => a + mock.accountSpend(world, acc, mock.dateIn(acc.tz, now), now), 0);
  near(l.directads_today, metaToday, 0.05);
  // volta ao cenário dos outros testes
  t.mock.timers.setTime(Date.parse('2026-10-06T06:30:00Z')); m.state.now = Date.parse('2026-10-06T06:30:00Z');
  store.run('DELETE FROM da_campaign_daily'); store.run('DELETE FROM da_account_daily');
  assert.equal((await sync.runJob('directads')).status, 'ok');
  const early = metrics.live('USD');
  assert.equal(early.account_day.timezone, 'America/Los_Angeles'); assert.equal(early.account_day.start_hour, 4);
  assert.equal(early.account_day.started_today, false, 'antes das 04h o dia da conta ainda é o que começou ontem');
  assert.equal(early.account_day.revenue, null);
});

test('DirectAds: resumo por conta atrasado (zerado) não impede a leitura das campanhas de hoje', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  // 03:30 em São Paulo = 02:30 em Nova York. A foto do resumo é de 6 h atrás: para a conta de NY, "hoje" ainda vem zerado.
  store.run('DELETE FROM da_campaign_daily'); store.run('DELETE FROM da_account_daily');
  m.state.dailyLag = 6 * 3600000;
  const r = await sync.runJob('directads');
  m.state.dailyLag = 0;
  assert.equal(r.status, 'ok', r.message);
  assert.equal(store.get("SELECT spend FROM da_account_daily WHERE account_id = 'acc-joao' AND date = '2026-10-06'").spend, 0, 'resumo da conta ainda zerado');
  const ny = world.meta[3];
  const row = store.get("SELECT spend, final FROM da_campaign_daily WHERE campaign_id = ? AND date = '2026-10-06'", ny.id);
  assert.ok(row && row.final === 0, 'campanhas de hoje lidas mesmo assim');
  near(row.spend, mock.metaSpend(world, ny.id, '2026-10-06', 'America/New_York', m.state.now), 0.01);
  // e o quadro "hoje no Gerenciador" usa a soma das campanhas quando o resumo está atrasado
  const nyToday = world.meta.filter((x) => x.account.id === 'acc-joao').reduce((a, x) => a + r2(mock.metaSpend(world, x.id, '2026-10-06', 'America/New_York', m.state.now)), 0);
  assert.ok(nyToday > 0); assert.ok(metrics.live('USD').directads_today >= nyToday - 0.01);
  store.run('DELETE FROM da_campaign_daily'); store.run('DELETE FROM da_account_daily');
  assert.equal((await sync.runJob('directads')).status, 'ok');
});

test('DirectAds: resposta que chega depois da virada do dia da conta é descartada', async (t) => {
  // 06:59:50Z = 23:59:50 em Los Angeles; a lista de campanhas responde 20 s depois, já no dia seguinte da conta.
  const before = Date.parse('2026-10-06T06:59:50Z'); const after = Date.parse('2026-10-06T07:00:10Z');
  t.mock.timers.enable({ apis: ['Date'], now: before }); m.state.now = before;
  const c = world.meta[0];
  const rowsBefore = store.all('SELECT date, spend, final FROM da_campaign_daily WHERE campaign_id = ? ORDER BY date', c.id);
  m.state.onCall = (tool) => { if (tool === 'list_campaigns') { t.mock.timers.setTime(after); m.state.now = after; } };
  const r = await sync.runJob('directads');
  m.state.onCall = null;
  assert.equal(r.status, 'ok', r.message);
  assert.deepEqual(store.all('SELECT date, spend, final FROM da_campaign_daily WHERE campaign_id = ? ORDER BY date', c.id), rowsBefore, 'nada foi carimbado no dia errado');
  t.mock.timers.setTime(Date.parse('2026-10-06T06:30:00Z')); m.state.now = Date.parse('2026-10-06T06:30:00Z');
  store.run('DELETE FROM da_campaign_daily'); store.run('DELETE FROM da_account_daily');
  assert.equal((await sync.runJob('directads')).status, 'ok');
});

test('Repartição do gasto pelas horas (allocate) e conversão de fuso', () => {
  const { allocate } = require('../server/spend');
  const { zonedToUtc } = require('../server/util');
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  // Sem atraso: só ajusta a escala.
  let out = allocate([{ cost: 10, clicks: 20 }, { cost: 30, clicks: 60 }], 44);
  near(out[0], 11, 1e-9); near(out[1], 33, 1e-9);
  out = allocate([{ cost: 10, clicks: 20 }, { cost: 30, clicks: 60 }], 20);
  near(out[0], 5, 1e-9); near(out[1], 15, 1e-9);
  // Hora atrasada (cliques sem custo): o que falta vai para ela, não para as horas que já estavam certas.
  out = allocate([{ cost: 10, clicks: 20 }, { cost: 10, clicks: 20 }, { cost: 0, clicks: 16 }], 27);
  near(out[0], 10, 1e-9); near(out[1], 10, 1e-9); near(out[2], 7, 1e-9);
  // Falta mais do que a hora atrasada explica: ela recebe a estimativa e o resto sobe tudo junto.
  out = allocate([{ cost: 10, clicks: 20 }, { cost: 10, clicks: 20 }, { cost: 0, clicks: 20 }], 36);
  near(sum(out), 36, 1e-9); near(out[0], 12, 1e-9); near(out[2], 12, 1e-9);
  // Nenhuma hora com custo: pelos cliques. Sem cliques: por igual.
  out = allocate([{ cost: 0, clicks: 30 }, { cost: 0, clicks: 10 }], 8); near(out[0], 6, 1e-9); near(out[1], 2, 1e-9);
  out = allocate([{ cost: 0, clicks: 0 }, { cost: 0, clicks: 0 }], 8); near(out[0], 4, 1e-9);
  out = allocate([{ cost: 5, clicks: 0 }, { cost: 0, clicks: 0 }], 8); near(sum(out), 8, 1e-9);
  // Fuso: meia-noite em Los Angeles e São Paulo, com e sem horário de verão.
  assert.equal(zonedToUtc('2026-10-05', 0, 'America/Los_Angeles').toISOString(), '2026-10-05T07:00:00.000Z');
  assert.equal(zonedToUtc('2026-12-05', 0, 'America/Los_Angeles').toISOString(), '2026-12-05T08:00:00.000Z');
  assert.equal(zonedToUtc('2026-11-01', 0, 'America/Los_Angeles').toISOString(), '2026-11-01T07:00:00.000Z', 'dia da virada do horário de verão');
  assert.equal(zonedToUtc('2026-11-02', 0, 'America/Los_Angeles').toISOString(), '2026-11-02T08:00:00.000Z');
  assert.equal(zonedToUtc('2026-10-06', 3, 'America/Sao_Paulo', 30).toISOString(), '2026-10-06T06:30:00.000Z');
});

test('Despesas, taxas e imposto entram no lucro líquido', () => {
  const expenses = require('../server/expenses');
  const base = metrics.totalsOf(metrics.dailySeries('2026-10-01', '2026-10-05', 'USD'));
  expenses.create({ date: '2026-09-17', category: 'Ferramentas', description: 'DirectAds', amount: 310, currency: 'USD', recurrence: 'monthly', spread: true }); // 10/dia em outubro
  expenses.create({ date: '2026-10-03', category: 'Contas/BM/Perfis', amount: 535, currency: 'BRL', recurrence: 'none' });
  store.setSetting('fees.ad_spend_pct', 3.5); store.setSetting('fees.tax_pct', 6); store.setSetting('fees.tax_base', 'revenue');
  const t = metrics.totalsOf(metrics.dailySeries('2026-10-01', '2026-10-05', 'USD'));
  const fx = require('../server/fx');
  const exp = 5 * 10 + 535 / fx.rate('2026-10-03');
  near(t.expenses, exp, 0.01);
  near(t.ad_fee, base.spend * 0.035, 0.01);
  near(t.tax, base.revenue * 0.06, 0.01);
  near(t.net_profit, base.revenue - base.spend - t.ad_fee - exp - t.tax, 0.02);
  // Imposto sobre o lucro: a base é o mês de calendário inteiro, repartida pelos dias conforme a receita.
  store.setSetting('fees.tax_base', 'profit');
  const month = metrics.totalsOf(metrics.dailySeries('2026-10-01', '2026-10-31', 'USD'));
  const monthPre = month.revenue - month.spend - month.ad_fee - month.revenue_fee - month.expenses;
  near(month.tax, Math.max(0, monthPre) * 0.06, 0.02);
  const p = metrics.totalsOf(metrics.dailySeries('2026-10-01', '2026-10-05', 'USD'));
  near(p.tax, month.tax * (p.revenue / month.revenue), 0.02);
  // O mesmo dia tem o mesmo imposto visto sozinho ou dentro de um período maior.
  const alone = metrics.dailySeries('2026-10-03', '2026-10-03', 'USD')[0];
  const inside = metrics.dailySeries('2026-09-20', '2026-10-05', 'USD').find((d) => d.date === '2026-10-03');
  near(alone.tax, inside.tax, 1e-9); near(alone.net_profit, inside.net_profit, 1e-9);
  store.setSetting('fees.ad_spend_pct', 0); store.setSetting('fees.tax_pct', 0);
});

test('Recorrências de despesa', () => {
  const { occurrences } = require('../server/expenses');
  const e = (o) => ({ active: 1, spread: 0, recurrence: 'none', recur_until: null, amount: 100, ...o });
  assert.equal(occurrences(e({ date: '2026-01-31', recurrence: 'monthly' }), '2026-01-01', '2026-04-30').map((x) => x.date).join(), '2026-01-31,2026-02-28,2026-03-31,2026-04-30');
  assert.equal(occurrences(e({ date: '2026-10-01', recurrence: 'weekly' }), '2026-10-10', '2026-10-25').map((x) => x.date).join(), '2026-10-15,2026-10-22');
  assert.equal(occurrences(e({ date: '2026-10-01', recurrence: 'daily', recur_until: '2026-10-03' }), '2026-09-01', '2026-10-31').length, 3);
  const sp = occurrences(e({ date: '2026-02-10', spread: 1 }), '2026-02-01', '2026-02-28');
  assert.equal(sp.length, 28); near(sp.reduce((a, x) => a + x.amount, 0), 100, 1e-9);
  assert.equal(occurrences(e({ date: '2026-10-01', active: 0 }), '2026-10-01', '2026-10-31').length, 0);
  assert.equal(occurrences(e({ date: '2026-11-05', recurrence: 'monthly' }), '2026-10-01', '2026-10-31').length, 0);
});

test('Hoje ao vivo: estima o custo que o RedTrack ainda não recebeu', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  const l = metrics.live('USD');
  assert.equal(l.date, '2026-10-06');
  // Com o gasto vindo do DirectAds, as horas que o RedTrack ainda não recebeu já estão no número.
  const trueToday = world.facts.filter((f) => f.date === '2026-10-06').reduce((s, f) => s + f.trueCost, 0);
  assert.equal(l.spend_source, 'directads');
  assert.ok(l.spend > l.spend_redtrack_only * 1.3, 'gasto de hoje maior que o custo atrasado do RedTrack');
  assert.ok(Math.abs(l.spend - trueToday) / trueToday < 0.3, `perto do gasto real (${l.spend} x ${trueToday})`);
  assert.equal(l.estimated_missing, 0, 'nada a estimar: todas as campanhas pagas estão cobertas pelo DirectAds');
  near(l.profit, l.revenue - l.spend, 1e-6);
  assert.ok(l.directads_today > 0, 'gasto ao vivo do DirectAds');
  // Voltando a fonte para o RedTrack, vale a estimativa antiga pelas horas sem custo.
  store.setSetting('spend.source', 'redtrack');
  const old = metrics.live('USD');
  store.setSetting('spend.source', 'directads');
  assert.ok(old.lag_hours >= 1, 'detecta horas sem custo'); assert.ok(old.estimated_missing > 0);
  near(old.spend, old.spend_redtrack_only + old.estimated_missing, 1e-6);
});

test('Nomes de campanha viram produto / estratégia / estrutura / criativo / conta', () => {
  assert.deepEqual(metrics.parseName('[MemoFlow][BIDCAP][1-50-1][AD05img]CA01 - BM Lunar 07'),
    { product: 'MemoFlow', strategy: 'BIDCAP', structure: '1-50-1', creative: 'AD05img', account: 'CA01 - BM Lunar 07', extras: [] });
  const p = metrics.parseName('[MemoFlow][BIDCAP][Ctlg][1-10-3][A]CA03 - BM Adriana Matos 1');
  assert.equal(p.product, 'MemoFlow'); assert.equal(p.structure, '1-10-3'); assert.deepEqual(p.extras, ['Ctlg', 'A']); assert.equal(p.account, 'CA03 - BM Adriana Matos 1');
  assert.equal(metrics.parseName('[MemoFlow][CBO][1-10-10]CA01 - USD - BM04').account, 'CA01 - USD - BM04');
  assert.equal(metrics.parseName('Campanha sem tags').account, 'Campanha sem tags');
  assert.equal(metrics.parseName('').product, '');
});

test('H&W Hub: pacote do sincronizador, fluxo de caixa e conciliação', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  const hw = require('../server/integrations/hwhub');
  const purchases = world.conversions.filter((c) => c.type === 'Purchase' && c.conv_time.slice(0, 10) === '2026-10-05');
  const orders = purchases.slice(1).map((c, i) => ({ id: `ord-${i}`, orderNumber: `ORD-${i}`, utm: { sub1: c.clickid, utm_campaign: c.rt_campaign, utm_content: c.rt_ad }, status: 'PAID', currency: 'USD', type: 'INITIAL', isTest: false,
    paidAt: c.conv_time, externalCreatedAt: c.conv_time, products: [{ sku: 'MMFL', name: 'MemoFlow 3 + 3 Bottles', isUpsell: false, affiliateCommission: { valueGross: 12000, valueFee: 0, valueNet: 12000, commissionType: 'CPA' } }],
    customer: { name: 'Cliente Teste' }, values: { totalGross: 12000, totalNet: 12000, totalFee: 0 } }));
  orders.push({ id: 'ord-x', orderNumber: 'ORD-X', utm: { sub1: 'click_inexistente' }, status: 'PAID', currency: 'USD', paidAt: '2026-10-05T10:00:00-03:00', products: [], values: { totalGross: 12000, totalNet: 12000, totalFee: 0 } });
  const finances = [
    { id: 'f1', code: 'cmm_1', category: 'COMMISSION', type: 'IN', status: 'PENDING', currency: 'USD', grossValue: 12000, netValue: 12000, feeValue: 0, createdAt: '2026-10-06T05:33:39Z', releaseAt: '2026-10-13T05:33:39Z' },
    { id: 'f2', code: 'cmm_2', category: 'COMMISSION', type: 'IN', status: 'PENDING', currency: 'USD', grossValue: 12000, netValue: 12000, feeValue: 0, createdAt: '2026-10-06T05:23:39Z', releaseAt: '2026-10-13T05:23:39Z' },
    { id: 'f3', code: 'wth_1', category: 'WITHDRAW', type: 'OUT', status: 'RELEASED', currency: 'USD', grossValue: -14512, netValue: -14512, feeValue: 0, createdAt: '2026-09-29T19:07:43Z', releaseAt: '2026-09-30T16:47:26Z' },
  ];
  const r = hw.ingest({ orders, finances, balance: { balance: { available: 12000, pending: { release: 324000, retention: 0 } }, withdraws: { approved: 178433, pending: 0 } } });
  assert.equal(r.orders, orders.length); assert.equal(r.finances, 3);
  assert.equal(hw.ingest({ orders, finances }).orders, orders.length, 'reenvio é idempotente');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM hw_orders').n, orders.length);
  const cf = metrics.cashflow({ currency: 'USD' });
  assert.equal(cf.source, 'hwhub'); near(cf.balance.available, 120); near(cf.balance.pending_release, 3240); near(cf.pending_total, 240);
  assert.equal(cf.schedule[0].date, '2026-10-13'); assert.equal(cf.withdrawals.length, 1); near(cf.withdrawals[0].amount, 145.12);
  const rec = metrics.reconcile({ from: '2026-10-05', to: '2026-10-05' });
  assert.equal(rec.rt.count, purchases.length); assert.equal(rec.hw.count, orders.length);
  assert.equal(rec.matched, purchases.length - 1); assert.equal(rec.only_rt.length, 1); assert.equal(rec.only_hw.length, 1);
  assert.equal(rec.only_hw[0].order_number, 'ORD-X');
});

test('DirectAds: dia fechado é relido até o número assentar, depois não gasta mais chamadas', async (t) => {
  const yesterdayCalls = async (now) => {
    t.mock.timers.setTime(now); m.state.now = now; m.state.calls.length = 0; m.state.args = [];
    const r = await sync.runJob('directads'); assert.equal(r.status, 'ok', r.message);
    return m.state.args.filter((a) => a.tool === 'list_campaigns' && a.datePreset === 'yesterday').map((a) => a.adAccountId);
  };
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  // 06/10 10:00Z = 03:00 em Los Angeles: 3 h depois da virada, o "ontem" (05/10) ainda é relido.
  const early = Date.parse('2026-10-06T10:00:00Z');
  assert.ok((await yesterdayCalls(early)).includes('acc-lunar'));
  assert.ok((await yesterdayCalls(early + 20 * 60000)).includes('acc-lunar'), 'ainda dentro das 6 h: relê');
  // 14:00Z = 07:00 em Los Angeles: primeira leitura depois das 6 h grava o valor assentado...
  const late = Date.parse('2026-10-06T14:00:00Z');
  assert.ok((await yesterdayCalls(late)).includes('acc-lunar'));
  // ...e as seguintes não chamam mais o "ontem" dessa conta.
  assert.ok(!(await yesterdayCalls(late + 20 * 60000)).includes('acc-lunar'), 'dia assentado: não relê');
  assert.equal(store.get("SELECT final FROM da_campaign_daily WHERE campaign_id = ? AND date = '2026-10-05'", world.meta[0].id).final, 1);
  // volta o relógio e os dados para o cenário dos outros testes
  store.run('DELETE FROM da_campaign_daily'); store.run('DELETE FROM da_account_daily');
  await yesterdayCalls(Date.parse('2026-10-06T06:30:00Z'));
});

test('Ações: pausar campanha exige chave com escrita', async () => {
  await assert.rejects(() => directads.setCampaignStatus('acc-lunar', [world.meta[0].id], 'pause'), /somente leitura/);
  m.state.daWritable = true;
  await directads.setCampaignStatus('acc-lunar', [world.meta[0].id], 'pause');
  assert.equal(store.get('SELECT status FROM da_campaigns WHERE id = ?', world.meta[0].id).status, 'PAUSED');
  await directads.setCampaignStatus('acc-lunar', [world.meta[0].id], 'activate');
  assert.equal(store.get('SELECT status FROM da_campaigns WHERE id = ?', world.meta[0].id).status, 'ACTIVE');
  m.state.daWritable = false;
});

test('Chave errada vira erro claro no registro de sincronização (sem vazar a chave)', async () => {
  store.setSecret('redtrack.api_key', 'chave_errada_123456');
  const r = await sync.runJob('redtrack');
  assert.equal(r.status, 'error');
  assert.match(r.message, /recusou a chave/);
  const log = store.get('SELECT * FROM sync_log ORDER BY id DESC LIMIT 1');
  assert.equal(log.status, 'error'); assert.ok(!log.message.includes('chave_errada_123456'));
  store.setSecret('redtrack.api_key', m.rtKey);
});

test('Números digitados no padrão brasileiro', () => {
  const { numBr, num } = require('../server/util');
  assert.equal(numBr('1.234,56'), 1234.56); assert.equal(numBr('10.000'), 10000); assert.equal(numBr('197'), 197);
  assert.equal(numBr('5,41'), 5.41); assert.equal(numBr('R$ 1.500,00'), 1500); assert.equal(numBr('0.46'), 0.46); assert.equal(numBr('12.5'), 12.5);
  assert.equal(numBr('1.000.000'), 1000000); assert.equal(numBr(42.5), 42.5); assert.ok(Number.isNaN(numBr('abc'))); assert.ok(Number.isNaN(numBr('')));
  assert.equal(num('50.00'), 50); assert.equal(num('1.234'), 1.234, 'valor de API não é reinterpretado'); assert.equal(num(null), 0); assert.equal(num('x', 7), 7);
});

test('Resposta estranha com HTTP 200 não apaga dados (e fica registrada como erro)', async () => {
  const before = store.get('SELECT COUNT(*) AS n, SUM(cost) AS c FROM rt_daily');
  const convBefore = store.get('SELECT COUNT(*) AS n FROM rt_conversions').n;
  m.state.report200Error = true;
  const r = await sync.runJob('redtrack', { from: '2026-09-07', to: '2026-10-06' });
  m.state.report200Error = false;
  assert.equal(r.status, 'error'); assert.match(r.message, /resposta inesperada/);
  const after = store.get('SELECT COUNT(*) AS n, SUM(cost) AS c FROM rt_daily');
  assert.equal(after.n, before.n); near(after.c, before.c, 1e-6);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM rt_conversions').n, convBefore);
});

test('Período que já tinha dados e volta vazio é preservado, com aviso', async () => {
  const before = store.get('SELECT COUNT(*) AS n FROM rt_daily').n;
  m.state.reportEmpty = true;
  const r = await sync.runJob('redtrack', { from: '2026-09-20', to: '2026-10-06' });
  m.state.reportEmpty = false;
  assert.equal(r.status, 'partial'); assert.match(r.message, /mantive os dados anteriores/);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM rt_daily').n, before);
});

test('Paginação: relatórios e conversões com página menor que o total', async () => {
  m.state.maxPer = 50; // o servidor entrega menos linhas por página do que pedimos
  const r = await sync.runJob('redtrack', { from: '2026-09-07', to: '2026-10-06' });
  m.state.maxPer = 0;
  assert.equal(r.status, 'ok', r.message);
  const t = truth();
  const db = store.get('SELECT SUM(cost) AS cost, SUM(revenue) AS revenue, SUM(clicks) AS clicks FROM rt_daily');
  near(db.cost, t.cost, 0.05); near(db.revenue, t.revenue); assert.equal(db.clicks, t.clicks);
  const ad = store.get('SELECT SUM(clicks) AS clicks, SUM(purchases) AS p FROM rt_ad_daily');
  assert.equal(ad.p, t.purchases);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM rt_conversions').n, world.conversions.length);
});

test('Rotina cobre os dias em que o painel ficou fechado', async (t) => {
  // Última sincronização boa: 5 dias atrás. A próxima rotina precisa voltar até lá, não só 3 dias.
  store.run("UPDATE sync_log SET finished_at = '2026-10-01T15:00:00.000Z' WHERE integration = 'redtrack' AND status IN ('ok', 'partial')");
  store.run("DELETE FROM rt_daily WHERE date IN ('2026-10-01', '2026-10-02')");
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  const r = await sync.runJob('redtrack');
  assert.equal(r.status, 'ok', r.message);
  assert.match(r.message, /^2026-09-30 → 2026-10-06/);
  const tr = truth((f) => f.date === '2026-10-01' || f.date === '2026-10-02');
  near(store.get("SELECT SUM(cost) AS c FROM rt_daily WHERE date IN ('2026-10-01', '2026-10-02')").c, tr.cost, 0.05);
});

test('Pedido de período durante uma rotina em andamento não é descartado', async () => {
  m.state.calls.length = 0;
  const routine = sync.runJob('redtrack');
  const specific = sync.runJob('redtrack', { from: '2026-09-10', to: '2026-09-12' });
  const [a, b] = await Promise.all([routine, specific]);
  assert.equal(a.status, 'ok', a.message); assert.equal(b.status, 'ok', b.message);
  assert.match(b.message, /^2026-09-10 → 2026-09-12/);
  assert.equal(sync.state().redtrack.running, false);
});

test('Detalhar conjuntos/anúncios com filtro de produto, conta ou oferta', () => {
  const range = { from: '2026-09-30', to: '2026-10-05' };
  const memo = metrics.breakdown({ ...range, dim: 'meta_campaign', filters: { product: 'MemoFlow' } });
  const adsets = metrics.breakdown({ ...range, dim: 'adset', filters: { product: 'MemoFlow' } });
  assert.ok(adsets.rows.length > 3);
  near(adsets.total.spend, memo.total.spend, 0.05); assert.equal(adsets.total.purchases, memo.total.purchases);
  const one = memo.rows[0];
  const drill = metrics.breakdown({ ...range, dim: 'ad', filters: { product: 'MemoFlow', rt_campaign_id: one.rt_campaign_id } });
  near(drill.total.spend, one.spend, 0.05);
  const acc = metrics.breakdown({ ...range, dim: 'creative', filters: { account: 'CA01 - BM Lunar 07' } });
  const accCamp = metrics.breakdown({ ...range, dim: 'meta_campaign', filters: { account: 'CA01 - BM Lunar 07' } });
  near(acc.total.spend, accCamp.total.spend, 0.05); assert.ok(acc.rows.length >= 2);
  assert.equal(metrics.breakdown({ ...range, dim: 'adset', filters: { product: 'NaoExiste' } }).rows.length, 0);
});

test('Conciliação casa um-para-um: duplicata no tracker e pedido extra no H&W aparecem', () => {
  const hw = require('../server/integrations/hwhub');
  store.run('DELETE FROM hw_orders'); store.run('DELETE FROM hw_finance');
  const day = '2026-10-04';
  const pur = store.all('SELECT * FROM rt_conversions WHERE is_purchase = 1 AND date = ? ORDER BY conv_time', day);
  assert.ok(pur.length >= 4);
  const order = (id, click, paidAt, extra = {}) => ({ id, orderNumber: id.toUpperCase(), utm: { sub1: click }, status: 'PAID', type: 'INITIAL', currency: 'USD', paidAt, products: [], values: { totalNet: 12000, totalGross: 12000 }, ...extra });
  const orders = pur.map((c, i) => order(`o${i}`, c.clickid, c.conv_time));
  orders.push(order('rec', pur[0].clickid, `${day}T12:00:00-03:00`, { type: 'RECURRING' })); // 2 pedidos, 1 compra no tracker
  hw.ingest({ orders, finances: [] });
  // duplica uma compra no tracker (postback em dobro)
  const dup = { ...pur[1], id: 'dup-1' };
  store.upsert('rt_conversions', [dup]);
  const rec = metrics.reconcile({ from: day, to: day });
  assert.equal(rec.rt.count, pur.length + 1); assert.equal(rec.hw.count, pur.length + 1);
  assert.equal(rec.only_rt.length, 1); assert.equal(rec.only_hw.length, 1);
  assert.equal(rec.only_hw[0].id, 'rec'); assert.equal(rec.matched, pur.length);
  store.run("DELETE FROM rt_conversions WHERE id = 'dup-1'");
  // venda paga 23:59 com conversão registrada 00:01 do dia seguinte continua casada
  store.run('DELETE FROM hw_orders');
  const next = store.get("SELECT * FROM rt_conversions WHERE is_purchase = 1 AND date = '2026-10-05' ORDER BY conv_time LIMIT 1");
  hw.ingest({ orders: [order('edge', next.clickid, `${day}T23:59:30-03:00`)], finances: [] });
  const edge = metrics.reconcile({ from: day, to: day });
  assert.equal(edge.only_hw.length, 0, 'pedido da borda casa com a conversão do dia seguinte');
});

test('Estimativa de custo atrasado ignora tráfego orgânico', () => {
  const day = '2026-08-01';
  const now = new Date().toISOString();
  const row = (hour, source_id, clicks, cost) => ({ date: day, hour, source_id, clicks, lp_clicks: 0, ic: 0, purchases: 0, revenue: 0, cost, synced_at: now });
  // véspera: fonte paga com custo; hoje: só cliques orgânicos
  store.upsert('rt_hourly', [row(10, 'src_meta', 100, 50)].map((r) => ({ ...r, date: '2026-07-31' })));
  store.upsert('rt_hourly', [row(1, 'src_org', 80, 0), row(2, 'src_org', 120, 0)]);
  const organic = metrics.costLag(day);
  assert.equal(organic.estimated_missing, 0); assert.equal(organic.lag_hours, 0);
  // hoje com a fonte paga: horas 3 e 4 com cliques ainda sem custo -> estima só essas
  store.upsert('rt_hourly', [row(1, 'src_meta', 100, 50), row(2, 'src_meta', 100, 50), row(3, 'src_meta', 40, 0), row(4, 'src_meta', 20, 0)]);
  const paid = metrics.costLag(day);
  near(paid.estimated_missing, 60 * 0.5, 1e-6); assert.equal(paid.lag_hours, 2);
  near(paid.synced, 100, 1e-6);
  assert.equal(paid.hours.find((h) => h.hour === 1).clicks, 180, 'o gráfico por hora soma todas as fontes');
  store.run("DELETE FROM rt_hourly WHERE date IN ('2026-08-01', '2026-07-31')");
});

test('Cliente MCP: stream SSE que fica aberto e sessão expirada', async () => {
  const http = require('node:http');
  const { McpClient } = require('../server/mcp/client');
  let inits = 0; let staleOnce = true; const open = [];
  const srv = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body.method === 'initialize') { inits++; res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': `s${inits}` }); return res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', serverInfo: { name: 't' } } })); }
    if (body.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    if (body.method === 'tools/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [] } })); }
    if (body.params.name === 'stale' && staleOnce) { staleOnce = false; res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: 'Session not initialized' } })); }
    // responde em SSE e NÃO fecha a conexão
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`: ping\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify({ ok: body.params.name, version: req.headers['mcp-protocol-version'] }) }] } })}\n\n`);
    open.push(res);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const client = new McpClient({ name: 't', url: `http://127.0.0.1:${srv.address().port}/mcp`, timeout: 3000 });
  const t0 = Date.now();
  const a = await client.callTool('hang');
  assert.equal(a.ok, 'hang'); assert.ok(Date.now() - t0 < 1500, 'não espera o stream fechar');
  assert.equal(a.version, '2025-03-26', 'usa a versão negociada');
  const b = await client.callTool('stale');
  assert.equal(b.ok, 'stale'); assert.equal(inits, 2, 'reconectou uma vez');
  open.forEach((r) => r.destroy()); srv.closeAllConnections(); await new Promise((r) => srv.close(r));
});

test('DirectAds: na primeira hora depois da meia-noite da conta, o gasto "de hoje" não é gravado', async (t) => {
  // 07:10Z = 00:10 em Los Angeles (06/10) e 03:10 em Nova York
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-06T07:10:00Z') });
  m.state.now = Date.parse('2026-10-06T07:10:00Z');
  store.run('DELETE FROM da_account_daily');
  const r = await sync.runJob('directads');
  assert.equal(r.status, 'ok', r.message);
  assert.equal(store.get("SELECT COUNT(*) AS n FROM da_account_daily WHERE account_id = 'acc-lunar'").n, 0, 'conta de Los Angeles: pula');
  assert.equal(store.get("SELECT COUNT(*) AS n FROM da_account_daily WHERE account_id = 'acc-joao'").n, 2, 'conta de Nova York (03:10): grava hoje e ontem');
  m.state.now = Date.parse('2026-10-06T06:30:00Z');
});

test('Ao vivo: busca só as conversões do dia, grava por cima sem apagar e monta as sessões', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  const day = '2026-10-06';
  const count = (d) => store.get('SELECT COUNT(*) AS n FROM rt_conversions WHERE date = ?', d).n;
  const before = count(day); const other = count('2026-10-05');
  assert.ok(before > 0, 'o simulador tem conversões hoje');
  // as 3 mais recentes ainda não chegaram ao painel (a sincronização normal roda a cada ~5 min)
  store.run(`DELETE FROM rt_conversions WHERE id IN (SELECT id FROM rt_conversions WHERE date = ? ORDER BY conv_time DESC LIMIT 3)`, day);
  const r = await redtrack.syncConversionsDay(day);
  assert.equal(r.added, 3); assert.equal(count(day), before); assert.equal(count('2026-10-05'), other, 'os outros dias ficam como estavam');
  const again = await redtrack.syncConversionsDay(day);
  assert.equal(again.added, 0); assert.equal(count(day), before, 'buscar de novo não duplica');
  const f = require('../server/live').feed({ date: day, now: m.state.now });
  assert.ok(f.sessions.length > 0); assert.equal(f.funnel.total, f.funnel.dropoff + f.funnel.nao_qualificados + f.funnel.qualificados + f.funnel.vendas);
});
