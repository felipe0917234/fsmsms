'use strict';
// Campanha "ativa" em conta bloqueada na Meta e pausa agendada.
// Cenário: conta com pagamento pendente. A campanha constava ativa, o DirectAds e a Meta
// recusavam a pausa, e a conta voltava a ser liberada quase todo dia (a campanha voltava a gastar).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
let m, store, server, base, dir, campaign, account, pending, metrics, fb;
const token = 'EAATESTONLY' + 'p'.repeat(40);
const REFUSAL = 'O status da conta de anúncios não é qualificado para operações de gravação.';
const j = async (method, route, body) => {
  const r = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, data: await r.json() };
};
const posts = () => m.state.calls.filter((s) => s.startsWith('GRAPH POST')).length;
const local = () => store.get('SELECT status FROM da_campaigns WHERE id = ?', campaign.id).status;
const shown = () => metrics.daCampaigns().get(campaign.id);
const health = (status, { error = null, at = Date.now(), changed = at } = {}) => store.run(`INSERT OR REPLACE INTO meta_account_health
  (account_id, name, account_status, disable_reason, checks, checked_at, attempted_at, changed_at, error) VALUES (?, 'Conta de teste', ?, 0, '[]', ?, ?, ?, ?)`,
fb, status, new Date(at).toISOString(), new Date(at).toISOString(), new Date(changed).toISOString(), error);

