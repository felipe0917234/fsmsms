'use strict';
// Status, orçamento, lance e revisão dos anúncios do NewsBreak (simulador no formato real visto em 23/11/2026):
// situação efetiva da campanha no Gerenciador, filtro de status, tela Rejeições, blacklist e leitura preservada em falha.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const http = require('node:http');

const TOKEN = 'nb-token-de-teste-ads-1234567890';
const ACC = '2102614270340277377';
const sec = (iso) => String(Math.floor(Date.parse(iso) / 1000));
const state = { down: false, adsLists: 0 };
const LISTS = {
  '/campaign/getList': [
    { id: 'nbA', adAccountId: ACC, name: '[NewsBreak][PH] A', objective: 'SALES', status: 'ON', onlineStatus: 'ACTIVE', createTime: sec('2026-11-20T10:00:00Z'), updateTime: sec('2026-11-21T10:00:00Z') },
    { id: 'nbR', adAccountId: ACC, name: '[NewsBreak][PH] Rejeitada', objective: 'SALES', status: 'ON', onlineStatus: 'ACTIVE', createTime: sec('2026-11-20T10:00:00Z'), updateTime: sec('2026-11-21T10:00:00Z') },
    { id: 'nbOff', adAccountId: ACC, name: '[NewsBreak][PH] Desligada', objective: 'WEB_CONVERSION', status: 'OFF', onlineStatus: 'INACTIVE', createTime: sec('2026-11-01T10:00:00Z'), updateTime: sec('2026-11-02T10:00:00Z') },
  ],
  '/ad-set/getList': [
    { id: 'setA', campaignId: 'nbA', name: '[45-65+]', budget: 50000, status: 'ON', onlineStatus: 'ACTIVE', budgetType: 'DAILY', bidType: 'MAX_CONVERSION', deliveryRate: 'ASAP' },
    { id: 'setA2', campaignId: 'nbA', name: '[31-44]', budget: 20000, status: 'ON', onlineStatus: 'ACTIVE', budgetType: 'DAILY', bidType: 'MAX_CONVERSION', deliveryRate: 'ASAP' },
    { id: 'setR', campaignId: 'nbR', name: 'CPA', budget: 10000, status: 'ON', onlineStatus: 'ACTIVE', budgetType: 'DAILY', bidType: 'TARGET_CPA', bidRate: 18000, deliveryRate: 'ASAP' },
  ],
  '/ad/getList': [
    { id: 'ad1', campaignId: 'nbA', adSetId: 'setA', name: 'AD01', status: 'ON', auditStatus: 'APPROVED', onlineStatus: 'ACTIVE', creative: { type: 'IMAGE', content: { clickThroughUrl: 'https://ph.dominio-bloqueado.test/nb?x=1' } }, updateTime: sec('2026-11-21T10:00:00Z') },
    { id: 'ad2', campaignId: 'nbA', adSetId: 'setA', name: 'AD05-img', status: 'OFF', auditStatus: 'REJECTED', onlineStatus: 'REJECTED', statusTxt: 'Remova afirmações médicas sem comprovação.', creative: { type: 'IMAGE', content: { clickThroughUrl: 'https://ph.dominio-bloqueado.test/nb' } }, updateTime: sec('2026-11-10T08:00:00Z') },
    // O NewsBreak devolve onlineStatus ACTIVE em anúncio de campanha desligada: não conta como entregando.
    { id: 'ad4', campaignId: 'nbOff', adSetId: 'setOff', name: 'AD09', status: 'ON', auditStatus: 'APPROVED', onlineStatus: 'ACTIVE', creative: { type: 'IMAGE', content: { clickThroughUrl: 'https://ph.dominio-bloqueado.test/nb' } }, updateTime: sec('2026-11-02T08:00:00Z') },
    { id: 'ad3', campaignId: 'nbR', adSetId: 'setR', name: 'AD02-video', status: 'ON', auditStatus: 'REJECTED', onlineStatus: 'REJECTED', statusTxt: '', creative: { type: 'VIDEO', content: { clickThroughUrl: 'https://outro.test/v' } }, updateTime: sec('2026-11-22T08:00:00Z') },
  ],
};
let fake; let dir; let store; let ads; let metrics;

