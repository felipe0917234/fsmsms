'use strict';
// Meta (Graph API) direto: consulta, orçamento e lance dos conjuntos.
// Tokens com permissão ads_management nas contas (usuário do sistema de cada BM, ou do perfil que administra as
// contas), cadastrados em Configurações. O token vai no cabeçalho, nunca na URL, e nunca aparece em log.
const store = require('../db');
const { redact, HttpError } = require('../util');

const GRAPH = () => (process.env.META_GRAPH || 'https://graph.facebook.com').replace(/\/$/, '');
const version = () => String(store.getSetting('meta.api_version') || 'v25.0');
const tokens = () => String(store.getSecret('meta.tokens') || '').split(/[\s,;]+/).map((t) => t.trim()).filter((t) => t.length > 20);
const configured = () => tokens().length > 0;
const safeError = (message) => redact(tokens().reduce((s, t) => s.split(t).join('***'), String(message)));

class MetaError extends HttpError {
  constructor(message, { status = 502, code = null, subcode = null } = {}) { super(status, message); this.code = code; this.subcode = subcode; }
}

async function graph(method, path, { token, params = {}, timeout = 30000 } = {}) {
  const url = new URL(`${GRAPH()}/${version()}/${String(path).replace(/^\//, '')}`);
  const init = { method, redirect: 'error', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeout) };
  if (method === 'GET') for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  else { init.headers['Content-Type'] = 'application/x-www-form-urlencoded'; init.body = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString(); }
  let res;
  try { res = await fetch(url, init); } catch (e) { const error = new MetaError(`Meta: sem resposta (${safeError(e.message)}).`); error.uncertain = method !== 'GET'; throw error; }
  let data;
  try { data = await res.json(); } catch { const error = new MetaError('Meta: resposta inválida. Consulte o valor atual antes de tentar novamente.'); error.uncertain = method !== 'GET'; throw error; }
  if (!res.ok || (data && data.error)) {
    const er = (data && data.error) || {};
    const msg = er.error_user_msg || er.message || `HTTP ${res.status}`;
    throw new MetaError(`Meta: ${safeError(msg)}`, { status: res.status === 400 || res.status === 403 ? 400 : 502, code: er.code ?? null, subcode: er.error_subcode ?? null });
  }
  return data;
}

// Qual token enxerga cada conta (cache em memória; refeito se o token falhar).
const tokenFor = new Map();
async function tokenForAccount(fbAccountId) {
  const act = `act_${String(fbAccountId).replace(/^act_/, '')}`;
  const list = tokens();
  if (!list.length) throw new MetaError('Meta: nenhum token cadastrado. Cadastre em Configurações › Integrações › Meta (API direta).', { status: 409 });
  const cached = tokenFor.get(act);
  if (cached && list.includes(cached)) return cached;
  const errors = [];
  for (const t of list) {
    try { await graph('GET', act, { token: t, params: { fields: 'id,name' } }); tokenFor.set(act, t); return t; } catch (e) { errors.push(e.message); }
  }
  throw new MetaError(`Meta: nenhum dos ${list.length} token(s) cadastrados tem acesso à conta ${act}. ${errors[0] || ''}`, { status: 409 });
}

async function getAdset(adsetId, fbAccountId) {
  const token = await tokenForAccount(fbAccountId);
  return graph('GET', adsetId, { token, params: { fields: 'id,name,status,effective_status,bid_amount,bid_strategy,daily_budget,campaign_id,account_id' } });
}

/** Lance do conjunto em unidades da moeda da conta (100 = US$ 100,00). A Graph API recebe em centavos. */
async function setAdsetBid(adsetId, fbAccountId, amount) {
  const cents = Math.round(Number(amount) * 100);
  if (!Number.isSafeInteger(cents) || !(cents > 0)) throw new MetaError('Lance inválido.', { status: 400 });
  const token = await tokenForAccount(fbAccountId);
  const r = await graph('POST', adsetId, { token, params: { bid_amount: cents } });
  if (!r || r.success !== true) throw new MetaError('Meta: a mudança de lance não foi confirmada. Consulte o valor atual.');
  store.run('UPDATE da_adsets SET bid_amount = ?, updated_at = ? WHERE id = ?', cents / 100, new Date().toISOString(), String(adsetId));
  return { success: true, bid_amount: cents / 100 };
}

