'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const crypto = require('node:crypto');
let store, pause, da, originalCall, server, base, dir, mock;
let requests = [];
const j = async (method, route, body, headers = {}) => {
  const r = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, data: await r.json() };
};
const review = ids => j('POST', '/api/actions/campaign-pause/preview', { ids });
const apply = (p, extra = {}) => j('POST', '/api/actions/campaign-pause/apply', { preview_id: p.data.preview_id, confirm: true, ...extra });
async function finished(id) {
  for (let n = 0; n < 150; n++) { const r = await j('GET', `/api/actions/campaign-pause/jobs/${id}`); if (r.data.status !== 'running') return r.data; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.fail('Lote não terminou');
}
test.before(async () => {
  mock = await require('./mock-platforms').start();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-campaign-pause-'));
  Object.assign(process.env, mock.env, { DATA_DIR: dir, NO_SCHEDULER: '1', HOST: '127.0.0.1', PORT: '0', PUBLIC_HOST: '' });
  store = require('../server/db'); pause = require('../server/campaign-pause'); da = require('../server/integrations/directads'); originalCall = da.call;
  ({ server } = require('../server/index')); await new Promise(r => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`;
});
test.beforeEach(() => {
  store.setSecret('directads.api_key', mock.daKey); mock.state.daWritable = true; mock.state.lockedIds = new Set(); mock.state.paused.clear(); requests = [];
  store.upsert('da_accounts', [{ id: 'acc-A', name: 'Conta A' }, { id: 'acc-B', name: 'Conta B' }]);
  store.upsert('da_campaigns', [
    { id: 'camp-A1', account_id: 'acc-A', name: 'Mesmo nome', status: 'ACTIVE' }, { id: 'camp-A2', account_id: 'acc-A', name: 'Outra A', status: 'ACTIVE' },
    { id: 'camp-B1', account_id: 'acc-B', name: 'Mesmo nome', status: 'ACTIVE' }, { id: 'paused', account_id: 'acc-A', name: 'Já pausada', status: 'PAUSED' },
    { id: 'archived', account_id: 'acc-A', name: 'Arquivada', status: 'ARCHIVED' }]);
  da.call = async (name, args) => { requests.push({ name, args }); return originalCall(name, args); };
});
test.after(async () => { da.call = originalCall; await new Promise(r => server.close(r)); await mock.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('revisão não escreve; congela IDs/contas, deduplica, ignora pausadas e bloqueadas', async () => {
  const p = await review(['camp-A1', 'camp-A1', 'camp-B1', 'paused', 'archived', 'unknown']);
  assert.equal(p.status, 200); assert.equal(p.data.rows.length, 5); assert.equal(requests.length, 0);
  assert.deepEqual(p.data.rows.map(r => r.action), ['pause', 'pause', 'unchanged', 'blocked', 'blocked']);
  assert.equal((await apply(p, { confirm: false })).status, 409); assert.equal(requests.length, 0);
  const r = await apply(p, { ids: ['camp-A2'], account_id: 'wrong', action: 'activate' });
  const done = await finished(r.data.job_id);
  assert.equal(done.confirmed, 2); assert.equal(done.status, 'completed');
  assert.deepEqual(requests.map(r => r.args), [{ adAccountId: 'acc-A', ids: ['camp-A1'] }, { adAccountId: 'acc-B', ids: ['camp-B1'] }]);
  assert.ok(requests.every(r => r.name === 'pause_campaign'));
  assert.equal(store.get("SELECT status FROM da_campaigns WHERE id='camp-A2'").status, 'ACTIVE');
  assert.equal(store.get("SELECT COUNT(*) AS n FROM actions_log WHERE reason=? AND result='ok'", `Pausa em massa ${p.data.preview_id}`).n, 2);
  await apply(p); assert.equal(requests.length, 2, 'repetir o POST só retorna o resultado');
});

test('falha parcial por conta mantém sucessos, registra recusas e tenta as demais contas', async () => {
  mock.state.lockedIds.add('camp-A2');
  const p = await review(['camp-A1', 'camp-A2', 'camp-B1']);
  assert.equal(p.data.requires_all, true);
  assert.equal((await apply(p)).status, 409); assert.equal(requests.length, 0);
  const r = await apply(p, { confirm_all: true }); const done = await finished(r.data.job_id);
  assert.equal(done.status, 'partial'); assert.equal(done.confirmed, 2);
  assert.equal(done.rows.find(r => r.id === 'camp-A2').result, 'failed');
  assert.equal(store.get("SELECT status FROM da_campaigns WHERE id='camp-A2'").status, 'ACTIVE');
  assert.equal(store.get("SELECT status FROM da_campaigns WHERE id='camp-B1'").status, 'PAUSED');
});

test('resposta vazia ou perda de conexão não vira sucesso nem reenvio; restante fica não enviado', async () => {
  for (const failure of [false, true]) {
    requests = []; da.call = async (name, args) => { requests.push(args); if (failure) throw new Error('conexão interrompida'); return {}; };
    const p = await review(['camp-A1', 'camp-B1']); const r = await apply(p); const done = await finished(r.data.job_id);
    assert.equal(done.confirmed, 0); assert.deepEqual(done.rows.map(r => r.result), ['unverified', 'not_sent']); assert.equal(requests.length, 1);
    assert.equal(store.get("SELECT status FROM da_campaigns WHERE id='camp-A1'").status, 'ACTIVE');
    await apply(p); assert.equal(requests.length, 1);
  }
});

test('permissão recusada não altera cache e não expõe credencial', async () => {
  da.call = async () => { const e = new Error(`somente leitura ${mock.daKey}`); e.tool = true; throw e; };
  const p = await review(['camp-A1']); const r = await apply(p); const done = await finished(r.data.job_id);
  assert.equal(done.rows[0].result, 'failed'); assert.ok(!JSON.stringify(done).includes(mock.daKey));
  assert.equal(store.get("SELECT status FROM da_campaigns WHERE id='camp-A1'").status, 'ACTIVE');
});

test('limite de chamadas do DirectAds: recusa clara com a hora de reabertura, nada fica "sem confirmação"', async () => {
  // Cenário: a chave estourou as 5.000 chamadas do dia e o painel dizia "chave somente leitura".
  mock.state.daLimit = 'Limite atingido: o limite geral desta chave de API (todas as ferramentas somadas) por dia. Usadas 5000 de 5000; sobram 0.';
  const sent = () => mock.state.calls.filter(c => c === 'DAMCP tools/call:pause_campaign').length, before = sent();
  try {
    const p = await review(['camp-A1', 'camp-B1']); const r = await apply(p); const done = await finished(r.data.job_id);
    assert.deepEqual(done.rows.map(x => x.result), ['failed', 'failed']);
    for (const row of done.rows) { assert.match(row.message, /O DirectAds bloqueou a chave do painel até \d{2}:\d{2} \(horário de Brasília\)/); assert.doesNotMatch(row.message, /somente leitura/); }
    assert.equal(requests.length, 2, 'a segunda conta nem chega ao DirectAds: insistir prolonga o bloqueio');
    assert.equal(sent(), before + 1);
    assert.equal(store.get("SELECT status FROM da_campaigns WHERE id='camp-A1'").status, 'ACTIVE');
    const single = await j('POST', '/api/actions/campaign-status', { account_id: 'acc-A', ids: ['camp-A1'], action: 'pause' });
    assert.equal(single.status, 429); assert.match(single.data.error, /bloqueou a chave do painel/);
  } finally { mock.state.daLimit = null; da.quota.reset({ clear: true }); }
});
test('IDs inválidos, limite, revisão vencida e vínculo/status alterado não enviam pausas', async () => {
  for (const ids of [[], ['x'], [{}], Array.from({ length: 26 }, (_, i) => `camp-${i}`)]) assert.equal((await review(ids)).status, 400);
  const p = await review(['camp-A1']); const now = Date.now; Date.now = () => now() + 121000;
  try { assert.equal((await apply(p)).status, 409); } finally { Date.now = now; }
  for (const sql of ["UPDATE da_campaigns SET account_id='acc-B' WHERE id='camp-A1'", "UPDATE da_campaigns SET status='PAUSED' WHERE id='camp-A1'"]) {
    const next = await review(['camp-A1']); store.run(sql); assert.equal((await apply(next)).status, 409);
    store.run("UPDATE da_campaigns SET account_id='acc-A',status='ACTIVE' WHERE id='camp-A1'");
  }
  assert.equal(requests.length, 0);
});

test('dois lotes sobrepostos e duplo clique não repetem pausa em andamento', async () => {
  let release; da.call = async (name, args) => { requests.push(args); await new Promise(resolve => { release = resolve; }); return { updated: args.ids.length }; };
  const a = await review(['camp-A1']); const b = await review(['camp-A1']);
  const first = await apply(a); assert.equal((await apply(b)).status, 409);
  const again = await apply(a); assert.equal(again.data.job_id, first.data.job_id); assert.equal(requests.length, 1);
  release(); const done = await finished(first.data.job_id); assert.equal(done.confirmed, 1);
});

test('resultado persiste e reinício marca pendências sem executar novas pausas', async () => {
  const id = crypto.randomUUID();
  const actionId = actionsPending();
  store.snapshot(`campaign-pause:${id}`, { job_id: id, status: 'running', rows: [
    { id: 'camp-A1', action: 'pause', result: 'running', action_id: actionId }, { id: 'camp-B1', action: 'pause', result: 'pending' }] });
  const r = await j('GET', `/api/actions/campaign-pause/jobs/${id}`);
  assert.equal(r.data.status, 'interrupted'); assert.deepEqual(r.data.rows.map(r => r.result), ['unverified', 'not_sent']);
  assert.equal(store.get('SELECT result FROM actions_log WHERE id=?', actionId).result, 'unverified'); assert.equal(requests.length, 0);
  assert.equal(store.snapshot(`campaign-pause:${id}`).value.status, 'interrupted');
});
function actionsPending() {
  return require('../server/actions').log({ id: 'camp-A1', name: 'Campanha', level: 'campaign', account_id: 'acc-A', campaign_id: 'camp-A1', adset_id: null },
    { origin: 'painel', kind: 'status', before: 'ACTIVE', after: 'PAUSED', result: 'pending' });
}

test('resposta exige contagens coerentes e IDs exatos, sem confundir prefixos', () => {
  assert.deepEqual(pause.outcome({ summary: { total: 2, success: 1, failed: 1 }, errors: ['Campaign 1234: recusado'] }, ['123', '1234']).map(r => r.result), ['ok', 'failed']);
  for (const data of [{ success: true }, { summary: { total: 1, success: 1, failed: 0 } }, { summary: { total: 2, success: 1, failed: 1 }, errors: [] }]) {
    assert.ok(pause.outcome(data, ['123', '1234']).every(r => r.result === 'unverified'));
  }
});

test('rotas exigem autenticação e bloqueiam escrita de outra origem', async () => {
  const p = await review(['camp-A1']);
  assert.equal((await j('POST', '/api/actions/campaign-pause/apply', { preview_id: p.data.preview_id, confirm: true }, { Origin: 'https://malicioso.example' })).status, 403);
  store.setSecret('auth.password_hash', 'test-only-hash');
  try {
    assert.equal((await review(['camp-A1'])).status, 401); assert.equal((await apply(p)).status, 401);
    assert.equal((await j('GET', `/api/actions/campaign-pause/jobs/${p.data.preview_id}`)).status, 401);
  } finally { store.setSecret('auth.password_hash', ''); }
  assert.equal(requests.length, 0);
});
