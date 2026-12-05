'use strict';
// Organização interna das contas (em operação x históricas). Tudo com banco temporário e Graph simulado.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
let dir, graph, store, health, scope, metrics, app, base;
const token = 'test_account_scope_token_1234567890123';
const LA = 'America/Los_Angeles';
let status = 1, lostAccess = false;
const calls = [];

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-account-scope-'));
  graph = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost'), id = u.pathname.split('/').pop(), fields = u.searchParams.get('fields') || '';
    calls.push({ method: req.method, url: u.toString() });
    const send = (r, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r)); };
    if (id === 'act_2' || (id === 'act_1' && lostAccess)) return send({ error: { code: 200, message: 'Denied ' + token } }, 403);
    if (fields.includes('failed_delivery_checks')) return send({ id, failed_delivery_checks: [] });
    send({ id, account_status: id === 'act_1' ? status : 1, disable_reason: 0 });
  });
  await new Promise((r) => graph.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', META_GRAPH: `http://127.0.0.1:${graph.address().port}`, PORT: '0' });
  store = require('../server/db'); health = require('../server/meta-account-health'); scope = require('../server/account-scope'); metrics = require('../server/metrics');
  store.setSecret('meta.tokens', token);
  const now = new Date().toISOString();
  for (const [id, fb, name, listed] of [['a1', 'act_1', 'Operando', 1], ['a2', 'act_2', 'Antiga sem acesso', 1], ['a2b', '2', 'Antiga cadastro anterior', 0], ['a3', 'act_3', 'Outra ativa', 1], ['noid', '', 'Sem ID', 1]])
    store.upsert('da_accounts', [{ id, fb_id: fb, name, listed, archived: 0, status: 'ACTIVE', payment_state: 'PRESENT', timezone: LA, currency: 'USD', updated_at: now, last_sync_at: listed ? now : '2025-01-01' }]);
  app = require('../server/index').server; await new Promise((r) => app.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${app.address().port}`;
});
test.after(async () => { await new Promise((r) => app.close(r)); await new Promise((r) => graph.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const alertIds = () => metrics.alerts().map((a) => a.id);
const coverage = () => metrics.alerts().find((a) => a.id === 'meta_account_coverage_operation');
const backdate = (at) => store.run("UPDATE account_scope SET set_at=? WHERE account_key='meta:2'", at);

test('sem decisão registrada toda conta está em operação, e falha de acesso não reclassifica ninguém', async () => {
  await health.sync();
  assert.deepEqual(scope.counts(), { total: 4, operation: 4, historical: 0, returning: 0 });
  assert.equal(health.info().accounts, 3); assert.equal(health.info().unavailable, 1);
  assert.match(coverage().title, /1 conta\(s\) em operação/); assert.match(coverage().detail, /Antiga sem acesso/);
  await health.sync(); await health.sync();
  assert.equal(scope.counts().historical, 0, 'erro de permissão repetido não vira regra automática');
  assert.equal(store.get('SELECT COUNT(*) n FROM account_scope').n, 0);
});

test('classificar como histórica limpa contadores e avisos, sem tocar em status, cadastro ou leituras', async () => {
  const accountsBefore = store.all('SELECT * FROM da_accounts ORDER BY id'), healthBefore = store.get("SELECT * FROM meta_account_health WHERE account_id='2'");
  const n = calls.length;
  const r = scope.set('meta:2', 'historical', { origin: 'teste', note: 'conta antiga, fora de veiculação' });
  assert.equal(r.previous, 'operation'); assert.equal(calls.length, n, 'classificar não consulta nem escreve na Meta');
  assert.deepEqual(scope.counts(), { total: 4, operation: 3, historical: 1, returning: 0 });
  const group = scope.directory().find((x) => x.key === 'meta:2');
  assert.deepEqual(group.ids.sort(), ['a2', 'a2b'], 'os dois cadastros do mesmo ID Meta seguem como uma conta só');
  const info = health.info();
  assert.equal(info.scope, 'operation'); assert.equal(info.accounts, 2); assert.equal(info.unavailable, 0); assert.equal(info.active, 2);
  assert.equal(info.total.accounts, 3); assert.equal(info.total.unavailable, 1, 'o total cadastrado continua mostrando a conta sem acesso');
  assert.deepEqual([info.historical.accounts, info.historical.unavailable, info.historical.returning], [1, 1, 0]);
  assert.equal(coverage(), undefined, 'o aviso de cobertura deixa de repetir a conta histórica');
  const old = health.current().find((a) => a.account_id === '2');
  assert.equal(old.scope, 'historical'); assert.equal(old.access, 'denied'); assert.equal(old.blocked, null, 'sem acesso continua desconhecido, não desabilitada');
  assert.ok(old.error, 'diagnóstico completo preservado para a área secundária');
  assert.deepEqual(store.all('SELECT * FROM da_accounts ORDER BY id'), accountsBefore);
  assert.deepEqual(store.get("SELECT * FROM meta_account_health WHERE account_id='2'"), healthBefore);
  const sync = await health.sync();
  assert.equal(sync.partial, false, 'histórica sem acesso não deixa a rodada parcial'); assert.match(sync.message, /2\/2 contas em operação/); assert.match(sync.message, /Históricas: 0\/1/);
  assert.equal(sync.accounts, 3, 'a conta histórica continua sendo consultada');
  assert.ok(calls.every((c) => c.method === 'GET'));
});

test('contas em operação mantêm os avisos de pagamento pendente, bloqueio e perda de acesso', async () => {
  status = 3; await health.sync();
  const pay = metrics.alerts().find((a) => a.id.startsWith('meta_account_1_'));
  assert.equal(pay.level, 'danger'); assert.match(pay.title, /pagamento pendente/);
  lostAccess = true; await health.sync();
  assert.match(coverage().detail, /Operando/); assert.doesNotMatch(coverage().detail, /Antiga/);
  assert.equal((await health.sync()).partial, true);
  lostAccess = false; status = 1; await health.sync();
  assert.equal(coverage(), undefined);
});

test('histórica que volta a gastar ou veicular reaparece nos avisos; gasto anterior à classificação não conta', async () => {
  const tz = require('../server/timezone').current();
  backdate('2026-01-01T12:00:00.000Z');
  store.upsert('meta_spend_hourly', [{ account_id: '2', date: '2025-12-31', hour: 10, panel_tz: tz, campaign_id: 'c-old', spend: 50 }]);
  store.upsert('da_account_daily', [{ account_id: 'a2', date: '2026-01-01', spend: 30, updated_at: '2026-01-01T10:00:00Z' }]);
  assert.equal(scope.directory().find((x) => x.key === 'meta:2').returning, null, 'gasto de antes (ou do próprio dia) da classificação não é retorno');
  assert.ok(!alertIds().some((id) => id.startsWith('account_return_')));

  store.upsert('meta_spend_hourly', [{ account_id: '2', date: '2026-01-03', hour: 4, panel_tz: tz, campaign_id: 'c-new', spend: 12.5 }, { account_id: '2', date: '2026-01-04', hour: 4, panel_tz: tz, campaign_id: 'c-new', spend: 7.5 }]);
  // O mesmo dia nos dois cadastros da conta: vale a maior leitura, não a soma.
  store.upsert('da_account_daily', [{ account_id: 'a2', date: '2026-01-03', spend: 9, updated_at: '2026-01-03T10:00:00Z' }, { account_id: 'a2b', date: '2026-01-03', spend: 9, updated_at: '2026-01-03T09:00:00Z' }]);
  store.snapshot('campaign_status.direct', { c9: { id: 'c9', account_id: '2', status: 'ACTIVE', effective_status: 'ACTIVE', checked_at: '2026-01-05T00:00:00.000Z' },
    c8: { id: 'c8', account_id: '2', status: 'ACTIVE', effective_status: 'ACTIVE', checked_at: '2025-12-01T00:00:00.000Z' }, c7: { id: 'c7', account_id: '2', status: 'ACTIVE', effective_status: 'PAUSED', checked_at: '2026-01-05T00:00:00.000Z' } });
  const back = scope.directory().find((x) => x.key === 'meta:2').returning;
  const official = back.signals.find((s) => s.source === 'meta' && s.kind === 'spend'), da = back.signals.find((s) => s.source === 'directads');
  assert.equal(official.amount, 20); assert.equal(official.days, 2); assert.equal(da.amount, 9);
  assert.equal(back.signals.find((s) => s.kind === 'delivery').campaigns, 1);
  assert.deepEqual(scope.counts(), { total: 4, operation: 3, historical: 1, returning: 1 }, 'continua histórica até você decidir');
  const alert = metrics.alerts().find((a) => a.id.startsWith('account_return_meta:2_'));
  assert.equal(alert.level, 'warn'); assert.match(alert.title, /voltou a apresentar atividade/); assert.match(alert.detail, /US\$ 20\.00/);
  assert.match(coverage().detail, /Antiga sem acesso/, 'os avisos operacionais da conta voltam a valer');
  assert.equal(health.info().historical.returning, 1);

  const kept = scope.set('meta:2', 'historical', { origin: 'teste' });
  assert.equal(kept.previous, 'historical');
  assert.equal(scope.directory().find((x) => x.key === 'meta:2').returning, null, 'manter como histórica passa a observar a partir de agora');
  assert.equal(coverage(), undefined);
  assert.equal(store.get("SELECT SUM(spend) n FROM meta_spend_hourly WHERE account_id='2'").n, 70, 'nenhum gasto é removido');
});

test('voltar para operação, registro das mudanças e entradas inválidas', () => {
  assert.equal(scope.set('meta:2', 'operation', { origin: 'teste' }).previous, 'historical');
  assert.deepEqual(scope.counts(), { total: 4, operation: 4, historical: 0, returning: 0 });
  assert.match(coverage().detail, /Antiga sem acesso/);
  assert.deepEqual(scope.log().map((l) => l.scope), ['operation', 'historical', 'historical']);
  assert.throws(() => scope.set('meta:999', 'historical'), (e) => e.status === 404);
  assert.throws(() => scope.set('meta:2', 'disabled'), (e) => e.status === 400);
  assert.equal(scope.set('local:noid', 'historical', { origin: 'teste' }).name, 'Sem ID', 'cadastro sem ID Meta continua distinto e classificável');
  scope.set('local:noid', 'operation', { origin: 'teste' });
});

test('API de contas entrega a organização, move a conta e preserva números e histórico', async () => {
  const post = (body) => fetch(base + '/api/accounts/organization', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const read = async () => (await fetch(base + '/api/accounts?from=2026-01-01&to=2026-01-05')).json();
  const before = await read();
  assert.deepEqual(before.organization, { total: 4, operation: 4, historical: 0, returning: 0 });
  assert.equal(before.accounts.find((a) => a.id === 'a2').organization.scope, 'operation');
  const moved = await post({ key: 'meta:2', scope: 'historical' }); assert.equal(moved.status, 200);
  assert.equal((await moved.json()).organization.historical, 1);
  const after = await read(), row = after.accounts.find((a) => a.id === 'a2');
  assert.equal(after.accounts.length, before.accounts.length, 'a conta histórica não some da resposta');
  assert.equal(row.organization.scope, 'historical'); assert.ok(row.organization.set_at); assert.equal(row.health.access, 'denied');
  assert.equal(row.status, 'ACTIVE', 'cadastro do DirectAds intocado');
  assert.equal(after.health.accounts, 2); assert.equal(after.health.total.accounts, 3); assert.equal(after.health.historical.accounts, 1);
  assert.equal(after.accounts.reduce((n, a) => n + a.spend_today_usd, 0), before.accounts.reduce((n, a) => n + a.spend_today_usd, 0));
  assert.equal((await post({ key: 'meta:2', scope: 'apagar' })).status, 400);
  assert.equal((await post({ key: 'meta:404', scope: 'historical' })).status, 404);
  assert.ok(!JSON.stringify(after).includes(token));
});

test('MCP: lista padrão mostra contas em operação; organizar_contas só mexe na organização do painel', () => {
  const tools = require('../server/mcp/server').TOOLS, list = tools.find((t) => t.name === 'contas_de_anuncio'), organize = tools.find((t) => t.name === 'organizar_contas');
  assert.ok(!list.run({}).some((a) => a.facebook_id === 'act_2'));
  const hist = list.run({ organizacao: 'historicas' });
  assert.deepEqual(hist.map((a) => [a.facebook_id, a.organizacao, a.chave_organizacao]), [['act_2', 'historica', 'meta:2']]);
  assert.equal(list.run({ organizacao: 'todas' }).length, 4);
  assert.throws(() => organize.run({ contas: ['meta:1', 'meta:404'], organizacao: 'historica' }), /Nada foi alterado/);
  assert.equal(scope.counts().historical, 1);
  const n = calls.length, r = organize.run({ contas: ['meta:2'], organizacao: 'operacao', motivo: 'teste' });
  assert.equal(r.totais.historical, 0); assert.equal(r.alteradas[0].antes, 'historical'); assert.equal(calls.length, n);
  assert.equal(organize.readOnly, false); assert.ok(!organize.destructive, 'não é ação na Meta');
});

test('consulta analítica enxerga a organização e nada foi apagado do cadastro', () => {
  const policy = require('../server/sql-policy');
  const sqlite = new (require('node:sqlite').DatabaseSync)(path.join(dir, 'controle.db'), { readOnly: true });
  assert.ok(policy.tables(sqlite).includes('account_scope')); assert.ok(policy.tables(sqlite).includes('account_scope_log'));
  sqlite.close();
  assert.equal(store.get('SELECT COUNT(*) n FROM da_accounts').n, 5);
});
