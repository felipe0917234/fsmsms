'use strict';
// Gasto oficial do NewsBreak lido da API de anúncios (simulador): substitui o custo do RedTrack nas campanhas do
// NewsBreak, reparte entre as linhas do RedTrack, inclui campanha sem clique, entra no hora a hora, não mexe na Meta
// e preserva a leitura anterior quando a API falha.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const http = require('node:http');

const ORG = '1234567890123456789'; // passa de 2^53: tem de ir como número literal
const TOKEN = 'nb-token-de-teste-1234567890';
const seen = { calls: [], bodies: [], mode: 'ok', hourlyEmpty: false };
let fake; let dir; let store; let nb; let metrics; let spend; let today; let yesterday;

test.before(async () => {
  fake = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const json = (obj) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      seen.calls.push(req.url);
      if (req.headers['access-token'] !== TOKEN || seen.mode === 'badtoken') return json({ code: 4033, errMsg: 'invalid token' });
      if (req.url === '/org/admin-orgs') return json({ code: 0, data: { list: [{ id: ORG, name: 'Operação DTC' }] } });
      if (req.url === '/reports/getIntegratedReport') {
        seen.bodies.push(raw);
        const b = JSON.parse(raw.replace(/\[(\d+)\]/, '["$1"]'));
        if (seen.mode === 'down') return json({ code: -1, errMsg: 'internal' });
        if (b.startDate === today) return json({ code: 0, data: { rows: [
          { hour: '05', adAccountId: 'acc1', adAccount: 'NB Conta 1', campaignId: 'nbA', campaign: '[NewsBreak][PH] A', costDecimal: 4000, cost: 4000, impression: 900, click: 30 },
          { hour: '2026-01-01 06:00:00', adAccountId: 'acc1', adAccount: 'NB Conta 1', campaignId: 'nbA', campaign: '[NewsBreak][PH] A', costDecimal: 6000.4, cost: 6000, impression: 1000, click: 40 },
          { hour: 6, adAccountId: 'acc1', adAccount: 'NB Conta 1', campaignId: 'nbB', campaign: '[NewsBreak][PH] B sem clique', costDecimal: 2500, cost: 2500, impression: 300, click: 5 },
        ] } });
        if (b.startDate === yesterday && !seen.hourlyEmpty) return json({ code: 0, data: { rows: [{ hour: '10', adAccountId: 'acc1', campaignId: 'nbA', campaign: 'A', costDecimal: 7000, impression: 1, click: 1 }] } });
        return json({ code: 0, data: { rows: [] } });
      }
      return json({ code: 404, errMsg: 'not found' });
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-nb-spend-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', NEWSBREAK_API_URL: `http://127.0.0.1:${fake.address().port}` });
  store = require('../server/db'); nb = require('../server/integrations/newsbreak-spend'); metrics = require('../server/metrics'); spend = require('../server/spend');
  const { dateInTz, addDays } = require('../server/util');
  today = dateInTz(new Date(), require('../server/timezone').current()); yesterday = addDays(today, -1);
  store.upsert('rt_entities', [
    { kind: 'source', id: 'src-nb', title: 'Newsbreak', status: 'active', extra: JSON.stringify({ alias: 'newsbreak' }) },
    { kind: 'source', id: 'src-meta', title: 'Meta', status: 'active', extra: JSON.stringify({ alias: 'facebook' }) },
    { kind: 'campaign', id: 'rt-nb', title: 'PrimeHoney NewsBreak', status: '1', extra: JSON.stringify({ source_id: 'src-nb' }) },
  ]);
  store.upsert('rt_daily', [
    { date: today, campaign_id: 'rt-nb', source_id: 'src-nb', offer_id: 'kit2', rt_campaign_id: 'nbA', clicks: 60, purchases: 1, revenue: 240, cost: 30 },
    { date: today, campaign_id: 'rt-nb', source_id: 'src-nb', offer_id: 'kit6', rt_campaign_id: 'nbA', clicks: 40, purchases: 0, revenue: 0, cost: 20 },
    { date: today, campaign_id: 'meta-cmp', source_id: 'src-meta', offer_id: 'kit6', rt_campaign_id: 'meta-1', clicks: 50, purchases: 1, revenue: 240, cost: 80 },
    { date: yesterday, campaign_id: 'rt-nb', source_id: 'src-nb', offer_id: 'kit2', rt_campaign_id: 'nbA', clicks: 100, purchases: 0, revenue: 0, cost: 55 },
  ]);
  store.upsert('rt_hourly', [
    { date: today, hour: 5, source_id: 'src-nb', rt_campaign_id: 'nbA', clicks: 50, cost: 25 },
    { date: today, hour: 6, source_id: 'src-nb', rt_campaign_id: 'nbA', clicks: 50, cost: 25 },
    { date: today, hour: 6, source_id: 'src-meta', rt_campaign_id: 'meta-1', clicks: 50, cost: 80 },
  ]);
});
test.after(() => { store.close(); fake.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const nbRows = (rows) => rows.filter((r) => r.platform === 'newsbreak');

test('sem chave nada muda: vale o custo do RedTrack', async () => {
  const r = await nb.sync(); assert.equal(r.skipped, true);
  const rows = nbRows(metrics.loadDaily(today, today));
  assert.equal(rows.reduce((a, r) => a + r.spend, 0), 50);
  assert.ok(rows.every((r) => r.spend_src === 'redtrack'));
});

test('lê hoje em tempo real, grava por hora e passa a valer como gasto das campanhas do NewsBreak', async () => {
  store.setSecret('newsbreak.token', TOKEN);
  const r = await nb.sync();
  assert.equal(r.partial, false); assert.match(r.message, /hoje US\$ 125\.00 \(tempo real\)/);
  // Pedido: fuso do painel, quebra por hora/conta/campanha, organização como número literal (sem perder dígitos).
  const body = seen.bodies.find((b) => b.includes(`"startDate":"${today}"`));
  assert.ok(body.includes(`"filterIds":[${ORG}]`)); assert.ok(body.includes('"dataSource":"REALTIME"'));
  assert.ok(body.includes(`"timezone":"${require('../server/timezone').current()}"`)); assert.ok(body.includes('"HOUR"'));
  assert.equal(store.get('SELECT COUNT(*) n FROM nb_spend_days').n, 30, 'primeira leitura: 30 dias');
  const h = store.all('SELECT hour, campaign_id, spend FROM nb_spend_hourly WHERE date=? ORDER BY hour, campaign_id', today);
  assert.deepEqual(h.map((x) => [x.hour, x.campaign_id, Math.round(x.spend * 100) / 100]), [[5, 'nbA', 40], [6, 'nbA', 60], [6, 'nbB', 25]]);

  const rows = metrics.loadDaily(today, today);
  const a = nbRows(rows).filter((r) => r.rt_campaign_id === 'nbA');
  assert.equal(Math.round(a.reduce((s, r) => s + r.spend, 0) * 100) / 100, 100);
  assert.equal(Math.round(a.find((r) => r.offer_id === 'kit2').spend * 100) / 100, 60, 'repartido pelo custo do RedTrack');
  assert.ok(a.every((r) => r.spend_src === 'newsbreak'));
  const b = nbRows(rows).find((r) => r.rt_campaign_id === 'nbB');
  assert.equal(b.spend, 25); assert.equal(b.meta_campaign, '[NewsBreak][PH] B sem clique'); assert.equal(b.source_id, 'src-nb');
  const meta = rows.find((r) => r.rt_campaign_id === 'meta-1'); assert.equal(meta.spend, 80); assert.equal(meta.platform, 'meta');
  // Ontem: relatório por hora (oficial de cobrança).
  assert.equal(nbRows(metrics.loadDaily(yesterday, yesterday)).reduce((s, r) => s + r.spend, 0), 70);
  assert.ok(seen.bodies.some((x) => x.includes(`"startDate":"${yesterday}"`) && x.includes('"dataSource":"HOURLY"')));
});

test('totais, tela NewsBreak e hora a hora usam o gasto oficial', () => {
  const t = metrics.breakdown({ from: today, to: today, dim: 'meta_campaign', filters: { source_id: 'src-nb' } }).total;
  assert.equal(Math.round(t.spend * 100) / 100, 125);
  const snap = require('../server/newsbreak').snapshot({ from: today, to: today, currency: 'USD', campaign: 'all' });
  assert.equal(Math.round(snap.total.spend * 100) / 100, 125); assert.equal(Math.round(snap.spend_official * 100) / 100, 125);
  assert.equal(snap.official.enabled, true); assert.equal(snap.official.today.data_source, 'REALTIME');
  const det = spend.dayDetail(today);
  assert.equal(Math.round(det.deltas.get(5) * 100) / 100, 15, 'hora 5: 40 oficial − 25 do RedTrack');
  assert.equal(Math.round(det.deltas.get(6) * 100) / 100, 60, 'hora 6: 85 oficial − 25 do RedTrack');
  assert.ok(det.covered.get('nbB').has(6));
});

test('relatório por hora ainda vazio não apaga o dia já lido; falha da API preserva a leitura anterior', async () => {
  seen.hourlyEmpty = true;
  await nb.sync();
  assert.equal(store.get('SELECT spend FROM nb_spend_days WHERE date=?', yesterday).spend, 70);
  seen.hourlyEmpty = false;
  seen.mode = 'down';
  const before = store.all('SELECT * FROM nb_spend_hourly ORDER BY date, hour, campaign_id');
  await assert.rejects(nb.sync(), /Nada lido do NewsBreak/);
  assert.deepEqual(store.all('SELECT * FROM nb_spend_hourly ORDER BY date, hour, campaign_id'), before);
  seen.mode = 'badtoken';
  await assert.rejects(nb.sync(), (e) => /chave de acesso inválida/.test(e.message) && !e.message.includes(TOKEN));
  const sentBefore = seen.bodies.length; await nb.sync().catch(() => {});
  assert.equal(seen.bodies.length, sentBefore, 'chave inválida: não insiste nos outros dias');
  seen.mode = 'ok';
});

test('hora do relatório em vários formatos', () => {
  assert.equal(nb.hourOf('5'), 5); assert.equal(nb.hourOf('05:00'), 5); assert.equal(nb.hourOf('2026-11-23 17:00:00'), 17);
  assert.equal(nb.hourOf('5 PM'), 17); assert.equal(nb.hourOf('12 AM'), 0); assert.equal(nb.hourOf(23), 23);
  assert.equal(nb.hourOf('25'), null); assert.equal(nb.hourOf(''), null);
});

test('rotina entra na sincronização completa e a consulta livre enxerga as tabelas sem a chave', () => {
  assert.ok(require('../server/sync').allJobs().includes('newsbreak_spend'));
  const policy = require('../server/sql-policy');
  assert.ok(policy.TABLES.includes('nb_spend_hourly') && policy.TABLES.includes('nb_spend_days'));
});
