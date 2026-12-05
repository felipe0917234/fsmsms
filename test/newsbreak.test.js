'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-newsbreak-'));
Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0' });
const store = require('../server/db'); const newsbreak = require('../server/newsbreak'); const metrics = require('../server/metrics');
const setup = require('../integrations/newsbreak/primehoney.json');
const range = { from: '2026-10-22', to: '2026-10-23', currency: 'USD' };
test.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
test.before(() => {
  store.setSecret('redtrack.api_key', 'fake-only'); store.setSetting('spend.source', 'directads');
  store.upsert('rt_entities', [{ kind: 'source', id: setup.source_id, title: 'Newsbreak', status: 'active', extra: JSON.stringify({ alias: 'newsbreak' }) }, { kind: 'source', id: 'meta', title: 'Meta', status: 'active', extra: JSON.stringify({ alias: 'facebook' }) },
    ...setup.pages.map(p => ({ kind: 'campaign', id: p.campaign_id, title: p.label, status: '1', extra: JSON.stringify({ source_id: setup.source_id, cost_update: true }) }))]);
  store.upsert('da_accounts', [{ id: 'meta-account', name: 'Conta Meta' }]);
  store.upsert('da_campaigns', [{ id: 'same-id', name: 'Nome somente Meta', account_id: 'meta-account', status: 'ACTIVE', daily_budget: 100 }]);
  store.upsert('spend_adj', [{ date: range.from, rt_campaign_id: 'same-id', spend: 200, rt_cost: 150 }]);
  store.upsert('rt_daily', [
    { date: range.from, campaign_id: setup.pages[0].campaign_id, source_id: setup.source_id, offer_id: 'kit6', rt_campaign_id: 'same-id', clicks: 100, purchases: 2, ic: 7, payinfo: 4, revenue: 480, cost: 60 },
    { date: range.to, campaign_id: setup.pages[1].campaign_id, source_id: setup.source_id, offer_id: 'kit3', rt_campaign_id: 'nb-2', clicks: 50, purchases: 1, ic: 3, payinfo: 2, revenue: 240, cost: 40 },
    { date: range.from, campaign_id: 'meta-cmp', source_id: 'meta', offer_id: 'meta-off', rt_campaign_id: 'same-id', clicks: 50, purchases: 3, revenue: 720, cost: 150 },
    { date: range.from, campaign_id: 'old-offer', source_id: setup.source_id, offer_id: 'slim', rt_campaign_id: 'old', clicks: 10, purchases: 1, revenue: 100, cost: 10 },
  ]);
});
test('PrimeHoney soma as duas VSLs, conserva o custo NewsBreak e exclui Meta/outras ofertas', () => {
  const d = newsbreak.snapshot({ ...range, campaign: 'primehoney' });
  assert.equal(d.total.spend, 100); assert.equal(d.total.revenue, 720); assert.equal(d.total.purchases, 3); assert.equal(d.total.cr, 3/150);
  assert.equal(d.rows.length, 2); assert.equal(d.links.length, 3); assert.ok(d.links.slice(0, 2).every(p => p.url && p.cost_update));
  assert.equal(newsbreak.snapshot({ ...range, campaign: setup.pages[0].campaign_id }).total.purchases, 2);
  assert.equal(newsbreak.snapshot({ ...range, campaign: 'all' }).total.spend, 110);
  assert.throws(() => newsbreak.snapshot({ ...range, campaign: 'meta-cmp' }), /fora da fonte/);
});
test('ID coincidente não recebe gasto, conta, nome nem controles da Meta', () => {
  const rows = metrics.breakdown({ ...range, dim: 'meta_campaign' }).rows.filter(r => r.rt_campaign_id === 'same-id');
  assert.equal(rows.length, 2);
  const nb = rows.find(r => r.platform === 'newsbreak'); const meta = rows.find(r => r.platform === 'meta');
  assert.equal(nb.spend, 60); assert.equal(nb.meta, undefined); assert.notEqual(nb.label, meta.label); assert.equal(nb.account, '(sem conta)');
  assert.equal(meta.spend, 200); assert.equal(meta.meta.account_id, 'meta-account');
  store.run('UPDATE spend_adj SET open=1');
  assert.equal(metrics.breakdown({ ...range, dim:'meta_campaign', filters:{source_id:'meta'} }).total.spend,200);
  store.run('UPDATE spend_adj SET open=0');
});
test('anúncios NewsBreak sem vínculo Meta não herdam lances ou orçamento', () => {
  store.upsert('rt_ad_daily', [{ date: range.to, rt_campaign_id: 'nb-2', rt_adgroup_id: 'nb-set', rt_ad_id: 'nb-ad', cost: 40, revenue: 240 }]);
  store.upsert('da_adsets', [{ id: 'nb-set', campaign_id: 'other-meta', daily_budget: 500, bid_amount: 90 }]);
  const r = metrics.breakdown({ ...range, dim: 'adset', filters: { source_id: setup.source_id } }).rows.find(r => r.rt_adgroup_id === 'nb-set');
  assert.equal(r.platform, 'newsbreak'); assert.equal(r.bid, null); assert.equal(r.daily_budget, null); assert.equal(r.spend, 40);
});
test('links levam o callback e papéis do NewsBreak à campanha correta, sem clique predefinido', () => {
  for (const p of setup.pages) { const u = new URL(newsbreak.landingUrl(p)); assert.equal(u.searchParams.get('rtkcmpid'), p.campaign_id); assert.equal(u.searchParams.get('ref_id'), '__CALLBACK_PARAM__'); assert.equal(u.searchParams.get('sub1'), '__CAMPAIGN_ID__'); assert.equal(u.searchParams.get('sub3'), '__FLIGHT_ID__'); assert.equal(u.searchParams.get('sub5'), '__CREATIVE_ID__'); assert.equal(u.searchParams.has('rtkcid'), false); assert.equal(u.searchParams.has('sub12'), false); }
  assert.equal(newsbreak.landingUrl({ slug: '../../wrong', campaign_id: setup.pages[0].campaign_id }), null);
});
test('parâmetros de NewsBreak não são interpretados como IDs e nomes da Meta', () => {
  const { clickDimensions } = require('../server/traffic-roles');
  const c = { sub1:'campaign-id', sub2:'campaign-name', sub3:'set-id', sub4:'set-name', sub5:'ad-id', sub6:'ad-name', sub7:'iOS' };
  assert.deepEqual(clickDimensions(c,{alias:'newsbreak'}),{rt_campaign_id:'campaign-id',rt_campaign:'campaign-name',rt_adgroup_id:'set-id',rt_adgroup:'set-name',rt_ad_id:'ad-id',rt_ad:'ad-name',placement:''});
  assert.equal(clickDimensions({ ...c, rt_campaign_id:'official-id' },{alias:'newsbreak'}).rt_campaign_id,'official-id');
  assert.equal(clickDimensions(c,{alias:'facebook'}).rt_campaign_id,'set-id');
  assert.equal(clickDimensions(c,{alias:'newsbreak',roles:{cid:'sub10'}}).rt_campaign_id,'');
  assert.equal(clickDimensions({sub2:'QA-campaign-name'},{alias:'newsbreak'}).rt_adgroup_id,'');
  assert.equal(clickDimensions(c,{alias:'organic'}).rt_campaign_id,'');
});