const accountId = (id) => String(id || '').replace(/^act_/, '');
/** A Meta recusou por excesso de chamadas (do aplicativo, do usuário ou da conta): nada foi alterado e passa sozinho em alguns minutos. */
const LIMIT_CODES = new Set([4, 17, 32, 613]);
const isLimit = (e) => !!e && (e.limited === true || LIMIT_CODES.has(Number(e.code)) || (Number(e.code) >= 80000 && Number(e.code) <= 80014)
  || /request limit reached|too many calls|rate limit|limite de (chamadas|requisi)|n[úu]mero excessivo de chamadas/i.test(String(e.message || '')));
async function permissions(token) {
  const r = await graph('GET', 'me/permissions', { token });
  return Array.isArray(r.data) && r.data.some((p) => p.permission === 'ads_management' && p.status === 'granted');
}

// Sem cache de autorização: revogação/troca de token é percebida antes de cada operação.
async function managementContext(fbAccountId) {
  if (!configured()) throw new MetaError('Conecte o token em Configurações → Meta (API direta).', { status: 409 });
  const id = accountId(fbAccountId); const errors = []; let limit = null;
  if (!/^\d+$/.test(id)) throw new MetaError('Conta Meta não identificada. Atualize o DirectAds.', { status: 409 });
  for (const token of tokens()) {
    try {
      if (!(await permissions(token))) throw new MetaError('Token sem permissão ads_management.');
      const account = await graph('GET', `act_${id}`, { token, params: { fields: 'id,name,currency,account_status,user_tasks' } });
      if (accountId(account.id) !== id) throw new MetaError('A Meta retornou outra conta.');
      if (!Array.isArray(account.user_tasks) || !account.user_tasks.some((t) => ['ADVERTISE', 'MANAGE'].includes(t))) throw new MetaError('Usuário sem tarefa de gerenciar campanhas nesta conta. Atribua a conta ao usuário do token na BM.');
      return { token, account };
    } catch (e) { errors.push(safeError(e.message)); if (isLimit(e)) limit = e; }
  }
  // Limite de chamadas não é falta de acesso: a pergunta de permissão é que foi recusada.
  if (limit) { const e = new MetaError(`A Meta limitou as chamadas do painel por alguns minutos (${safeError(limit.message)}). Nada foi enviado; tente de novo em alguns minutos.`, { status: 429, code: limit.code }); e.limited = true; throw e; }
  throw new MetaError(`Sem acesso de gerenciamento à conta act_${id}. ${errors[0] || ''}`, { status: 409 });
}

async function test() {
  tokenFor.clear();
  if (!configured()) return { ok: false, message: 'Nenhum token cadastrado.', accounts: [] };
  const accounts = [];
  const known = store.all("SELECT fb_id, name FROM da_accounts WHERE listed = 1 AND fb_id != ''");
  for (const a of known) {
    try {
      const { account } = await managementContext(a.fb_id);
      const supported = account.currency === 'USD' && Number(account.account_status) === 1;
      accounts.push({ id: a.fb_id, name: a.name, currency: account.currency, ok: supported, message: supported ? 'Permissão e conta verificadas' : account.currency !== 'USD' ? 'Edição disponível apenas para contas USD' : 'Conta não está ativa na Meta' });
    } catch (e) { accounts.push({ id: a.fb_id, name: a.name, ok: false, message: safeError(e.message) }); }
  }
  const ready = accounts.filter((a) => a.ok).length;
  return { ok: ready > 0, accounts, message: `${ready} de ${accounts.length} conta(s) do painel com permissão para editar. A Meta também valida a estratégia e as restrições de cada campanha ao salvar. Nenhum anúncio foi alterado neste teste.` };
}

module.exports = { configured, tokens, graph, tokenForAccount, getAdset, setAdsetBid, test, MetaError, managementContext, accountId, safeError, isLimit };
