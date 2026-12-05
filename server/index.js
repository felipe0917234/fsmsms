'use strict';
// FSFY — servidor do painel. Rode com:  node server/index.js   (ou Iniciar.bat no Windows)
const [maj, min] = process.versions.node.split('.').map(Number);
if (maj < 22 || (maj === 22 && min < 13)) {
  console.error(`\n  Este painel precisa do Node.js 22.13 ou mais novo (você tem ${process.versions.node}).\n  Baixe a versão LTS em https://nodejs.org e rode de novo.\n`);
  process.exit(1);
}

const http = require('node:http');
const crypto = require('node:crypto');
const config = require('./config');
const store = require('./db');
const sync = require('./sync');
const hwhub = require('./integrations/hwhub');
const notify = require('./notify');
const mcpServer = require('./mcp/server');
const { router, validSession, ownMcpToken } = require('./api');
const { readJson, readBody, send, serveStatic, parseCookies, sendFile } = require('./http');
const { HttpError, redact } = require('./util');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const isLocalBind = ['127.0.0.1', 'localhost', '::1'].includes(config.HOST);

function hostAllowed(req) {
  if (!isLocalBind) return true; // exposto de propósito (HOST=0.0.0.0): a proteção passa a ser a senha
  const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  return LOCAL_HOSTS.has(host) || (!!config.PUBLIC_HOST && host === config.PUBLIC_HOST);
}

