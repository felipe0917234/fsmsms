'use strict';
// Anúncios rejeitados e com problema, lidos da Meta.
// Cenário: domínio marcado, muitos anúncios rejeitados por "Spam" num dia e campanhas "ativas" com todos os
// anúncios rejeitados.
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const http = require('node:http');
const token = 'fake-ad-review-token-xxxxxxxxxxxxxxxxxxx';
let store, review, metrics, server, dir, calls = [], mode = '', ads = [];
const ad = (account, id, campaign, status, extra = {}) => ({ account, id, name: 'AD-' + id, effective_status: status, campaign_id: campaign, adset_id: '9' + campaign, updated_time: extra.updated || '2026-11-16T13:00:00-0800',
  ...(status === 'DISAPPROVED' ? { ad_review_feedback: { global: { [extra.reason || 'Spam']: 'Parece que seu anúncio contém um conteúdo que não é permitido.' } } } : {}),
  ...(status === 'WITH_ISSUES' ? { issues_info: [{ level: 'AD', error_code: 2490134, error_summary: 'Não é possível criar/atualizar o anúncio', error_message: 'Detalhe ' + token }] } : {}),
  creative: { object_story_spec: { link_data: { link: `https://${extra.domain || 'ph.marcado.pro'}/oferta?x=1` } } } });
const rows = () => store.all('SELECT ad_id, status, domain, rejected_at FROM meta_ad_review ORDER BY ad_id');

