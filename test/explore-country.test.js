'use strict';
// Gasto por país da Meta no Explorador.
// Cenário: o RedTrack reparte o custo por cliques e mostra um país pior que o outro;
// com o gasto por país da Meta era o contrário.
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const http = require('node:http');
const token = 'fake-meta-country-token-xxxxxxxxxxxxxxxx';
const LA = 'America/Los_Angeles';
let store, country, explore, redtrack, metrics, server, dir, calls = [], mode = '', facts = [], placeFacts = [], regionFacts = [], adFacts = [], rtRows = [], rtGroups = [], official = null;
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.005, `${msg || ''} ${a} != ${b}`);
const day = (n) => require('../server/util').addDays(require('../server/util').dateInTz(new Date(), LA), n);
const fact = (account, id, date, c, spend, imp = 1000, clicks = 10) => ({ account_id: account, campaign_id: id, date_start: date, date_stop: date, country: c, spend: String(spend), impressions: String(imp), inline_link_clicks: String(clicks) });
const table = () => store.all('SELECT campaign_id, date, country, spend FROM meta_spend_country ORDER BY campaign_id, date, country');

test.before(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost'); calls.push({ path: u.pathname, query: u.searchParams, auth: req.headers.authorization });
    const send = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const id = u.pathname.split('/')[2]?.replace('act_', '');
    if (!u.pathname.endsWith('/insights')) return send({ id: 'act_' + id });
    if (mode === 'down' || (mode === 'down2' && id === '2')) return send({ error: { message: 'falhou ' + token, code: 2 } }, 500);
    const range = JSON.parse(u.searchParams.get('time_range'));
    const b = u.searchParams.get('breakdowns');
    const source = b === 'country' ? facts : b === 'region' ? regionFacts : b ? placeFacts : adFacts;
    let data = source.filter((r) => r.account_id === id && r.date_start >= range.since && r.date_start <= range.until);
    if (mode === 'bad' && data.length) data = [{ ...data[0], spend: '-3' }];
    const offset = Number(u.searchParams.get('after')) || 0, slice = data.slice(offset, offset + 2);
    send({ data: slice, ...(offset + 2 < data.length ? { paging: { next: 'https://evil.invalid/?access_token=nao-seguir', cursors: { after: String(offset + 2) } } } : {}) });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-explore-country-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', META_GRAPH: `http://127.0.0.1:${server.address().port}` });
  store = require('../server/db'); country = require('../server/integrations/meta-reports'); explore = require('../server/explore');
  redtrack = require('../server/integrations/redtrack'); metrics = require('../server/metrics');
  store.setSecret('meta.tokens', token); store.setSetting('spend.source', 'meta');
  const now = new Date().toISOString();
  for (const id of ['1', '2']) store.run('INSERT INTO meta_spend_accounts (id, da_id, name, timezone, currency, attempted_at, succeeded_at) VALUES (?,?,?,?,?,?,?)', id, 'da' + id, 'Conta ' + id, LA, 'USD', now, now);
  // Conta sem leitura oficial (sem permissão) não é consultada.
  store.run("INSERT INTO meta_spend_accounts (id, da_id, name, attempted_at, error) VALUES ('3', 'da3', 'Sem acesso', ?, 'No access')", now);
  redtrack.explore = async ({ group }) => { rtGroups.push(group); return { rows: rtRows.map((r) => ({ ...r })), cached: false, at: Date.now() }; };
  const realBreakdown = metrics.breakdown;
  metrics.breakdown = (args) => (official ? { rows: [...official].map(([id, spend]) => ({ rt_campaign_id: id, spend })) } : realBreakdown(args));
});
test.beforeEach(() => { calls = []; mode = ''; rtGroups = []; official = null; facts = []; placeFacts = []; regionFacts = []; adFacts = [];
  for (const t of ['meta_spend_country', 'meta_spend_breakdown', 'meta_delivery_daily', 'meta_spend_hourly']) store.run('DELETE FROM ' + t);
  store.snapshot('meta_country.last_sync', null); });