test.before(async () => {
  fake = http.createServer((req, res) => {
    const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers['access-token'] !== TOKEN) return json({ code: 4033, errMsg: 'invalid token' });
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/org/admin-orgs') return json({ code: 0, data: { list: [{ id: '2109143379100917249', name: 'Org' }] } });
    if (u.pathname === '/ad-account/getGroupsByOrgIds') return json({ code: 0, data: { list: [{ id: '2109143379100917249', adAccounts: [{ id: ACC, name: 'Conta NB' }] }] } });
    if (state.down && u.pathname === '/ad/getList') return json({ code: -1, errMsg: 'internal' });
    const list = LISTS[u.pathname];
    if (list) {
      assert.equal(u.searchParams.get('adAccountId'), ACC);
      if (u.pathname === '/ad/getList') state.adsLists++;
      // duas páginas para conferir a paginação
      const page = Number(u.searchParams.get('pageNo'));
      const half = Math.ceil(list.length / 2);
      return json({ code: 0, data: { list: page === 1 ? list.slice(0, half) : list.slice(half), pageNo: page, pageSize: 500, total: list.length, hasNext: page === 1 && list.length > half } });
    }
    return json({ code: 404, errMsg: 'nao' });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-nb-ads-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', NEWSBREAK_API_URL: `http://127.0.0.1:${fake.address().port}` });
  store = require('../server/db'); ads = require('../server/integrations/newsbreak-ads'); metrics = require('../server/metrics');
  const { dateInTz } = require('../server/util'); const today = dateInTz(new Date(), require('../server/timezone').current());
  store.upsert('rt_entities', [{ kind: 'source', id: 'src-nb', title: 'Newsbreak', status: 'active', extra: JSON.stringify({ alias: 'newsbreak' }) },
    { kind: 'campaign', id: 'rt-nb', title: 'PrimeHoney NewsBreak', status: '1', extra: JSON.stringify({ source_id: 'src-nb' }) }]);
  store.upsert('rt_daily', ['nbA', 'nbR', 'nbOff'].map((id, i) => ({ date: today, campaign_id: 'rt-nb', source_id: 'src-nb', offer_id: 'kit6', rt_campaign_id: id, clicks: 10 + i, cost: 5 })));
  store.upsert('rt_ad_daily', [{ date: today, rt_campaign_id: 'nbA', rt_adgroup_id: 'setA', rt_ad_id: 'ad1', clicks: 10, cost: 5 }, { date: today, rt_campaign_id: 'nbR', rt_adgroup_id: 'setR', rt_ad_id: 'ad3', clicks: 11, cost: 5 }]);
  test.today = today;
});
test.after(() => { store.close(); fake.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('sem chave não lê nada e a campanha do NewsBreak fica sem status', async () => {
  assert.equal((await ads.sync({ force: true })).skipped, true);
  const r = metrics.breakdown({ from: test.today, to: test.today, dim: 'meta_campaign' }).rows.find((x) => x.rt_campaign_id === 'nbA');
  assert.equal(r.platform, 'newsbreak'); assert.equal(r.meta, undefined);
});

test('lê as três listas com paginação e calcula a situação efetiva de cada campanha', async () => {
  store.setSecret('newsbreak.token', TOKEN);
  const r = await ads.sync({ force: true });
  assert.equal(r.ads, 4); assert.equal(r.rejected, 2); assert.equal(store.get('SELECT COUNT(*) n FROM nb_adsets').n, 3);
  const c = ads.campaigns();
  assert.equal(c.get('nbA').status, 'ACTIVE'); assert.equal(c.get('nbA').daily_budget, 700); assert.equal(c.get('nbA').bid_label, 'Máx. conversões');
  assert.deepEqual({ ...c.get('nbA').ads, reason: undefined }, { total: 2, active: 1, rejected: 1, issues: 0, reason: undefined, domain: 'ph.dominio-bloqueado.test' });
  assert.equal(c.get('nbR').status, 'ADS_REJECTED'); assert.equal(c.get('nbR').bid_max, 180);
  assert.equal(c.get('nbOff').status, 'PAUSED');
  // rejeitado já na primeira leitura: vale a última alteração do anúncio no NewsBreak
  assert.equal(store.get("SELECT rejected_at FROM nb_ads WHERE id='ad2'").rejected_at, '2026-11-10T08:00:00.000Z');
});

test('Gerenciador: status, orçamento e lance do NewsBreak, sem controles da Meta; filtro de status inclui o NewsBreak', () => {
  const rows = metrics.breakdown({ from: test.today, to: test.today, dim: 'meta_campaign' }).rows;
  const a = rows.find((x) => x.rt_campaign_id === 'nbA');
  assert.equal(a.meta.source, 'newsbreak'); assert.equal(a.meta.status, 'ACTIVE'); assert.equal(a.meta.account_id, undefined, 'sem conta Meta: sem pausar/editar');
  assert.equal(rows.find((x) => x.rt_campaign_id === 'nbR').meta.status, 'ADS_REJECTED');
  const active = metrics.breakdown({ from: test.today, to: test.today, dim: 'meta_campaign', filters: { campaign_status: 'ACTIVE' } }).rows.map((x) => x.rt_campaign_id);
  const paused = metrics.breakdown({ from: test.today, to: test.today, dim: 'meta_campaign', filters: { campaign_status: 'PAUSED' } }).rows.map((x) => x.rt_campaign_id).sort();
  assert.deepEqual(active, ['nbA']); assert.deepEqual(paused, ['nbOff', 'nbR']);
  const sets = metrics.breakdown({ from: test.today, to: test.today, dim: 'adset' }).rows;
  const sa = sets.find((x) => x.rt_adgroup_id === 'setA'); const sr = sets.find((x) => x.rt_adgroup_id === 'setR');
  assert.equal(sa.daily_budget, 500); assert.equal(sa.bid, null); assert.equal(sa.bid_label, 'Máx. conversões'); assert.equal(sa.adset_status, 'ACTIVE');
  assert.equal(sr.bid, 180);
});

test('Rejeições: lista com o motivo do NewsBreak, por domínio, e aviso de domínio bloqueado em uso', () => {
  const r = ads.report();
  assert.equal(r.totals.rejected, 2); assert.equal(r.totals.active, 1); assert.equal(r.totals.campaigns_rejected, 1);
  assert.deepEqual(r.ads.map((x) => x.id).sort(), ['ad2', 'ad3']); assert.equal(r.totals.ads, 4);
  assert.equal(r.ads.find((x) => x.id === 'ad2').reason, 'Remova afirmações médicas sem comprovação.');
  assert.equal(ads.blacklistAlerts().length, 0);
  require('../server/org').blockDomain({ domain: 'dominio-bloqueado.test', reason: 'marcado' });
  const d = ads.report().domains.find((x) => x.domain === 'ph.dominio-bloqueado.test');
  assert.equal(d.blocked, 'dominio-bloqueado.test'); assert.equal(d.active, 1);
  const al = ads.blacklistAlerts(); assert.equal(al.length, 1); assert.match(al[0].title, /NewsBreak: domínio bloqueado em uso/);
  assert.ok(metrics.alerts().some((x) => x.id.startsWith('nb_domain_blacklist_')));
});

test('falha da API preserva a leitura anterior e a hora da rejeição', async () => {
  const before = store.all('SELECT * FROM nb_ads ORDER BY id');
  state.down = true;
  await assert.rejects(ads.sync({ force: true }));
  assert.deepEqual(store.all('SELECT * FROM nb_ads ORDER BY id'), before);
  state.down = false;
  await ads.sync({ force: true });
  assert.equal(store.get("SELECT rejected_at FROM nb_ads WHERE id='ad2'").rejected_at, '2026-11-10T08:00:00.000Z');
  const n = state.adsLists; await ads.sync(); assert.equal(state.adsLists, n, 'lida há pouco: não repete');
});
