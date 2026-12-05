'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
let m, store, server, base, dir, campaign, adset;
const token = 'EAATESTONLY' + 'x'.repeat(40);
const j = async (method, route, body, headers = {}) => {
  const r = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, data: await r.json() };
};
const posts = () => m.state.calls.filter((s) => s.startsWith('GRAPH POST')).length;
const make = (extra = {}) => j('POST', '/api/meta/preview', { campaign_id: campaign.id, id: campaign.id, level: 'campaign', kind: 'budget', amount: 120, ...extra });
const apply = (p, extra = {}) => j('POST', '/api/meta/apply', { preview_id: p.data.preview_id, confirm: true, ...extra });
test.before(async () => {
  m = await require('./mock-platforms').start({ world: require('./mock-platforms').buildWorld({ today: '2026-10-14', days: 2 }) });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-meta-controls-'));
  Object.assign(process.env, m.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', HOST: '127.0.0.1', PUBLIC_HOST: '' });
  store = require('../server/db');
  campaign = m.state.world.meta[0]; adset = campaign.adsets[0];
  campaign.adsets.push({ id: '998877001', name: 'Conjunto sem gasto' }, { id: '998877002', name: 'Conjunto pausado' });
  store.upsert('da_accounts', [{ id: campaign.account.id, fb_id: campaign.account.fb, name: 'Conta de teste', currency: 'USD', listed: 1 }]);
  store.upsert('da_campaigns', [{ id: campaign.id, account_id: campaign.account.id, fb_account_id: campaign.account.fb, name: 'Campanha de teste', currency: 'USD', daily_budget: 100, status: 'ACTIVE' }]);
  store.upsert('da_adsets', [{ id: adset.id, campaign_id: campaign.id, account_id: campaign.account.id, name: 'Conjunto de teste', bid_amount: 100, currency: 'USD' }]);
  ({ server } = require('../server/index')); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.beforeEach(() => {
  store.setSecret('meta.tokens', token); m.state.metaToken = token; m.state.metaTokens = null; m.state.metaReadOnly = []; m.state.metaDenied = new Set();
  m.state.metaAccountOverride = {}; m.state.metaObjects = new Map(); m.state.metaReadError = null; m.state.metaWriteError = null; m.state.metaPostResponse = null;
  m.state.metaBeforeWrite = null; m.state.metaAfterWrite = null;
  m.state.metaBudgets = new Map([[campaign.id, 10000]]); m.state.metaBids = new Map([[adset.id, 10000]]); m.state.metaPageSize = 100;
});
test.after(async () => { await new Promise((r) => server.close(r)); await m.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('consulta exige token e acesso de escrita; teste identifica falta de permissão sem expor segredo', async () => {
  const n = posts(); store.setSecret('meta.tokens', '');
  assert.equal((await j('GET', `/api/meta/campaigns/${campaign.id}`)).status, 409);
  store.setSecret('meta.tokens', token); m.state.metaReadOnly = [token];
  const r = await j('POST', '/api/integrations/meta/test', {});
  assert.equal(r.data.ok, false); assert.match(r.data.accounts[0].message, /ads_management/); assert.ok(!JSON.stringify(r).includes(token));
  assert.equal((await make()).status, 409);
  m.state.metaReadOnly = []; m.state.metaAccountOverride = { user_tasks: ['ANALYZE'] };
  assert.equal((await make()).status, 409); assert.equal(posts(), n);
});
test('tenta o próximo token quando o primeiro é somente leitura; lista paginação sem seguir URL externa', async () => {
  const other = 'EAATESTONLY' + 'y'.repeat(40); store.setSecret('meta.tokens', `${token},${other}`);
  m.state.metaTokens = [token, other]; m.state.metaReadOnly = [token]; m.state.metaPageSize = 1;
  const r = await j('GET', `/api/meta/campaigns/${campaign.id}`);
  assert.equal(r.status, 200); assert.equal(r.data.adsets.length, campaign.adsets.length);
  assert.equal(r.data.campaign.budget_blocked, null); assert.match(r.data.adsets[0].budget_blocked, /CBO/);
  assert.equal(r.data.adsets[0].bid_blocked, null); assert.ok(!JSON.stringify(r).includes(other));
});
test('prévia não grava; confirmação obrigatória, uso único, centavos corretos e histórico', async () => {
  const n = posts(); const p = await make({ amount: 120.25 }); assert.equal(p.status, 200); assert.equal(p.data.before, 100); assert.equal(posts(), n);
  assert.equal((await apply(p, { confirm: false })).status, 409); assert.equal(posts(), n);
  const r = await apply(p, { amount: 9999, id: '99999' }); assert.equal(r.data.ok, true, JSON.stringify(r));
  assert.equal(m.state.metaBudgets.get(campaign.id), 12025); assert.equal(posts(), n + 1);
  assert.deepEqual(m.state.metaWrites.at(-1).fields, { daily_budget: '12025' });
  assert.equal((await apply(p)).status, 409); assert.equal(posts(), n + 1);
  const log = store.get('SELECT * FROM actions_log WHERE id = ?', r.data.acao_id); assert.equal(log.before, '100'); assert.equal(log.after, '120.25'); assert.equal(log.origin, 'painel-meta');
  assert.equal(store.get('SELECT daily_budget FROM da_campaigns WHERE id = ?', campaign.id).daily_budget, 120.25);
});
test('valor alterado, token revogado ou estratégia diferente entre prévia e confirmação bloqueiam gravação', async () => {
  const n = posts(); let p = await make(); m.state.metaBudgets.set(campaign.id, 11000);
  let r = await apply(p); assert.equal(r.status, 409); assert.match(r.data.error, /mudou/);
  p = await make(); m.state.metaReadOnly = [token]; assert.equal((await apply(p)).status, 409);
  m.state.metaReadOnly = []; p = await make(); m.state.metaObjects.set(campaign.id, { bid_strategy: 'COST_CAP' }); assert.equal((await apply(p)).status, 409);
  assert.equal(posts(), n);
});
test('mudança grande pede confirmação adicional; valores inválidos e moeda não suportada são bloqueados', async () => {
  const n = posts(); for (const amount of [0, -1, 'Infinity', 'NaN', 12.345, 1e20]) assert.equal((await make({ amount })).status, 400);
  const p = await make({ amount: 200 }); assert.equal(p.data.requires_override, true);
  assert.equal((await apply(p)).status, 409); assert.equal(posts(), n);
  assert.equal((await apply(p, { override: true })).data.ok, true);
  m.state.metaAccountOverride = { currency: 'BRL' }; assert.equal((await make()).status, 409);
});
test('ABO pode editar orçamento no conjunto; CBO, orçamento vitalício e estratégia automática bloqueiam alvos incorretos', async () => {
  const set = { id: adset.id, level: 'adset' };
  assert.equal((await make(set)).status, 409);
  m.state.metaBudgets.set(campaign.id, 0); m.state.metaBudgets.set(adset.id, 10000);
  const p = await make(set); assert.equal(p.status, 200); assert.equal((await apply(p)).data.ok, true); assert.equal(m.state.metaBudgets.get(adset.id), 12000);
  assert.equal((await make()).status, 409);
  m.state.metaObjects.set(adset.id, { lifetime_budget: 20000 }); assert.equal((await make(set)).status, 409);
  m.state.metaObjects.set(adset.id, { bid_strategy: 'LOWEST_COST_WITHOUT_CAP' }); assert.equal((await make({ ...set, kind: 'bid', amount: 110 })).status, 409);
});
test('lance vai em centavos sem trocar estratégia; desfazer usa Meta e recusa sobrescrever alteração posterior', async () => {
  const p = await make({ id: adset.id, level: 'adset', kind: 'bid', amount: 110.01 });
  const r = await apply(p); assert.equal(r.data.ok, true); assert.deepEqual(m.state.metaWrites.at(-1).fields, { bid_amount: '11001' });
  m.state.metaBids.set(adset.id, 11500);
  assert.equal((await j('POST', `/api/actions/${r.data.acao_id}/undo`, {})).status, 409);
  m.state.metaBids.set(adset.id, 11001);
  assert.equal((await j('POST', `/api/actions/${r.data.acao_id}/undo`, {})).status, 200); assert.equal(m.state.metaBids.get(adset.id), 10000);
});
test('identidade cruzada e falha de leitura não permitem escrita', async () => {
  const n = posts(); m.state.metaObjects.set(adset.id, { campaign_id: '999999' });
  assert.equal((await make({ id: adset.id, level: 'adset', kind: 'bid', amount: 110 })).status, 409);
  m.state.metaObjects.clear(); m.state.metaReadError = 'Falha de leitura'; assert.equal((await make()).status, 400); assert.equal(posts(), n);
});
test('resposta ambígua é registrada para conferência, sem reenvio nem falso sucesso', async () => {
  const p = await make(); const n = posts(); m.state.metaPostResponse = {};
  const r = await apply(p); assert.equal(r.data.ok, false); assert.equal(r.data.uncertain, true); assert.equal(posts(), n + 1);
  assert.equal(store.get('SELECT result FROM actions_log WHERE id = ?', r.data.acao_id).result, 'unverified');
  assert.equal((await apply(p)).status, 409);
});
test('rejeição explícita da Meta é registrada sem expor o token; somente resposta confirmada atualiza o cache', async () => {
  const before = store.get('SELECT daily_budget FROM da_campaigns WHERE id = ?', campaign.id).daily_budget;
  const p = await make(); m.state.metaWriteError = `Pedido rejeitado ${token}`;
  const r = await apply(p); assert.equal(r.status, 400); assert.ok(!JSON.stringify(r).includes(token));
  const log = store.get('SELECT * FROM actions_log ORDER BY id DESC LIMIT 1');
  assert.equal(log.result, 'failed'); assert.ok(!log.error.includes(token));
  assert.equal(store.get('SELECT daily_budget FROM da_campaigns WHERE id = ?', campaign.id).daily_budget, before);
});
test('prévia vence após dois minutos e duplicidade simultânea não grava duas vezes', async () => {
  const p = await make(); const original = Date.now; Date.now = () => original() + 121000;
  try { assert.equal((await apply(p)).status, 409); } finally { Date.now = original; }
  const p2 = await make(); const n = posts(); const results = await Promise.all([apply(p2), apply(p2)]);
  assert.equal(results.filter((r) => r.data.ok).length, 1); assert.equal(posts(), n + 1);
});
test('API bloqueia origem externa e sessão ausente; token nunca volta pelas configurações', async () => {
  const config = await j('GET', '/api/settings'); assert.ok(!JSON.stringify(config).includes(token)); assert.equal(config.data.secrets['meta.tokens'].preview, 'oculto');
  assert.equal((await j('POST', '/api/meta/preview', {}, { Origin: 'https://outro-site.invalid' })).status, 403);
  assert.equal((await j('PUT', '/api/settings', { secrets: { 'meta.tokens': 'https://example.invalid/?access_token=bad' } })).status, 400);
  store.setSecret('auth.password_hash', 'test-only-hash');
  try { assert.equal((await make()).status, 401); assert.equal((await j('GET', `/api/meta/campaigns/${campaign.id}`)).status, 401); } finally { store.setSecret('auth.password_hash', ''); }
});

const bulkPreview = (amount = 110.25) => j('POST', '/api/meta/bulk-bid/preview', { campaign_id: campaign.id, amount });
const bulkApply = (p, extra = {}) => j('POST', '/api/meta/bulk-bid/apply', { preview_id: p.data.preview_id, confirm: true, ...extra });
async function finished(id) {
  for (let n = 0; n < 250; n++) {
    const r = await j('GET', `/api/meta/bulk-bid/jobs/${id}`);
    if (!['checking', 'running'].includes(r.data.status)) return r.data;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Lote não terminou');
}
test('lote inclui todos os conjuntos da Meta, inclusive pausados e sem gasto/cache; prévia não escreve', async () => {
  m.state.metaPageSize = 1; m.state.metaObjects.set('998877002', { status: 'PAUSED' });
  const n = posts(); const p = await bulkPreview();
  assert.equal(p.status, 200); assert.equal(p.data.rows.length, 3); assert.equal(posts(), n);
  assert.equal(p.data.rows.find(r => r.id === '998877002').status, 'PAUSED');
  assert.equal((await bulkApply(p, { confirm: false })).status, 409);
  const start = await bulkApply(p, { amount: 9000, campaign_id: '1234567' });
  const result = await finished(start.data.job_id);
  assert.equal(result.status, 'completed'); assert.equal(result.confirmed, 3); assert.equal(posts(), n + 3);
  for (const row of result.rows) { assert.equal(m.state.metaBids.get(row.id), 11025); assert.ok(row.acao_id); }
  assert.ok(!JSON.stringify(result).includes(token));
  assert.equal((await bulkApply(p)).status, 409);
  assert.equal((await j('POST', `/api/actions/${result.rows[1].acao_id}/undo`, {})).status, 200);
  assert.equal(m.state.metaBids.get(result.rows[1].id), 10000);
});
test('lote explicita conjuntos incompatíveis e iguais; só envia as diferenças compatíveis', async () => {
  m.state.metaObjects.set('998877001', { bid_strategy: 'LOWEST_COST_WITHOUT_CAP' }); m.state.metaBids.set('998877002', 11025);
  const n = posts(); const p = await bulkPreview(); assert.equal(p.data.rows[1].action, 'blocked'); assert.equal(p.data.rows[2].action, 'unchanged');
  const r = await finished((await bulkApply(p)).data.job_id);
  assert.equal(r.status, 'completed'); assert.equal(r.confirmed, 1); assert.equal(posts(), n + 1);
  assert.equal(r.rows[1].result, 'blocked'); assert.equal(r.rows[2].result, 'unchanged');
  assert.equal((await bulkPreview()).status, 409);
});
test('lote rejeita valor inválido, exige confirmação de grande mudança e expira', async () => {
  for (const amount of [0, -1, 10.111, 'NaN', 1e20]) assert.equal((await bulkPreview(amount)).status, 400);
  const p = await bulkPreview(200); assert.equal(p.data.requires_override, true); const n = posts();
  assert.equal((await bulkApply(p)).status, 409); assert.equal(posts(), n);
  const r = await finished((await bulkApply(p, { override: true })).data.job_id); assert.equal(r.confirmed, 3);
  const next = await bulkPreview(210); const now = Date.now; Date.now = () => now() + 121000;
  try { assert.equal((await bulkApply(next)).status, 409); } finally { Date.now = now; }
});
test('lote verifica todos os valores, estratégias e membros antes do primeiro envio', async () => {
  const n = posts(); let p = await bulkPreview(); m.state.metaBids.set('998877002', 10500);
  let r = await finished((await bulkApply(p)).data.job_id); assert.equal(r.status, 'failed'); assert.equal(posts(), n);
  p = await bulkPreview(); m.state.metaObjects.set('998877002', { bid_strategy: 'COST_CAP' });
  r = await finished((await bulkApply(p)).data.job_id); assert.equal(r.status, 'failed'); assert.equal(posts(), n);
  p = await bulkPreview(); campaign.adsets.push({ id: '998877003' });
  try { r = await finished((await bulkApply(p)).data.job_id); assert.equal(r.status, 'failed'); assert.equal(posts(), n); }
  finally { campaign.adsets.pop(); }
});
test('revogação e identidade cruzada bloqueiam o lote sem expor credenciais', async () => {
  const n = posts(); const p = await bulkPreview(); m.state.metaReadOnly = [token];
  const r = await finished((await bulkApply(p)).data.job_id); assert.equal(r.status, 'failed'); assert.equal(posts(), n);
  m.state.metaReadOnly = []; m.state.metaObjects.set('998877002', { campaign_id: '999999' });
  assert.equal((await bulkPreview()).status, 409); assert.equal(posts(), n);
});
test('lote para após falha parcial; mantém histórico de sucesso e não repete o que foi enviado', async () => {
  const n = posts(); m.state.metaAfterWrite = () => { m.state.metaWriteError = `Rejeitado ${token}`; };
  const p = await bulkPreview(); const start = await bulkApply(p); const r = await finished(start.data.job_id);
  assert.equal(r.status, 'partial'); assert.equal(r.confirmed, 1); assert.equal(posts(), n + 2);
  assert.deepEqual(r.rows.map(x => x.result), ['ok', 'failed', 'not_sent']); assert.ok(!JSON.stringify(r).includes(token));
  assert.equal((await bulkApply(p)).status, 409); assert.equal(posts(), n + 2);
  const logs = store.all('SELECT result FROM actions_log ORDER BY id DESC LIMIT 2'); assert.deepEqual(logs.map(x => x.result), ['failed', 'ok']);
});
test('lote registra resposta incerta e não envia os conjuntos seguintes', async () => {
  const n = posts(); const p = await bulkPreview(); m.state.metaPostResponse = {};
  const r = await finished((await bulkApply(p)).data.job_id);
  assert.equal(r.status, 'partial'); assert.deepEqual(r.rows.map(x => x.result), ['unverified', 'not_sent', 'not_sent']); assert.equal(posts(), n + 1);
});
test('lock do lote impede edição individual concorrente; confirmação duplicada não inicia outro lote', async () => {
  let release; let entered; const gate = new Promise(r => { release = r; }); const writing = new Promise(r => { entered = r; });
  m.state.metaBeforeWrite = async () => { entered(); await gate; };
  const single = await make(); const p = await bulkPreview(); const n = posts();
  const start = await bulkApply(p); await writing;
  try { assert.equal((await apply(single)).status, 409); assert.equal((await bulkApply(p)).status, 409); }
  finally { release(); }
  const r = await finished(start.data.job_id); assert.equal(r.status, 'completed'); assert.equal(posts(), n + 3);
});
test('lote relê cada conjunto antes de gravar e para se mudar durante o envio', async () => {
  m.state.metaAfterWrite = () => m.state.metaBids.set('998877001', 10200);
  const p = await bulkPreview(); const n = posts(); const r = await finished((await bulkApply(p)).data.job_id);
  assert.equal(r.status, 'partial'); assert.equal(r.confirmed, 1); assert.equal(posts(), n + 1); assert.equal(m.state.metaBids.get('998877001'), 10200);
});
test('rotas de lote exigem sessão e recusam origem externa; consulta perdida não reenvia', async () => {
  assert.equal((await j('POST', '/api/meta/bulk-bid/apply', {}, { Origin: 'https://outro.invalid' })).status, 403);
  assert.equal((await j('GET', '/api/meta/bulk-bid/jobs/inexistente')).status, 404);
  store.setSecret('auth.password_hash', 'test-only-hash');
  try {
    assert.equal((await bulkPreview()).status, 401);
    assert.equal((await j('POST', '/api/meta/bulk-bid/apply', {})).status, 401);
    assert.equal((await j('GET', '/api/meta/bulk-bid/jobs/test')).status, 401);
  } finally { store.setSecret('auth.password_hash', ''); }
});

// ---- várias campanhas marcadas de uma vez ----
const manyPreview = (ids, amount = 131.5) => j('POST', '/api/meta/bulk-bid/many/preview', { campaign_ids: ids, amount });
async function manyFinished(id) {
  for (let n = 0; n < 250; n++) { const r = await j('GET', `/api/meta/bulk-bid/many/jobs/${id}`); if (!['checking', 'running'].includes(r.data.status)) return r.data; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error('Lote não terminou');
}
test('várias campanhas: prévia por campanha sem escrever, campanha inválida fica de fora e as outras seguem', async () => {
  assert.equal((await manyPreview([])).status, 400); assert.equal((await manyPreview(Array.from({ length: 41 }, (_, i) => String(1000 + i)))).status, 400);
  assert.equal((await manyPreview([campaign.id], 0)).status, 400);
  const n = posts(); const p = await manyPreview([campaign.id, campaign.id, 'nb-campanha', '424242424242']);
  assert.equal(p.status, 200); assert.equal(posts(), n, 'prévia não escreve'); assert.equal(p.data.campaigns.length, 3, 'id repetido conta uma vez');
  const ok = p.data.campaigns.find(c => c.campaign_id === campaign.id); assert.equal(ok.error, null); assert.equal(ok.rows.filter(r => r.action === 'change').length, 3); assert.equal(p.data.changes, 3);
  assert.ok(p.data.campaigns.find(c => c.campaign_id === 'nb-campanha').error); assert.ok(p.data.campaigns.find(c => c.campaign_id === '424242424242').error);
  assert.ok(!JSON.stringify(p.data).includes('fingerprints')); assert.ok(!JSON.stringify(p.data).includes(token));
  assert.equal((await j('POST', '/api/meta/bulk-bid/many/apply', { preview_id: p.data.preview_id })).status, 409);
  assert.equal(p.data.requires_override, true); assert.equal((await j('POST', '/api/meta/bulk-bid/many/apply', { preview_id: p.data.preview_id, confirm: true })).status, 409); assert.equal(posts(), n);
  const start = await j('POST', '/api/meta/bulk-bid/many/apply', { preview_id: p.data.preview_id, confirm: true, override: true }); assert.equal(start.status, 200);
  const r = await manyFinished(start.data.job_id);
  assert.equal(r.status, 'completed'); assert.equal(r.confirmed, 3); assert.equal(r.total, 3); assert.equal(posts(), n + 3);
  const done = r.campaigns.find(c => c.campaign_id === campaign.id); assert.equal(done.status, 'completed'); for (const row of done.rows) { assert.equal(m.state.metaBids.get(row.id), 13150); assert.ok(row.acao_id); }
  assert.equal(r.campaigns.filter(c => c.status === 'skipped').length, 2); assert.ok(!JSON.stringify(r).includes('fingerprints'));
  assert.equal((await j('POST', '/api/meta/bulk-bid/many/apply', { preview_id: p.data.preview_id, confirm: true, override: true })).status, 409, 'prévia de uso único');
});
test('várias campanhas: mudança entre a prévia e o envio não grava nada naquela campanha', async () => {
  const p = await manyPreview([campaign.id], 105); assert.equal(p.status, 200); const n = posts(); m.state.metaBids.set('998877002', 10700);
  const r = await manyFinished((await j('POST', '/api/meta/bulk-bid/many/apply', { preview_id: p.data.preview_id, confirm: true, override: true })).data.job_id);
  assert.equal(r.status, 'failed'); assert.equal(r.campaigns[0].status, 'failed'); assert.match(r.campaigns[0].message, /mudaram desde a prévia/); assert.equal(posts(), n);
  assert.equal((await manyPreview([campaign.id], 100)).status, 200); assert.equal((await manyPreview(['nb-x'], 100)).status, 409);
});
test('várias campanhas, orçamento: uma linha por campanha, direto no orçamento da campanha; ABO fica de fora', async () => {
  const many = (ids, amount) => j('POST', '/api/meta/bulk-bid/many/preview', { campaign_ids: ids, amount, kind: 'budget' });
  assert.equal((await j('POST', '/api/meta/bulk-bid/many/preview', { campaign_ids: [campaign.id], amount: 120, kind: 'status' })).status, 400);
  assert.equal((await many([campaign.id], 100)).status, 409, 'já está em 100');
  const n = posts(); const p = await many([campaign.id, 'nb-x'], 120);
  assert.equal(p.status, 200); assert.equal(p.data.kind, 'budget'); assert.equal(p.data.changes, 1); assert.equal(posts(), n);
  const c = p.data.campaigns.find(x => x.campaign_id === campaign.id); assert.equal(c.rows.length, 1); assert.equal(c.rows[0].level, 'campaign'); assert.equal(c.rows[0].before, 100); assert.equal(c.rows[0].after, 120);
  assert.match(p.data.campaigns.find(x => x.campaign_id === 'nb-x').error, /orçamento/);
  const r = await manyFinished((await j('POST', '/api/meta/bulk-bid/many/apply', { preview_id: p.data.preview_id, confirm: true })).data.job_id);
  assert.equal(r.status, 'completed'); assert.equal(r.kind, 'budget'); assert.equal(r.confirmed, 1); assert.equal(posts(), n + 1); assert.equal(m.state.metaBudgets.get(campaign.id), 12000);
  assert.ok(r.campaigns.find(x => x.campaign_id === campaign.id).rows[0].acao_id);
  // mudança grande pede a confirmação a mais; orçamento nos conjuntos (ABO) não entra
  const big = await many([campaign.id], 400); assert.equal(big.data.requires_override, true);
  assert.equal((await j('POST', '/api/meta/bulk-bid/many/apply', { preview_id: big.data.preview_id, confirm: true })).status, 409);
  m.state.metaBudgets.set(campaign.id, 0); const abo = await many([campaign.id], 150); assert.equal(abo.status, 409); assert.match(abo.data.error, /ABO|conjuntos/);
});
test('várias campanhas: limite de chamadas da Meta espera e tenta de novo; a mensagem não fala em falta de acesso', async () => {
  const many = (ids, amount) => j('POST', '/api/meta/bulk-bid/many/preview', { campaign_ids: ids, amount, kind: 'budget' });
  process.env.META_LIMIT_WAITS = '150,150';
  const p = await many([campaign.id], 137); assert.equal(p.status, 200); const n = posts();
  m.state.metaReadError = '(#4) Application request limit reached'; setTimeout(() => { m.state.metaReadError = null; }, 220);
  const start = await j('POST', '/api/meta/bulk-bid/many/apply', { preview_id: p.data.preview_id, confirm: true, override: true });
  await new Promise(resolve => setTimeout(resolve, 60)); const mid = (await j('GET', `/api/meta/bulk-bid/many/jobs/${start.data.job_id}`)).data;
  assert.equal(mid.campaigns[0].status, 'waiting', JSON.stringify(mid.campaigns[0])); assert.match(mid.campaigns[0].message, /limitou as chamadas/);
  const r = await manyFinished(start.data.job_id); assert.equal(r.status, 'completed', JSON.stringify(r.campaigns[0])); assert.equal(posts(), n + 1); assert.equal(m.state.metaBudgets.get(campaign.id), 13700);
  // limite que não passa: falha com o motivo certo e sem nada enviado
  process.env.META_LIMIT_WAITS = '20'; const q = await many([campaign.id], 139); m.state.metaReadError = '(#4) Application request limit reached';
  const f = await manyFinished((await j('POST', '/api/meta/bulk-bid/many/apply', { preview_id: q.data.preview_id, confirm: true, override: true })).data.job_id);
  assert.equal(f.status, 'failed'); assert.match(f.campaigns[0].message, /limitou as chamadas/); assert.doesNotMatch(f.campaigns[0].message, /Sem acesso/); assert.equal(posts(), n + 1);
  delete process.env.META_LIMIT_WAITS;
});
