'use strict';
// Rastreio do texto principal com simulador da Meta: texto lido de qualquer um dos três lugares do criativo, anúncio ilegível
// isolado sem travar o lote, entrega por texto (body_asset) repartindo o resultado de anúncio com vários textos, o que fica
// sem texto, ligação com o texto cadastrado no Estúdio, rota do painel e conector.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const http = require('node:http');

const token = 'fake-text-token-xxxxxxxxxxxxxxxxxxxxxxx';
const T1 = 'My dad stopped in the middle of a story at Sunday lunch.\n\nA friend sent me a video that night. Here it is.';
const T2 = 'This is the short one that runs in the second account.';
const T3 = 'Texto de enfeite em outro idioma, quase sem entrega.';
const DAY = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
const ADS = [
  { account: '1', id: '1001', campaign_id: '501', name: 'AD03', creative: { object_story_spec: { link_data: { link: 'https://x.com/a', message: `${T1}  ` } }, body: T1 } },
  { account: '1', id: '1002', campaign_id: '501', name: 'AD05', creative: { asset_feed_spec: { bodies: [{ text: T1 }, { text: T2 }, { text: T3 }, null] } } },
  { account: '1', id: '1999', campaign_id: '501', name: 'APAGADO', creative: {} },
  { account: '2', id: '2001', campaign_id: '601', name: 'AD03', creative: { body: T2 } },
  { account: '2', id: '2002', campaign_id: '601', name: 'VIDEO01', creative: { video_id: '77' } },
  { account: '3', id: '3001', campaign_id: '801', name: 'AD03', creative: { body: T1 } },
];
let store; let review; let tt; let server; let app; let base; let dir; let origin; const calls = [];
const j = async (method, p, body) => { const res = await fetch(base + p, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined }); return { status: res.status, data: await res.json().catch(() => null) }; };
const near = (a, b) => Math.abs(a - b) < 0.011;

