'use strict';
// Organização da contingência: planilhas de contas, cartões e BMs. Meta simulada, banco temporário, sem rede.
// Cenário: a Meta informa "VISA *1111" nas contas ativas e nada nas desabilitadas; o mesmo cartão
// aparece em várias contas; a BM dona vem no campo business.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const token = 'fake-org-token-xxxxxxxxxxxxxxxxxxxxxxxxx';
let dir, store, org, app, base, graph, mcpToken, calls = [], funding = {}, down = new Set();
const j = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
};
let rpc = 0;
const call = async (name, args = {}) => {
  const r = await j('POST', `/mcp?token=${encodeURIComponent(mcpToken)}`, { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } });
  const c = r.data.result; let data; try { data = JSON.parse(c.content[0].text); } catch { data = c.content[0].text; }
  return { isError: c.isError, data };
};
const acct = (name) => org.accounts().find((a) => a.name === name);
const health = (id, status, reason = 0) => { const now = new Date().toISOString(); store.run(`INSERT OR REPLACE INTO meta_account_health(account_id,da_id,name,account_status,disable_reason,checks,checked_at,attempted_at,checks_at,changed_at,occurrence) VALUES(?,?,?,?,?,?,?,?,?,?,1)`, id, 'a' + id, 'x', status, reason, '[]', now, now, now, now); };