test.after(async () => { await new Promise((r) => server.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('coleta: campanha por dia e país, só GET, token no cabeçalho, primeira leitura de 35 dias e depois 3', async () => {
  facts = [fact('1', '101', day(0), 'CA', 60), fact('1', '101', day(0), 'US', 65), fact('1', '101', day(-1), 'US', 10), fact('1', '101', day(-20), 'CA', 7), fact('2', '201', day(0), 'US', 40), fact('2', '201', day(0), 'MX', 0, 0, 0)];
  const r = await country.sync({ force: true, only: 'country' });
  assert.equal(r.ok, 2); assert.equal(r.accounts, 2); assert.equal(r.rows, 5, 'linha sem gasto nem impressão não é gravada');
  const reports = calls.filter((c) => c.path.endsWith('/insights'));
  assert.ok(reports.every((c) => c.auth === `Bearer ${token}` && !String(c.query).includes(token)));
  assert.ok(reports.every((c) => c.query.get('breakdowns') === 'country' && c.query.get('level') === 'campaign' && c.query.get('time_increment') === '1'));
  assert.ok(!calls.some((c) => c.path.includes('act_3')), 'conta sem leitura oficial não é consultada');
  assert.equal(JSON.parse(reports[0].query.get('time_range')).since, day(-35));
  assert.deepEqual(table().filter((x) => x.campaign_id === '101' && x.date === day(0)).map((x) => [x.country, x.spend]), [['CA', 60], ['US', 65]]);
  calls = [];
  await country.sync({ force: true, only: 'country' });
  assert.equal(JSON.parse(calls.find((c) => c.path.endsWith('/insights')).query.get('time_range')).since, day(-2), 'com histórico, relê só hoje e os dois dias anteriores');
  assert.equal(table().length, 5, 'reler não duplica nem apaga o que está fora da janela');
});

test('coleta: no máximo a cada 30 minutos; falha ou linha inválida preserva a leitura anterior', async () => {
  facts = [fact('1', '101', day(0), 'CA', 60), fact('2', '201', day(0), 'US', 40)];
  await country.sync({ force: true, only: 'country' });
  calls = [];
  const skipped = await country.sync();
  assert.equal(skipped.skipped, true); assert.equal(calls.length, 0);
  mode = 'down2'; facts = [fact('1', '101', day(0), 'CA', 90), fact('2', '201', day(0), 'US', 999)];
  const r = await country.sync({ force: true, only: 'country' });
  assert.equal(r.ok, 1); assert.equal(r.errors.length, 1); assert.ok(!r.errors[0].includes(token), 'token não aparece no erro');
  assert.deepEqual(table().map((x) => [x.campaign_id, x.spend]), [['101', 90], ['201', 40]]);
  mode = 'bad';
  const bad = await country.sync({ force: true, only: 'country' });
  assert.equal(bad.ok, 0); assert.deepEqual(table().map((x) => x.spend), [90, 40]);
});

test('Explorador por país: o gasto oficial da campanha é dividido como a Meta informa; volumes do RedTrack não mudam', async () => {
  facts = [fact('1', '101', day(0), 'CA', 60), fact('1', '101', day(0), 'US', 65)];
  await country.sync({ force: true, only: 'country' });
  // RedTrack reparte por cliques: Canadá com mais cliques leva mais custo.
  rtRows = [{ country: 'CA', rt_campaign_id: '101', cost: 78, revenue: 240, clicks: 94, lp_clicks: 9, ic: 5, payinfo: 3, purchases: 2 },
    { country: 'US', rt_campaign_id: '101', cost: 47, revenue: 120, clicks: 56, lp_clicks: 5, ic: 4, payinfo: 2, purchases: 1 }];
  official = new Map([['101', 130]]);
  const r = await explore.explore({ from: day(0), to: day(0), group: ['country'] });
  assert.equal(r.cost_source, 'meta'); assert.equal(r.cost_split, 'country'); assert.deepEqual(rtGroups[0], ['country', 'rt_campaign_id']);
  const by = Object.fromEntries(r.rows.map((x) => [x.country, x]));
  near(by.CA.cost, 130 * 60 / 125, 'Canadá'); near(by.US.cost, 130 * 65 / 125, 'EUA'); near(by.CA.cost + by.US.cost, 130, 'total = gasto oficial');
  assert.equal(by.CA.purchases, 2); assert.equal(by.CA.clicks, 94); assert.equal(by.US.revenue, 120);
  assert.equal(by.CA.rt_campaign_id, undefined, 'a campanha não vaza para o recorte pedido');
  near(r.cost_note.split_spend, 130); near(r.cost_note.redtrack_spend, 0);
  // Sem o gasto oficial da campanha no painel, vale o total que a Meta informou por país.
  official = null;
  const alone = await explore.explore({ from: day(0), to: day(0), group: ['country'] });
  near(alone.rows.find((x) => x.country === 'CA').cost, 60); near(alone.rows.find((x) => x.country === 'US').cost, 65);
});

test('país sem clique no RedTrack entra só com o gasto; clique em país sem gasto na Meta fica sem custo; campanha sem leitura mantém o RedTrack', async () => {
  facts = [fact('1', '101', day(0), 'CA', 50), fact('1', '101', day(0), 'US', 30), fact('1', '101', day(0), 'GB', 20)];
  await country.sync({ force: true, only: 'country' });
  rtRows = [{ country: 'CA', rt_campaign_id: '101', cost: 40, revenue: 120, clicks: 50, lp_clicks: 0, ic: 1, payinfo: 1, purchases: 1 },
    { country: 'US', rt_campaign_id: '101', cost: 40, revenue: 0, clicks: 50, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 },
    { country: 'MX', rt_campaign_id: '101', cost: 20, revenue: 120, clicks: 25, lp_clicks: 0, ic: 1, payinfo: 1, purchases: 1 },
    { country: 'US', rt_campaign_id: 'nb-9', cost: 15, revenue: 0, clicks: 30, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 }];
  official = new Map([['101', 100]]);
  const r = await explore.explore({ from: day(0), to: day(0), group: ['country'] });
  const by = Object.fromEntries(r.rows.map((x) => [x.country, x]));
  near(by.CA.cost, 50); near(by.GB.cost, 20); assert.equal(by.GB.clicks, 0); near(by.MX.cost, 0); assert.equal(by.MX.purchases, 1);
  near(by.US.cost, 30 + 15, 'EUA = Meta da campanha 101 + RedTrack da campanha sem leitura'); assert.equal(by.US.clicks, 80);
  near(r.cost_note.redtrack_spend, 15);
  near(r.rows.reduce((a, x) => a + x.cost, 0), 115);
});

test('duas dimensões: dentro de cada país o gasto segue a proporção do RedTrack; hora do dia não é somada como número', async () => {
  facts = [fact('1', '101', day(0), 'CA', 60), fact('1', '101', day(0), 'US', 40)];
  await country.sync({ force: true, only: 'country' });
  rtRows = [{ country: 'CA', hour_of_day: 9, rt_campaign_id: '101', cost: 30, revenue: 0, clicks: 30, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 },
    { country: 'CA', hour_of_day: 10, rt_campaign_id: '101', cost: 10, revenue: 120, clicks: 10, lp_clicks: 0, ic: 1, payinfo: 1, purchases: 1 },
    { country: 'US', hour_of_day: 9, rt_campaign_id: '101', cost: 0, revenue: 0, clicks: 20, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 },
    { country: 'US', hour_of_day: 10, rt_campaign_id: '102', cost: 0, revenue: 0, clicks: 5, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 }];
  official = new Map([['101', 100]]);
  const r = await explore.explore({ from: day(0), to: day(0), group: ['country', 'hour_of_day'] });
  assert.deepEqual(rtGroups[0], ['country', 'hour_of_day', 'rt_campaign_id']);
  const get = (c, hr) => r.rows.find((x) => x.country === c && x.hour_of_day === hr);
  near(get('CA', 9).cost, 45); near(get('CA', 10).cost, 15); near(get('US', 9).cost, 40, 'sem custo no RedTrack, reparte pelos cliques');
  assert.equal(get('CA', 10).hour_of_day, 10); assert.equal(get('US', 10).clicks, 5);
});

test('recorte sem país, ou painel fora da fonte Meta, continua exatamente como o RedTrack devolve', async () => {
  facts = [fact('1', '101', day(0), 'CA', 60)];
  await country.sync({ force: true, only: 'country' });
  rtRows = [{ os: 'iOS', cost: 78, revenue: 240, clicks: 94, lp_clicks: 0, ic: 5, payinfo: 3, purchases: 2 }];
  const plain = await explore.explore({ from: day(0), to: day(0), group: ['os'] });
  assert.equal(plain.cost_source, 'redtrack', 'sem gasto oficial nem divisão, fica o RedTrack'); assert.deepEqual(rtGroups[0], ['os']); assert.equal(plain.rows[0].cost, 78);
  rtRows = [{ country: 'CA', rt_campaign_id: '101', cost: 78, revenue: 0, clicks: 9, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 }];
  store.setSetting('spend.source', 'redtrack'); rtGroups = [];
  const off = await explore.explore({ from: day(0), to: day(0), group: ['country'] });
  assert.equal(off.cost_source, 'redtrack'); assert.deepEqual(rtGroups[0], ['country']); assert.equal(off.rows[0].cost, 78);
  store.setSetting('spend.source', 'meta');
  // Sem nenhuma leitura por país gravada para o período, também não inventa: fica o RedTrack.
  store.run('DELETE FROM meta_spend_country'); rtGroups = [];
  const empty = await explore.explore({ from: day(0), to: day(0), group: ['country'] });
  assert.equal(empty.cost_source, 'redtrack'); assert.deepEqual(rtGroups[0], ['country']);
});

const place = (account, id, date, platform, position, device, spend) => ({ account_id: account, campaign_id: id, date_start: date, date_stop: date, publisher_platform: platform, platform_position: position, device_platform: device, spend: String(spend), impressions: '100', inline_link_clicks: '5' });
const adRow = (account, c, s, a, date, spend, imp, clicks, link, lpv) => ({ account_id: account, campaign_id: c, adset_id: s, ad_id: a, date_start: date, date_stop: date, spend: String(spend), impressions: String(imp), clicks: String(clicks), inline_link_clicks: String(link),
  actions: [{ action_type: 'link_click', value: String(link) }, { action_type: 'landing_page_view', value: String(lpv) }] });

test('posicionamento: nomes da Meta viram os nomes que o RedTrack recebe, e o gasto segue a Meta', async () => {
  assert.equal(country.placementLabel('facebook', 'feed', 'mobile_app'), 'Facebook_Mobile_Feed'); assert.equal(country.placementLabel('facebook', 'feed', 'desktop'), 'Facebook_Desktop_Feed');
  assert.equal(country.placementLabel('instagram', 'instagram_reels', 'mobile_app'), 'Instagram_Reels'); assert.equal(country.placementLabel('facebook', 'search', 'mobile_app'), 'Others'); assert.equal(country.placementLabel('unknown', 'unknown', 'unknown'), 'Others');
  placeFacts = [place('1', '101', day(0), 'facebook', 'feed', 'mobile_app', 70), place('1', '101', day(0), 'facebook', 'feed', 'mobile_web', 10), place('1', '101', day(0), 'instagram', 'instagram_reels', 'mobile_app', 20)];
  const r = await country.sync({ force: true, only: 'placement' });
  assert.equal(r.reports.placement.ok, 2);
  assert.deepEqual(store.all("SELECT key, spend FROM meta_spend_breakdown WHERE kind = 'placement' ORDER BY key").map((x) => [x.key, x.spend]), [['Facebook_Mobile_Feed', 80], ['Instagram_Reels', 20]]);
  rtRows = [{ rt_placement: 'Facebook_Mobile_Feed', rt_campaign_id: '101', cost: 50, revenue: 240, clicks: 50, lp_clicks: 0, ic: 2, payinfo: 1, purchases: 2 },
    { rt_placement: 'Instagram_Reels', rt_campaign_id: '101', cost: 50, revenue: 0, clicks: 50, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 }];
  official = new Map([['101', 100]]);
  const x = await explore.explore({ from: day(0), to: day(0), group: ['rt_placement'] });
  assert.equal(x.cost_split, 'placement');
  near(x.rows.find((y) => y.rt_placement === 'Facebook_Mobile_Feed').cost, 80); near(x.rows.find((y) => y.rt_placement === 'Instagram_Reels').cost, 20);
  rtRows = rtRows.map((y) => ({ sub7: y.rt_placement, rt_campaign_id: y.rt_campaign_id, cost: y.cost, revenue: y.revenue, clicks: y.clicks, lp_clicks: 0, ic: y.ic, payinfo: y.payinfo, purchases: y.purchases }));
  const viaSub7 = await explore.explore({ from: day(0), to: day(0), group: ['sub7'] });
  near(viaSub7.rows.find((y) => y.sub7 === 'Instagram_Reels').cost, 20);
});

test('região e hora do dia seguem a Meta; recorte que a Meta não informa usa o gasto oficial da campanha repartido pelo RedTrack', async () => {
  regionFacts = [{ account_id: '1', campaign_id: '101', date_start: day(0), date_stop: day(0), region: 'Texas', spend: '30', impressions: '10', inline_link_clicks: '1' },
    { account_id: '1', campaign_id: '101', date_start: day(0), date_stop: day(0), region: 'Ontario', spend: '70', impressions: '10', inline_link_clicks: '1' }];
  await country.sync({ force: true, only: 'region' });
  official = new Map([['101', 200]]);
  rtRows = [{ region: 'texas', rt_campaign_id: '101', cost: 90, revenue: 0, clicks: 9, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 }, { region: 'Ontario', rt_campaign_id: '101', cost: 10, revenue: 0, clicks: 1, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 }];
  const reg = await explore.explore({ from: day(0), to: day(0), group: ['region'] });
  assert.equal(reg.cost_split, 'region'); near(reg.rows.find((y) => y.region === 'texas').cost, 60); near(reg.rows.find((y) => y.region === 'Ontario').cost, 140);
  // Hora do dia: usa o gasto por hora que o painel já guarda no fuso do painel.
  const tz = require('../server/timezone').current();
  for (const [hour, spend] of [[9, 30], [10, 10]]) store.run('INSERT INTO meta_spend_hourly (account_id, date, hour, panel_tz, campaign_id, spend) VALUES (?,?,?,?,?,?)', '1', day(0), hour, tz, '101', spend);
  rtRows = [{ hour_of_day: 9, rt_campaign_id: '101', cost: 100, revenue: 0, clicks: 10, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 }, { hour_of_day: 10, rt_campaign_id: '101', cost: 100, revenue: 0, clicks: 10, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 }];
  const hr = await explore.explore({ from: day(0), to: day(0), group: ['hour_of_day'] });
  assert.equal(hr.cost_split, 'hour'); near(hr.rows.find((y) => y.hour_of_day === 9).cost, 150); near(hr.rows.find((y) => y.hour_of_day === 10).cost, 50);
  // Aparelho: a Meta não informa. O total da campanha passa a ser o oficial; a divisão continua a do RedTrack.
  rtRows = [{ device: 'DevicePhone', rt_campaign_id: '101', cost: 30, revenue: 120, clicks: 30, lp_clicks: 0, ic: 1, payinfo: 1, purchases: 1 }, { device: 'DeviceTablet', rt_campaign_id: '101', cost: 10, revenue: 0, clicks: 10, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 },
    { device: 'DevicePhone', rt_campaign_id: 'nb-1', cost: 7, revenue: 0, clicks: 5, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 }];
  const dev = await explore.explore({ from: day(0), to: day(0), group: ['device'] });
  assert.equal(dev.cost_source, 'meta'); assert.equal(dev.cost_split, 'campaign');
  near(dev.rows.find((y) => y.device === 'DevicePhone').cost, 150 + 7); near(dev.rows.find((y) => y.device === 'DeviceTablet').cost, 50);
  near(dev.cost_note.campaign_spend, 200); near(dev.cost_note.redtrack_spend, 7);
  // Campanha com gasto oficial e nenhum clique no recorte entra com o gasto, para o total fechar.
  official = new Map([['101', 200], ['102', 40]]);
  const all = await explore.explore({ from: day(0), to: day(0), group: ['device'] });
  near(all.rows.reduce((a, y) => a + y.cost, 0), 247); assert.ok(all.rows.some((y) => y.device === explore.NO_CLICK && Math.abs(y.cost - 40) < 0.005));
});

test('entrega por anúncio: grava impressões, cliques e visualizações da página, e soma sem contar a campanha duas vezes', async () => {
  adFacts = [adRow('1', '101', '201', '301', day(0), 60, 1000, 40, 20, 16), adRow('1', '101', '201', '302', day(0), 40, 1000, 20, 10, 9), adRow('1', '101', '201', '301', day(-1), 10, 500, 6, 5, 4),
    adRow('2', '111', '211', '311', day(0), 30, 3000, 9, 6, 3)];
  const r = await country.sync({ force: true, only: 'delivery' });
  assert.equal(r.reports.delivery.ok, 2); assert.equal(r.reports.delivery.rows, 4);
  const req = calls.find((c) => c.path.endsWith('/insights'));
  assert.equal(req.query.get('level'), 'ad'); assert.equal(req.query.get('breakdowns'), null); assert.match(req.query.get('fields'), /actions/);
  const d = country.delivery(day(-1), day(0));
  assert.deepEqual(d.byCampaign.get('101'), { spend: 110, impressions: 2500, clicks: 66, link_clicks: 35, lpv: 29 });
  assert.equal(d.byAd.get('302').impressions, 1000); assert.equal(d.byAdset.get('201').link_clicks, 35); assert.equal(d.byCampaignDate.get('101|' + day(0)).spend, 100);
  const f = country.rates(d.byCampaign.get('101'));
  near(f.cpm, 44); near(f.ctr, 0.014); near(f.cpc, 110 / 35); near(f.connect, 29 / 35); near(f.ctr_all, 66 / 2500);
  assert.equal(country.rates({ spend: 0, impressions: 0 }), null);
  // Linhas-base do relatório: a mesma campanha aparece em dois dias e duas ofertas; a entrega entra uma vez só.
  const DIMS = metrics.DIMS_FOR_TEST();
  const base = [{ platform: 'meta', rt_campaign_id: '101', date: day(0), product: 'P', offer_id: 'o1' }, { platform: 'meta', rt_campaign_id: '101', date: day(0), product: 'P', offer_id: 'o2' },
    { platform: 'meta', rt_campaign_id: '101', date: day(-1), product: 'P', offer_id: 'o1' }, { platform: 'meta', rt_campaign_id: '111', date: day(0), product: 'P', offer_id: 'o1' },
    { platform: 'newsbreak', rt_campaign_id: '101', date: day(0), product: 'Q', offer_id: 'o9' }];
  const byProduct = metrics.deliveryByGroup(base, DIMS.product, 'product', day(-1), day(0), {});
  assert.deepEqual(byProduct.get('P'), { spend: 140, impressions: 5500, clicks: 75, link_clicks: 41, lpv: 32 }); assert.equal(byProduct.has('Q'), false, 'outra fonte não recebe entrega da Meta');
  const byDay = metrics.deliveryByGroup(base, DIMS.date, 'date', day(-1), day(0), {});
  assert.equal(byDay.get(day(-1)).spend, 10); assert.equal(byDay.get(day(0)).spend, 130);
  const ads = [{ platform: 'meta', rt_campaign_id: '101', rt_adgroup_id: '201', rt_ad_id: '301', date: day(0) }, { platform: 'meta', rt_campaign_id: '101', rt_adgroup_id: '201', rt_ad_id: '302', date: day(0) }];
  assert.equal(metrics.deliveryByGroup(ads, DIMS.ad, 'ad', day(-1), day(0), {}).get('301').spend, 70);
  assert.equal(metrics.deliveryByGroup(ads, DIMS.adset, 'adset', day(-1), day(0), {}).get('201').impressions, 2500);
  // Entrega é da campanha inteira: com filtro de oferta, ou por oferta, não é mostrada.
  assert.equal(metrics.deliveryByGroup(base, DIMS.product, 'product', day(-1), day(0), { offer_id: 'o1' }), null);
  assert.equal(metrics.deliveryByGroup(base, DIMS.offer, 'offer', day(-1), day(0), {}), null);
});
