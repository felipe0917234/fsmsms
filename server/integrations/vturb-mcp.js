'use strict';
// MCP da VTurb (https://mcp.vturb.com/mcp): o painel entra como cliente, com o login OAuth feito pelo usuário no
// navegador (código de autorização + PKCE; sem chave de API em arquivo). O acesso e a renovação ficam guardados em
// "secrets" no servidor e nunca saem pelas rotas.
// O painel só chama ferramentas de LEITURA (lista positiva abaixo). As ferramentas da VTurb que alteram a conta
// (testes A/B, configuração do player, uploads, pastas) não são chamadas daqui.
const crypto = require('node:crypto');
const config = require('../config');
const store = require('../db');
const { McpClient } = require('../mcp/client');
const { HttpError, redact } = require('../util');

const MCP_URL = process.env.VTURB_MCP_URL || 'https://mcp.vturb.com/mcp';
const AUTH_BASE = process.env.VTURB_AUTH_URL || 'https://api.vturb.com';
const SECRET = 'vturb.mcp';
const READ_TOOLS = ['list_companies', 'list_players', 'leaderboard', 'get_player_stats', 'list_ab_tests', 'get_ab_test', 'list_videos', 'get_video', 'get_video_import', 'list_files', 'get_file', 'list_folders'];
const PENDING_MS = 10 * 60000;

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const now = () => Date.now();

function load() { try { const v = JSON.parse(store.getSecret(SECRET) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } }
function save(v) { store.setSecret(SECRET, JSON.stringify(v)); }
const connected = () => { const s = load(); return !!(s.refresh_token || (s.access_token && s.expires_at > now())); };

let metaCache = null;
async function metadata() {
  if (metaCache) return metaCache;
  const r = await fetch(`${AUTH_BASE}/.well-known/oauth-authorization-server`, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new HttpError(502, `A VTurb não respondeu os dados de login (HTTP ${r.status}).`);
  const m = await r.json();
  for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) {
    let u; try { u = new URL(m[k]); } catch { u = null; }
    if (!u || u.origin !== new URL(AUTH_BASE).origin) throw new HttpError(502, 'A VTurb devolveu um endereço de login inesperado.');
  }
  metaCache = m; return m;
}

async function form(url, params) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(params).toString(), signal: AbortSignal.timeout(30000) });
  let j = null; try { j = await r.json(); } catch { j = null; }
  if (!r.ok || !j || j.error) { const e = new Error(`VTurb recusou (${r.status}${j && j.error ? `: ${String(j.error).slice(0, 60)}` : ''})`); e.status = r.status; e.oauth = j && j.error; throw e; }
  return j;
}

// ---- login -----------------------------------------------------------------------------------------------------------
const pending = new Map(); // state -> { verifier, redirect, at }
const redirectUri = (origin) => `${origin}/oauth/vturb/callback`;