test.before(async () => {
  graph = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost'); calls.push({ path: u.pathname, fields: u.searchParams.get('fields'), auth: req.headers.authorization, method: req.method, url: req.url });
    const send = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const id = (u.pathname.split('/')[2] || '').replace('act_', '');
    if (down.has(id)) return send({ error: { message: 'falhou ' + token, code: 2 } }, 500);
    const f = funding[id]; if (!f) return send({ error: { message: 'sem acesso', code: 200 } }, 400);
    send({ id: 'act_' + id, created_time: '2026-11-14T10:00:00-0800', ...(f.business ? { business: f.business } : {}), funding_source_details: f.card ? { id: '1', display_string: f.card, type: 1 } : {} });
  });
  await new Promise((r) => graph.listen(0, '127.0.0.1', r));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-org-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', PUBLIC_HOST: '', META_GRAPH: `http://127.0.0.1:${graph.address().port}` });
  store = require('../server/db'); org = require('../server/org');
  store.setSecret('meta.tokens', token);
  const now = new Date().toISOString();
  for (const [id, fb, name, listed] of [['a1', 'act_1', 'Joana-CA01', 1], ['a2', 'act_2', 'Tereza-CA02', 1], ['a3', 'act_3', 'Kelly-CA01', 1], ['a4', 'act_4', 'CA07', 1], ['a5', 'act_5', 'Antiga', 1], ['a6', 'act_6', 'Sem acesso', 1]])
    store.upsert('da_accounts', [{ id, fb_id: fb, name, business: 'BM ' + name, listed, archived: 0, status: 'ACTIVE', payment_state: 'PRESENT', timezone: 'America/Los_Angeles', currency: 'USD', amount_spent: 100, balance: 0, updated_at: now, last_sync_at: now }]);
  health('1', 1); health('2', 1); health('3', 2, 1); health('4', 3); health('5', 1);
  store.run("INSERT INTO meta_account_health(account_id,da_id,name,attempted_at,error,error_code) VALUES('6','a6','Sem acesso',?,'No access',200)", now);
  require('../server/account-scope').set('meta:5', 'historical', { origin: 'teste' });
  app = require('../server/index').server; await new Promise((r) => app.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${app.address().port}`;
  mcpToken = require('../server/api').ownMcpToken();
});
test.beforeEach(() => { calls = []; down = new Set(); });
test.after(async () => { await new Promise((r) => app.close(r)); await new Promise((r) => graph.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('chave do cartão: bandeira e final, sem confundir letras da bandeira', () => {
  assert.deepEqual(org.cardKey('VISA *1111'), { key: 'VISA*1111', brand: 'VISA', last4: '1111' });
  assert.deepEqual(org.cardKey('Mastercard *2222'), { key: 'MASTERCARD*2222', brand: 'Mastercard', last4: '2222' });
  assert.deepEqual(org.cardKey('Amex *0005'), { key: 'AMEX*0005', brand: 'Amex', last4: '0005' });
  assert.deepEqual(org.cardKey('PayPal'), { key: 'PAYPAL', brand: 'PayPal', last4: '' });
  assert.equal(org.cardKey(''), null);
});

test('leitura na Meta: só GET, token no cabeçalho, cartão e BM gravados, cartões e BMs entram sozinhos nas planilhas', async () => {
  funding = { 1: { card: 'VISA *1111', business: { id: '900', name: 'Joana Neves' } }, 2: { card: 'VISA *1111', business: { id: '901', name: 'Tereza Rocha' } },
    3: { card: '', business: { id: '902', name: 'Kelly Souza' } }, 4: { card: 'Mastercard *2222', business: { id: '901', name: 'Tereza Rocha' } }, 5: { card: 'VISA *3333' } };
  const r = await org.syncFunding({ force: true });
  assert.equal(r.ok, 5); assert.equal(r.failed, 0); assert.equal(r.skipped, 1); // a conta sem acesso nem é consultada
  assert.ok(calls.length === 5 && calls.every((c) => c.method === 'GET' && c.auth === `Bearer ${token}` && !c.url.includes(token)));
  assert.equal(calls[0].fields, 'id,funding_source_details,business,created_time');
  const cards = org.assets('card'); assert.deepEqual(cards.map((c) => c.external_id).sort(), ['MASTERCARD*2222', 'VISA*1111', 'VISA*3333']);
  assert.ok(cards.every((c) => c.origin === 'meta' && c.status === 'Ativo'));
  assert.deepEqual(org.assets('bm').map((b) => [b.external_id, b.name, b.data.role]), [['900', 'Joana Neves', 'Origem das contas'], ['901', 'Tereza Rocha', 'Origem das contas'], ['902', 'Kelly Souza', 'Origem das contas']]);
  assert.equal(acct('Joana-CA01').card.label, 'VISA *1111'); assert.equal(acct('Joana-CA01').card.source, 'meta');
  assert.equal(acct('Joana-CA01').bm.name, 'Joana Neves'); assert.equal(acct('Joana-CA01').created, '2026-11-14');
  assert.equal(acct('Kelly-CA01').card, null); assert.equal(acct('Kelly-CA01').status_group, 'disabled');
  // repetir não duplica cartões nem BMs
  await org.syncFunding({ force: true });
  assert.equal(org.assets('card').length, 3); assert.equal(org.assets('bm').length, 3);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM meta_account_funding_log').n, 4);
  // sem force, a leitura recente não é repetida
  calls = []; assert.equal((await org.syncFunding()).skipped, true); assert.equal(calls.length, 0);
});

test('conta que cai: a Meta para de informar o cartão e fica o último visto; falha preserva a leitura', async () => {
  health('2', 2, 1); funding[2] = { card: '', business: { id: '901', name: 'Tereza Rocha' } };
  await org.syncFunding({ force: true });
  const a = acct('Tereza-CA02');
  assert.equal(a.card.label, 'VISA *1111'); assert.equal(a.card.source, 'last_seen'); assert.ok(a.card.seen_at); assert.equal(a.status_group, 'disabled');
  down.add('1'); const r = await org.syncFunding({ force: true });
  assert.equal(r.failed, 1);
  assert.equal(acct('Joana-CA01').card.label, 'VISA *1111');
  assert.ok(!String(store.get("SELECT error FROM meta_account_funding WHERE account_id='1'").error).includes(token));
  down.clear(); await org.syncFunding({ force: true });
  assert.equal(store.get("SELECT error FROM meta_account_funding WHERE account_id='1'").error, null);
});

test('cartão informado à mão vale onde a Meta não informa; a Meta, quando informa, vale mais', async () => {
  const manual = org.saveAsset('card', { name: 'Etherfi 1', status: 'Ativo', data: { brand: 'visa', last4: '9001', issuer: 'Etherfi' } });
  assert.equal(manual.external_id, 'VISA*9001'); assert.equal(manual.origin, 'painel');
  assert.equal(org.setAccount('meta:3', { card_id: manual.id }).card.label, 'Etherfi 1 · visa *9001');
  assert.equal(acct('Kelly-CA01').card.source, 'manual');
  org.setAccount('meta:1', { card_id: manual.id });
  assert.equal(acct('Joana-CA01').card.label, 'VISA *1111'); assert.equal(acct('Joana-CA01').card.source, 'meta');
  assert.throws(() => org.setAccount('meta:3', { card_id: 99999 }), /Cartão não encontrado/);
  // apagar o cartão solta as contas que apontavam para ele
  org.removeAsset(manual.id);
  assert.equal(acct('Kelly-CA01').card, null); assert.equal(acct('Kelly-CA01').card_manual_id, null);
});

test('número de cartão inteiro não entra: só bandeira e final', () => {
  assert.throws(() => org.saveAsset('card', { name: 'x', data: { brand: 'VISA', last4: '41081234' } }), /4 últimos dígitos/);
  assert.throws(() => org.saveAsset('card', { name: '4111 1111 1111 1111', data: { brand: 'VISA', last4: '1111' } }), /número do cartão/);
  assert.throws(() => org.saveAsset('card', { name: 'ok', note: 'cartão 4111-1111-1111-1111 cvv 123', data: { brand: 'VISA', last4: '1111' } }), /número do cartão/);
  assert.throws(() => org.saveAsset('card', { data: {} }), /apelido ou a bandeira/);
  assert.throws(() => org.saveAsset('card', { name: 'dup', data: { brand: 'VISA', last4: '1111' } }), /Já existe/);
  assert.equal(org.assets('card').length, 3);
});

test('planilha de cartões: contas em que cada cartão está, ativas e bloqueadas, e o gasto delas', () => {
  const tz = 'America/Los_Angeles'; const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const now = new Date().toISOString();
  store.run('INSERT OR REPLACE INTO da_account_daily(account_id,date,spend,updated_at) VALUES(?,?,?,?)', 'a1', day, 120.5, now);
  store.run('INSERT OR REPLACE INTO da_account_daily(account_id,date,spend,updated_at) VALUES(?,?,?,?)', 'a2', day, 30, now);
  const visa = org.cardsSheet().find((c) => c.external_id === 'VISA*1111');
  assert.deepEqual(visa.accounts.map((a) => [a.name, a.status_group, a.source]), [['Joana-CA01', 'active', 'meta'], ['Tereza-CA02', 'disabled', 'last_seen']]);
  assert.equal(visa.active, 1); assert.equal(visa.blocked, 1); assert.equal(visa.spend_today, 150.5); assert.equal(visa.spend_30d, 150.5);
  const bm = org.bmsSheet().find((b) => b.external_id === '901');
  assert.equal(bm.total, 2); assert.equal(bm.active, 0); assert.equal(bm.disabled, 1);
});

test('numeração CA01…: mantém códigos dados, pula desabilitadas e históricas, ativas primeiro, sem repetir', () => {
  // CA07 já é o nome de uma conta; Joana é a única ativa em operação sem código.
  let n = org.numbering();
  assert.deepEqual(n.plan.map((p) => [p.name, p.code]), [['Joana-CA01', 'CA01'], ['Sem acesso', 'CA02']]);
  assert.equal(n.kept, 1); assert.deepEqual(n.taken, [{ code: 'CA07', name: 'CA07', historical: false, by: 'nome' }]);
  org.setAccount('meta:1', { code: 'ca05' });
  assert.equal(acct('Joana-CA01').code, 'CA05');
  assert.throws(() => org.setAccount('meta:6', { code: 'CA05' }), /já está com a conta Joana-CA01/);
  assert.throws(() => org.setAccount('meta:6', { code: 'CA07' }), /já está com a conta CA07/);
  assert.throws(() => org.setAccount('meta:6', { code: 'Conta 1' }), /CA e o número/);
  const applied = org.applyNumbering();
  assert.deepEqual(applied.plan.map((p) => [p.name, p.code]), [['Sem acesso', 'CA01']]);
  assert.equal(org.numbering().plan.length, 0);
  assert.equal(acct('Kelly-CA01').code, ''); assert.equal(acct('Antiga').code, '');
  org.setAccount('meta:3', { code: 'CA02' }); // desabilitada pode receber código à mão
  assert.equal(org.summary().coded, 4);
});

test('dados da conta: só os campos enviados mudam; valores inválidos são recusados; nada vai para a Meta', () => {
  calls = [];
  org.setAccount('meta:1', { stage: 'Rodando', supplier: 'Fornecedor  A ', acquired_at: '2026-11-13', cost: '35,5', shared_main: true, note: ' veio  com a BM ' });
  let a = acct('Joana-CA01');
  assert.deepEqual([a.stage, a.supplier, a.acquired_at, a.cost, a.shared_main, a.note, a.code], ['Rodando', 'Fornecedor A', '2026-11-13', 35.5, true, 'veio com a BM', 'CA05']);
  org.setAccount('meta:1', { note: '' }); a = acct('Joana-CA01');
  assert.deepEqual([a.stage, a.note, a.shared_main], ['Rodando', '', true]);
  assert.throws(() => org.setAccount('meta:1', { stage: 'Voando' }), /Fase/);
  assert.throws(() => org.setAccount('meta:1', { cost: -1 }), /maior ou igual a zero/);
  assert.throws(() => org.setAccount('meta:1', { acquired_at: '13/11/2026' }), /calendário/);
  assert.throws(() => org.setAccount('meta:404', { note: 'x' }), /não encontrada/);
  assert.equal(calls.length, 0);
});

test('BM principal, perfis, páginas e domínios: cadastro simples com validação', () => {
  const main = org.saveAsset('bm', { name: 'BM Principal', external_id: '777', data: { role: 'Principal' } });
  assert.equal(org.summary().main_bm, 'BM Principal'); assert.equal(org.summary().shared_main, 1);
  assert.throws(() => org.saveAsset('bm', { name: 'Outra', external_id: '777' }), /Já existe/);
  assert.throws(() => org.saveAsset('bm', { id: main.id, data: { role: 'Chefe' } }), /Papel/);
  assert.throws(() => org.saveAsset('bm', { id: main.id, status: 'Voando' }), /Situação/);
  assert.equal(org.saveAsset('bm', { id: main.id, status: 'Ativa', note: 'forte' }).data.role, 'Principal');
  const d = org.saveAsset('domain', { name: 'https://PH.Exemplo.com/oferta', status: 'Bloqueado' });
  assert.equal(d.name, 'ph.exemplo.com');
  store.run("INSERT INTO meta_ad_review (ad_id, account_id, campaign_id, name, status, domain, checked_at) VALUES ('1','1','1','a','DISAPPROVED','ph.exemplo.com','x'), ('2','1','1','b','ACTIVE','ph.exemplo.com','x')");
  assert.deepEqual([org.domainsSheet()[0].ads, org.domainsSheet()[0].rejected], [2, 1]);
  assert.throws(() => org.saveAsset('profile', {}), /nome do perfil/);
  assert.throws(() => org.saveAsset('pixel', { name: 'x' }), /desconhecida/);
  assert.throws(() => org.removeAsset(123456), /não encontrada/);
});

test('rotas: relatório, edição, exportação CSV e leitura sob demanda; conector com a mesma visão', async () => {
  const r = await j('GET', '/api/org');
  assert.equal(r.status, 200); assert.equal(r.data.summary.operation, 5); assert.equal(r.data.summary.historical, 1); assert.equal(r.data.summary.active, 1);
  assert.equal(r.data.accounts.at(-1).name, 'Antiga'); // históricas no fim
  assert.equal((await j('POST', '/api/org/account', { key: 'meta:1', patch: { note: 'pela rota' } })).data.account.note, 'pela rota');
  assert.equal((await j('POST', '/api/org/account', { key: 'meta:1', patch: { code: 'x' } })).status, 400);
  const created = await j('POST', '/api/org/asset', { kind: 'profile', row: { name: 'Perfil 1', data: { role: 'admin da BM' } } });
  assert.equal(created.data.asset.data.role, 'admin da BM');
  assert.equal((await j('POST', '/api/org/asset/delete', { id: created.data.asset.id })).data.removed, true);
  const csv = await j('GET', '/api/org/export?sheet=cards');
  assert.match(csv.headers.get('content-type'), /text\/csv/); assert.match(csv.data, /Bandeira;Final/); assert.match(csv.data, /VISA;1111/);
  assert.match((await j('GET', '/api/org/export?sheet=accounts')).data, /CA05;Joana-CA01;1;Em operação;Ativa/);
  assert.equal((await j('GET', '/api/org/export?sheet=nada')).status, 400);
  const s = await j('POST', '/api/org/sync', {}); assert.equal(s.data.ok, true); assert.equal(s.data.read, 5); assert.equal(s.data.failed, 0);
  const m = await call('organizacao');
  assert.equal(m.data.resumo.contas_em_operacao, 5); assert.equal(m.data.resumo.bm_principal, 'BM Principal');
  assert.ok(m.data.cartoes.find((c) => c.cartao === 'VISA *1111').contas.includes('CA05 (ativa)'));
  const caidas = await call('organizacao', { planilha: 'contas', situacao: 'desabilitadas' });
  assert.deepEqual(caidas.data.contas.map((c) => c.conta).sort(), ['Kelly-CA01', 'Tereza-CA02']);
  assert.equal(caidas.data.contas.find((c) => c.conta === 'Tereza-CA02').origem_cartao, 'último visto na Meta');
  // as planilhas entram na consulta livre, sem a coluna de erro
  const sql = await call('consulta_sql', { sql: "SELECT account_id, display FROM meta_account_funding WHERE account_id = '1'" });
  assert.equal(JSON.stringify(sql.data).includes('VISA *1111'), true);
});