test('visão padrão inclui CogniClear, com link próprio, mantendo o filtro PrimeHoney isolado', () => {
  const cogni = require('../integrations/newsbreak/cogniclear.json').pages[0];
  store.upsert('rt_entities', [{ kind: 'campaign', id: cogni.campaign_id, title: 'CogniClear NewsBreak', status: '1', extra: JSON.stringify({ source_id: setup.source_id, cost_update: true }) }]);
  store.upsert('rt_daily', [{ date: range.from, campaign_id: cogni.campaign_id, source_id: setup.source_id, offer_id: 'cogni', rt_campaign_id: 'nb-cogni', clicks: 10, purchases: 1, revenue: 110, cost: 20 }]);
  const all = newsbreak.snapshot(range), link = all.links.find(p => p.slug === 'c0gn1');
  assert.equal(all.campaign, 'all'); assert.equal(all.total.purchases, 5); assert.equal(all.total.spend, 130);
  assert.equal(newsbreak.snapshot({ ...range, campaign: 'primehoney' }).total.purchases, 3);
  assert.equal(newsbreak.snapshot({ ...range, campaign: cogni.campaign_id }).total.purchases, 1);
  const url = new URL(link.url);
  assert.equal(url.pathname, '/c0gn1/'); assert.equal(url.searchParams.get('rtkcmpid'), cogni.campaign_id);
  assert.equal(url.searchParams.get('ref_id'), '__CALLBACK_PARAM__');
  assert.equal(newsbreak.landingUrl({ ...cogni, campaign_id: setup.pages[0].campaign_id }), null);
});