async function begin(origin) {
  if (!/^https:\/\//.test(origin) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) throw new HttpError(400, 'A conexão com a VTurb precisa do painel em https.');
  const m = await metadata(); const redirect = redirectUri(origin);
  let s = load();
  if (!s.client_id || s.redirect !== redirect) {
    const r = await fetch(m.registration_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, signal: AbortSignal.timeout(30000),
      body: JSON.stringify({ client_name: 'FSFY', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: 'mcp' }) });
    const j = await r.json().catch(() => null);
    // A VTurb só aceita o retorno do login para endereços de aplicativos de IA que ela conhece (Claude, Cursor, clientes
    // locais). Enquanto ela não liberar o endereço do painel, a conexão direta não é possível: não contornar.
    if (j && j.error === 'invalid_redirect_uri') throw new HttpError(409, `A VTurb ainda não aceita conexão de um painel próprio: ela recusou o endereço de retorno ${redirect}. Hoje o MCP dela só conecta aplicativos de IA (Claude, Cursor e outros). Para ligar o painel direto, peça ao suporte da VTurb para liberar esse endereço de retorno; enquanto isso, conecte o MCP da VTurb no próprio Claude.`);
    if (!r.ok || !j || !j.client_id) throw new HttpError(502, `A VTurb não registrou o painel como cliente (HTTP ${r.status}).`);
    s = { client_id: j.client_id, redirect }; save(s);
  }
  for (const [k, v] of pending) if (now() - v.at > PENDING_MS) pending.delete(k);
  if (pending.size > 20) throw new HttpError(429, 'Muitas tentativas de conexão abertas. Aguarde alguns minutos.');
  const verifier = b64url(crypto.randomBytes(48)); const state = b64url(crypto.randomBytes(24));
  pending.set(state, { verifier, redirect, at: now() });
  const q = new URLSearchParams({ response_type: 'code', client_id: s.client_id, redirect_uri: redirect, scope: 'mcp', state, code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', resource: MCP_URL });
  return { url: `${m.authorization_endpoint}?${q}` };
}

/** Volta do login: troca o código pelo acesso. O "state" é de uso único e vence em 10 minutos. */
async function finish({ code, state, error }) {
  const p = pending.get(String(state || '')); pending.delete(String(state || ''));
  if (!p || now() - p.at > PENDING_MS) throw new HttpError(400, 'Pedido de conexão vencido ou desconhecido. Comece de novo em Configurações.');
  if (error) throw new HttpError(400, 'A conexão não foi aprovada na VTurb.');
  if (!code) throw new HttpError(400, 'A VTurb não devolveu o código de acesso.');
  const m = await metadata(); const s = load();
  const t = await form(m.token_endpoint, { grant_type: 'authorization_code', code: String(code), redirect_uri: p.redirect, client_id: s.client_id, code_verifier: p.verifier, resource: MCP_URL });
  save({ ...s, access_token: t.access_token, refresh_token: t.refresh_token || null, expires_at: now() + (Number(t.expires_in) || 300) * 1000, connected_at: new Date().toISOString(), error: null });
  reset();
  try { await pickCompany(); } catch (e) { console.error('[vturb mcp] empresa:', redact(e.message)); }
  return { ok: true };
}

let refreshing = null;
async function token() {
  const s = load();
  if (s.access_token && s.expires_at - now() > 60000) return s.access_token;
  if (!s.refresh_token) throw new HttpError(409, 'O MCP da VTurb não está conectado. Conecte em Configurações.');
  if (!refreshing) {
    refreshing = (async () => {
      const m = await metadata(); const cur = load();
      try {
        const t = await form(m.token_endpoint, { grant_type: 'refresh_token', refresh_token: cur.refresh_token, client_id: cur.client_id, resource: MCP_URL });
        save({ ...cur, access_token: t.access_token, refresh_token: t.refresh_token || cur.refresh_token, expires_at: now() + (Number(t.expires_in) || 300) * 1000, error: null });
        return t.access_token;
      } catch (e) {
        // Renovação recusada de vez: o acesso foi revogado ou venceu; precisa de um novo login.
        if (e.oauth === 'invalid_grant' || e.status === 400 || e.status === 401) save({ client_id: cur.client_id, redirect: cur.redirect, company: cur.company, error: 'A VTurb encerrou o acesso. Conecte de novo.' });
        throw new HttpError(409, 'O acesso ao MCP da VTurb venceu ou foi revogado. Conecte de novo em Configurações.');
      }
    })().finally(() => { refreshing = null; });
  }
  return refreshing;
}

// ---- chamadas --------------------------------------------------------------------------------------------------------
let client = null; let bearer = '';
function reset() { client = null; bearer = ''; }
async function mcp() {
  bearer = await token();
  if (!client) client = new McpClient({ name: 'vturb', url: MCP_URL, headers: () => ({ Authorization: `Bearer ${bearer}` }), timeout: 60000 });
  return client;
}
async function withRetry(fn) {
  try { return await fn(await mcp()); } catch (e) {
    if (e && e.status === 401) { const s = load(); save({ ...s, expires_at: 0 }); reset(); return fn(await mcp()); }
    throw e;
  }
}

async function tools() {
  const list = await withRetry((c) => c.listTools());
  return list.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, read: READ_TOOLS.includes(t.name) }));
}