function sessionCookie(token) {
  return `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${90 * 86400}${config.PUBLIC_HOST ? '; Secure' : ''}`;
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  const query = Object.fromEntries(url.searchParams);
  const cookies = parseCookies(req);

  // Bloqueia DNS rebinding: só atende quando o endereço usado é o local.
  if (!hostAllowed(req)) return send(res, 403, { error: 'Endereço não permitido.' });

  // Coletor público isolado da API autenticada. O ID é público; domínios e limites restringem a entrada.
  const pageMatch = /^\/collect\/page\/([a-zA-Z0-9_-]{16,80})$/.exec(pathname);
  if (pageMatch) {
    const pages = require('./page-live');
    const origin = req.headers.origin || '';
    if (!pages.allow(pageMatch[1], origin)) return send(res, 403, { error: 'Domínio não autorizado.' });
    const headers = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
    if (req.method === 'OPTIONS') return send(res, 204, '', { ...headers, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' });
    if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' }, { ...headers, Allow: 'POST, OPTIONS' });
    pages.rateLimit(req);
    if (Number(req.headers['content-length']) > 8192) return send(res, 413, { error: 'Sinal grande demais.' }, headers);
    let body; try { body = JSON.parse((await readBody(req, 8192)).toString('utf8')); } catch (e) { if (e instanceof HttpError) throw e; return send(res, 400, { error: 'Sinal inválido.' }, headers); }
    return send(res, 200, pages.receive(pageMatch[1], origin, body, req.headers['user-agent']), headers);
  }

  // Eventos do H&W em tempo real (entrada externa, protegida por token no caminho):
  // webhook = POST com JSON; postback = GET com os campos na URL (ou POST).
  let m = /^\/hooks\/hwhub\/([\w-]+)\/?$/.exec(pathname);
  if (m) {
    const expected = Buffer.from(hwhub.webhookToken()); const got = Buffer.from(m[1]);
    if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) return send(res, 403, { error: 'Token inválido.' });
    if (req.method !== 'POST' && req.method !== 'GET') return send(res, 405, { error: 'Use GET ou POST.' }, { Allow: 'GET, POST' });
    let input = query; let source = 'postback';
    if (req.method === 'POST') {
      const text = (await readBody(req, 1024 * 1024)).toString('utf8').trim();
      let parsed = null;
      if (text) {
        try { parsed = JSON.parse(text); } catch { parsed = null; }
        if (parsed === null && /=/.test(text) && !/^[\[{]/.test(text)) parsed = Object.fromEntries(new URLSearchParams(text)); // formulário
        if (parsed === null) parsed = { raw: text.slice(0, 20000) };
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) { input = { ...query, ...parsed }; source = 'webhook'; }
      else if (parsed !== null) { input = { ...query, data: parsed }; source = 'webhook'; }
    }
    const ev = require('./sale-receipt').receive(input, source);
    // Venda paga sem o clique do RedTrack (checkout de terceiros): busca os checkouts no RedTrack daqui a 2 e 6 minutos
    // para casar e lançar a venda lá (attrib.js) — sem esperar a rotina de sincronização.
    if (ev && ev.order && /PAID/.test(ev.order.status || '') && !ev.order.clickid && !ev.order.is_test && !config.NO_SCHEDULER && store.getSetting('hwhub.auto_postback') !== false) {
      for (const ms of [120000, 360000]) setTimeout(() => { sync.runJob('redtrack').catch(() => {}); }, ms).unref();
    }
    return send(res, 200, { ok: true });
  }

  // Aviso direto da Everflow (venda e eventos), protegido por token no caminho. Sempre GET, campos na URL.
  m = /^\/hooks\/everflow\/([\w-]+)\/?$/.exec(pathname);
  if (m) {
    const direct = require('./direct-sales');
    const expected = Buffer.from(direct.postbackToken()); const got = Buffer.from(m[1]);
    if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) return send(res, 403, { error: 'Token inválido.' });
    if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, { error: 'Use GET.' }, { Allow: 'GET, POST' });
    const out = direct.receive(query);
    // Venda nova: busca a compra no RedTrack em seguida, para a campanha aparecer sem esperar a leitura normal.
    if (out.ok && out.kind === 'sale' && !out.repeated && out.clickid && !config.NO_SCHEDULER) require('./live').chase(out.clickid);
    return send(res, 200, { ok: !!out.ok });
  }

  // Vendas da Explodely (repassadas pelo n8n ou postback direto), protegidas por token no caminho. GET com campos na URL ou POST.
  m = /^\/hooks\/explodely\/([\w-]+)\/?$/.exec(pathname);
  if (m) {
    const explodely = require('./explodely');
    const expected = Buffer.from(explodely.postbackToken()); const got = Buffer.from(m[1]);
    if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) return send(res, 403, { error: 'Token inválido.' });
    if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, { error: 'Use GET ou POST.' }, { Allow: 'GET, POST' });
    let input = query;
    if (req.method === 'POST') {
      const textBody = (await readBody(req, 64 * 1024)).toString('utf8').trim();
      let parsed = null;
      if (textBody) {
        try { parsed = JSON.parse(textBody); } catch { parsed = null; }
        if (parsed === null && /=/.test(textBody)) parsed = Object.fromEntries(new URLSearchParams(textBody));
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = { ...query, ...(parsed.query && typeof parsed.query === 'object' ? parsed.query : {}), ...parsed };
    }
    const out = explodely.receive(input);
    return send(res, out.ok ? 200 : 400, { ok: !!out.ok, ...(out.ok ? {} : { error: out.reason }) });
  }

  // Saúde (sem senha): usado pelo deploy automático para conferir se a versão nova subiu. Não expõe dados.
  if (pathname === '/healthz') {
    let db = false; try { db = !!store.get('SELECT 1 AS x'); } catch { db = false; }
    return send(res, db ? 200 : 503, { ok: db, version: config.VERSION, revision: require('./mcp/system').revision() });
  }

  if (pathname === '/oauth/vturb/callback') {
    if (req.method !== 'GET') return send(res, 405, { error: 'Método não permitido.' });
    let ok = true;
    try { await require('./integrations/vturb-mcp').finish({ code: query.code, state: query.state, error: query.error }); }
    catch (e) { ok = false; console.error('[vturb mcp] login:', require('./util').redact(e.message || String(e))); }
    res.writeHead(302, { Location: `/?vturb=${ok ? 'ok' : 'erro'}#/config`, 'Cache-Control': 'no-store' });
    return res.end();
  }

  // Servidor MCP do próprio painel (também é o conector do Claude: https://<domínio>/mcp?token=…).
  if (pathname === '/mcp') {
    const auth = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer\s+/i, '') || query.token || '');
    const expected = Buffer.from(ownMcpToken());
    if (auth.length !== expected.length || !crypto.timingSafeEqual(auth, expected)) return send(res, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Token do MCP ausente ou inválido (veja a página MCP do painel).' } });
    if (req.method !== 'POST') return send(res, 405, { error: 'Este servidor MCP aceita apenas POST (Streamable HTTP, sem SSE).' }, { Allow: 'POST' });
    const out = await mcpServer.handle(await readJson(req));
    if (out === null) { res.writeHead(202); return res.end(); }
    return send(res, 200, out);
  }

  if (pathname.startsWith('/api/')) {
    const match = router.match(req.method, pathname);
    if (!match) return send(res, 404, { error: 'Rota não encontrada.' });
    if (match.methodNotAllowed) return send(res, 405, { error: 'Método não permitido.' });
    // Nenhum outro site (nem outro programa em outra porta do localhost) pode acionar a API pelo navegador.
    if (req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, { error: 'Origem não permitida.' });
    const origin = req.headers.origin;
    if (origin) {
      let originHost = null;
      try { originHost = new URL(origin).host.toLowerCase(); } catch { originHost = 'invalid'; }
      if (originHost !== String(req.headers.host || '').toLowerCase()) return send(res, 403, { error: 'Origem não permitida.' });
    }
    const authOn = !!store.getSecret('auth.password_hash');
    // Publicado num domínio: sem senha definida, nada da API responde (a senha é criada na instalação, pelo terminal).
    if (config.PUBLIC_HOST && !authOn) return send(res, 403, { error: 'Painel publicado sem senha. Defina a senha no servidor: node scripts/definir-senha.js' });
    if (!isLocalBind && !authOn) {
      // Exposto na rede sem senha: só o próprio computador é atendido (para poder definir a senha).
      const addr = req.socket.remoteAddress || '';
      const loopback = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
      if (!loopback) return send(res, 403, { error: 'O painel está exposto na rede sem senha. Defina uma senha em Configurações, acessando pelo próprio computador, antes de usar de fora.' });
    }
    if (authOn && !match.route.opts.public && !validSession(cookies.sid)) return send(res, 401, { error: 'Faça login.', login_required: true });
    let body = {};
    if (match.route.opts.raw) {
      // Rota que recebe um pedaço de arquivo: só bytes, com tamanho máximo próprio. Formulário de outro site não consegue mandar esse tipo.
      const mediaType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (mediaType !== 'application/octet-stream') return send(res, 415, { error: 'Envie o arquivo como application/octet-stream.' });
      body = await readBody(req, match.route.opts.raw);
    } else if (req.method !== 'GET' && req.method !== 'DELETE') {
      // Exigir exatamente application/json impede formulários e "text/plain" de outros sites (CSRF).
      const mediaType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (mediaType !== 'application/json') return send(res, 415, { error: 'Envie JSON.' });
      body = await readJson(req);
      if (body === null || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'O corpo precisa ser um objeto JSON.' });
    }
    const out = await match.route.handler({ params: match.params, query, body, cookies, req });
    if (out && out.__raw !== undefined) return send(res, 200, out.__raw, out.headers);
    if (out && out.__file) return sendFile(req, res, { file: out.__file, type: out.type, headers: out.headers });
    const headers = {};
    if (out && out.session) { headers['Set-Cookie'] = sessionCookie(out.session); delete out.session; }
    if (out && out.clear_session) headers['Set-Cookie'] = 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0';
    return send(res, 200, out === undefined ? { ok: true } : out, headers);
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Método não permitido.' });
  if (serveStatic(res, config.PUBLIC_DIR, pathname)) return undefined;
  return send(res, 404, 'Página não encontrada.');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    const status = e instanceof HttpError ? e.status : 500;
    if (status >= 500) console.error(`[erro] ${req.method} ${redact(req.url)} — ${redact(e.stack || e.message)}`);
    if (!res.headersSent) send(res, status, { error: redact(e.message || 'Erro interno.'), ...(e.extra || {}) });
    else res.end();
  });
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n  A porta ${config.PORT} já está em uso — provavelmente o painel já está aberto.\n  Acesse http://localhost:${config.PORT} ou feche a outra janela e tente de novo.\n`);
    process.exit(2);
  }
  throw e;
});

