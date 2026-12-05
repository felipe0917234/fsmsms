'use strict';
// Regras do Gerenciador de campanhas: horário no fuso do painel (uma vez, todo dia, dias da semana), tolerância quando o
// painel esteve fora do ar, novas tentativas, regras por resultado com dados recentes, e as rotas e ferramentas.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mock = require('./mock-platforms');
require('./clock').shiftTo('2026-10-06T23:30:00-03:00');

let m; let base; let server; let store; let dir; let rules; let actions; let token; let cookie = '';
const sent = [];
const j = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), Origin: base }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};
const LA = 'America/Los_Angeles';
const at = (iso) => Date.parse(iso);
const status = (id) => store.get('SELECT status FROM da_campaigns WHERE id = ?', id).status;
const logOf = (id) => store.all('SELECT result, campaign_id, detail FROM campaign_rule_log WHERE rule_id = ? ORDER BY id', id);

test.before(async () => {
  const world = mock.buildWorld({ today: '2026-10-06', days: 3, nowHour: 20 });
  m = await mock.start({ world });
  m.state.now = Date.parse('2026-10-06T23:30:00-03:00');
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-regras-'));
  Object.assign(process.env, m.env, { DATA_DIR: dir, NO_SCHEDULER: '1', RT_REFILL_MS: '1', RT_BURST: '100', PORT: '0', PUBLIC_HOST: '' });
  store = require('../server/db');
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  token = require('../server/api').ownMcpToken();
  rules = require('../server/campaign-rules'); actions = require('../server/actions');
  store.setSetting('general.timezone', LA);
  for (const [id, st] of [['900001', 'PAUSED'], ['900002', 'PAUSED'], ['900003', 'ACTIVE']]) {
    store.run("INSERT INTO da_campaigns (id, account_id, name, status, updated_at) VALUES (?, 'acc-r', ?, ?, ?)", id, `[PrimeHoney][USA]Campanha ${id}`, st, new Date().toISOString());
  }
  store.run("INSERT INTO da_accounts (id, fb_id, name, currency, listed) VALUES ('acc-r', '999', 'CA09', 'USD', 1)");
  // A ação real é trocada por um registro: o teste confere o que a regra mandaria fazer.
  actions.setStatus = async ({ ids, action, origin, reason, confirmAll }) => {
    sent.push({ ids: [...ids], action, origin, reason, confirmAll });
    const out = ids.map((id) => {
      const fail = actions.failNext && actions.failNext.has(id);
      if (!fail) store.run('UPDATE da_campaigns SET status = ? WHERE id = ?', action === 'pausar' ? 'PAUSED' : 'ACTIVE', id);
      return { id, nome: `c${id}`, ok: !fail, erro: fail ? 'DirectAds fora do ar' : undefined };
    });
    return { ok: out.every((r) => r.ok), resultados: out };
  };
});
test.after(async () => { await new Promise((r) => server.close(r)); await m.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('relógio do painel: 05:00 de Los Angeles vira o instante certo no horário de verão e no de inverno', () => {
  assert.equal(rules.clock(at('2026-11-21T13:00:00Z'), LA).minutes, 300);
  assert.equal(new Date(rules.zoned('2026-11-21', 300, LA)).toISOString(), '2026-11-21T13:00:00.000Z');
  assert.equal(new Date(rules.zoned('2026-10-07', 300, LA)).toISOString(), '2026-10-07T12:00:00.000Z');
  assert.deepEqual(rules.clock(at('2026-11-22T07:59:00Z'), LA), { date: '2026-11-21', minutes: 1439, dow: 6 });
});

test('regra de uma vez: ativa na hora marcada, uma vez só, e se desliga', async () => {
  const now = at('2026-10-07T03:00:00Z'); // 20:00 de 06/10 em Los Angeles
  await assert.rejects(async () => rules.save({ action: 'activate', kind: 'time', targets: ['900001'], time: '19:00', repeat: 'once', date: '2026-10-06' }, { now }), /já passaram/);
  await assert.rejects(async () => rules.save({ action: 'activate', kind: 'time', targets: ['123456789'], time: '05:00' }, { now }), /não encontrada/);
  await assert.rejects(async () => rules.save({ action: 'x', kind: 'time', targets: ['900001'], time: '05:00' }, { now }), /ativar ou pausar/);
  const r = rules.save({ action: 'activate', kind: 'time', targets: ['900001', '900002'], time: '05:00', repeat: 'once' }, { now });
  assert.equal(r.spec.date, '2026-10-07'); assert.equal(r.next_at, '2026-10-07T12:00:00.000Z'); assert.match(r.when, /07\/10\/2026 às 05:00 \(Los Angeles\)/);
  await rules.tick({ now: at('2026-10-07T11:59:00Z') });
  assert.equal(sent.length, 0); assert.equal(status('900001'), 'PAUSED');
  await rules.tick({ now: at('2026-10-07T12:00:30Z') });
  assert.equal(sent.length, 1); assert.deepEqual(sent[0], { ids: ['900001', '900002'], action: 'ativar', origin: 'regra', reason: `Regra: ${r.name}`, confirmAll: true });
  assert.equal(status('900001'), 'ACTIVE'); assert.equal(status('900002'), 'ACTIVE');
  await rules.tick({ now: at('2026-10-07T12:01:30Z') }); await rules.tick({ now: at('2026-10-08T12:00:30Z') });
  assert.equal(sent.length, 1, 'não repete');
  const after = rules.list(at('2026-10-07T12:02:00Z')).rules.find((x) => x.id === r.id);
  assert.equal(after.enabled, false); assert.equal(after.next_at, null); assert.match(after.last_result, /Ativar: 2 campanha/);
  assert.deepEqual(logOf(r.id).map((l) => l.result), ['ok', 'ok']);
  await assert.rejects(async () => rules.toggle(r.id, true, at('2026-10-07T13:00:00Z')), /já passou/);
});

test('painel fora do ar na hora: executa com atraso de até 90 minutos; depois disso não executa e registra', async () => {
  sent.length = 0; store.run("UPDATE da_campaigns SET status = 'PAUSED' WHERE id IN ('900001', '900002')");
  const now = at('2026-10-08T03:00:00Z');
  const late = rules.save({ action: 'activate', kind: 'time', targets: ['900001'], time: '05:00', repeat: 'once' }, { now });
  const lost = rules.save({ action: 'activate', kind: 'time', targets: ['900002'], time: '02:00', repeat: 'once', date: '2026-10-08' }, { now });
  await rules.tick({ now: at('2026-10-08T13:20:00Z') }); // 06:20 em Los Angeles: 80 min depois das 05:00, 260 min depois das 02:00
  assert.deepEqual(sent.map((s) => s.ids), [['900001']]);
  assert.equal(status('900002'), 'PAUSED');
  assert.deepEqual(logOf(lost.id).map((l) => l.result), ['missed']);
  assert.equal(rules.list().rules.find((x) => x.id === lost.id).enabled, false);
  assert.equal(rules.list().rules.find((x) => x.id === late.id).enabled, false);
});

test('falha ao enviar: tenta de novo a cada 5 minutos só as que faltaram, até 3 vezes', async () => {
  sent.length = 0; store.run("UPDATE da_campaigns SET status = 'PAUSED' WHERE id IN ('900001', '900002')");
  const r = rules.save({ action: 'activate', kind: 'time', targets: ['900001', '900002'], time: '05:00', repeat: 'once', date: '2026-10-09' }, { now: at('2026-10-09T03:00:00Z') });
  actions.failNext = new Set(['900002']);
  await rules.tick({ now: at('2026-10-09T12:00:10Z') });
  assert.equal(status('900001'), 'ACTIVE'); assert.equal(status('900002'), 'PAUSED');
  await rules.tick({ now: at('2026-10-09T12:02:00Z') });
  assert.equal(sent.length, 1, 'espera 5 minutos');
  actions.failNext = null;
  await rules.tick({ now: at('2026-10-09T12:05:30Z') });
  assert.deepEqual(sent.map((s) => s.ids), [['900001', '900002'], ['900002']]);
  assert.equal(status('900002'), 'ACTIVE');
  assert.deepEqual(logOf(r.id).map((l) => l.result), ['ok', 'failed', 'ok']);
  assert.equal(rules.list().rules.find((x) => x.id === r.id).enabled, false);
});

test('todo dia e dias da semana: começa na próxima ocorrência depois de criada, uma vez por dia', async () => {
  sent.length = 0;
  const created = at('2026-10-12T14:00:00Z'); // segunda, 07:00 em Los Angeles: as 05:00 de hoje já passaram
  const daily = rules.save({ action: 'pause', kind: 'time', targets: ['900003'], time: '05:00', repeat: 'daily' }, { now: created });
  const days = rules.save({ action: 'activate', kind: 'time', targets: ['900001'], time: '06:00', repeat: 'days', days: [3] }, { now: created }); // quarta
  await assert.rejects(async () => rules.save({ action: 'pause', kind: 'time', targets: ['900003'], time: '05:00', repeat: 'days', days: [] }, { now: created }), /dia da semana/);
  assert.equal(daily.next_at, '2026-10-13T12:00:00.000Z'); assert.equal(days.next_at, '2026-10-14T13:00:00.000Z');
  await rules.tick({ now: at('2026-10-12T14:01:00Z') });
  assert.equal(sent.length, 0, 'não executa a hora de hoje que ficou para trás');
  store.run("UPDATE da_campaigns SET status = 'ACTIVE' WHERE id = '900003'");
  await rules.tick({ now: at('2026-10-13T12:00:20Z') }); await rules.tick({ now: at('2026-10-13T12:30:00Z') }); await rules.tick({ now: at('2026-10-13T13:00:20Z') });
  assert.deepEqual(sent.map((s) => `${s.action}:${s.ids}`), ['pausar:900003'], 'terça: só a diária');
  await rules.tick({ now: at('2026-10-14T12:00:20Z') }); await rules.tick({ now: at('2026-10-14T13:00:20Z') });
  assert.deepEqual(sent.map((s) => `${s.action}:${s.ids}`), ['pausar:900003', 'pausar:900003', 'ativar:900001']);
  assert.equal(rules.list(at('2026-10-14T13:01:00Z')).rules.find((x) => x.id === daily.id).enabled, true);
  // desligada não executa; religar não dispara a hora que passou
  rules.toggle(daily.id, false); rules.toggle(days.id, false);
  await rules.tick({ now: at('2026-10-15T12:00:20Z') });
  assert.equal(sent.length, 3);
  rules.toggle(daily.id, true, at('2026-10-15T12:30:00Z'));
  await rules.tick({ now: at('2026-10-15T12:31:00Z') });
  assert.equal(sent.length, 3);
  rules.remove(daily.id); rules.remove(days.id);
});

test('regra por resultado: só com dados recentes, age uma vez por campanha por dia e respeita o status', async () => {
  sent.length = 0;
  const metrics = require('../server/metrics'); const real = metrics.breakdown;
  metrics.breakdown = () => ({ rows: [{ rt_campaign_id: '900003', spend: 180, revenue: 0, purchases: 0, ic: 2 }, { rt_campaign_id: '900001', spend: 180, revenue: 480, purchases: 2, ic: 5 }] });
  try {
    const now = at('2026-10-20T18:00:00Z');
    store.run("UPDATE da_campaigns SET status = 'ACTIVE' WHERE id IN ('900001', '900003')");
    await assert.rejects(async () => rules.save({ action: 'pause', kind: 'metric', targets: ['900003'], conditions: [{ metric: 'spend', op: 'gte', value: 'abc' }] }, { now }), /pelo menos uma condição/);
    const r = rules.save({ action: 'pause', kind: 'metric', targets: ['900001', '900003'], window: 'today', conditions: [{ metric: 'spend', op: 'gte', value: 150 }, { metric: 'purchases', op: 'lt', value: 1 }] }, { now });
    assert.match(r.when, /gasto ≥ US\$ 150 e compras < 1 hoje/);
    store.run('DELETE FROM sync_log');
    await rules.tick({ now, force: true });
    assert.equal(sent.length, 0, 'sem leitura recente não decide'); assert.match(rules.list().rules.find((x) => x.id === r.id).last_result, /Aguardando dados/);
    store.run("INSERT INTO sync_log (integration, job, started_at, finished_at, status) VALUES ('redtrack', 'redtrack', ?, ?, 'ok')", new Date(now - 60000).toISOString(), new Date(now - 30000).toISOString());
    await rules.tick({ now, force: true });
    assert.deepEqual(sent.map((s) => `${s.action}:${s.ids}`), ['pausar:900003'], 'só a que está na condição');
    store.run("UPDATE da_campaigns SET status = 'ACTIVE' WHERE id = '900003'"); // você reativou
    await rules.tick({ now: now + 6 * 60000, force: true });
    assert.equal(sent.length, 1, 'não insiste no mesmo dia');
    rules.remove(r.id);
    const roas = rules.save({ action: 'pause', kind: 'metric', targets: ['900002'], window: 'd7', conditions: [{ metric: 'roas', op: 'lt', value: 1 }] }, { now });
    await rules.tick({ now, force: true });
    assert.equal(sent.length, 1, 'campanha sem gasto não tem ROAS: a condição não vale');
    rules.remove(roas.id);
  } finally { metrics.breakdown = real; }
});

test('rotas e conector: criar, listar, desligar e apagar', async () => {
  const call = async (name, args) => { const r = await j('POST', `/mcp?token=${encodeURIComponent(token)}`, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args || {} } }); const c = r.data.result; let data; try { data = JSON.parse(c.content[0].text); } catch { data = c.content[0].text; } return { isError: c.isError, data }; };
  const made = await call('salvar_regra', { acao: 'ativar', campanhas: ['900001'], tipo: 'horario', hora: '05:00', repetir: 'todo_dia', nome: 'Ligar cedo' });
  assert.equal(made.isError, false, JSON.stringify(made.data)); assert.equal(made.data.name, 'Ligar cedo'); assert.equal(made.data.origin, 'mcp');
  const list = await call('regras_campanha');
  assert.ok(list.data.regras.some((r) => r.id === made.data.id && r.enabled && r.next_at)); assert.equal(list.data.fuso_do_painel, LA);
  assert.equal((await call('salvar_regra', { id: made.data.id, ligada: false })).data.enabled, false);
  assert.equal((await call('salvar_regra', { acao: 'ativar', campanhas: [], tipo: 'horario', hora: '05:00' })).isError, true);
  assert.deepEqual((await call('salvar_regra', { id: made.data.id, remover: true })).data, { ok: true });
  assert.ok(require('../server/sql-policy').TABLES.includes('campaign_rules'));
});

test('rota do painel devolve regras e campanhas que podem entrar numa regra', async () => {
  const made = await j('POST', '/api/rules', { action: 'pause', kind: 'time', targets: ['900003'], time: '23:30', repeat: 'daily' });
  assert.equal(made.status, 200, JSON.stringify(made.data)); assert.equal(made.data.origin, 'painel');
  const got = await j('GET', '/api/rules');
  assert.ok(got.data.rules.some((r) => r.id === made.data.id)); assert.ok(got.data.campaigns.some((c) => c.id === '900003' && c.account === 'CA09'));
  assert.equal((await j('POST', `/api/rules/${made.data.id}/toggle`, { enabled: false })).data.enabled, false);
  assert.equal((await j('DELETE', `/api/rules/${made.data.id}`)).status, 200);
  assert.equal((await j('DELETE', `/api/rules/${made.data.id}`)).status, 404);
});