test.before(async () => {
  m = await require('./mock-platforms').start({ world: require('./mock-platforms').buildWorld({ today: '2026-10-14', days: 2 }) });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-pause-pending-'));
  Object.assign(process.env, m.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', HOST: '127.0.0.1', PUBLIC_HOST: '' });
  store = require('../server/db'); pending = require('../server/pause-pending'); metrics = require('../server/metrics');
  campaign = m.state.world.meta[0]; account = campaign.account; fb = account.fb.replace(/^act_/, '');
  store.setSecret('directads.api_key', m.daKey);
  store.upsert('da_accounts', [{ id: account.id, fb_id: account.fb, name: 'Conta de teste', currency: 'USD', listed: 1 }]);
  store.upsert('da_campaigns', [{ id: campaign.id, account_id: account.id, fb_account_id: account.fb, name: 'Campanha de teste', currency: 'USD', daily_budget: 100, status: 'ACTIVE', updated_at: new Date().toISOString() }]);
  ({ server } = require('../server/index')); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.beforeEach(() => {
  store.setSecret('meta.tokens', token); m.state.metaToken = token; m.state.metaTokens = null; m.state.metaReadOnly = []; m.state.metaDenied = new Set();
  m.state.metaAccountOverride = {}; m.state.metaObjects = new Map(); m.state.metaReadError = null; m.state.metaWriteError = null; m.state.metaPostResponse = null;
  m.state.metaStatus = new Map(); m.state.metaStatusIgnored = false; m.state.metaWrites = []; m.state.daWritable = true; m.state.daLimit = null;
  m.state.lockedIds = new Set(); m.state.paused.clear(); m.state.calls.length = 0;
  require('../server/integrations/directads').quota.reset({ clear: true });
  store.run("UPDATE da_campaigns SET status = 'ACTIVE', updated_at = ?", new Date().toISOString());
  store.run('DELETE FROM meta_account_health'); store.run('DELETE FROM actions_log');
  store.snapshot('campaign_pause.pending', {});
});
test.after(async () => { await new Promise((r) => server.close(r)); await m.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('conta ativa: a campanha continua ativa; conta com pagamento pendente: sai das ativas, sem tocar a Meta', () => {
  health(1);
  assert.equal(shown().status, 'ACTIVE');
  health(3);
  const c = shown();
  assert.equal(c.status, 'ACCOUNT_BLOCKED'); assert.equal(c.meta_status, 'ACTIVE'); assert.equal(c.status_source, 'account');
  assert.match(c.status_reason, /Pagamento pendente/); assert.match(c.status_reason, /volta a veicular/);
  assert.equal(local(), 'ACTIVE', 'o cadastro não é alterado'); assert.equal(posts(), 0);
  // Filtro por status: ACCOUNT_BLOCKED não conta como ativa e entra com as pausadas.
  const row = [{ rt_campaign_id: campaign.id }];
  assert.equal(metrics.applyFilters(row, { campaign_status: 'ACTIVE' }).length, 0);
  assert.equal(metrics.applyFilters(row, { campaign_status: 'PAUSED' }).length, 1);
});

test('conta desabilitada também tira das ativas; leitura com erro ou muito antiga não sustenta o bloqueio', () => {
  health(2);
  assert.equal(shown().status, 'ACCOUNT_BLOCKED'); assert.match(shown().status_reason, /Desabilitada/);
  health(3, { error: 'Meta: sem permissão' });
  assert.equal(shown().status, 'ACTIVE', 'sem confirmação atual, não muda o status');
  health(3, { at: Date.now() - 7 * 3600000 });
  assert.equal(shown().status, 'ACTIVE');
  health(9);
  assert.equal(shown().status, 'ACTIVE', 'carência continua veiculando');
});

test('campanha pausada em conta bloqueada continua pausada', () => {
  health(3); store.run("UPDATE da_campaigns SET status = 'PAUSED'");
  assert.equal(shown().status, 'PAUSED');
});

test('só agenda pausa de campanha ativa em conta bloqueada', () => {
  health(1);
  assert.throws(() => pending.schedule(campaign.id), /use Pausar/);
  assert.throws(() => pending.schedule('999999'), /não encontrada/);
  health(3);
  const p = pending.schedule(campaign.id, { origin: 'teste', reason: 'não vou rodar nesta conta' });
  assert.equal(p.fb_account_id, fb); assert.equal(pending.list().length, 1);
  assert.equal(shown().pause_pending, true); assert.match(shown().status_reason, /Pausa agendada/);
  pending.schedule(campaign.id); assert.equal(pending.list().length, 1, 'agendar de novo não duplica');
  assert.deepEqual(pending.cancel(campaign.id), { ok: true, canceled: true }); assert.equal(pending.list().length, 0);
});

test('enquanto a conta está bloqueada nada é enviado; liberou, pausa direto na Meta, registra e sai da fila', async () => {
  health(3); pending.schedule(campaign.id, { origin: 'teste', reason: 'pedido do dono' });
  let r = await pending.run();
  assert.deepEqual(r, { pending: 1, paused: [] }); assert.equal(posts(), 0); assert.equal(local(), 'ACTIVE');
  health(1);
  r = await pending.run();
  assert.equal(r.pending, 0); assert.deepEqual(r.paused.map((c) => c.id), [campaign.id]);
  assert.deepEqual(m.state.metaWrites, [{ id: campaign.id, fields: { status: 'PAUSED' } }]);
  assert.equal(m.state.metaStatus.get(campaign.id), 'PAUSED'); assert.equal(local(), 'PAUSED'); assert.equal(shown().status, 'PAUSED');
  const a = store.get('SELECT * FROM actions_log ORDER BY id DESC LIMIT 1');
  assert.equal(a.origin, 'agendada'); assert.equal(a.result, 'ok'); assert.equal(JSON.parse(a.after), 'PAUSED'); assert.match(a.reason, /Pausa agendada.*pedido do dono/);
  assert.ok(m.state.calls.every((c) => !c.includes(token)), 'token nunca vai na URL');
  await pending.run(); assert.equal(posts(), 1, 'não repete');
});

test('conta liberada, mas a Meta recusa: fica na fila, vira alerta e só tenta de novo depois de 30 minutos ou de nova mudança da conta', async () => {
  health(3); pending.schedule(campaign.id);
  const t0 = Date.now();
  health(1, { at: t0, changed: t0 }); m.state.metaWriteError = REFUSAL;
  await pending.run(t0 + 1000);
  assert.equal(pending.list()[0].attempts, 1); assert.match(pending.list()[0].last_error, /qualificado/); assert.equal(local(), 'ACTIVE');
  const alerts = pending.alerts(t0 + 2000);
  assert.equal(alerts.length, 1); assert.equal(alerts[0].level, 'danger'); assert.match(alerts[0].detail, /pode estar gastando/);
  assert.match(shown().status_reason, /Última tentativa/);
  await pending.run(t0 + 10 * 60000); assert.equal(pending.list()[0].attempts, 1, 'dentro de 30 minutos não insiste');
  m.state.metaWriteError = null;
  health(1, { at: t0 + 12 * 60000, changed: t0 + 11 * 60000 });
  await pending.run(t0 + 12 * 60000);
  assert.equal(pending.list().length, 0, 'a conta mudou de novo: tenta na hora'); assert.equal(local(), 'PAUSED'); assert.equal(pending.alerts().length, 0);
});

test('pausada por fora antes de a conta liberar: sai da fila sem enviar nada', async () => {
  health(3); pending.schedule(campaign.id);
  store.run("UPDATE da_campaigns SET status = 'PAUSED'"); health(1);
  const r = await pending.run();
  assert.equal(r.pending, 0); assert.equal(posts(), 0); assert.equal(store.get('SELECT COUNT(*) n FROM actions_log').n, 0);
});

test('conector: pausar campanha de conta bloqueada falha na hora e agenda; rota da tela agenda e cancela', async () => {
  health(3); m.state.daWritable = false;
  const r = await require('../server/actions').setStatus({ level: 'campanha', ids: [campaign.id], action: 'pausar', reason: 'conta com problema de pagamento', origin: 'mcp', confirmAll: true });
  assert.equal(r.ok, false); assert.equal(r.agendadas, 1); assert.equal(r.resultados[0].agendada, true); assert.match(r.resultados[0].obs, /agendada/);
  assert.equal(pending.list()[0].reason, 'conta com problema de pagamento');
  let x = await j('POST', '/api/actions/pause-when-open', { id: campaign.id, cancel: true });
  assert.equal(x.status, 200); assert.equal(x.data.canceled, true); assert.equal(pending.list().length, 0);
  x = await j('POST', '/api/actions/pause-when-open', { id: campaign.id });
  assert.equal(x.status, 200, JSON.stringify(x.data)); assert.equal(x.data.pending.id, campaign.id);
  x = await j('POST', '/api/actions/pause-when-open', { id: 'abc' });
  assert.equal(x.status, 400);
  // Conta liberada: pausar pelo conector não agenda nada (segue o caminho normal).
  health(1); pending.cancel(campaign.id); m.state.daWritable = true;
  const ok = await require('../server/actions').setStatus({ level: 'campanha', ids: [campaign.id], action: 'pausar', reason: 'teste', origin: 'mcp', confirmAll: true });
  assert.equal(ok.ok, true); assert.equal(ok.agendadas, undefined); assert.equal(pending.list().length, 0);
});