test.before(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost'); calls.push({ path: u.pathname, query: u.searchParams });
    const send = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const parts = u.pathname.split('/'); const id = (parts[2] || '').replace('act_', '');
    if (parts[3] === 'ads') {
      const withText = String(u.searchParams.get('fields')).includes('body');
      // a conta 3 deixou de dar acesso; o anúncio 1999 foi apagado e não vem mais na lista
      if (withText && id === '3') return send({ error: { message: '(#200) Ad account owner has NOT grant ads_management or ads_read permission', code: 200 } }, 403);
      return send({ data: ADS.filter((a) => a.account === id && !(withText && a.id === '1999')).map(({ account, creative, ...a }) => (withText ? { id: a.id, creative } : { ...a, status: a.id === '2001' ? 'PAUSED' : 'ACTIVE', effective_status: a.id === '2001' ? 'PAUSED' : 'ACTIVE', adset_id: '9' + a.campaign_id, updated_time: '2026-11-16T13:00:00-0800' })) });
    }
    if (parts[3] === 'adimages') return send({ data: [] });
    // conjuntos de cada conta: a conta 3 falha nessa leitura, sem atrapalhar a dos anúncios
    if (parts[3] === 'adsets') return id === '3' ? send({ error: { message: 'An unexpected error has occurred.', code: 2 } }, 500)
      : send({ data: id === '1' ? [{ id: '9501', name: 'CJ01-BROAD', status: 'ACTIVE', effective_status: 'CAMPAIGN_PAUSED', campaign_id: '501' }] : [] });
    if (parts[3] === 'insights' && u.searchParams.get('breakdowns') === 'body_asset') {
      const range = JSON.parse(u.searchParams.get('time_range')); const inside = DAY >= range.since && DAY <= range.until;
      const row = (text, spend, impressions, clicks, buys) => ({ ad_id: '1002', date_start: DAY, date_stop: DAY, spend: String(spend), impressions: String(impressions), inline_link_clicks: String(clicks), body_asset: { id: 'x', text }, actions: buys ? [{ action_type: 'omni_purchase', value: String(buys) }] : [] });
      return send({ data: id === '1' && inside ? [row(T1, 150, 1000, 100, 2), row(`${T2}\r\n`, 50, 500, 20, 0), row(T3, 0, 1, 0, 0)] : [] });
    }
    return send({ error: { message: 'rota desconhecida' } }, 404);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); origin = `http://127.0.0.1:${server.address().port}`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-texttrack-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', PUBLIC_HOST: '', META_GRAPH: origin });
  store = require('../server/db'); review = require('../server/ad-review'); tt = require('../server/text-tracking');
  store.setSecret('meta.tokens', token); store.setSetting('spend.source', 'redtrack');
  const now = new Date().toISOString();
  for (const id of ['1', '2', '3']) { store.run('INSERT INTO meta_spend_accounts (id, da_id, name, timezone, currency, attempted_at, succeeded_at) VALUES (?,?,?,?,?,?,?)', id, 'da' + id, 'CA0' + id, 'America/Los_Angeles', 'USD', now, now); store.upsert('da_accounts', [{ id: 'da' + id, fb_id: 'act_' + id, name: 'CA0' + id, currency: 'USD', listed: 1 }]); }
  store.upsert('rt_entities', [{ kind: 'source', id: 'src', title: 'Facebook', extra: JSON.stringify({ alias: 'facebook' }), updated_at: now }, { kind: 'campaign', id: 'rtc', title: 'Meta', extra: '{}', updated_at: now }, { kind: 'offer', id: 'of', title: 'PrimeHoney - 6 potes', extra: '{}', updated_at: now }]);
  const camps = [['501', 'da1', '[PrimeHoney][USA][1-10-3][BIDCAP][IMG][03/11]CA01'], ['601', 'da2', '[PrimeHoney][USA][1-1-3][BIDCAP][IMG][19/11]CA02'], ['701', '', '[PrimeHoney][USA][1-5-x][BIDCAP][IMG][10/10]FC-CA01']];
  // [campanha, anúncio, nome, custo, comissão]
  const ads = [['501', '1001', 'AD03', 100, 240], ['501', '1002', 'AD05', 200, 480], ['601', '2001', 'AD03', 50, 0], ['601', '2002', 'VIDEO01', 30, 0], ['701', '9001', 'AD08', 70, 0]];
  for (const [id, acc, name] of camps) {
    if (acc) store.upsert('da_campaigns', [{ id, account_id: acc, fb_account_id: 'act_' + acc.slice(2), name, status: 'ACTIVE', created_time: '2026-11-03T10:00:00-0800', updated_at: now }]);
    store.upsert('rt_names', [{ kind: 'campaign', id, name, parent_id: '', updated_at: now }]);
    const mine = ads.filter((a) => a[0] === id); const cost = mine.reduce((s, a) => s + a[3], 0); const rev = mine.reduce((s, a) => s + a[4], 0);
    store.run('INSERT INTO rt_daily (date, source_id, campaign_id, offer_id, rt_campaign_id, clicks, cost, revenue, purchases, ic) VALUES (?,?,?,?,?,?,?,?,?,?)', DAY, 'src', 'rtc', 'of', id, cost, cost, rev, rev / 240, 4);
  }
  for (const [camp, id, name, cost, rev] of ads) {
    store.upsert('rt_names', [{ kind: 'adgroup', id: 's' + camp, name: 'Conjunto', parent_id: camp, updated_at: now }, { kind: 'ad', id, name, parent_id: 's' + camp, updated_at: now }]);
    store.run('INSERT INTO rt_ad_daily (date, rt_campaign_id, rt_adgroup_id, rt_ad_id, clicks, cost, revenue, purchases, ic) VALUES (?,?,?,?,?,?,?,?,?)', DAY, camp, 's' + camp, id, cost, cost, rev, rev / 240, 2);
  }
  store.run('INSERT INTO meta_delivery_daily (account_id, campaign_id, adset_id, ad_id, date, spend, impressions, clicks, link_clicks, lpv, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)', '1', '501', '9501', '1001', DAY, 100, 800, 60, 40, 30, now);
  require('../server/creative-studio').saveProduct({ code: 'PH', name: 'PrimeHoney', context: '' });
  app = require('../server/index').server; await new Promise((r) => app.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${app.address().port}`;
});
test.after(async () => { await new Promise((r) => app.close(r)); await new Promise((r) => server.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('o texto é lido dos três lugares do criativo, sem repetir', () => {
  assert.deepEqual(tt.textsOf(ADS[0].creative).map((t) => t.body), [T1]);
  assert.deepEqual(tt.textsOf(ADS[1].creative).map((t) => t.body), [T1, T2, T3]);
  assert.deepEqual(tt.textsOf({ video_id: '1' }), []); assert.deepEqual(tt.textsOf(null), []);
  assert.equal(tt.hashOf(`${T2}\r\n`), tt.hashOf(T2)); assert.equal(tt.hashOf('  '), '');
});

test('leitura: textos dos anúncios, anúncio apagado, conta sem acesso e entrega por texto', async () => {
  const rv = await review.sync({ force: true }); assert.equal(rv.ads, 6);
  // junto com os anúncios vêm o status próprio de cada um e os conjuntos de cada conta
  assert.equal(rv.adsets, 1); assert.equal(rv.adset_errors.length, 1); assert.equal(rv.ok, 3, 'falha na lista de conjuntos não derruba a leitura da conta');
  assert.deepEqual({ ...store.get("SELECT account_id, campaign_id, status, effective_status FROM meta_adsets WHERE adset_id = '9501'") }, { account_id: '1', campaign_id: '501', status: 'ACTIVE', effective_status: 'CAMPAIGN_PAUSED' });
  assert.deepEqual(store.all("SELECT ad_id, own_status FROM meta_ad_review WHERE ad_id IN ('1001','2001') ORDER BY ad_id").map((r) => `${r.ad_id}:${r.own_status}`), ['1001:ACTIVE', '2001:PAUSED']);
  const s = await tt.sync({ force: true });
  assert.equal(s.ads_read, 4); assert.equal(s.ads_pending, 0); assert.deepEqual(s.errors, []);
  assert.equal(store.get("SELECT hash FROM meta_ad_texts WHERE ad_id = '1999'").hash, '', 'anúncio que a conta não lista mais fica marcado como lido e sem texto');
  assert.equal(store.get("SELECT hash FROM meta_ad_texts WHERE ad_id = '3001'").hash, '', 'conta sem acesso: os anúncios dela ficam sem texto, sem erro na rodada');
  assert.deepEqual(store.all("SELECT hash FROM meta_ad_texts WHERE ad_id = '1002' ORDER BY pos").map((r) => r.hash), [T1, T2, T3].map(tt.hashOf));
  assert.equal(store.get("SELECT hash FROM meta_ad_texts WHERE ad_id = '2002'").hash, '');
  assert.equal(s.accounts, 1, 'só a conta com anúncio de vários textos pede o relatório por texto'); assert.equal(s.rows, 3);
  assert.equal(store.get('SELECT COUNT(*) n FROM meta_texts').n, 3);
  assert.ok(calls.filter((c) => c.query.get('breakdowns') === 'body_asset').every((c) => c.path.includes('act_1')));
  // rodada seguinte: não relê texto já lido e pede só os últimos dias
  const before = calls.length; const again = await tt.sync({ force: true });
  assert.equal(again.ads_read, 0); assert.equal(calls.slice(before).filter((c) => c.path.endsWith('/ads')).length, 0);
  assert.equal(calls.slice(before).filter((c) => c.query.get('breakdowns') === 'body_asset').length, 1);
  assert.equal(store.get("SELECT spend FROM meta_text_daily WHERE ad_id = '1002' AND hash = ?", tt.hashOf(T1)).spend, 150, 'reler não soma em dobro');
  assert.equal((await tt.sync()).skipped, true);
});

test('resultado por texto: soma os anúncios e reparte o anúncio com vários textos pela entrega', () => {
  require('../server/primary-texts').save({ product: 'PH', body: T1, validated: true });
  const r = tt.report({ from: DAY, to: DAY });
  assert.deepEqual(r.texts.map((t) => t.hash), [T1, T2].map(tt.hashOf), 'texto sem gasto fica de fora');
  const [a, b] = r.texts;
  assert.ok(near(a.spend, 250)); assert.ok(near(a.revenue, 600)); assert.ok(near(a.purchases, 2.5)); assert.ok(near(a.roas, 2.4)); assert.equal(a.ads, 2); assert.equal(a.estimated, true);
  assert.equal(a.impressions, 1800); assert.equal(a.link_clicks, 140); assert.equal(a.meta_purchases, 2); assert.equal(a.studio.name, 'PH-TXT01-V1'); assert.equal(a.body, T1);
  assert.ok(near(b.spend, 100)); assert.ok(near(b.revenue, 120)); assert.equal(b.ads, 2); assert.equal(b.accounts, 2); assert.equal(b.studio, null); assert.equal(b.creatives[0].name, '(sem criativo ligado)');
  assert.ok(near(r.unread.spend, 100), 'vídeo sem texto e anúncio de conta sem leitura'); assert.equal(r.unsplit.spend, 0);
  assert.ok(near(r.total.spend, 450)); assert.ok(near(r.known.spend, 350)); assert.ok(near(r.known.share, 350 / 450));
  // sem a divisão da Meta, o anúncio com vários textos não é atribuído a nenhum texto
  store.run('DELETE FROM meta_text_daily'); const r2 = tt.report({ from: DAY, to: DAY });
  assert.ok(near(r2.unsplit.spend, 200)); assert.ok(near(r2.texts.find((t) => t.hash === tt.hashOf(T1)).spend, 100)); assert.equal(r2.texts.find((t) => t.hash === tt.hashOf(T1)).estimated, false);
});

test('rota do painel e conector', async () => {
  const res = await j('GET', '/api/studio/texts/results?days=0'); assert.equal(res.status, 200); assert.ok(res.data.texts.length >= 1); assert.ok(res.data.last_sync.at);
  const tools = require('../server/mcp/server').TOOLS;
  const out = await tools.find((t) => t.name === 'criativos_resultado').run({ por_texto: true, de: DAY, ate: DAY });
  assert.equal(out.textos[0].cadastro_no_estudio, 'PH-TXT01-V1'); assert.equal(out.textos[0].texto, undefined); assert.ok(out.textos[0].comeco.startsWith('My dad stopped'));
  const full = await tools.find((t) => t.name === 'criativos_resultado').run({ por_texto: true, texto_completo: true, de: DAY, ate: DAY }); assert.equal(full.textos[0].texto, T1);
});
