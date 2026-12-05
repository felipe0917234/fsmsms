'use strict';
// Pausar/ativar direto na Meta quando o DirectAds não pode atender (limite de chamadas, rede, erro do servidor dele).
// Cenário: chave do DirectAds bloqueada por uma hora e nenhuma pausa passava pelo painel.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
let m, store, da, server, base, dir, campaign, adset, account;
const token = 'EAATESTONLY' + 'y'.repeat(40);
const AD = '777000111';
const LIMIT = 'Limite atingido: o limite geral desta chave de API (todas as ferramentas somadas) por dia. Usadas 5000 de 5000; sobram 0.';
const j = async (method, route, body) => {
  const r = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, data: await r.json() };
};
const posts = () => m.state.calls.filter((s) => s.startsWith('GRAPH POST')).length;
const daWrites = () => m.state.calls.filter((s) => /^DAMCP tools\/call:(pause|activate)_/.test(s)).length;
const local = (id = campaign.id) => store.get('SELECT status FROM da_campaigns WHERE id = ?', id).status;
const lastAction = () => store.get('SELECT * FROM actions_log ORDER BY id DESC LIMIT 1');

test.before(async () => {
  m = await require('./mock-platforms').start({ world: require('./mock-platforms').buildWorld({ today: '2026-10-14', days: 2 }) });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-meta-status-'));
  Object.assign(process.env, m.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', HOST: '127.0.0.1', PUBLIC_HOST: '' });
  store = require('../server/db'); da = require('../server/integrations/directads');
  campaign = m.state.world.meta[0]; adset = campaign.adsets[0]; account = campaign.account;
  store.setSecret('directads.api_key', m.daKey);
  store.upsert('da_accounts', [{ id: account.id, fb_id: account.fb, name: 'Conta de teste', currency: 'USD', listed: 1 }]);
  store.upsert('da_campaigns', [{ id: campaign.id, account_id: account.id, fb_account_id: account.fb, name: 'Campanha de teste', currency: 'USD', daily_budget: 100, status: 'ACTIVE' }]);
  store.upsert('da_adsets', [{ id: adset.id, campaign_id: campaign.id, account_id: account.id, name: 'Conjunto de teste', bid_amount: 100, currency: 'USD', status: 'ACTIVE' }]);
  ({ server } = require('../server/index')); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.beforeEach(() => {
  store.setSecret('meta.tokens', token); m.state.metaToken = token; m.state.metaTokens = null; m.state.metaReadOnly = []; m.state.metaDenied = new Set();
  m.state.metaAccountOverride = {}; m.state.metaObjects = new Map(); m.state.metaReadError = null; m.state.metaWriteError = null; m.state.metaPostResponse = null;
  m.state.metaStatus = new Map(); m.state.metaStatusIgnored = false; m.state.metaWrites = []; m.state.metaAds = new Map([[AD, { campaign: campaign.id, adset: adset.id }]]);
  m.state.daWritable = true; m.state.daLimit = null; m.state.lockedIds = new Set(); m.state.paused.clear(); m.state.calls.length = 0;
  da.quota.reset({ clear: true });
  store.run("UPDATE da_campaigns SET status = 'ACTIVE'"); store.run("UPDATE da_adsets SET status = 'ACTIVE'");
});
test.after(async () => { await new Promise((r) => server.close(r)); await m.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('com o DirectAds funcionando, a pausa segue por ele e a Meta não é tocada', async () => {
  const data = await da.setCampaignStatus(account.id, [campaign.id], 'pause');
  assert.equal(data.via, undefined); assert.equal(posts(), 0); assert.ok(m.state.paused.has(campaign.id)); assert.equal(local(), 'PAUSED');
});

test('chave do DirectAds bloqueada pelo limite: pausa e ativa direto na Meta, só o campo status, com releitura', async () => {
  m.state.daLimit = LIMIT;
  const before = daWrites();
  const data = await da.setCampaignStatus(account.id, [campaign.id], 'pause');
  assert.equal(data.via, 'meta'); assert.deepEqual(data.summary, { total: 1, success: 1, failed: 0 });
  assert.equal(m.state.metaStatus.get(campaign.id), 'PAUSED'); assert.equal(local(), 'PAUSED');
  assert.deepEqual(m.state.metaWrites, [{ id: campaign.id, fields: { status: 'PAUSED' } }]);
  assert.equal(daWrites(), before + 1, 'a primeira tentativa foi ao DirectAds e foi recusada');
  assert.ok(m.state.calls.every((c) => !c.includes(token)), 'token nunca vai na URL');
  // Durante o bloqueio o painel nem chama o DirectAds: vai direto.
  await da.setCampaignStatus(account.id, [campaign.id], 'activate');
  assert.equal(daWrites(), before + 1); assert.equal(m.state.metaStatus.get(campaign.id), 'ACTIVE'); assert.equal(local(), 'ACTIVE');
  assert.equal(posts(), 2);
});

test('rota da tela Campanhas: responde 200, avisa que foi direto na Meta e registra na ação', async () => {
  m.state.daLimit = LIMIT;
  const r = await j('POST', '/api/actions/campaign-status', { account_id: account.id, ids: [campaign.id], action: 'pause' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.data.via, 'meta');
  const a = lastAction();
  assert.equal(a.result, 'ok'); assert.equal(a.target_id, campaign.id); assert.equal(JSON.parse(a.after), 'PAUSED'); assert.equal(a.reason, 'direto na Meta (DirectAds indisponível)');
});

test('ferramenta do conector (pausar_ativar) e desfazer também usam a reserva, com a observação no resultado', async () => {
  m.state.daLimit = LIMIT;
  const actions = require('../server/actions');
  const r = await actions.setStatus({ level: 'campanha', ids: [campaign.id], action: 'pausar', reason: 'teste', origin: 'mcp', confirmAll: true });
  assert.equal(r.resultados[0].ok, true); assert.equal(r.resultados[0].obs, 'direto na Meta (DirectAds indisponível)');
  assert.equal(lastAction().reason, 'teste · direto na Meta (DirectAds indisponível)');
  assert.equal(m.state.metaStatus.get(campaign.id), 'PAUSED');
});

test('pausa em massa: com o DirectAds bloqueado, o lote é feito direto na Meta', async () => {
  m.state.daLimit = LIMIT;
  const p = await j('POST', '/api/actions/campaign-pause/preview', { ids: [campaign.id] });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  const started = await j('POST', '/api/actions/campaign-pause/apply', { preview_id: p.data.preview_id, confirm: true, confirm_all: true });
  let job;
  for (let n = 0; n < 200; n++) { job = (await j('GET', `/api/actions/campaign-pause/jobs/${started.data.job_id}`)).data; if (job.status !== 'running') break; await new Promise((r) => setTimeout(r, 10)); }
  assert.equal(job.rows[0].result, 'ok', JSON.stringify(job.rows)); assert.equal(m.state.metaStatus.get(campaign.id), 'PAUSED'); assert.equal(local(), 'PAUSED');
  assert.match(lastAction().reason, /direto na Meta \(DirectAds indisponível\)$/);
});

test('conjunto e anúncio: mesma reserva, conferindo campanha e conjunto do alvo', async () => {
  m.state.daLimit = LIMIT;
  await da.setAdsetStatus(account.id, campaign.id, [adset.id], 'pause');
  assert.equal(m.state.metaStatus.get(adset.id), 'PAUSED'); assert.equal(store.get('SELECT status FROM da_adsets WHERE id = ?', adset.id).status, 'PAUSED');
  const data = await da.setAdStatus(account.id, [AD], 'pause', { adSetId: adset.id, campaignId: campaign.id });
  assert.equal(data.via, 'meta'); assert.equal(m.state.metaStatus.get(AD), 'PAUSED');
  const writes = posts();
  await assert.rejects(() => da.setAdStatus(account.id, [AD], 'activate', { adSetId: '123456789', campaignId: campaign.id }), /não pertence ao conjunto informado/);
  await assert.rejects(() => da.setAdsetStatus(account.id, '999999999', [adset.id], 'activate'), /não pertence à campanha informada/);
  assert.equal(posts(), writes, 'alvo fora do escopo não é alterado');
});

test('status já igual na Meta não gera escrita; DirectAds sem rede também cai na reserva', async () => {
  const client = da.mcp(); const original = client.callTool;
  client.callTool = async () => { const e = new Error('MCP directads: falha de rede — ECONNRESET'); e.network = true; throw e; };
  try {
    m.state.metaStatus.set(campaign.id, 'PAUSED'); // o DirectAds chegou a aplicar antes de cair
    const data = await da.setCampaignStatus(account.id, [campaign.id], 'pause');
    assert.equal(data.via, 'meta'); assert.equal(posts(), 0, 'nada é reenviado'); assert.equal(local(), 'PAUSED');
    await da.setCampaignStatus(account.id, [campaign.id], 'activate');
    assert.equal(posts(), 1); assert.equal(m.state.metaStatus.get(campaign.id), 'ACTIVE');
  } finally { client.callTool = original; }
});

test('proteções: outra conta, recusa da Meta, releitura sem confirmação e status que o painel não altera', async () => {
  m.state.daLimit = LIMIT;
  m.state.metaObjects.set(campaign.id, { account_id: '999' });
  await assert.rejects(() => da.setCampaignStatus(account.id, [campaign.id], 'pause'), /a Meta devolveu outro objeto ou outra conta/);
  assert.equal(posts(), 0); assert.equal(local(), 'ACTIVE');
  m.state.metaObjects.set(campaign.id, { status: 'ARCHIVED' });
  await assert.rejects(() => da.setCampaignStatus(account.id, [campaign.id], 'activate'), /status ARCHIVED na Meta não pode ser alterado pelo painel/);
  assert.equal(posts(), 0);
  m.state.metaObjects = new Map(); m.state.lockedIds = new Set([campaign.id]);
  await assert.rejects(() => da.setCampaignStatus(account.id, [campaign.id], 'pause'), (e) => { assert.match(e.message, /O Meta recusou 1 de 1 campanha\(s\).*A conta de anúncios não pode ser editada/); assert.equal(e.via, 'meta'); return true; });
  assert.equal(local(), 'ACTIVE');
  m.state.lockedIds = new Set(); m.state.metaStatusIgnored = true; // a Meta diz "success" mas o status não muda
  await assert.rejects(() => da.setCampaignStatus(account.id, [campaign.id], 'pause'), /a Meta aceitou o pedido, mas a releitura mostra ACTIVE\. Confira no Gerenciador de Anúncios antes de repetir/);
  assert.equal(local(), 'ACTIVE', 'sem confirmação, o painel não marca como pausada');
  m.state.metaStatusIgnored = false; m.state.metaPostResponse = { success: false };
  await assert.rejects(() => da.setCampaignStatus(account.id, [campaign.id], 'pause'), /a Meta não confirmou a mudança/);
});

test('sem acesso do token à conta: o erro junta o bloqueio do DirectAds e o motivo da Meta, e nada é escrito', async () => {
  m.state.daLimit = LIMIT; m.state.metaDenied = new Set([account.fb]);
  await assert.rejects(() => da.setCampaignStatus(account.id, [campaign.id], 'pause'), (e) => {
    assert.equal(e.status, 429); assert.equal(e.limited, true);
    assert.match(e.message, /O DirectAds bloqueou a chave do painel até \d{2}:\d{2}/); assert.match(e.message, /Também não deu para fazer direto na Meta: Sem acesso de gerenciamento à conta/);
    assert.ok(!e.message.includes(token));
    return true;
  });
  assert.equal(posts(), 0); assert.equal(local(), 'ACTIVE');
  store.setSecret('meta.tokens', '');
  await assert.rejects(() => da.setCampaignStatus(account.id, [campaign.id], 'pause'), /Também não deu para fazer direto na Meta: Conecte o token/);
  const r = await j('POST', '/api/actions/campaign-status', { account_id: account.id, ids: [campaign.id], action: 'pause' });
  assert.equal(r.status, 429);
});

test('recusa explícita do DirectAds (chave somente leitura, conta que não pode ser editada) não vai para a Meta', async () => {
  m.state.daWritable = false;
  await assert.rejects(() => da.setCampaignStatus(account.id, [campaign.id], 'pause'), /somente leitura/);
  m.state.daWritable = true; m.state.lockedIds = new Set([campaign.id]);
  await assert.rejects(() => da.setCampaignStatus(account.id, [campaign.id], 'pause'), /A conta de anúncios não pode ser editada/);
  assert.equal(m.state.calls.filter((s) => s.startsWith('GRAPH')).length, 0, 'nenhuma chamada à Meta');
});

test('Gerenciador: pausar e ativar conjunto e anúncio pela rota por nível, com o status na lista e a seleção filtrando as abas de dentro', async () => {
  const now = new Date().toISOString(); const metrics = require('../server/metrics'); const DAY = '2026-10-14';
  store.run('INSERT OR REPLACE INTO meta_adsets (adset_id, account_id, campaign_id, name, status, effective_status, checked_at) VALUES (?,?,?,?,?,?,?)', adset.id, account.fb, campaign.id, 'Conjunto de teste', 'ACTIVE', 'ACTIVE', now);
  store.run('INSERT OR REPLACE INTO meta_ad_review (ad_id, account_id, campaign_id, adset_id, name, status, own_status, checked_at) VALUES (?,?,?,?,?,?,?,?)', AD, account.fb, campaign.id, adset.id, 'AD03', 'ACTIVE', 'ACTIVE', now);
  // conjunto: pausa pelo DirectAds, registra a ação e a lista mostra na hora
  let r = await j('POST', '/api/actions/status', { level: 'adset', ids: [adset.id], action: 'pause' });
  assert.equal(r.status, 200); assert.equal(r.data.done, 1); assert.equal(r.data.failed, 0); assert.equal(r.data.results[0].id, adset.id); assert.ok(m.state.paused.has(adset.id));
  assert.deepEqual({ ...store.get('SELECT status, effective_status FROM meta_adsets WHERE adset_id = ?', adset.id) }, { status: 'PAUSED', effective_status: 'PAUSED' });
  assert.equal(store.get('SELECT status FROM meta_ad_review WHERE ad_id = ?', AD).status, 'ADSET_PAUSED', 'o anúncio de dentro acompanha a pausa do conjunto');
  let a = lastAction(); assert.equal(a.level, 'adset'); assert.equal(a.origin, 'painel'); assert.equal(a.kind, 'status'); assert.equal(JSON.parse(a.before), 'ACTIVE'); assert.equal(JSON.parse(a.after), 'PAUSED');
  r = await j('POST', '/api/actions/status', { level: 'adset', ids: [adset.id], action: 'activate' });
  assert.equal(r.data.done, 1); assert.deepEqual({ ...store.get('SELECT status, effective_status FROM meta_adsets WHERE adset_id = ?', adset.id) }, { status: 'ACTIVE', effective_status: 'ACTIVE' });
  assert.equal(store.get('SELECT status FROM meta_ad_review WHERE ad_id = ?', AD).status, 'ACTIVE', 'e volta junto quando o conjunto é ativado');
  // anúncio: o painel acha a campanha e o conjunto pela leitura da Meta, mesmo sem tráfego registrado
  r = await j('POST', '/api/actions/status', { level: 'ad', ids: [AD], action: 'pause' });
  assert.equal(r.status, 200); assert.equal(r.data.done, 1); assert.ok(m.state.paused.has(AD));
  assert.deepEqual({ ...store.get('SELECT status, own_status FROM meta_ad_review WHERE ad_id = ?', AD) }, { status: 'PAUSED', own_status: 'PAUSED' });
  a = lastAction(); assert.equal(a.level, 'ad'); assert.equal(a.target_name, 'AD03'); assert.equal(a.adset_id, adset.id); assert.equal(JSON.parse(a.before), 'ACTIVE');
  // ativar um anúncio rejeitado liga o anúncio, mas não apaga a rejeição que a Meta informou
  store.run("UPDATE meta_ad_review SET status = 'DISAPPROVED' WHERE ad_id = ?", AD);
  r = await j('POST', '/api/actions/status', { level: 'ad', ids: [AD], action: 'activate' });
  assert.deepEqual({ ...store.get('SELECT status, own_status FROM meta_ad_review WHERE ad_id = ?', AD) }, { status: 'DISAPPROVED', own_status: 'ACTIVE' });
  // com o DirectAds bloqueado, vai direto na Meta e a resposta avisa
  m.state.daLimit = LIMIT; r = await j('POST', '/api/actions/status', { level: 'adset', ids: [adset.id], action: 'pause' });
  assert.equal(r.data.done, 1); assert.equal(r.data.direct, true); assert.equal(m.state.metaStatus.get(adset.id), 'PAUSED');
  // pedidos inválidos
  assert.equal((await j('POST', '/api/actions/status', { level: 'pagina', ids: ['1'], action: 'pause' })).status, 400);
  assert.equal((await j('POST', '/api/actions/status', { level: 'ad', ids: [], action: 'pause' })).status, 400);
  assert.equal((await j('POST', '/api/actions/status', { level: 'ad', ids: [AD], action: 'apagar' })).status, 400);
  const miss = await j('POST', '/api/actions/status', { level: 'ad', ids: ['555000999'], action: 'pause' }); assert.equal(miss.status, 404);

  // a seleção de campanhas e de conjuntos vira filtro (várias de uma vez)
  const rows = [{ rt_campaign_id: '1', rt_adgroup_id: 'a' }, { rt_campaign_id: '2', rt_adgroup_id: 'b' }, { rt_campaign_id: '3', rt_adgroup_id: 'c' }];
  assert.deepEqual(metrics.applyFilters(rows, { rt_campaign_ids: '1, 3' }).map((x) => x.rt_campaign_id), ['1', '3']);
  assert.deepEqual(metrics.applyFilters(rows, { rt_campaign_ids: '1,3', rt_adgroup_ids: 'c,b' }).map((x) => x.rt_adgroup_id), ['c']);
  assert.equal(metrics.applyFilters(rows, { rt_campaign_ids: ' , ' }).length, 3);

  // a lista de conjuntos e a de anúncios trazem o status lido da Meta
  store.setSetting('spend.source', 'redtrack');
  store.upsert('rt_entities', [{ kind: 'source', id: 'src', title: 'Facebook', extra: JSON.stringify({ alias: 'facebook' }), updated_at: now }, { kind: 'campaign', id: 'rtc', title: 'Meta', extra: '{}', updated_at: now }, { kind: 'offer', id: 'of', title: 'PrimeHoney - 6 potes', extra: '{}', updated_at: now }]);
  store.upsert('rt_names', [{ kind: 'campaign', id: campaign.id, name: 'Campanha de teste', parent_id: '', updated_at: now }, { kind: 'adgroup', id: adset.id, name: 'Conjunto de teste', parent_id: campaign.id, updated_at: now }, { kind: 'ad', id: AD, name: 'AD03', parent_id: adset.id, updated_at: now }]);
  store.run('INSERT OR REPLACE INTO rt_daily (date, source_id, campaign_id, offer_id, rt_campaign_id, clicks, cost, revenue, purchases, ic) VALUES (?,?,?,?,?,?,?,?,?,?)', DAY, 'src', 'rtc', 'of', campaign.id, 10, 50, 240, 1, 2);
  store.run('INSERT OR REPLACE INTO rt_ad_daily (date, rt_campaign_id, rt_adgroup_id, rt_ad_id, clicks, cost, revenue, purchases, ic) VALUES (?,?,?,?,?,?,?,?,?)', DAY, campaign.id, adset.id, AD, 10, 50, 240, 1, 2);
  const sets = metrics.breakdown({ from: DAY, to: DAY, dim: 'adset', filters: { rt_campaign_ids: campaign.id } }).rows;
  assert.equal(sets.length, 1); assert.equal(sets[0].rt_adgroup_id, adset.id); assert.equal(sets[0].adset_status, 'PAUSED'); assert.equal(sets[0].adset_effective, 'PAUSED');
  assert.equal(metrics.breakdown({ from: DAY, to: DAY, dim: 'adset', filters: { rt_campaign_ids: '999' } }).rows.length, 0);
  const ads = metrics.breakdown({ from: DAY, to: DAY, dim: 'ad', filters: { rt_adgroup_ids: adset.id } }).rows;
  assert.equal(ads.length, 1); assert.equal(ads[0].rt_ad_id, AD); assert.equal(ads[0].ad_status, 'ACTIVE'); assert.equal(ads[0].ad_effective, 'DISAPPROVED');
  const viaApi = await j('GET', `/api/breakdown?from=${DAY}&to=${DAY}&dim=ad&rt_campaign_ids=${campaign.id}`); assert.equal(viaApi.status, 200); assert.equal(viaApi.data.rows.length, 1);
});
