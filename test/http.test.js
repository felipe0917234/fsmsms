'use strict';
// Testes da camada HTTP: rotas, proteções (host, CSRF), senha, servidor MCP próprio, ponte stdio, exportações.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const mock = require('./mock-platforms');

let m; let base; let server; let store; let dir; let port;
const j = async (method, p, body, headers = {}) => {
  const res = await fetch(base + p, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
};

test.before(async () => {
  m = await mock.start({ world: mock.buildWorld({ today: '2026-10-06', days: 12 }) });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-http-'));
  fs.writeFileSync(path.join(dir, 'chaves-iniciais.json'), JSON.stringify({ redtrack_api_key: m.rtKey, directads_api_key: m.daKey }));
  Object.assign(process.env, m.env, { DATA_DIR: dir, NO_SCHEDULER: '1', RT_REFILL_MS: '1', RT_BURST: '100', PORT: '0' });
  store = require('../server/db');
  store.setSetting('general.timezone', 'America/Sao_Paulo');
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port; base = `http://127.0.0.1:${port}`;
});
test.after(async () => { await new Promise((r) => server.close(r)); await m.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('chaves iniciais são importadas e o arquivo é apagado', () => {
  assert.equal(store.getSecret('redtrack.api_key'), m.rtKey);
  assert.equal(store.getSecret('directads.api_key'), m.daKey);
  assert.ok(!fs.existsSync(path.join(dir, 'chaves-iniciais.json')));
});

test('status, sincronização e visão geral pela API', async () => {
  const s = await j('GET', '/api/status');
  assert.equal(s.status, 200); assert.equal(s.data.integrations.redtrack.configured, true);
  const r = await j('POST', '/api/sync', { from: '2026-09-25', to: '2026-10-06' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.results.map((x) => x.status), ['ok', 'ok', 'skipped', 'ok'], JSON.stringify(r.data.results));
  // Primeiro dia com dados: é o que o atalho "Máximo" do seletor de período usa.
  assert.equal(s.data.data_since, null);
  assert.match((await j('GET', '/api/status')).data.data_since, /^\d{4}-\d{2}-\d{2}$/);
  const o = await j('GET', '/api/overview?from=2026-10-01&to=2026-10-05&currency=BRL');
  assert.equal(o.status, 200); assert.ok(o.data.totals.revenue > 0); assert.equal(o.data.currency, 'BRL'); assert.equal(o.data.series.length, 5);
  const b = await j('GET', '/api/breakdown?from=2026-10-01&to=2026-10-05&dim=creative');
  assert.ok(b.data.rows.length > 2);
  const ex = await j('GET', '/api/explore?from=2026-10-01&to=2026-10-05&group=country,sub7');
  assert.equal(ex.status, 200); assert.ok(ex.data.rows[0].label.includes(' · '));
  const acc = await j('GET', '/api/accounts?from=2026-10-01&to=2026-10-05');
  assert.equal(acc.data.accounts.length, 5); assert.ok(acc.data.accounts.some((a) => a.perf && a.perf.revenue > 0));
});

test('Atualizar em segundo plano: a sincronização começa sem segurar a resposta e a tela acompanha o andamento', async () => {
  const started = await j('POST', '/api/sync', { wait: false });
  assert.equal(started.status, 200); assert.equal(started.data.started, true);
  assert.deepEqual(started.data.jobs, ['redtrack', 'directads', 'vturb', 'fx']);
  assert.equal(started.data.results, undefined, 'sem esperar, não há resultado ainda');
  const { syncProgress } = await import('../public/js/calm.js');
  let p = null;
  for (let i = 0; i < 200; i++) {
    const s = await j('GET', '/api/sync/state');
    assert.equal(s.status, 200);
    assert.match(s.data.at, /^\d{4}-\d{2}-\d{2}T/);
    for (const name of started.data.jobs) { assert.equal(typeof s.data.jobs[name].running, 'boolean'); assert.ok(s.data.jobs[name].label); }
    p = syncProgress(started.data.jobs, s.data);
    if (p.finished) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(p.finished, true, 'a sincronização termina sozinha');
  assert.equal(p.total, 4); assert.deepEqual(p.errors, []);
  const last = (await j('GET', '/api/sync/state')).data.jobs.redtrack.last;
  assert.equal(last.status, 'ok'); assert.ok(last.finished_at);
  // O andamento não carrega nada além de rótulo, situação e a última execução.
  assert.deepEqual(Object.keys((await j('GET', '/api/sync/state')).data.jobs.redtrack).sort(), ['label', 'last', 'running']);
  // Uma rotina só, também sem esperar; nome desconhecido é recusado em vez de ser ignorado em silêncio.
  assert.deepEqual((await j('POST', '/api/sync', { job: 'fx', wait: false })).data.jobs, ['fx']);
  const bad = await j('POST', '/api/sync', { job: 'nao_existe', wait: false });
  assert.equal(bad.status, 400); assert.match(bad.data.error, /desconhecida/);
});

test('Explorador por país: custo por IC, qualificação e conversão para compra usam os volumes filtrados', async (t) => {
  const facts = m.state.world.facts;
  const start = facts.length;
  t.after(() => { facts.splice(start); });
  for (const [country, cost, ic, qualified, purchases] of [['US', 120, 12, 6, 3], ['CA', 30, 3, 1, 0], ['GB', 15, 0, 0, 0]]) {
    facts.push({ ...facts[0], date: '2026-10-02', hour: 12, campaign_id: 'explore-fixture', country,
      cost, convtype1: ic, convtype2: qualified, conversions: purchases });
  }
  const url = '/api/explore?group=country&from=2026-10-02&to=2026-10-02&campaign_id=explore-fixture';
  const { status, data } = await j('GET', url + '&currency=USD');
  assert.equal(status, 200); assert.equal(data.rows.length, 3);
  const metrics = r => [r.cpic, r.ic_to_purchase, r.pay_to_purchase, r.ic_to_pay];
  const byCountry = Object.fromEntries(data.rows.map(r => [r.country, metrics(r)]));
  assert.deepEqual(byCountry.US, [10, 3/12, 3/6, 6/12]);
  assert.deepEqual(byCountry.CA, [10, 0, 0, 1/3]);
  assert.deepEqual(byCountry.GB, [null, null, null, null]);
  assert.deepEqual(metrics(data.total), [165/15, 3/15, 3/7, 7/15]);
  const { data: brl } = await j('GET', url + '&currency=BRL');
  const rate = require('../server/fx').rate('2026-10-02');
  assert.ok(rate > 1 && Math.abs(brl.total.cpic - data.total.cpic * rate) < 1e-8);
  assert.equal(brl.total.pay_to_purchase, data.total.pay_to_purchase);
});

test('as chaves nunca voltam inteiras pela API', async () => {
  const s = await j('GET', '/api/settings');
  const raw = JSON.stringify(s.data);
  assert.ok(!raw.includes(m.rtKey)); assert.ok(!raw.includes(m.daKey));
  assert.equal(s.data.secrets['redtrack.api_key'].set, true);
});

test('validações devolvem 400 com mensagem clara', async () => {
  assert.equal((await j('GET', '/api/overview?from=2026-10-05&to=2026-10-01')).status, 400);
  assert.equal((await j('GET', '/api/breakdown?dim=nada')).status, 400);
  assert.equal((await j('GET', '/api/explore?group=password')).status, 400);
  assert.equal((await j('POST', '/api/expenses', { date: 'ontem', category: 'x', amount: 5 })).status, 400);
  assert.equal((await j('POST', '/api/expenses', { date: '2026-10-01', category: 'x', amount: -5 })).status, 400);
  assert.equal((await j('PUT', '/api/settings', { settings: { 'sync.interval_minutes': 1 } })).status, 400);
  assert.equal((await j('PUT', '/api/settings', { settings: { 'coisa.estranha': 1 } })).status, 400);
  assert.equal((await j('PUT', '/api/settings', { settings: { 'sync.interval_minutes': 99999 } })).status, 400);
  assert.equal((await j('PUT', '/api/settings', { settings: { 'general.fx_manual': '5.409' } })).status, 400, 'cotação 5409 é erro de digitação');
  assert.equal((await j('POST', '/api/expenses', { date: '2026-02-31', category: 'x', amount: 5 })).status, 400, 'data que não existe');
  assert.equal((await j('POST', '/api/expenses', { date: '2026-10-01', category: 'x', amount: '1e5' })).status, 400);
  assert.equal((await j('PUT', '/api/expenses/9999', { amount: 5 })).status, 404);
  assert.equal((await j('GET', '/api/nao-existe')).status, 404);
});

test('despesas: criar, editar, excluir e refletir no lucro', async () => {
  const before = (await j('GET', '/api/overview?from=2026-10-01&to=2026-10-05')).data.totals;
  const c = await j('POST', '/api/expenses', { date: '2026-10-02', category: 'Ferramentas', description: 'Teste', amount: '1.234,50', currency: 'USD' });
  assert.equal(c.status, 200); assert.equal(c.data.amount, 1234.5);
  let after = (await j('GET', '/api/overview?from=2026-10-01&to=2026-10-05')).data.totals;
  assert.ok(Math.abs(before.net_profit - after.net_profit - 1234.5) < 0.01);
  await j('PUT', `/api/expenses/${c.data.id}`, { amount: 100 });
  after = (await j('GET', '/api/overview?from=2026-10-01&to=2026-10-05')).data.totals;
  assert.ok(Math.abs(before.net_profit - after.net_profit - 100) < 0.01);
  assert.equal((await j('DELETE', `/api/expenses/${c.data.id}`)).status, 200);
  after = (await j('GET', '/api/overview?from=2026-10-01&to=2026-10-05')).data.totals;
  assert.ok(Math.abs(before.net_profit - after.net_profit) < 0.01);
});

test('proteções: host estranho, origem estranha e corpo que não é JSON', async () => {
  const res = await new Promise((resolve, reject) => {
    const req = require('node:http').request({ host: '127.0.0.1', port, path: '/api/status', headers: { Host: 'site-malicioso.com' } }, (r) => { r.resume(); resolve(r.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(res, 403, 'DNS rebinding bloqueado');
  assert.equal((await j('POST', '/api/expenses', { date: '2026-10-01', category: 'x', amount: 1 }, { Origin: 'https://site-malicioso.com' })).status, 403);
  const form = await fetch(`${base}/api/expenses`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"date":"2026-10-01","category":"x","amount":1}' });
  assert.equal(form.status, 415);
  assert.equal((await j('GET', '/..%2f..%2fpackage.json')).status, 404, 'sem path traversal');
  // truques de CSRF vindos de outro programa/porta do próprio localhost
  const trick = await fetch(`${base}/api/expenses`, { method: 'POST', headers: { 'Content-Type': 'text/plain; application/json' }, body: '{"date":"2026-10-01","category":"x","amount":1}' });
  assert.equal(trick.status, 415);
  assert.equal((await j('POST', '/api/expenses', { date: '2026-10-01', category: 'x', amount: 1 }, { Origin: 'http://localhost:9999' })).status, 403, 'outra porta do localhost');
  assert.equal((await j('POST', '/api/expenses', { date: '2026-10-01', category: 'x', amount: 1 }, { Origin: `http://127.0.0.1:${port}` })).status, 200, 'a própria origem passa');
  assert.equal((await j('GET', '/api/explore?group=country', undefined, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await j('GET', '/api/status', undefined, { 'Sec-Fetch-Site': 'same-origin' })).status, 200);
  assert.equal((await j('POST', '/api/expenses', [1, 2])).status, 400);
  // cookie malformado (de outro app no localhost) e caminho indecifrável não derrubam nada
  assert.equal((await j('GET', '/api/status', undefined, { Cookie: 'theme=100%; outro=%E0%A4%A' })).status, 200);
  assert.equal((await fetch(`${base}/`, { headers: { Cookie: 'x=%' } })).status, 200);
  assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 404);
  assert.equal((await fetch(`${base}/js/app.js`)).status, 200);
});

test('console MCP: lista ferramentas, executa leitura e exige confirmação para escrita', async () => {
  const t = await j('GET', '/api/mcp/directads/tools');
  assert.equal(t.status, 200); assert.ok(t.data.tools.some((x) => x.name === 'list_ad_accounts'));
  const r = await j('POST', '/api/mcp/directads/call', { tool: 'get_dashboard_stats', arguments: {} });
  assert.equal(r.data.isError, false); assert.equal(r.data.data.data.accounts.total, 23);
  const w = await j('POST', '/api/mcp/directads/call', { tool: 'pause_campaign', arguments: { adAccountId: 'acc-lunar', ids: ['1'] } });
  assert.equal(w.status, 409); assert.equal(w.data.needs_confirm, true);
  const w2 = await j('POST', '/api/mcp/directads/call', { tool: 'pause_campaign', arguments: { adAccountId: 'acc-lunar', ids: ['1'] }, confirm: true });
  assert.equal(w2.data.isError, true, 'chave somente leitura');
  const act = await j('POST', '/api/actions/campaign-status', { account_id: 'acc-lunar', ids: ['1'], action: 'pause' });
  assert.equal(act.status, 500); assert.match(act.data.error, /somente leitura/);
  const rt = await j('POST', '/api/mcp/redtrack/call', { tool: 'getSources', arguments: {} });
  assert.equal(rt.data.isError, true); assert.match(rt.data.text, /not enabled/);
});

test('servidor MCP do painel: token, initialize, tools/list, tools/call', async () => {
  const servers = (await j('GET', '/api/mcp/servers')).data;
  const token = servers.own.token;
  assert.equal((await j('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })).status, 401);
  const auth = { Authorization: `Bearer ${token}` };
  const init = await j('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, auth);
  assert.equal(init.data.result.serverInfo.name, 'controle-dtc');
  assert.equal((await j('POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, auth)).status, 202);
  const list = await j('POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' }, auth);
  assert.ok(list.data.result.tools.length >= 9);
  const call = await j('POST', '/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'resumo_periodo', arguments: { de: '2026-10-01', ate: '2026-10-05' } } }, auth);
  const payload = JSON.parse(call.data.result.content[0].text);
  assert.ok(payload.totais.revenue > 0); assert.equal(call.data.result.isError, false);
  const bad = await j('POST', '/mcp', { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'resumo_periodo', arguments: { de: '2026-10-05', ate: '2026-10-01' } } }, auth);
  assert.equal(bad.data.result.isError, true);
  const unk = await j('POST', '/mcp', { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nao_existe' } }, auth);
  assert.equal(unk.data.error.code, -32602);
  const exp = await j('POST', '/mcp', { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'adicionar_despesa', arguments: { data: '2026-10-03', categoria: 'Outros', valor: 10 } } }, auth);
  assert.equal(exp.data.result.isError, false);
});

test('ponte stdio do MCP repassa para o painel', async () => {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'mcp-stdio.js')], { env: { ...process.env, PORT: String(port), DATA_DIR: dir } });
  const lines = [];
  child.stdout.on('data', (d) => lines.push(...d.toString().split('\n').filter(Boolean)));
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'alertas', arguments: {} } })}\n`);
  for (let i = 0; i < 100 && lines.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
  child.kill();
  assert.equal(lines.length, 2, lines.join('|'));
  assert.equal(JSON.parse(lines[0]).result.serverInfo.name, 'controle-dtc');
  assert.equal(JSON.parse(lines[1]).result.isError, false);
});

test('H&W: ingestão pela API e webhook com token', async () => {
  const r = await j('POST', '/api/hwhub/ingest', { orders: [{ id: 'o1', orderNumber: 'ORD-1', status: 'PAID', paidAt: '2026-10-05T10:00:00-03:00', utm: { sub1: 'c1' }, values: { totalNet: 12000, totalGross: 12000 }, products: [] }], finances: [] });
  assert.deepEqual(r.data, { orders: 1, finances: 0 });
  assert.equal((await j('POST', '/api/hwhub/ingest', null)).status, 400);
  const hw = (await j('GET', '/api/hwhub?from=2026-10-05&to=2026-10-05')).data;
  assert.equal(hw.orders.length, 1); assert.equal(hw.orders[0].net, 120);
  assert.equal((await j('POST', '/hooks/hwhub/token-errado', { a: 1 })).status, 403);
  // evento parcial não apaga o que já estava gravado
  assert.equal((await j('POST', hw.webhook_path, { id: 'o1', status: 'REFUNDED' })).status, 200);
  const o1 = store.get("SELECT * FROM hw_orders WHERE id = 'o1'");
  assert.equal(o1.status, 'REFUNDED'); assert.equal(o1.net, 120); assert.equal(o1.clickid, 'c1'); assert.equal(o1.date, '2026-10-05');
  assert.equal((await j('POST', hw.webhook_path, { event: 'order.paid', order: { id: 'o2', orderNumber: 'ORD-2', status: 'PAID', paidAt: '2026-10-05T11:00:00-03:00', products: [], values: { totalNet: 9000 } } })).status, 200);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM hw_orders').n, 2);
});

test('reparo de horários por backup: só aceita arquivo .db dentro de data/backups', async () => {
  assert.equal((await j('POST', '/api/admin/conversion-times-from-backup', { file: 'qualquer' })).status, 400);
  assert.equal((await j('POST', '/api/admin/conversion-times-from-backup', { file: '../controle.db' })).status, 404, 'não sai da pasta de backups');
  fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
  fs.copyFileSync(path.join(dir, 'controle.db'), path.join(dir, 'backups', 'copia.db'));
  const r = await j('POST', '/api/admin/conversion-times-from-backup', { file: 'copia.db' });
  assert.equal(r.status, 200); assert.equal(r.data.fixed, 0); assert.ok(r.data.already_right > 0);
});

test('modo publicado (PUBLIC_HOST): aceita o domínio, recusa outros e não responde sem senha', async () => {
  const config = require('../server/config');
  const viaHost = (host) => new Promise((resolve, reject) => { const r = require('node:http').request({ host: '127.0.0.1', port, path: '/api/status', headers: { Host: host } }, (res) => { res.resume(); resolve(res.statusCode); }); r.on('error', reject); r.end(); });
  assert.equal(await viaHost('painel-exemplo.com'), 403, 'domínio desconhecido é recusado');
  config.PUBLIC_HOST = 'painel-exemplo.com';
  try {
    assert.equal(await viaHost('painel-exemplo.com'), 403, 'publicado sem senha: API fechada');
    store.setSecret('auth.password_hash', 'x:y');
    assert.equal(await viaHost('painel-exemplo.com'), 401, 'com senha definida: pede login');
    assert.equal(await viaHost('outro.com'), 403);
  } finally { config.PUBLIC_HOST = ''; store.setSecret('auth.password_hash', ''); }
});

test('exportações CSV e backup', async () => {
  for (const what of ['breakdown', 'conversions', 'expenses', 'daily', 'hwhub']) {
    const res = await fetch(`${base}/api/export?what=${what}&from=2026-10-01&to=2026-10-05`);
    assert.equal(res.status, 200, what); assert.match(res.headers.get('content-type'), /text\/csv/);
    const text = await res.text(); assert.ok(text.split('\r\n').length >= 1);
  }
  const { toCsv } = require('../server/util');
  const safe = toCsv([{ a: '=HYPERLINK("http://x")', b: -5.5, c: '@cmd', d: 'normal' }]);
  assert.ok(safe.includes(`"'=HYPERLINK(""http://x"")"`)); assert.ok(safe.includes(';-5,5;')); assert.ok(safe.includes("'@cmd"));
  const csv = await (await fetch(`${base}/api/export?what=daily&from=2026-10-01&to=2026-10-05`)).text();
  assert.equal(csv.trim().split('\r\n').length, 6);
  const b = await fetch(`${base}/api/backup`);
  assert.equal(Buffer.from(await b.arrayBuffer()).subarray(0, 15).toString(), 'SQLite format 3');
});

test('metas: moeda própria e progresso', async () => {
  const r = await j('PUT', '/api/goals/2026-10', { profit_target: '10.000', currency: 'BRL' });
  assert.equal(r.data.profit_target, 10000); assert.equal(r.data.currency, 'BRL');
  assert.equal((await j('PUT', '/api/goals/2026-10', { profit_target: 'abc' })).status, 400);
  assert.equal((await j('PUT', '/api/goals/outubro', { profit_target: 1 })).status, 400);
  assert.equal((await j('PUT', '/api/goals/2026-10', {})).data.removed, true);
});

test('senha: sem sessão a API fecha; login abre; remover volta ao normal', async () => {
  const set = await j('POST', '/api/auth/password', { password: 'segredo123' });
  assert.equal(set.status, 200);
  const cookie = set.headers.get('set-cookie').split(';')[0];
  assert.equal((await j('GET', '/api/overview')).status, 401);
  assert.equal((await j('GET', '/api/overview', undefined, { Cookie: cookie })).status, 200);
  assert.equal((await j('POST', '/api/login', { password: 'errada' })).status, 403);
  const login = await j('POST', '/api/login', { password: 'segredo123' });
  assert.equal(login.status, 200);
  const c2 = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await j('POST', '/api/auth/password', { current: 'x', password: '' }, { Cookie: c2 })).status, 403);
  assert.equal((await j('POST', '/api/auth/password', { current: 'segredo123', password: '' }, { Cookie: c2 })).status, 200);
  assert.equal((await j('GET', '/api/overview')).status, 200);
});
