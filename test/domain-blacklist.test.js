'use strict';
// Blacklist de domínios (aba Domínios bloqueados em Rejeições): marcação manual, guardada só no painel.
// Cenário: um domínio é marcado pela Meta e os anúncios que apontam para ele são rejeitados.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
let dir, store, org, metrics, app, base, token;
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
const ad = (id, campaign, status, domain) => store.run('INSERT OR REPLACE INTO meta_ad_review (ad_id, account_id, campaign_id, name, status, domain, checked_at) VALUES (?,?,?,?,?,?,?)', id, '1', campaign, 'AD' + id, status, domain, new Date().toISOString());
const blacklistAlerts = () => metrics.alerts().filter((a) => a.id.startsWith('domain_blacklist_'));

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-blacklist-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', PUBLIC_HOST: '' });
  store = require('../server/db'); org = require('../server/org'); metrics = require('../server/metrics');
  ad('1', 'c1', 'DISAPPROVED', 'ph.marcado.pro'); ad('2', 'c1', 'DISAPPROVED', 'ph.marcado.pro'); ad('3', 'c2', 'ACTIVE', 'ph.marcado.pro'); ad('4', 'c3', 'ACTIVE', 'cc.marcado.pro');
  ad('5', 'c4', 'ACTIVE', 'limpo.com'); ad('6', 'c4', 'DISAPPROVED', 'naomarcado.pro'); ad('7', 'c5', 'PAUSED', '');
  app = require('../server/index').server; await new Promise((r) => app.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${app.address().port}`;
  token = require('../server/api').ownMcpToken();
});
test.after(async () => { await new Promise((r) => app.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('endereço vira domínio limpo; o que não é domínio é recusado', () => {
  assert.deepEqual(['https://WWW.Exemplo.com/oferta?x=1', 'PH.Exemplo.com:443/', ' exemplo.com. ', 'http://a-b.exemplo.co.uk#topo'].map(org.cleanDomain), ['exemplo.com', 'ph.exemplo.com', 'exemplo.com', 'a-b.exemplo.co.uk']);
  for (const bad of ['', 'exemplo', 'meu dominio.com', 'exemplo..com', '-x.com', 'https://']) assert.throws(() => org.blockDomain({ domain: bad }), /Informe o domínio/, bad);
  assert.deepEqual(org.blacklist(), []);
});

test('bloquear: guarda motivo e data, cobre subdomínios e soma os anúncios lidos na Meta', () => {
  const d = org.blockDomain({ domain: 'https://Marcado.pro/qualquer', reason: ' marcado pela Meta,  Spam ', blocked_at: '2026-11-16' });
  assert.deepEqual([d.name, d.status, d.data.reason, d.data.blocked_at, d.kind], ['marcado.pro', 'Bloqueado', 'marcado pela Meta, Spam', '2026-11-16', 'domain']);
  const [b] = org.blacklist();
  assert.deepEqual([b.name, b.ads, b.rejected, b.active, b.active_campaigns, b.hosts], ['marcado.pro', 4, 2, 2, 2, ['cc.marcado.pro', 'ph.marcado.pro']]);
  assert.equal(org.blockedMatch('ph.marcado.pro').name, 'marcado.pro'); assert.equal(org.blockedMatch('https://CC.marcado.pro/x').name, 'marcado.pro'); assert.equal(org.blockedMatch('marcado.pro').name, 'marcado.pro');
  assert.equal(org.blockedMatch('naomarcado.pro'), null, 'terminar igual não basta: precisa ser o domínio ou um subdomínio');
  assert.equal(org.blockedMatch('limpo.com'), null); assert.equal(org.blockedMatch(''), null);
  assert.throws(() => org.blockDomain({ domain: 'marcado.pro' }), /já está na blacklist/);
  assert.throws(() => org.blockDomain({ domain: 'outro.com', blocked_at: '16/11/2026' }), /calendário/);
  // sem data, vale o dia de hoje no fuso do painel
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  assert.equal(org.blockDomain({ domain: 'outro.com' }).data.blocked_at, today);
  assert.deepEqual(org.blacklist().map((x) => x.name), [today > '2026-11-16' ? 'outro.com' : 'marcado.pro', today > '2026-11-16' ? 'marcado.pro' : 'outro.com'], 'mais recente primeiro');
});

test('aviso quando domínio bloqueado ainda tem anúncio ativo; some quando os anúncios param ou o domínio sai da lista', () => {
  let al = blacklistAlerts();
  assert.equal(al.length, 1); assert.equal(al[0].level, 'warn'); assert.equal(al[0].title, 'Domínio bloqueado em uso: marcado.pro'); assert.equal(al[0].link, '#/rejeicoes');
  assert.match(al[0].detail, /2 anúncio\(s\) ativo\(s\) em 2 campanha\(s\) ainda apontam para cc\.marcado\.pro, ph\.marcado\.pro.*em 16\/11.*Motivo: marcado pela Meta, Spam\./);
  ad('4', 'c3', 'CAMPAIGN_PAUSED', 'cc.marcado.pro');
  al = blacklistAlerts(); assert.equal(al.length, 1); assert.notEqual(al[0].id, 'domain_blacklist_marcado.pro_2', 'o id muda com a contagem');
  ad('3', 'c2', 'DISAPPROVED', 'ph.marcado.pro');
  assert.deepEqual(blacklistAlerts(), []);
  ad('3', 'c2', 'ACTIVE', 'ph.marcado.pro'); assert.equal(blacklistAlerts().length, 1);
  const row = org.blacklist().find((x) => x.name === 'marcado.pro');
  const out = org.unblockDomain(row.id);
  assert.deepEqual([out.status, out.data.reason, out.data.blocked_at], ['', 'marcado pela Meta, Spam', '2026-11-16'], 'sai da lista e guarda o histórico');
  assert.deepEqual(blacklistAlerts(), []); assert.deepEqual(org.blacklist().map((x) => x.name), ['outro.com']);
  assert.throws(() => org.unblockDomain(row.id), /não está na blacklist/); assert.throws(() => org.unblockDomain(99999), /não encontrado/);
  // bloquear de novo reaproveita a linha que já existe na planilha de domínios
  assert.equal(org.blockDomain({ domain: 'marcado.pro', reason: 'de novo', blocked_at: '2026-11-18' }).id, row.id);
  assert.equal(org.assets('domain').filter((x) => x.name === 'marcado.pro').length, 1);
});

test('rotas, tela de Rejeições e conector enxergam a mesma blacklist', async () => {
  const r = (await j('GET', '/api/ad-review')).data;
  assert.deepEqual(r.blacklist.map((x) => x.name).sort(), ['marcado.pro', 'outro.com']); // a ordem depende da data de hoje
  const by = Object.fromEntries(r.domains.map((x) => [x.domain, x.blocked]));
  assert.deepEqual([by['ph.marcado.pro'], by['cc.marcado.pro'], by['limpo.com'], by['naomarcado.pro'], by['(sem link legível)']], [true, true, false, false, false]);
  const add = await j('POST', '/api/domains/block', { domain: 'https://limpo.com/x', reason: 'teste' });
  assert.equal(add.status, 200); assert.equal(add.data.domain.name, 'limpo.com'); assert.equal(add.data.blacklist.length, 3);
  assert.equal((await j('POST', '/api/domains/block', { domain: 'limpo.com' })).status, 409);
  assert.equal((await j('POST', '/api/domains/block', { domain: 'não é domínio' })).status, 400);
  const out = await j('POST', '/api/domains/unblock', { id: add.data.domain.id });
  assert.equal(out.data.domain.status, ''); assert.equal(out.data.blacklist.length, 2);
  assert.equal((await j('POST', '/api/domains/unblock', { id: add.data.domain.id })).status, 409);
  // a planilha de domínios da Organização mostra os mesmos, com a situação
  const o = (await j('GET', '/api/org')).data;
  assert.deepEqual(o.domains.map((x) => [x.name, x.status]).sort(), [['limpo.com', ''], ['marcado.pro', 'Bloqueado'], ['outro.com', 'Bloqueado']]);
  assert.ok(o.kinds.domain.statuses.includes('Bloqueado'));
  const m = await call('rejeicoes');
  assert.deepEqual(m.data.dominios_bloqueados.map((x) => [x.dominio, x.motivo, x.ativos_agora]).sort((a, b) => a[0].localeCompare(b[0])), [['marcado.pro', 'de novo', 1], ['outro.com', null, 0]]);
});
