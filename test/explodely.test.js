'use strict';
// Vendas da Explodely sem RedTrack: aviso pelo n8n, campanha do NewsBreak na venda, faturamento e lucro por campanha.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let store; let xp; let metrics; let dir; let server; let base; let today;
const hit = (pathname, opts) => fetch(base + pathname, opts).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
const CAMP = '2123206597392637953'; const ADSET = '2123206597392637999'; const AD = '2123206597392638111';

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-explodely-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0' });
  store = require('../server/db');
  xp = require('../server/explodely');
  metrics = require('../server/metrics');
  store.setSetting('notify.enabled', true);
  today = require('../server/util').dateInTz(new Date(), require('../server/timezone').current());
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { try { server.close(); } catch { /* já fechado */ } store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('endereço pronto traz a chave; chave errada é recusada e nada é gravado', async () => {
  assert.match(xp.postbackUrl('https://painel.exemplo'), /^https:\/\/painel\.exemplo\/hooks\/explodely\/[\w-]{20,}\?tid=\{tid\}&payout=\{adv1\}&campaign_id=/);
  assert.equal((await hit('/hooks/explodely/chave-errada-0000000000000?tid=abc123')).status, 403);
  assert.equal(store.all('SELECT 1 FROM explodely_sales').length, 0);
});

test('venda pelo n8n (GET com os campos da Explodely) grava, avisa uma vez e não duplica', async () => {
  const t = xp.postbackToken();
  const url = `/hooks/explodely/${t}?tid=6b137eb0c3c4e8338649bf26&adv1=170&sub1=${CAMP}&sub3=${ADSET}&sub5=${AD}&affp1=v3_abc_1105_h-1_s-1`;
  const a = await hit(url); assert.equal(a.status, 200); assert.equal(a.body.ok, true);
  const row = store.get('SELECT * FROM explodely_sales');
  assert.equal(row.payout, 170); assert.equal(row.nb_campaign_id, CAMP); assert.equal(row.nb_adset_id, ADSET); assert.equal(row.nb_ad_id, AD);
  assert.equal(row.ref, 'v3_abc_1105_h-1_s-1'); assert.equal(row.date, today);
  assert.equal(store.all("SELECT 1 FROM push_queue WHERE key = 'sale:explodely:6b137eb0c3c4e8338649bf26'").length, 1);
  await hit(url); assert.equal(store.all('SELECT 1 FROM explodely_sales').length, 1, 'repetição não grava de novo');
  assert.equal(store.all("SELECT 1 FROM push_queue WHERE key LIKE 'sale:explodely:%'").length, 1, 'repetição não avisa de novo');
});

test('POST em JSON (corpo do n8n) e macros não preenchidas; sem ID da venda é recusado', async () => {
  const t = xp.postbackToken();
  const r = await hit(`/hooks/explodely/${t}`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tid: 'tx-post-0001', payout: '90.50', campaign_id: '__CAMPAIGN_ID__', adset_id: '{conjunto}', ref: '' }) });
  assert.equal(r.status, 200);
  const row = store.get("SELECT * FROM explodely_sales WHERE tid = 'tx-post-0001'");
  assert.equal(row.payout, 90.5); assert.equal(row.nb_campaign_id, '', 'macro não preenchida fica vazia'); assert.equal(row.nb_adset_id, '');
  const bad = await hit(`/hooks/explodely/${t}?payout=10`); assert.equal(bad.status, 400); assert.equal(bad.body.ok, false);
});

test('faturamento e lucro por campanha do NewsBreak sem RedTrack; venda sem campanha entra no total', () => {
  // gasto oficial do NewsBreak lido da API (sem nenhuma fonte NewsBreak no RedTrack)
  const tz = require('../server/timezone').current();
  store.setSecret('newsbreak.token', 'token-de-teste');
  store.upsert('nb_spend_days', [{ panel_tz: tz, date: today, spend: 100, rows: 1, data_source: 'REALTIME', fetched_at: new Date().toISOString() }]);
  store.upsert('nb_spend_hourly', [{ panel_tz: tz, date: today, hour: 10, account_id: 'acc1', campaign_id: CAMP, campaign: 'CAMPANHA 7', spend: 100, impressions: 1000, clicks: 40 }]);
  const rows = metrics.loadDaily(today, today);
  const camp = rows.filter((r) => r.rt_campaign_id === CAMP);
  assert.equal(camp.reduce((s, r) => s + r.spend, 0), 100, 'gasto oficial entra mesmo sem RedTrack');
  assert.equal(camp.reduce((s, r) => s + r.revenue, 0), 170); assert.equal(camp.reduce((s, r) => s + r.purchases, 0), 1);
  assert.ok(camp.every((r) => r.meta_campaign === 'CAMPANHA 7' && r.source === 'NewsBreak' && r.platform === 'newsbreak'));
  const loose = rows.filter((r) => r.spend_src === 'explodely' && !r.rt_campaign_id);
  assert.equal(loose.length, 1); assert.equal(loose[0].meta_campaign, '(Explodely sem campanha)'); assert.equal(loose[0].revenue, 90.5);
  const by = metrics.breakdown({ from: today, to: today, dim: 'meta_campaign' });
  const g = (by.rows || by).find((x) => x.key === `newsbreak:${CAMP}`);
  assert.ok(g, 'campanha aparece no relatório'); assert.equal(Math.round(g.revenue), 170); assert.equal(Math.round(g.spend), 100);
  const day = metrics.dailySeries(today, today).find((d) => d.date === today);
  assert.equal(Math.round(day.revenue * 100) / 100, 260.5); assert.equal(Math.round(day.gross_profit * 100) / 100, 160.5);
  // desligado: as vendas saem do faturamento (quando já chegam por outro caminho)
  store.setSetting('explodely.revenue', false);
  assert.equal(metrics.loadDaily(today, today).filter((r) => r.spend_src === 'explodely').length, 0);
  store.setSetting('explodely.revenue', true);
});

test('reembolso tira a venda do faturamento; reembolso de venda desconhecida não grava', async () => {
  const t = xp.postbackToken();
  assert.deepEqual(xp.dayTotals(today), { count: 2, net: 260.5 });
  assert.equal((await hit(`/hooks/explodely/${t}?tid=tx-post-0001&status=refund`)).status, 200);
  assert.ok(store.get("SELECT refunded_at FROM explodely_sales WHERE tid = 'tx-post-0001'").refunded_at);
  assert.deepEqual(xp.dayTotals(today), { count: 1, net: 170 });
  assert.equal(metrics.loadDaily(today, today).filter((r) => r.spend_src === 'explodely').length, 1);
  await hit(`/hooks/explodely/${t}?tid=nunca-vista-01&status=chargeback`);
  assert.equal(store.all("SELECT 1 FROM explodely_sales WHERE tid = 'nunca-vista-01'").length, 0);
});
