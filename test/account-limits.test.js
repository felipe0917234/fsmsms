'use strict';
// Limite diário de gasto por conta, informado no painel: uso do dia, avisos, conector de IA. Banco temporário, sem rede.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
let dir, store, limits, scope, metrics, app, base, token;
const LA = 'America/Los_Angeles';
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: LA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const j = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};
let rpc = 0;
const call = async (name, args = {}) => {
  const r = await j('POST', `/mcp?token=${encodeURIComponent(token)}`, { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } });
  const c = r.data.result; let data; try { data = JSON.parse(c.content[0].text); } catch { data = c.content[0].text; }
  return { isError: c.isError, data };
};
const spend = (id, value) => store.run('INSERT INTO da_account_daily(account_id,date,spend,updated_at) VALUES(?,?,?,?) ON CONFLICT(account_id,date) DO UPDATE SET spend=excluded.spend,updated_at=excluded.updated_at', id, today(), value, new Date().toISOString());
const account = async (name) => (await j('GET', '/api/accounts')).data.accounts.find((a) => a.name === name);
const limitAlerts = () => metrics.alerts().filter((a) => a.id.startsWith('account_limit_'));

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-account-limits-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', PUBLIC_HOST: '' });
  store = require('../server/db'); limits = require('../server/account-limits'); scope = require('../server/account-scope'); metrics = require('../server/metrics');
  const now = new Date().toISOString();
  for (const [id, fb, name, listed, currency] of [['a1', 'act_1', 'Operando', 1, 'USD'], ['a2', 'act_2', 'Antiga', 1, 'USD'], ['a2b', '2', 'Antiga cadastro anterior', 0, 'USD'], ['a3', 'act_3', 'Em reais', 1, 'BRL'], ['noid', '', 'Sem ID', 1, 'USD']])
    store.upsert('da_accounts', [{ id, fb_id: fb, name, listed, archived: 0, status: 'ACTIVE', payment_state: 'PRESENT', timezone: LA, currency, updated_at: now, last_sync_at: listed ? now : '2025-01-01' }]);
  app = require('../server/index').server; await new Promise((r) => app.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${app.address().port}`;
  token = require('../server/api').ownMcpToken();
});
test.after(async () => { await new Promise((r) => app.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('sem limite informado nada é inventado: a conta aparece sem limite e sem aviso', async () => {
  spend('a1', 400);
  assert.equal((await account('Operando')).limit, null);
  assert.deepEqual(limits.list(), []); assert.deepEqual(limitAlerts(), []);
  const mcp = (await call('contas_de_anuncio')).data.find((a) => a.conta === 'Operando');
  assert.deepEqual([mcp.limite_diario, mcp.limite_usado_hoje, mcp.limite_restante_hoje, mcp.limite_situacao], [null, null, null, null]);
});

test('limite informado: uso do dia no fuso da conta, perto do limite e limite atingido', async () => {
  spend('a1', 100);
  const r = await j('POST', '/api/accounts/limit', { key: 'meta:1', daily_limit: 250 });
  assert.equal(r.status, 200); assert.deepEqual([r.data.name, r.data.daily_limit, r.data.previous], ['Operando', 250, null]);
  let a = await account('Operando');
  assert.deepEqual([a.limit.daily_limit, a.limit.spent_today, a.limit.pct, a.limit.remaining, a.limit.state], [250, 100, 0.4, 150, 'ok']);
  assert.deepEqual(limitAlerts(), [], 'com folga não há aviso');

  spend('a1', 210); a = await account('Operando');
  assert.equal(a.limit.state, 'near'); assert.equal(a.limit.remaining, 40);
  let al = limitAlerts();
  assert.equal(al.length, 1); assert.equal(al[0].level, 'info'); assert.equal(al[0].id, `account_limit_meta:1_${today()}_near`);
  assert.match(al[0].title, /Operando: 84% do limite diário usado/); assert.match(al[0].detail, /US\$ 210\.00 de US\$ 250\.00/);

  spend('a1', 250); a = await account('Operando');
  assert.equal(a.limit.state, 'reached');
  al = limitAlerts();
  assert.equal(al.length, 1); assert.equal(al[0].level, 'warn'); assert.equal(al[0].id, `account_limit_meta:1_${today()}_reached`);
  assert.match(al[0].title, /limite diário de gasto atingido/);

  // Gasto acima do limite informado (limite desatualizado): o resto não fica negativo.
  spend('a1', 320); a = await account('Operando');
  assert.deepEqual([a.limit.remaining, a.limit.state], [0, 'reached']); assert.ok(a.limit.pct > 1);
});

test('trocar, arredondar e remover; valores inválidos e conta desconhecida não mudam nada', async () => {
  let r = await j('POST', '/api/accounts/limit', { key: 'meta:1', daily_limit: 1000.555 });
  assert.deepEqual([r.data.daily_limit, r.data.previous], [1000.56, 250]);
  for (const bad of [-5, 'abc', 1e9]) {
    r = await j('POST', '/api/accounts/limit', { key: 'meta:1', daily_limit: bad });
    assert.equal(r.status, 400, String(bad));
  }
  assert.equal((await j('POST', '/api/accounts/limit', { key: 'meta:999', daily_limit: 100 })).status, 404);
  assert.equal(store.get("SELECT daily_limit FROM account_limits WHERE account_key='meta:1'").daily_limit, 1000.56);
  assert.equal(store.get('SELECT COUNT(*) n FROM account_limits').n, 1);
  // Vazio remove; zero também (é assim que a tela limpa o campo).
  r = await j('POST', '/api/accounts/limit', { key: 'meta:1', daily_limit: '' });
  assert.deepEqual([r.data.daily_limit, r.data.previous], [null, 1000.56]);
  assert.equal((await account('Operando')).limit, null);
  await j('POST', '/api/accounts/limit', { key: 'meta:1', daily_limit: 250 });
  r = await j('POST', '/api/accounts/limit', { key: 'meta:1', daily_limit: 0 });
  assert.equal(r.data.daily_limit, null); assert.equal(store.get('SELECT COUNT(*) n FROM account_limits').n, 0);
  // Informar o limite é só do painel: cadastro, status e organização da conta ficam como estavam.
  assert.equal(store.get("SELECT status FROM da_accounts WHERE id='a1'").status, 'ACTIVE'); assert.equal(scope.counts().historical, 0);
});

test('cadastros repetidos da mesma conta Meta têm um limite só; conta sem ID e moeda da conta são respeitadas', async () => {
  spend('a2', 90); spend('a3', 480); spend('noid', 10);
  await j('POST', '/api/accounts/limit', { key: 'meta:2', daily_limit: 100 });
  await j('POST', '/api/accounts/limit', { key: 'meta:3', daily_limit: 500 });
  await j('POST', '/api/accounts/limit', { key: 'local:noid', daily_limit: 50 });
  const list = limits.list();
  assert.deepEqual(list.map((x) => x.key).sort(), ['local:noid', 'meta:2', 'meta:3']);
  assert.equal(list.find((x) => x.key === 'meta:2').name, 'Antiga');
  const brl = limitAlerts().find((a) => a.id.includes('meta:3'));
  assert.match(brl.detail, /BRL 480\.00 de BRL 500\.00/, 'limite e gasto ficam na moeda da conta, sem converter');
  assert.equal((await account('Sem ID')).limit.state, 'ok');
});

test('conta histórica não gera aviso de limite; o limite continua guardado e visível', async () => {
  assert.ok(limitAlerts().some((a) => a.id.includes('meta:2')));
  scope.set('meta:2', 'historical', { origin: 'teste' });
  assert.ok(!limitAlerts().some((a) => a.id.includes('meta:2')), 'histórica fica fora dos avisos operacionais');
  assert.equal(limits.list().find((x) => x.key === 'meta:2').daily_limit, 100);
  scope.set('meta:2', 'operation', { origin: 'teste' });
  assert.ok(limitAlerts().some((a) => a.id.includes('meta:2')));
});

test('com a fonte oficial da Meta ligada, o total diário oficial da conta vale mais que o do DirectAds', async () => {
  store.setSetting('spend.source', 'meta');
  store.run('INSERT INTO meta_spend_checks(account_id,date,hourly_spend,daily_spend,fetched_at,closed) VALUES(?,?,?,?,?,0)', '2', today(), 40, 40, new Date().toISOString());
  const a = await account('Antiga');
  assert.deepEqual([a.spend_today, a.limit.spent_today, a.limit.state], [40, 40, 'ok']);
  assert.equal(limits.spentToday([{ id: 'a2', fb_id: 'act_2', timezone: LA }]).source, 'meta');
  // Conta sem leitura oficial no dia continua com o DirectAds.
  assert.equal(limits.spentToday([{ id: 'a3', fb_id: 'act_3', timezone: LA }]).source, 'directads');
  store.run("DELETE FROM meta_spend_checks WHERE account_id='2'"); store.setSetting('spend.source', 'directads');
});

test('conector de IA: lê o limite, informa vários de uma vez e não aplica nada se uma conta não existir', async () => {
  let list = (await call('contas_de_anuncio')).data;
  const old = list.find((a) => a.conta === 'Antiga');
  assert.deepEqual([old.limite_diario, old.limite_usado_hoje, old.limite_restante_hoje, old.limite_situacao], [100, 0.9, 10, 'perto']);
  const before = store.all('SELECT * FROM account_limits ORDER BY account_key');
  const bad = await call('definir_limite_conta', { contas: [{ conta: 'meta:1', limite_diario: 300 }, { conta: 'meta:nao-existe', limite_diario: 50 }] });
  assert.equal(bad.isError, true); assert.match(String(bad.data), /Nada foi alterado/);
  assert.deepEqual(store.all('SELECT * FROM account_limits ORDER BY account_key'), before);
  assert.equal((await call('definir_limite_conta', { contas: [{ conta: 'meta:1', limite_diario: -1 }] })).isError, true);
  assert.equal((await call('definir_limite_conta', { contas: [] })).isError, true);
  const ok = await call('definir_limite_conta', { contas: [{ conta: 'meta:1', limite_diario: 300 }, { conta: 'local:noid' }], motivo: 'informado pelo usuário' });
  assert.equal(ok.isError, false, JSON.stringify(ok.data));
  assert.deepEqual(ok.data.alteradas.map((x) => [x.conta, x.antes, x.agora]), [['Operando', null, 300], ['Sem ID', 50, null]]);
  assert.deepEqual([store.get("SELECT origin, note FROM account_limits WHERE account_key='meta:1'").origin, store.get("SELECT note FROM account_limits WHERE account_key='meta:1'").note], ['mcp', 'informado pelo usuário']);
  list = (await call('contas_de_anuncio')).data;
  assert.equal(list.find((a) => a.conta === 'Operando').limite_situacao, 'atingido'); // 320 de 300
  assert.equal(list.find((a) => a.conta === 'Sem ID').limite_diario, null);
  // A tabela entra na consulta livre (não tem segredo) e o guia explica o conceito.
  const sql = await call('consulta_sql', { sql: 'SELECT account_key, daily_limit FROM account_limits ORDER BY account_key' });
  assert.equal(sql.isError, false, JSON.stringify(sql.data)); assert.ok(sql.data.linhas.some((r) => r.account_key === 'meta:1' && r.daily_limit === 300));
  assert.match((await call('guia')).data.limite_diario_das_contas, /não o entrega pela API/);
  const tools = (await j('POST', `/mcp?token=${token}`, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).data.result.tools;
  const t = tools.find((x) => x.name === 'definir_limite_conta');
  assert.equal(t.annotations.readOnlyHint, false); assert.equal(t.annotations.destructiveHint, false, 'só grava no painel, não mexe na Meta');
});