function shutdown() {
  require('./push-queue').stop();
  require('./hw-relay').stop();
  require('./page-check').stop();
  server.close(() => { try { store.close(); } catch { /* já fechado */ } process.exit(0); });
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (require.main === module) {
  server.listen(config.PORT, config.HOST, () => {
    console.log(`\n  FSFY v${config.VERSION} no ar:  http://localhost:${config.PORT}\n  Dados em: ${config.DATA_DIR}\n  (deixe esta janela aberta; Ctrl+C para encerrar)\n`);
    if (!isLocalBind && !store.getSecret('auth.password_hash')) console.warn('  ATENÇÃO: painel exposto na rede (HOST) sem senha — só este computador é atendido até você definir uma senha.\n');
    // Avisos de pagamento recusado recebidos antes de existir a tabela própria (roda a cada início; não duplica).
    try { require('./vsl-page').refresh({ days: 60 }); } catch (e) { console.error('VSL pela página não foi carregada:', String(e.message || e).slice(0, 200)); }
    try { hwhub.normalizeOrderTimes(); hwhub.backfillOrderExtras(); hwhub.backfillFailed(); } catch (e) { console.error('Recusas antigas não foram carregadas:', String(e.message || e).slice(0, 200)); }
    sync.start();
    if (!config.NO_SCHEDULER) require('./push-queue').start();
    if (!config.NO_SCHEDULER) require('./hw-relay').start();
    require('./page-check').start();
    try { require('./creative-studio').recover(); } catch (e) { console.error('Estúdio de criativos:', String(e.message || e).slice(0, 200)); }
    try { require('./validated-video').recover(); } catch (e) { console.error('Vídeos do Estúdio:', String(e.message || e).slice(0, 200)); }
    try { require('./transcribe').recover(); } catch (e) { console.error('Transcrições:', String(e.message || e).slice(0, 200)); }
  });
}

module.exports = { server, handle };