test.before(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost'); calls.push({ path: u.pathname, query: u.searchParams, auth: req.headers.authorization, method: req.method });
    const send = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const id = u.pathname.split('/')[2]?.replace('act_', '');
    if (mode === 'down2' && id === '2') return send({ error: { message: 'falhou ' + token, code: 2 } }, 500);
    let data = ads.filter((a) => a.account === id).map(({ account, ...rest }) => rest);
    if (mode === 'bad' && data.length) data = [{ ...data[0], campaign_id: 'x' }];
    const offset = Number(u.searchParams.get('after')) || 0, slice = data.slice(offset, offset + 3);
    send({ data: slice, ...(offset + 3 < data.length ? { paging: { next: 'https://evil.invalid/?access_token=nao-seguir', cursors: { after: String(offset + 3) } } } : {}) });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-ad-review-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', META_GRAPH: `http://127.0.0.1:${server.address().port}` });
  store = require('../server/db'); review = require('../server/ad-review'); metrics = require('../server/metrics');
  store.setSecret('meta.tokens', token);
  const now = new Date().toISOString();
  for (const id of ['1', '2']) store.run('INSERT INTO meta_spend_accounts (id, da_id, name, timezone, currency, attempted_at, succeeded_at) VALUES (?,?,?,?,?,?,?)', id, 'da' + id, 'Conta ' + id, 'America/Los_Angeles', 'USD', now, now);
  store.run("INSERT INTO meta_spend_accounts (id, da_id, name, attempted_at, error) VALUES ('3', 'da3', 'Sem acesso', ?, 'No access')", now);
  for (const id of ['1', '2']) store.upsert('da_accounts', [{ id: 'da' + id, fb_id: 'act_' + id, name: 'Conta ' + id, currency: 'USD', listed: 1 }]);
  for (const [id, acc, status] of [['101', '1', 'ACTIVE'], ['102', '1', 'ACTIVE'], ['103', '1', 'PAUSED'], ['201', '2', 'ACTIVE']])
    store.upsert('da_campaigns', [{ id, account_id: 'da' + acc, fb_account_id: 'act_' + acc, name: 'Campanha ' + id, currency: 'USD', daily_budget: 100, status, updated_at: now }]);
});
test.beforeEach(() => { calls = []; mode = ''; store.run('DELETE FROM meta_ad_review'); store.snapshot('ad_review.last_sync', null); store.snapshot('ad_review.state', null); });
test.after(async () => { await new Promise((r) => server.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('coleta: só GET, token no cabeçalho, paginação sem seguir a URL, motivo, problema e domínio gravados', async () => {
  ads = [ad('1', '11', '101', 'DISAPPROVED'), ad('1', '12', '101', 'DISAPPROVED', { domain: 'outro.com' }), ad('1', '13', '101', 'WITH_ISSUES'), ad('1', '14', '102', 'ACTIVE'), ad('1', '15', '102', 'DISAPPROVED', { reason: 'Saúde e bem-estar' }), ad('2', '21', '201', 'ACTIVE')];
  const r = await review.sync({ force: true });
  assert.equal(r.ok, 2); assert.equal(r.accounts, 2); assert.equal(r.ads, 6); assert.deepEqual(r.errors, []);
  assert.ok(calls.every((c) => c.method === 'GET' && c.auth === `Bearer ${token}` && !String(c.query).includes(token)));
  assert.ok(!calls.some((c) => c.path.includes('act_3')), 'conta sem leitura oficial não é consultada');
  assert.equal(calls.filter((c) => c.path.includes('act_1') && c.path.endsWith('/ads')).length, 2, 'duas páginas da conta 1, pelo cursor');
  assert.ok(calls.some((c) => c.path.includes('act_1') && c.path.endsWith('/adsets')), 'os conjuntos da conta são lidos à parte');
  const one = store.get("SELECT * FROM meta_ad_review WHERE ad_id = '11'");
  assert.equal(one.status, 'DISAPPROVED'); assert.equal(one.domain, 'ph.marcado.pro'); assert.deepEqual(JSON.parse(one.reasons), ['Spam']); assert.match(one.reason_text, /não é permitido/);
  assert.equal(one.rejected_at, new Date('2026-11-16T13:00:00-0800').toISOString(), 'na primeira leitura vale a última atualização na Meta');
  // por conjunto e por anúncio, para as abas Conjuntos e Anúncios do Gerenciador
  const set = review.byAdset().get('9101'); assert.deepEqual({ total: set.total, rejected: set.rejected, issues: set.issues, reason: set.reason }, { total: 3, rejected: 2, issues: 1, reason: 'Spam' });
  assert.match(set.text, /não é permitido/); assert.match(set.issue, /criar.atualizar/); assert.equal(review.byAdset().has('9999'), false);
  const notes = review.adNotes(); assert.equal(notes.get('11').kind, 'rejected'); assert.equal(notes.get('11').reason, 'Spam'); assert.equal(notes.get('13').kind, 'issue'); assert.equal(notes.has('14'), false);
  assert.ok(!JSON.stringify([...notes.values()]).includes(token), 'o motivo não carrega o token');
  const issue = store.get("SELECT issues FROM meta_ad_review WHERE ad_id = '13'");
  assert.equal(JSON.parse(issue.issues)[0].code, 2490134); assert.ok(!issue.issues.includes(token), 'token não é gravado');
  assert.equal((await review.sync()).skipped, true, 'no máximo a cada 15 minutos');
});

test('releitura: rejeição nova ganha a hora em que o painel viu; a antiga mantém; falha preserva a conta', async () => {
  ads = [ad('1', '11', '101', 'DISAPPROVED'), ad('1', '14', '102', 'ACTIVE'), ad('2', '21', '201', 'ACTIVE')];
  await review.sync({ force: true });
  const first = rows().find((r) => r.ad_id === '11').rejected_at;
  ads = [ad('1', '11', '101', 'DISAPPROVED', { updated: '2026-11-16T15:00:00-0800' }), ad('1', '14', '102', 'DISAPPROVED'), ad('2', '21', '201', 'DISAPPROVED')];
  mode = 'down2';
  const t0 = Date.now();
  const r = await review.sync({ force: true });
  assert.equal(r.ok, 1); assert.equal(r.errors.length, 1); assert.ok(!r.errors[0].includes(token));
  const now = rows();
  assert.equal(now.find((x) => x.ad_id === '11').rejected_at, first, 'rejeição já vista mantém a hora');
  assert.ok(Date.parse(now.find((x) => x.ad_id === '14').rejected_at) >= t0 - 1000, 'rejeição nova: hora em que o painel viu');
  assert.equal(now.find((x) => x.ad_id === '21').status, 'ACTIVE', 'conta que falhou fica com a leitura anterior');
  mode = 'bad';
  const bad = await review.sync({ force: true });
  assert.equal(bad.ok, 0); assert.equal(rows().length, 3);
  // Anúncio aprovado de novo perde a hora de rejeição; anúncio que sumiu da Meta sai da tabela.
  mode = ''; ads = [ad('1', '11', '101', 'ACTIVE'), ad('2', '21', '201', 'ACTIVE')];
  await review.sync({ force: true });
  assert.deepEqual(rows().map((x) => [x.ad_id, x.status, x.rejected_at]), [['11', 'ACTIVE', null], ['21', 'ACTIVE', null]]);
});

test('campanha ativa sem anúncio veiculando sai das ativas; com anúncio ativo ou em análise continua ativa', async () => {
  ads = [ad('1', '11', '101', 'DISAPPROVED'), ad('1', '12', '101', 'DISAPPROVED'), ad('1', '13', '101', 'WITH_ISSUES'), ad('1', '16', '101', 'PAUSED'),
    ad('1', '14', '102', 'ACTIVE'), ad('1', '15', '102', 'DISAPPROVED'), ad('1', '17', '103', 'DISAPPROVED'), ad('2', '21', '201', 'DISAPPROVED'), ad('2', '22', '201', 'PENDING_REVIEW')];
  await review.sync({ force: true });
  const c = metrics.daCampaigns();
  const dead = c.get('101');
  assert.equal(dead.status, 'ADS_REJECTED'); assert.equal(dead.meta_status, 'ACTIVE'); assert.equal(dead.status_source, 'ads');
  assert.match(dead.status_reason, /2 de 4 rejeitados \(Spam\) e 1 com problema/); assert.deepEqual(dead.ads, { total: 4, rejected: 2, issues: 1, active: 0, reason: 'Spam', domain: 'ph.marcado.pro' });
  assert.equal(c.get('102').status, 'ACTIVE', 'ainda tem anúncio ativo'); assert.equal(c.get('102').ads.rejected, 1);
  assert.equal(c.get('103').status, 'PAUSED', 'campanha pausada não muda');
  assert.equal(c.get('201').status, 'ACTIVE', 'anúncio em análise ainda pode veicular');
  assert.equal(store.get("SELECT status FROM da_campaigns WHERE id = '101'").status, 'ACTIVE', 'o cadastro não é alterado');
  // Filtro: ADS_REJECTED não é ativa e entra com as pausadas.
  const row = [{ rt_campaign_id: '101' }];
  assert.equal(metrics.applyFilters(row, { campaign_status: 'ACTIVE' }).length, 0); assert.equal(metrics.applyFilters(row, { campaign_status: 'PAUSED' }).length, 1);
  // Leitura velha não sustenta a mudança de status.
  store.run("UPDATE meta_ad_review SET checked_at = ? WHERE campaign_id = '101'", new Date(Date.now() - 7 * 3600000).toISOString());
  assert.equal(review.decorate({ id: '101', status: 'ACTIVE' }, review.byCampaign(Date.now() + 20000).get('101')).status, 'ACTIVE');
});

test('relatório: resumo, por domínio, por conta, motivos e campanhas; anúncios de uma campanha com o motivo', async () => {
  ads = [ad('1', '11', '101', 'DISAPPROVED'), ad('1', '12', '101', 'DISAPPROVED'), ad('1', '13', '101', 'WITH_ISSUES'), ad('1', '14', '102', 'ACTIVE', { domain: 'limpo.com' }), ad('1', '15', '102', 'DISAPPROVED', { reason: 'Saúde e bem-estar', domain: 'limpo.com' }), ad('2', '21', '201', 'ACTIVE', { domain: 'limpo.com' })];
  await review.sync({ force: true });
  const r = review.report();
  assert.equal(r.read.ok, 2); assert.equal(r.summary.ads, 6); assert.equal(r.summary.rejected, 3); assert.equal(r.summary.issues, 1); assert.equal(r.summary.active, 2);
  assert.equal(r.summary.campaigns_dead, 1); assert.equal(r.summary.campaigns_with_rejection, 2);
  assert.deepEqual(r.domains.map((d) => [d.domain, d.total, d.rejected, d.active]), [['ph.marcado.pro', 3, 2, 0], ['limpo.com', 3, 1, 2]]);
  assert.equal(r.domains[0].rejection_rate, 2 / 3);
  assert.deepEqual(r.reasons, [{ label: 'Spam', count: 2 }, { label: 'Saúde e bem-estar', count: 1 }]); assert.equal(r.issue_kinds[0].label, 'Não é possível criar/atualizar o anúncio');
  assert.deepEqual(r.accounts.map((a) => [a.name, a.rejected]), [['Conta 1', 3], ['Conta 2', 0]]);
  assert.deepEqual(r.campaigns.map((c) => [c.id, c.status, c.rejected, c.total, c.running]), [['101', 'ADS_REJECTED', 2, 3, true], ['102', 'ACTIVE', 1, 2, true]]);
  assert.equal(r.campaigns[0].name, 'Campanha 101'); assert.equal(r.campaigns[0].account, 'Conta 1'); assert.equal(r.campaigns[0].reason, 'Spam');
  const list = review.campaignAds('101');
  assert.deepEqual(list.map((a) => [a.name, a.status]), [['AD-11', 'DISAPPROVED'], ['AD-12', 'DISAPPROVED'], ['AD-13', 'WITH_ISSUES']]); assert.deepEqual(list[0].reasons, ['Spam']); assert.equal(list[2].issues[0].code, 2490134);
});

test('rejeições em massa: alerta com motivo e domínio, aviso uma vez por dia; volume normal não alarma', async () => {
  const fresh = new Date(Date.now() - 3600000).toISOString();
  ads = []; for (let i = 0; i < 40; i++) ads.push(ad('1', String(1000 + i), i < 30 ? '101' : '102', 'DISAPPROVED', { updated: fresh, domain: i < 36 ? 'ph.marcado.pro' : 'limpo.com' }));
  ads.push(ad('1', '14', '102', 'ACTIVE'));
  await review.sync({ force: true });
  const s = review.spike();
  assert.equal(s.count, 40); assert.equal(s.campaigns, 2); assert.equal(s.domain, 'ph.marcado.pro'); assert.equal(s.domain_share, 0.9); assert.equal(s.reason, 'Spam');
  const alerts = review.alerts();
  assert.equal(alerts[0].level, 'danger'); assert.match(alerts[0].title, /Rejeições em massa: 40 anúncios/); assert.match(alerts[0].detail, /ph\.marcado\.pro \(90%\)/); assert.equal(alerts[0].link, '#/rejeicoes');
  assert.ok(alerts.some((a) => a.id === 'ads_rejected_campaigns' && /1 campanha ativa sem nenhum anúncio/.test(a.title)));
  await review.check();
  const day = store.snapshot('ad_review.state').value.spike_day; assert.ok(day);
  assert.deepEqual(await review.check(), { notified: false }, 'no mesmo dia não avisa de novo');
  // Poucas rejeições: sem alerta de massa.
  ads = [ad('1', '11', '101', 'DISAPPROVED', { updated: fresh }), ad('1', '14', '102', 'ACTIVE')];
  await review.sync({ force: true });
  assert.equal(review.spike(), null); assert.ok(!review.alerts().some((a) => a.id.startsWith('ad_reject_spike')));
});

test('domínio do anúncio: link simples, link do criativo e anúncios com várias opções de mídia (asset_feed_spec)', () => {
  const host = review.hostOf;
  assert.equal(host({ link_url: 'https://A.exemplo.com/x' }), 'a.exemplo.com');
  assert.equal(host({ object_story_spec: { link_data: { link: 'https://b.exemplo.com/oferta?x=1' } } }), 'b.exemplo.com');
  assert.equal(host({ object_story_spec: { page_id: '1', template_data: { link: 'https://Catalogo.exemplo.com/' } } }), 'catalogo.exemplo.com');
  assert.equal(host({ object_story_spec: { video_data: { call_to_action: { type: 'LEARN_MORE', value: { link: 'https://video.exemplo.com/v' } } } } }), 'video.exemplo.com');
  assert.equal(host({ object_story_spec: { page_id: '1' }, asset_feed_spec: { link_urls: [{ website_url: 'https://phh.novo.life/cclt' }, { website_url: 'https://phh.novo.life/cclt' }] } }), 'phh.novo.life');
  assert.equal(host({ asset_feed_spec: { link_urls: [{}, { website_url: 'https://c.exemplo.com' }] } }), 'c.exemplo.com');
  for (const none of [null, undefined, {}, { asset_feed_spec: {} }, { asset_feed_spec: { link_urls: 'x' } }, { link_url: 'não é link' }]) assert.equal(host(none), '');
});
