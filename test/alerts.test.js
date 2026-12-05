'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let dir; let store; let alerts; let metrics; let original; let server; let base;
let active = [];
const a = (id) => ({ id, title: `Aviso ${id}`, detail: 'Exemplo', level: 'warn' });
async function request(method, route, body, headers = {}) {
  const r = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
}
test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-alerts-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0' });
  store = require('../server/db'); metrics = require('../server/metrics'); original = metrics.alerts;
  metrics.alerts = () => active;
  alerts = require('../server/alerts');
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { metrics.alerts = original; await new Promise((r) => server.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('excluir um alerta remove das duas telas, persiste e não é desfeito por mostrar todos', async () => {
  active = [a('primeiro'), a('segundo')]; alerts.list({ fresh: true });
  assert.equal(alerts.count(), 2);
  assert.equal((await request('POST', '/api/alerts/delete', { id: 'primeiro' })).status, 200);
  assert.deepEqual((await request('GET', '/api/alerts')).data.map((x) => x.id), ['segundo']);
  assert.equal((await request('GET', '/api/status')).data.alerts_active, 1);
  // Carregar o módulo novamente simula a perda de memória/cache entre acessos.
  delete require.cache[require.resolve('../server/alerts')];
  assert.deepEqual(require('../server/alerts').list().map((x) => x.id), ['segundo']);
  await request('POST', '/api/alerts/restore', { all: true });
  assert.equal(alerts.list().some((x) => x.id === 'primeiro'), false);
  assert.equal(alerts.dismiss('segundo'), true);
  assert.equal((await request('POST', '/api/alerts/delete', { id: 'segundo' })).status, 200);
  assert.equal(alerts.list().length, 0);
  assert.equal(store.all('SELECT * FROM alert_dismissed').length, 0);
  // Não houve alteração nos dados de origem que geram os avisos.
  assert.equal(active.length, 2);
});

test('um problema resolvido pode gerar outro alerta quando voltar a acontecer', () => {
  active = []; alerts.list({ fresh: true });
  assert.equal(store.all("SELECT * FROM alert_deleted WHERE source = 'alert'").length, 0);
  active = [a('primeiro')];
  assert.equal(alerts.list({ fresh: true })[0].dismissed, false);
  assert.equal(alerts.count(), 1);
});

test('excluir avisos de gatilho repõe a lista, preserva auditoria, regras e possibilidade de reativar', async () => {
  for (let i = 1; i <= 8; i++) store.run("INSERT INTO guard_log (id, at, rule, kind, mode, title, result, target_id) VALUES (?, ?, 'nosale', 'campaign', 'act', ?, 'paused', ?)", i, new Date().toISOString(), `Aviso ${i}`, `campanha-${i}`);
  const before = store.all('SELECT * FROM guard_log');
  const settings = store.allSettings();
  assert.deepEqual((await request('GET', '/api/alerts/history')).data.log.map((x) => x.id), [8, 7, 6, 5, 4, 3]);
  assert.equal((await request('POST', '/api/alerts/delete', { id: 8, source: 'guard' })).status, 200);
  assert.deepEqual((await request('GET', '/api/alerts/history')).data.log.map((x) => x.id), [7, 6, 5, 4, 3, 2]);
  assert.deepEqual(store.all('SELECT * FROM guard_log'), before);
  assert.deepEqual(store.allSettings(), settings);
  assert.ok((await request('GET', '/api/guard')).data.log.some((x) => x.id === 8 && !x.undone_at));
});

test('exclusão valida a origem e o identificador e exige autenticação e mesma origem', async () => {
  assert.equal((await request('POST', '/api/alerts/delete', { id: 'inexistente' })).status, 404);
  assert.equal((await request('POST', '/api/alerts/delete', { id: '999999', source: 'guard' })).status, 404);
  assert.equal((await request('POST', '/api/alerts/delete', { id: 8, source: 'outra' })).status, 400);
  assert.equal((await request('POST', '/api/alerts/delete', {})).status, 400);
  assert.equal((await request('POST', '/api/alerts/delete', null)).status, 400);
  assert.equal((await request('POST', '/api/alerts/delete', { id: 'primeiro' }, { Origin: 'https://example.invalid' })).status, 403);
  store.setSecret('auth.password_hash', 'test-only:hash');
  try {
    assert.equal((await request('POST', '/api/alerts/delete', { id: 'primeiro' })).status, 401);
    assert.equal((await request('GET', '/api/alerts/history')).status, 401);
  } finally { store.setSecret('auth.password_hash', ''); }
  assert.ok(alerts.list().some((x) => x.id === 'primeiro'));
});
