'use strict';
// Edição manual: lê a Meta, prepara uma prévia curta e relê antes de gravar.
// A prévia guarda o alvo e o valor no servidor; o cliente não pode trocá-los na confirmação.
const crypto = require('node:crypto');
const meta = require('./integrations/meta');
const actions = require('./actions');
const store = require('./db');
const { HttpError } = require('./util');
const previews = new Map();
const busy = new Set();
const TTL = 120000;
const CAMPAIGN_FIELDS = 'id,name,account_id,status,daily_budget,lifetime_budget,bid_strategy';
const ADSET_FIELDS = 'id,name,account_id,campaign_id,status,daily_budget,lifetime_budget,bid_amount,bid_strategy';
const cents = (n) => Number(n || 0);
const usd = (n) => cents(n) / 100;
const validId = (id) => { if (!/^\d{3,40}$/.test(String(id || ''))) throw new HttpError(400, 'Identificador Meta inválido.'); return String(id); };
const amountOf = (n) => {
  const value = Number(n); const minor = Math.round(value * 100);
  if (!Number.isFinite(value) || !Number.isSafeInteger(minor) || minor <= 0 || Math.abs(value * 100 - minor) > 0.000001) throw new HttpError(400, 'Informe um valor positivo com até duas casas decimais.');
  return minor / 100;
};
function identity(row, id, account, campaignId) {
  if (!row || String(row.id) !== id || meta.accountId(row.account_id) !== meta.accountId(account.id) || (campaignId && String(row.campaign_id) !== campaignId)) throw new HttpError(409, 'A conta ou campanha retornada pela Meta não corresponde ao alvo. Atualize a lista.');
}
async function load(campaignId, level = 'campaign', id = campaignId) {
  validId(campaignId); validId(id);
  if (!['campaign', 'adset'].includes(level) || (level === 'campaign' && id !== campaignId)) throw new HttpError(400, 'Alvo inválido.');
  const local = require('./meta-catalog').identityForEditor(campaignId) || actions.resolve('campaign', campaignId);
  const context = await meta.managementContext(local.fb_account_id);
  const campaign = await meta.graph('GET', campaignId, { token: context.token, params: { fields: CAMPAIGN_FIELDS } });
  identity(campaign, campaignId, context.account);
  const row = level === 'campaign' ? campaign : await meta.graph('GET', id, { token: context.token, params: { fields: ADSET_FIELDS } });
  if (level === 'adset') identity(row, id, context.account, campaignId);
  return { ...context, local, campaign, row, level };
}
function reasonFor(s, kind) {
  if (s.account.currency !== 'USD') return `A conta usa ${s.account.currency || 'moeda desconhecida'}. Edição disponível apenas para USD.`;
  if (Number(s.account.account_status) !== 1) return 'A conta não está ativa na Meta.';
  if (![s.campaign.status, s.row.status].every((v) => ['ACTIVE', 'PAUSED'].includes(v))) return 'Campanha/conjunto arquivado, excluído ou indisponível.';
  if (kind === 'budget') {
    if (cents(s.row.lifetime_budget) > 0) return 'Orçamento vitalício: ajuste pelo Gerenciador da Meta.';
    if (s.level === 'adset' && (cents(s.campaign.daily_budget) > 0 || cents(s.campaign.lifetime_budget) > 0)) return 'O orçamento é definido na campanha (CBO).';
    if (!(cents(s.row.daily_budget) > 0)) return s.level === 'campaign' ? 'Orçamento definido nos conjuntos (ABO).' : 'Este conjunto não tem orçamento diário próprio.';
  } else if (kind === 'bid') {
    if (s.level !== 'adset') return 'O lance é editado no conjunto de anúncios.';
    const strategy = s.row.bid_strategy || s.campaign.bid_strategy;
    if (!['LOWEST_COST_WITH_BID_CAP', 'COST_CAP'].includes(strategy) || !(cents(s.row.bid_amount) > 0)) return 'Este conjunto não usa bid cap/cost cap com lance definido. A estratégia não será alterada.';
  } else return 'Tipo de alteração inválido.';
  return null;
}
function describe(s) {
  return { id: String(s.row.id), name: s.row.name, level: s.level, status: s.row.status,
    daily_budget: usd(s.row.daily_budget), bid: usd(s.row.bid_amount), strategy: s.row.bid_strategy || s.campaign.bid_strategy || '',
    budget_blocked: reasonFor(s, 'budget'), bid_blocked: reasonFor(s, 'bid') };
}
function fingerprint(s) {
  return crypto.createHash('sha256').update(JSON.stringify([
    s.account.id, s.account.currency, s.account.account_status, s.campaign.id, s.campaign.status,
    cents(s.campaign.daily_budget), cents(s.campaign.lifetime_budget), s.campaign.bid_strategy || '',
    s.level, s.row.id, s.row.status, cents(s.row.daily_budget), cents(s.row.lifetime_budget), cents(s.row.bid_amount), s.row.bid_strategy || '',
  ])).digest('hex');
}
async function readAdsets(campaignId, account, token) {
  const adsets = []; let after; const seen = new Set(); const ids = new Set();
  do {
    const page = await meta.graph('GET', `${campaignId}/adsets`, { token, params: { fields: ADSET_FIELDS, limit: 100, ...(after ? { after } : {}) } });
    if (!Array.isArray(page.data)) throw new HttpError(502, 'Meta: lista de conjuntos inválida.');
    for (const row of page.data) {
      identity(row, validId(row.id), account, campaignId);
      if (ids.has(row.id)) throw new HttpError(502, 'Meta: conjunto repetido na lista. Atualize antes de editar.');
      ids.add(row.id);
      adsets.push(row);
    }
    after = page.paging?.next ? page.paging?.cursors?.after : null;
    if (page.paging?.next && (!after || seen.has(after) || adsets.length >= 1000)) throw new HttpError(502, 'Não foi possível obter a lista completa de conjuntos da Meta.');
    if (after) seen.add(after);
  } while (after);
  return adsets;
}
async function snapshot(campaignId) {
  const s = await load(campaignId);
  const rows = await readAdsets(campaignId, s.account, s.token);
  return { s, adsets: rows.map(row => ({ ...s, row, level: 'adset' })) };
}
async function inspect(campaignId) {
  const { s, adsets } = await snapshot(campaignId);
  return { campaign: describe(s), adsets: adsets.map(describe), account: { id: s.account.id, name: s.account.name, currency: s.account.currency }, checked_at: new Date().toISOString(), limits: actions.limits() };
}
function cleanPreviews() {
  for (const [id, p] of previews) if (p.expires <= Date.now()) previews.delete(id);
}
async function preview({ campaign_id, level, id, kind, amount }) {
  cleanPreviews();
  if (previews.size >= 200) throw new HttpError(429, 'Muitas prévias abertas. Aguarde dois minutos.');
  if (!['budget', 'bid'].includes(kind)) throw new HttpError(400, 'Alteração inválida.');
  const value = amountOf(amount);
  const s = await load(campaign_id, level, id); const blocked = reasonFor(s, kind);
  if (blocked) throw new HttpError(409, blocked);
  const before = usd(s.row[kind === 'bid' ? 'bid_amount' : 'daily_budget']);
  if (value === before) throw new HttpError(400, 'O novo valor é igual ao atual.');
  const percent = (value / before - 1) * 100;
  const limit = kind === 'bid' ? actions.limits().bidPct : actions.limits().budgetPct;
  const large = Math.abs(percent) > limit + 0.000001 || value > (kind === 'bid' ? 1000 : 10000);
  const previewId = crypto.randomUUID(); const expires = Date.now() + TTL;
  const p = { campaign_id, level, id, kind, amount: value, before, fingerprint: fingerprint(s), expires, large };
  previews.set(previewId, p);
  return { preview_id: previewId, expires_at: new Date(expires).toISOString(), name: s.row.name, campaign_name: s.campaign.name, account_name: s.account.name,
    level, kind, currency: s.account.currency, before, after: value, percent, limit, requires_override: large };
}
async function withCampaignLock(id, fn) {
  if (busy.has(id)) throw new HttpError(409, 'Já existe uma alteração em andamento nesta campanha.');
  busy.add(id);
  try { return await fn(); } finally { busy.delete(id); }
}
async function execute(p, undoOf = null, lockHeld = false) {
  if (!lockHeld) return withCampaignLock(p.campaign_id, () => execute(p, undoOf, true));
  let s; let t; let sent = false; let accepted = false;
  try {
    s = await load(p.campaign_id, p.level, p.id);
    if (fingerprint(s) !== p.fingerprint) throw new HttpError(409, 'O valor ou a configuração mudou na Meta desde a prévia. Reabra os ajustes e confira novamente.');
    const blocked = reasonFor(s, p.kind); if (blocked) throw new HttpError(409, blocked);
    t = { ...s.local, level: p.level, id: p.id, name: s.row.name, adset_id: p.level === 'adset' ? p.id : null };
    const field = p.kind === 'bid' ? 'bid_amount' : 'daily_budget';
    sent = true;
    const result = await meta.graph('POST', p.id, { token: s.token, params: { [field]: Math.round(p.amount * 100) } });
    if (result?.success !== true) { const e = new Error('Meta não confirmou a alteração. Confira o valor no Gerenciador antes de repetir.'); e.uncertain = true; throw e; }
    accepted = true;
    const current = await meta.graph('GET', p.id, { token: s.token, params: { fields: p.level === 'adset' ? ADSET_FIELDS : CAMPAIGN_FIELDS } });
    identity(current, p.id, s.account, p.level === 'adset' ? p.campaign_id : null);
    if (cents(current[field]) !== Math.round(p.amount * 100)) throw new Error('A Meta aceitou o pedido, mas a releitura ainda não confirmou o valor. Atualize os ajustes antes de repetir.');
    // Apenas os campos conhecidos são atualizados. O token e as respostas brutas nunca entram no histórico.
    const table = p.level === 'campaign' ? 'da_campaigns' : 'da_adsets';
    store.run(`UPDATE ${table} SET ${field} = ?, updated_at = ? WHERE id = ?`, p.amount, new Date().toISOString(), p.id);
    require('./meta-catalog').updateConfirmed(p.campaign_id, p.id, { [field]: p.amount });
    const acao_id = actions.log(t, { origin: 'painel-meta', kind: p.kind, before: p.before, after: p.amount, result: 'ok', reason: undoOf ? `desfaz a ação ${undoOf}` : 'Confirmado na dashboard', undoOf });
    return { ok: true, acao_id, before: p.before, after: p.amount, message: 'Alteração confirmada pela Meta e registrada no histórico.' };
  } catch (e) {
    const message = meta.safeError(e.message);
    if (sent && t) {
      const uncertain = accepted || !!e.uncertain;
      const acao_id = actions.log(t, { origin: 'painel-meta', kind: p.kind, before: p.before, after: p.amount, result: uncertain ? 'unverified' : 'failed', error: message, undoOf });
      if (uncertain) return { ok: false, uncertain: true, acao_id, message: `${message} Não foi feito reenvio automático.` };
    }
    throw new HttpError(e.status || 502, message);
  }
}
async function apply({ preview_id, confirm, override }) {
  if (confirm !== true) throw new HttpError(409, 'Confirme a prévia antes de aplicar.');
  cleanPreviews(); const p = previews.get(preview_id);
  if (!p) throw new HttpError(409, 'Prévia expirada ou já utilizada. Prepare uma nova.');
  if (p.large && override !== true) throw new HttpError(409, 'Confirme também a mudança acima do limite percentual.');
  previews.delete(preview_id); // consome antes de qualquer await: dois cliques não fazem dois envios
  return execute(p);
}
async function undo(a) {
  const s = await load(a.campaign_id, a.level, a.target_id);
  const field = a.kind === 'bid' ? 'bid_amount' : 'daily_budget';
  if (usd(s.row[field]) !== JSON.parse(a.after)) throw new HttpError(409, 'O valor já mudou desde esta ação. Ajuste manualmente para não sobrescrever uma alteração posterior.');
  const result = await execute({ campaign_id: a.campaign_id, level: a.level, id: a.target_id, kind: a.kind, before: usd(s.row[field]), amount: amountOf(JSON.parse(a.before)), fingerprint: fingerprint(s) }, a.id);
  if (!result.ok) throw new HttpError(502, result.message);
  return result;
}
module.exports = { inspect, preview, apply, undo, snapshot, readAdsets, fingerprint, reasonFor, describe, amountOf, execute, withCampaignLock };