function unwrap(result) {
  if (result && result.structuredContent) return result.structuredContent;
  const text = ((result && result.content) || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  try { return JSON.parse(text); } catch { return text; }
}

/** Nome do parâmetro de empresa na ferramenta (a VTurb pede uma empresa em quase todas). */
function companyParam(tool) {
  const props = (tool && tool.inputSchema && tool.inputSchema.properties) || {};
  return Object.keys(props).find((k) => /compan/i.test(k)) || null;
}

async function call(name, args = {}) {
  if (!READ_TOOLS.includes(name)) throw new HttpError(403, `O painel só usa as ferramentas de leitura da VTurb (${READ_TOOLS.join(', ')}). "${name}" altera a conta e não é chamada daqui.`);
  const list = await tools(); const tool = list.find((t) => t.name === name);
  if (!tool) throw new HttpError(404, `A VTurb não oferece a ferramenta "${name}" para esta conta.`);
  const input = { ...(args && typeof args === 'object' ? args : {}) };
  const key = companyParam(tool);
  if (key && (input[key] === undefined || input[key] === null || input[key] === '')) { const c = load().company; if (c && c.id) input[key] = c.id; }
  const raw = await withRetry((c) => c.callToolRaw(name, input));
  const data = unwrap(raw);
  if (raw && raw.isError) throw new HttpError(502, `VTurb › ${name}: ${redact(typeof data === 'string' ? data : JSON.stringify(data)).slice(0, 400)}`);
  return data;
}

/** Escolhe a empresa: a que o usuário marcou, ou a única disponível. */
async function companies() {
  const data = await call('list_companies', {});
  const list = Array.isArray(data) ? data : (data && (data.companies || data.data || data.items)) || [];
  return list.map((c) => ({ id: String(c.id ?? c.company_id ?? c.uuid ?? ''), name: String(c.name ?? c.company_name ?? c.title ?? ''), actions: Array.isArray(c.actions || c.permissions || c.scopes) ? (c.actions || c.permissions || c.scopes).length : null })).filter((c) => c.id);
}
async function pickCompany(id) {
  const list = await companies(); const s = load();
  const chosen = id ? list.find((c) => c.id === String(id)) : (list.find((c) => s.company && c.id === s.company.id) || (list.length === 1 ? list[0] : null));
  if (id && !chosen) throw new HttpError(404, 'Empresa não encontrada na conta da VTurb.');
  if (chosen) save({ ...load(), company: { id: chosen.id, name: chosen.name } });
  return { companies: list, company: chosen || null };
}

async function disconnect() {
  const s = load();
  try { const m = await metadata(); if (s.refresh_token && m.revocation_endpoint) await form(m.revocation_endpoint, { token: s.refresh_token, client_id: s.client_id }).catch(() => {}); } catch { /* sem rede: apaga local mesmo assim */ }
  save({ client_id: s.client_id, redirect: s.redirect });
  reset();
  return { ok: true };
}

/** Situação, sem nenhum valor de acesso. */
function status() {
  const s = load();
  return { connected: connected(), company: s.company || null, connected_at: s.connected_at || null, error: s.error || null, url: MCP_URL, read_tools: READ_TOOLS,
    callback: config.PUBLIC_HOST ? redirectUri(`https://${config.PUBLIC_HOST}`) : null };
}

module.exports = { status, connected, begin, finish, disconnect, tools, call, companies, pickCompany, READ_TOOLS, MCP_URL, _pending: pending, _reset: () => { reset(); metaCache = null; pending.clear(); } };
