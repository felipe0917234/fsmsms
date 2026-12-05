'use strict';
// MCP da VTurb: login OAuth (código + PKCE) contra um simulador, renovação do acesso, só ferramentas de leitura,
// empresa preenchida sozinha e nenhum valor de acesso saindo pelas rotas.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

let fake; let fakeUrl; let dir; let store; let vm; let server; let base;
const seen = { registered: [], codes: new Map(), refresh: 'refresh-1', access: 'access-1', calls: [], tokenGrants: [], revoked: [] };
const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const TOOLS = [
  { name: 'list_companies', description: 'Empresas', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_player_stats', description: 'Analytics de um vídeo', inputSchema: { type: 'object', properties: { company_id: { type: 'string' }, player_id: { type: 'string' } }, required: ['company_id', 'player_id'] } },
  { name: 'delete_ab_test', description: 'Apaga', inputSchema: { type: 'object', properties: { company_id: { type: 'string' }, id: { type: 'string' } } } },
];

test.before(async () => {
  fake = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const json = (code, obj, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(obj)); };
      const u = new URL(req.url, fakeUrl);
      if (u.pathname === '/.well-known/oauth-authorization-server') return json(200, { issuer: fakeUrl, authorization_endpoint: `${fakeUrl}/oauth/authorize`, token_endpoint: `${fakeUrl}/oauth/token`, registration_endpoint: `${fakeUrl}/oauth/register`, revocation_endpoint: `${fakeUrl}/oauth/revoke` });
      if (u.pathname === '/oauth/register') { const b = JSON.parse(raw); if (seen.refuseRedirect) return json(400, { error: 'invalid_redirect_uri', error_description: 'redirect_uri is not allowed for the MCP client' }); seen.registered.push(b); return json(201, { client_id: 'cliente-1' }); }
      if (u.pathname === '/oauth/revoke') { seen.revoked.push(new URLSearchParams(raw).get('token')); return json(200, {}); }
      if (u.pathname === '/oauth/token') {
        const p = new URLSearchParams(raw); seen.tokenGrants.push(p.get('grant_type'));
        if (p.get('grant_type') === 'authorization_code') {
          const c = seen.codes.get(p.get('code'));
          if (!c || b64url(crypto.createHash('sha256').update(p.get('code_verifier') || '').digest()) !== c.challenge || p.get('redirect_uri') !== c.redirect) return json(400, { error: 'invalid_grant' });
          seen.codes.delete(p.get('code'));
          return json(200, { access_token: seen.access, refresh_token: seen.refresh, expires_in: 300, token_type: 'Bearer' });
        }
        if (p.get('refresh_token') !== seen.refresh) return json(400, { error: 'invalid_grant' });
        seen.access = `access-${seen.tokenGrants.length}`; seen.refresh = `refresh-${seen.tokenGrants.length}`;
        return json(200, { access_token: seen.access, refresh_token: seen.refresh, expires_in: 300 });
      }
      if (u.pathname === '/mcp') {
        if (req.headers.authorization !== `Bearer ${seen.access}`) { res.writeHead(401); return res.end('nao'); }
        const m = JSON.parse(raw);
        if (m.method === 'initialize') return json(200, { jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'vturb-falso', version: '1' } } });
        if (m.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
        if (m.method === 'tools/list') return json(200, { jsonrpc: '2.0', id: m.id, result: { tools: TOOLS } });
        if (m.method === 'tools/call') {
          seen.calls.push(m.params);
          const out = m.params.name === 'list_companies' ? { companies: [{ id: 'emp-9', name: 'Operação DTC', actions: ['get_player_stats'] }] } : { player: m.params.arguments.player_id, plays: 120, retention: [100, 60, 30] };
          return json(200, { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(out) }] } });
        }
      }
      return json(404, {});
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakeUrl = `http://127.0.0.1:${fake.address().port}`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-vturb-mcp-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', PUBLIC_HOST: '', VTURB_MCP_URL: `${fakeUrl}/mcp`, VTURB_AUTH_URL: fakeUrl });
  store = require('../server/db');
  // O módulo exige https nos endereços de login; no teste o simulador é http local.
  const realURL = global.URL;
  vm = require('../server/integrations/vturb-mcp');
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  assert.ok(realURL);
});
test.after(async () => { await new Promise((r) => server.close(r)); await new Promise((r) => fake.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const j = async (method, p, body) => { const res = await fetch(base + p, { method, redirect: 'manual', headers: body !== undefined ? { 'Content-Type': 'application/json', Origin: base } : {}, body: body !== undefined ? JSON.stringify(body) : undefined }); const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; } return { status: res.status, data, location: res.headers.get('location') }; };

test('login pelo navegador: registra o painel, valida o state, troca o código com PKCE e escolhe a empresa', async () => {
  assert.equal((await j('GET', '/api/vturb-mcp')).data.connected, false);
  await assert.rejects(async () => vm.begin('http://exemplo.com'), /https/);
  // a VTurb recusa o endereço de retorno: o painel explica e não fica conectado
  seen.refuseRedirect = true;
  const refused = await j('POST', '/api/vturb-mcp/connect', {});
  assert.equal(refused.status, 409); assert.match(refused.data.error, /ainda não aceita conexão de um painel próprio/); assert.equal(vm.connected(), false);
  seen.refuseRedirect = false;
  const started = await j('POST', '/api/vturb-mcp/connect', {});
  assert.equal(started.status, 200, JSON.stringify(started.data));
  const url = new URL(started.data.url);
  assert.equal(url.origin + url.pathname, `${fakeUrl}/oauth/authorize`);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256'); assert.equal(url.searchParams.get('scope'), 'mcp'); assert.equal(url.searchParams.get('client_id'), 'cliente-1');
  assert.equal(url.searchParams.get('redirect_uri'), `${base}/oauth/vturb/callback`);
  assert.deepEqual(seen.registered[0].redirect_uris, [`${base}/oauth/vturb/callback`]); assert.equal(seen.registered[0].token_endpoint_auth_method, 'none');
  // state desconhecido não conecta
  const bad = await j('GET', '/oauth/vturb/callback?code=x&state=inventado');
  assert.equal(bad.status, 302); assert.match(bad.location, /vturb=erro/); assert.equal(vm.connected(), false);
  // a VTurb "aprova" e devolve o código
  seen.codes.set('codigo-1', { challenge: url.searchParams.get('code_challenge'), redirect: url.searchParams.get('redirect_uri') });
  const back = await j('GET', `/oauth/vturb/callback?code=codigo-1&state=${url.searchParams.get('state')}`);
  assert.equal(back.status, 302); assert.match(back.location, /vturb=ok/);
  assert.equal(vm.connected(), true);
  // o mesmo state não vale duas vezes
  assert.match((await j('GET', `/oauth/vturb/callback?code=codigo-1&state=${url.searchParams.get('state')}`)).location, /vturb=erro/);
  const st = await j('GET', '/api/vturb-mcp');
  assert.equal(st.data.connected, true); assert.deepEqual(st.data.company, { id: 'emp-9', name: 'Operação DTC' });
  assert.deepEqual(st.data.tools.map((t) => `${t.name}:${t.read}`), ['list_companies:true', 'get_player_stats:true', 'delete_ab_test:false']);
  for (const secret of ['access-1', 'refresh-1', 'cliente-1']) assert.ok(!JSON.stringify(st.data).includes(secret), 'nenhum valor de acesso nas rotas');
  // não registra de novo ao reconectar
  await j('POST', '/api/vturb-mcp/connect', {});
  assert.equal(seen.registered.length, 1);
});

test('só leitura: empresa preenchida sozinha, ferramenta que altera é recusada, acesso renovado quando vence', async () => {
  const stats = await vm.call('get_player_stats', { player_id: 'pl-1' });
  assert.deepEqual(stats, { player: 'pl-1', plays: 120, retention: [100, 60, 30] });
  assert.deepEqual(seen.calls.at(-1), { name: 'get_player_stats', arguments: { player_id: 'pl-1', company_id: 'emp-9' } });
  await assert.rejects(async () => vm.call('delete_ab_test', { id: 't1' }), /só usa as ferramentas de leitura/);
  await assert.rejects(async () => vm.call('update_video_pixels', {}), /só usa as ferramentas de leitura/);
  assert.ok(!seen.calls.some((c) => c.name === 'delete_ab_test'));
  // acesso vencido: renova com o refresh e guarda o refresh novo
  const s = JSON.parse(store.getSecret('vturb.mcp')); store.setSecret('vturb.mcp', JSON.stringify({ ...s, expires_at: Date.now() - 1000 }));
  await vm.call('get_player_stats', { player_id: 'pl-2' });
  assert.equal(seen.tokenGrants.at(-1), 'refresh_token');
  assert.equal(JSON.parse(store.getSecret('vturb.mcp')).refresh_token, seen.refresh);
  // pelo conector do painel
  const token = require('../server/api').ownMcpToken();
  const call = async (args) => { const r = await j('POST', `/mcp?token=${encodeURIComponent(token)}`, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'vturb_mcp', arguments: args } }); const c = r.data.result; let data; try { data = JSON.parse(c.content[0].text); } catch { data = c.content[0].text; } return { isError: c.isError, data }; };
  const list = await call({});
  assert.deepEqual(list.data.ferramentas.map((t) => t.nome), ['list_companies', 'get_player_stats']); assert.ok(!JSON.stringify(list.data).includes(seen.access));
  assert.equal((await call({ ferramenta: 'get_player_stats', argumentos: { player_id: 'pl-3' } })).data.plays, 120);
  assert.equal((await call({ ferramenta: 'delete_ab_test', argumentos: { id: 'x' } })).isError, true);
});

test('renovação recusada desconecta com aviso; desconectar revoga e apaga o acesso', async () => {
  const s = JSON.parse(store.getSecret('vturb.mcp'));
  const kept = seen.refresh; seen.refresh = 'outro';
  store.setSecret('vturb.mcp', JSON.stringify({ ...s, expires_at: 0 }));
  await assert.rejects(async () => vm.call('get_player_stats', { player_id: 'pl-1' }), /venceu ou foi revogado/);
  assert.equal(vm.connected(), false); assert.match(vm.status().error, /Conecte de novo/);
  store.setSecret('vturb.mcp', JSON.stringify({ ...s, refresh_token: kept, expires_at: Date.now() + 200000 })); seen.refresh = kept;
  assert.equal(vm.connected(), true);
  assert.deepEqual((await j('POST', '/api/vturb-mcp/disconnect', {})).data, { ok: true });
  assert.equal(vm.connected(), false); assert.deepEqual(seen.revoked, [kept]);
  const left = JSON.parse(store.getSecret('vturb.mcp')); assert.ok(!left.access_token && !left.refresh_token);
});
