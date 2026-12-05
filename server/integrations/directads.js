'use strict';
// DirectAds — 100% via MCP (https://app.directads.ai/mcp, Authorization: Bearer dca_...).
// Dados do lado do Meta: contas de anúncio, gasto ao vivo, campanhas, orçamento, status.
const config = require('../config');
const store = require('../db');
const panelTz = require('../timezone');
const { McpClient } = require('../mcp/client');
const quota = require('./directads-quota');
const { num, dateInTz, addDays, zonedToUtc, safeTz, HttpError } = require('../util');

const apiKey = () => store.getSecret('directads.api_key');
const configured = () => !!apiKey();

let client = null; let clientKey = null;
function mcp() {
  const key = apiKey();
  if (!client || clientKey !== key) {
    clientKey = key;
    client = new McpClient({ name: 'directads', url: config.DIRECTADS_MCP, headers: () => ({ Authorization: `Bearer ${apiKey()}` }), timeout: 90000 });
    // Toda chamada de ferramenta conta para o limite diário da chave, venha da rotina, de uma ação ou do console MCP.
    const raw = client.callToolRaw.bind(client);
    client.callToolRaw = (name, args) => { quota.count(); return raw(name, args); };
  }
  return client;
}

/**
 * As tools do DirectAds devolvem { requestId, data }.
 * kind: 'action' (pedido do usuário; padrão) ou 'sync' (rotina, que para antes de gastar a reserva das ações).
 * Enquanto o DirectAds estiver recusando por limite, nada é chamado: insistir só prolonga o bloqueio.
 */
async function call(tool, args = {}, kind = 'action') {
  if (!configured()) throw new Error('DirectAds: chave MCP não configurada (Configurações › Integrações).');
  quota.check(kind);
  let r;
  try { r = await mcp().callTool(tool, args); } catch (e) { if (quota.isLimit(e)) throw quota.refused(e); throw e; }
  finally { if (kind !== 'sync') quota.save(); } // ação do usuário: a contagem não espera a próxima rodada para ser gravada
  return r && typeof r === 'object' && 'data' in r ? r.data : r;
}
const read = (tool, args) => call(tool, args, 'sync');
/** Erro que encerra a rodada: o DirectAds bloqueou a chave ou o painel está poupando chamadas. */
const halts = (e) => !!(e && (e.limited || e.budget));

// Conta que falha sempre (cadastro repetido, conta desabilitada) não é perguntada de novo a cada rodada: a espera
// dobra a cada falha seguida. Sem isso, 15 contas quebradas gastavam cerca de 2.000 chamadas por dia.
const trouble = new Map(); // chave -> { n, until }
const resting = (key) => ((trouble.get(key) || {}).until || 0) > Date.now();
const failed = (key, baseMs, maxMs) => { const n = ((trouble.get(key) || {}).n || 0) + 1; trouble.set(key, { n, until: Date.now() + Math.min(maxMs, baseMs * 2 ** (n - 1)) }); };
const worked = (key) => trouble.delete(key);

const actionValue = (actions, ...types) => {
  if (!Array.isArray(actions)) return 0;
  for (const t of types) { const a = actions.find((x) => x.actionType === t); if (a) return Math.round(num(a.value)); }
  return 0;
};

async function syncAccounts() {
  const now = new Date().toISOString();
  const list = await read('list_ad_accounts');
  const rows = (Array.isArray(list) ? list : []).map((a) => ({
    id: a.id, fb_id: a.facebookAdAccountId || '', name: a.effectiveNickname || a.nickname || a.name || '', business: a.businessName || '',
    currency: a.currency || 'USD', timezone: a.timezone || 'UTC', status: a.accountStatus || '', enabled: a.isEnabled ? 1 : 0,
    payment_state: a.paymentMethodState || '', has_payment: a.hasPaymentMethod ? 1 : 0, spend_cap: num(a.spendCap), amount_spent: num(a.amountSpent),
    balance: num(a.balance), archived: a.isArchived ? 1 : 0, parent: a.parentAccount ? (a.parentAccount.name || '') : '', last_sync_at: a.lastSyncAt || '',
    listed: 1, updated_at: now,
  }));
  store.tx(() => {
    store.run('UPDATE da_accounts SET listed = 0');
    store.upsert('da_accounts', rows);
  });
  return rows;
}

function minutesSinceMidnight(date, tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
    return Number(parts.find((p) => p.type === 'hour').value) * 60 + Number(parts.find((p) => p.type === 'minute').value);
  } catch { return 720; }
}

async function syncDailySpend(accounts) {
  const now = new Date();
  const data = await read('get_daily_spend');
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const rows = []; const active = [];
  for (const [id, v] of Object.entries(data || {})) {
    const tz = safeTz(byId.get(id) && byId.get(id).timezone);
    const today = dateInTz(now, tz);
    const st = num(v.spendToday); const sy = num(v.spendYesterday);
    // Logo depois da meia-noite da conta o DirectAds ainda devolve o "hoje" de ontem (cache de alguns minutos).
    // Nessa primeira hora não gravamos, para não carimbar o gasto de ontem na data de hoje.
    if (minutesSinceMidnight(now, tz) < 60) continue;
    rows.push({ account_id: id, date: today, spend: st, updated_at: now.toISOString() });
    rows.push({ account_id: id, date: addDays(today, -1), spend: sy, updated_at: now.toISOString() });
    if (st > 0 || sy > 0) active.push({ id, today, tz, spendToday: st, spendYesterday: sy });
  }
  store.upsert('da_account_daily', rows);
  // O resumo por conta do DirectAds é uma foto tirada de tempos em tempos: uma conta que começou a gastar há pouco
  // ainda aparece zerada nele. Contas com campanhas recebendo cliques no RedTrack (ontem/hoje) também contam como ativas.
  const have = new Set(active.map((a) => a.id));
  const since = addDays(dateInTz(now, panelTz.current()), -1);
  for (const r of store.all(`SELECT DISTINCT c.account_id AS id FROM rt_hourly h JOIN da_campaigns c ON c.id = h.rt_campaign_id
                             WHERE h.date >= ? AND h.clicks > 0 AND c.account_id IS NOT NULL`, since)) {
    if (have.has(r.id) || !byId.has(r.id)) continue;
    const tz = safeTz(byId.get(r.id).timezone);
    if (minutesSinceMidnight(now, tz) < 60) continue;
    active.push({ id: r.id, today: dateInTz(now, tz), tz, spendToday: 0, spendYesterday: 0 });
  }
  return active;
}

function campaignRows(items, accountId, date, nowIso, final = 0) {
  const camps = []; const daily = [];
  for (const c of items || []) {
    if (!c || !c.id) continue;
    camps.push({
      id: String(c.id), account_id: accountId, fb_account_id: c.adAccountId || '', name: c.name || '', status: c.status || '', objective: c.objective || '',
      bid_strategy: c.bidStrategy || '', daily_budget: c.dailyBudget ?? null, lifetime_budget: c.lifetimeBudget ?? null, budget_remaining: c.budgetRemaining ?? null,
      // sem moeda na campanha, vale a da conta de anúncio (ver COALESCE em spend.js)
      start_time: c.startTime || '', created_time: c.createdTime || '', updated_time: c.updatedTime || '', currency: c.currency || null, updated_at: nowIso,
    });
    const i = c.insights;
    if (i && date) {
      daily.push({
        campaign_id: String(c.id), date, spend: num(i.spend), impressions: Math.round(num(i.impressions)), clicks: Math.round(num(i.clicks)),
        link_clicks: Math.round(num(i.inlineLinkClicks)), lpv: actionValue(i.actions, 'landing_page_view', 'omni_landing_page_view'),
        ic: actionValue(i.actions, 'initiate_checkout', 'offsite_conversion.fb_pixel_initiate_checkout', 'omni_initiated_checkout'),
        purchases: actionValue(i.actions, 'omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'),
        reach: Math.round(num(i.reach)), updated_at: nowIso, final,
      });
    }
  }
  return { camps, daily };
}

/** Falta o dia fechado `date` de alguma campanha da conta que tinha leitura parcial naquele dia? */
function needsClosedDay(accountId, date) {
  return !!store.get(`SELECT 1 AS x FROM da_campaign_daily d JOIN da_campaigns c ON c.id = d.campaign_id
                      WHERE c.account_id = ? AND d.date = ? AND d.final = 0 AND d.spend > 0 LIMIT 1`, accountId, date);
}

/** O dia fechado `date` da conta já foi lido depois de o número assentar (6 h após a meia-noite da conta)? */
function settled(accountId, date, tz) {
  const r = store.get(`SELECT MIN(d.updated_at) AS t, COUNT(*) AS n FROM da_campaign_daily d JOIN da_campaigns c ON c.id = d.campaign_id
                       WHERE c.account_id = ? AND d.date = ? AND d.final = 1`, accountId, date);
  if (!r || !r.n || !r.t) return false;
  const end = zonedToUtc(addDays(date, 1), 0, safeTz(tz)).getTime();
  return Date.parse(r.t) >= end + 6 * 3600 * 1000;
}

const lastFull = new Map(); // account_id -> timestamp da última varredura de campanhas sem gasto

async function syncCampaigns(accounts, active) {
  const nowIso = new Date().toISOString();
  let n = 0; const errors = []; let halt = null;
  const activeIds = new Set(active.map((a) => a.id));
  for (const a of active) {
    if (halt) break;
    // "yesterday" = dia da conta já fechado (valor definitivo); "today" = parcial, cresce a cada sincronização.
    for (const [preset, date, spend, final] of [['today', a.today, a.spendToday, 0], ['yesterday', addDays(a.today, -1), a.spendYesterday, 1]]) {
      // "hoje" é sempre lido (o resumo por conta pode estar atrasado e ainda dizer zero); "ontem" só se houve gasto
      // ou se ainda não temos o dia fechado dessa conta.
      if (final && !(spend > 0) && !needsClosedDay(a.id, date)) continue;
      // O dia fechado só precisa ser relido enquanto o Meta ainda pode ajustar o número (até 6 h depois da virada do dia da conta).
      if (final && settled(a.id, date, a.tz)) continue;
      const key = `a:${a.id}:${preset}`;
      if (resting(key)) continue;
      try {
        const data = await read('list_campaigns', { adAccountId: a.id, datePreset: preset, limit: 200 });
        worked(key);
        // A conta virou o dia enquanto a resposta vinha: "hoje"/"ontem" já são outros dias. Descarta; a próxima rodada acerta.
        if (dateInTz(new Date(), a.tz) !== a.today) continue;
        const items = (data && data.items) || [];
        if (items.length >= 200) errors.push(`${a.id}: a conta tem 200+ campanhas e o DirectAds lista no máximo 200 por vez — o gasto de algumas pode ficar pelo RedTrack`);
        const { camps, daily } = campaignRows(items, a.id, date, nowIso, final);
        store.tx(() => {
          store.upsert('da_campaigns', camps);
          // Um dia já fechado nunca é sobrescrito por um valor parcial.
          const keep = final ? daily : daily.filter((r) => !store.get('SELECT 1 AS x FROM da_campaign_daily WHERE campaign_id = ? AND date = ? AND final = 1', r.campaign_id, r.date));
          store.upsert('da_campaign_daily', keep);
        });
        n += daily.length;
      } catch (e) {
        if (halts(e)) { halt = e; break; }
        failed(key, 30 * 60000, 6 * 3600000);
        errors.push(`${a.id}: ${e.message}`);
      }
    }
  }
  // Contas sem gasto recente: atualiza a lista de campanhas (status/orçamento) a cada 6 h.
  for (const acc of accounts) {
    if (halt) break;
    if (activeIds.has(acc.id) || acc.archived) continue;
    if (!(acc.amount_spent > 0)) continue;
    if (Date.now() - (lastFull.get(acc.id) || 0) < 6 * 3600 * 1000) continue;
    const key = `i:${acc.id}`;
    if (resting(key)) continue;
    try {
      const data = await read('list_campaigns', { adAccountId: acc.id, datePreset: 'last_7d', limit: 200 });
      store.upsert('da_campaigns', campaignRows(data && data.items, acc.id, null, nowIso).camps);
      lastFull.set(acc.id, Date.now()); worked(key);
    } catch (e) {
      if (halts(e)) { halt = e; break; }
      failed(key, 6 * 3600000, 24 * 3600000);
      errors.push(`${acc.id}: ${e.message}`);
    }
  }
  if (halt) errors.push(halt.budget ? halt.message : `leitura interrompida: ${halt.message}`);
  return { n, errors, halt };
}

/**
 * Conjuntos de anúncios das campanhas ativas: é no conjunto que fica o lance (bid cap / cost cap) e, sem CBO, o orçamento.
 * O lance muda pouco, então cada campanha é relida no máximo 1 vez por hora e poucas por rodada (as mais atrasadas primeiro).
 */
const ADSETS_EVERY_MS = 60 * 60 * 1000; const ADSETS_PER_RUN = Number(process.env.DA_ADSETS_PER_RUN) || 8;
async function syncAdsets(active) {
  if (!active.length) return { n: 0, errors: [] };
  const seen = (store.snapshot('directads.adsets_at') || {}).value || {};
  const marks = active.map(() => '?').join(',');
  // Campanhas ativas das contas com gasto que rodaram hoje ou ontem.
  const camps = store.all(`SELECT c.id, c.account_id, c.currency, MAX(d.spend) AS spend FROM da_campaigns c JOIN da_campaign_daily d ON d.campaign_id = c.id
                           WHERE c.account_id IN (${marks}) AND c.status = 'ACTIVE' AND d.date >= ? AND d.spend > 0 GROUP BY c.id`, ...active.map((a) => a.id), addDays(dateInTz(new Date(), 'UTC'), -2));
  const due = camps.filter((c) => Date.now() - (Date.parse(seen[c.id] || '') || 0) > ADSETS_EVERY_MS)
    .sort((a, b) => (Date.parse(seen[a.id] || '') || 0) - (Date.parse(seen[b.id] || '') || 0) || b.spend - a.spend).slice(0, ADSETS_PER_RUN);
  let n = 0; const errors = [];
  for (const c of due) {
    try {
      const data = await read('list_adsets', { adAccountId: c.account_id, campaignId: c.id, datePreset: 'today', limit: 200 });
      const items = Array.isArray(data) ? data : (data && data.items) || [];
      const nowIso = new Date().toISOString();
      const rows = items.filter((x) => x && x.id).map((x) => ({
        id: String(x.id), campaign_id: String(x.campaignId || c.id), account_id: c.account_id, name: x.name || '', status: x.status || '',
        bid_amount: x.bidAmount === null || x.bidAmount === undefined ? null : num(x.bidAmount), daily_budget: x.dailyBudget ?? null, lifetime_budget: x.lifetimeBudget ?? null,
        optimization_goal: x.optimizationGoal || '', roas_floor: x.roasAverageFloor ?? null, currency: x.currency || c.currency || null, updated_at: nowIso,
      }));
      store.tx(() => {
        // Lista completa (menos de 200): o que não veio mais foi apagado no Meta.
        if (items.length < 200) store.run('DELETE FROM da_adsets WHERE campaign_id = ?', c.id);
        store.upsert('da_adsets', rows);
      });
      seen[c.id] = nowIso; n += rows.length;
    } catch (e) { if (halts(e)) break; errors.push(`conjuntos de ${c.id}: ${e.message}`); if (e.status === 429) break; }
  }
  const alive = new Set(camps.map((c) => c.id));
  for (const id of Object.keys(seen)) if (!alive.has(id) && Date.now() - Date.parse(seen[id]) > 7 * 86400000) delete seen[id];
  store.snapshot('directads.adsets_at', seen);
  return { n, errors };
}

let lastSlow = 0;
async function syncSnapshots() {
  const out = [];
  for (const [tool, key] of [['get_dashboard_stats', 'directads.dashboard']]) {
    try { store.snapshot(key, await read(tool)); out.push(tool); } catch { /* opcional */ }
  }
  if (Date.now() - lastSlow > 3600 * 1000) {
    for (const [tool, key] of [['get_plan_usage', 'directads.plan'], ['get_token_health', 'directads.tokens']]) {
      try { store.snapshot(key, await read(tool)); out.push(tool); } catch { /* opcional */ }
    }
    lastSlow = Date.now();
  }
  return out;
}

/** Por que a rotina não vai rodar agora (bloqueio do DirectAds ou economia de chamadas), ou null. */
function paused() {
  const q = quota.status();
  if (q.blocked_until) return `DirectAds: a chave atingiu o limite de ${q.limit} chamadas em 24 horas e fica bloqueada até ${q.blocked_until_brt} (horário de Brasília). A leitura volta sozinha depois disso; o gasto oficial vem da Meta e não depende dela.`;
  try { quota.check('sync'); } catch (e) { return e.message; }
  return null;
}

async function sync() {
  if (!configured()) return { skipped: true, message: 'DirectAds sem chave MCP.' };
  const wait = paused();
  if (wait) return { skipped: true, message: wait };
  let accounts; let active;
  try { accounts = await syncAccounts(); active = await syncDailySpend(accounts); }
  catch (e) { quota.save(); if (halts(e)) return { skipped: true, message: paused() || e.message }; throw e; }
  const { n, errors, halt } = await syncCampaigns(accounts, active);
  let sets = { n: 0, errors: [] };
  if (!halt) {
    try { sets = await syncAdsets(active); } catch (e) { sets.errors.push(`conjuntos: ${e.message}`); }
    errors.push(...sets.errors);
    await syncSnapshots();
  }
  quota.save();
  const q = quota.status();
  const msg = `${accounts.length} contas, ${active.length} com gasto hoje/ontem, ${n} linhas de campanha via MCP` + (sets.n ? `, ${sets.n} conjunto(s) com lance` : '')
    + ` · ${q.used_24h} de ${q.limit} chamadas em 24 h` + (errors.length ? ` · ${errors.length} erro(s): ${errors[0]}` : '');
  return { rows: accounts.length + n, message: msg, partial: errors.length > 0 };
}

// Limite de chamadas já vem com a mensagem certa (o DirectAds usa o código FORBIDDEN também para ele).
const readOnlyError = (e) => (e.limited ? e : /permiss|read.?only|somente leitura|forbidden|escopo|scope|403/i.test(e.message)
  ? new Error('A chave MCP do DirectAds cadastrada é somente leitura. Para pausar/ativar pelo painel, gere uma chave com escrita em DirectAds › Configurações › Integrações/MCP e troque em Configurações. Detalhe: ' + e.message) : e);

/**
 * O DirectAds responde "ok" mesmo quando o Meta recusa parte do lote (ex.: "A conta de anúncios não pode ser editada"):
 * o detalhe vem em summary.failed / errors. Devolve os ids que mudaram de verdade e os que falharam, com o motivo.
 */
function batchOutcome(data, ids) {
  const errors = Array.isArray(data && data.errors) ? data.errors.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))) : [];
  const failed = new Map();
  for (const e of errors) { const id = ids.find((x) => e.includes(x)); if (id) failed.set(id, e.replace(/^[^:]*:\s*/, '')); }
  const nFail = data && data.summary && Number.isFinite(Number(data.summary.failed)) ? Number(data.summary.failed) : errors.length;
  // falhou e não deu para saber qual: ninguém conta como feito (a próxima leitura do Meta mostra o estado real)
  if (nFail > failed.size) for (const id of ids) if (!failed.has(id)) failed.set(id, errors[0] || 'o Meta recusou a alteração');
  return { done: ids.filter((id) => !failed.has(id)), failed };
}
/** Erro de lote: `failed` (id -> motivo) e `done` (ids que mudaram) acompanham a mensagem. */
function batchError(what, ids, done, failed) {
  const err = new Error(`O Meta recusou ${failed.size} de ${ids.length} ${what}: ${[...failed].map(([id, why]) => `${id} — ${why}`).join(' | ')}`);
  err.failed = failed; err.done = done; err.status = 502;
  return err;
}

/**
 * O DirectAds não pôde atender (chave bloqueada pelo limite, sem rede, erro do servidor dele)? Recusa explícita do
 * DirectAds ou do Meta (permissão, conta que não pode ser editada) não entra aqui.
 */
const unavailable = (e) => !!(e && !e.failed && (e.limited || e.network || e.status === 429 || e.status >= 500));
/**
 * Reserva: muda o status direto na Meta (server/meta-status.js) e devolve no formato de lote do DirectAds.
 * Pausar/ativar é idempotente: se o DirectAds chegou a aplicar antes de cair, a Meta já mostra o status novo e nada é reenviado.
 */
async function statusViaMeta(level, accountId, ids, action, cause, scope = {}) {
  const direct = require('../meta-status');
  let r;
  try { r = await direct.setStatus(level, accountId, ids, action, scope); }
  catch (m) {
    const e = new HttpError(cause.status || 502, `${cause.message} Também não deu para fazer direto na Meta: ${m.message}`);
    e.limited = cause.limited; e.tool = cause.tool; e.network = cause.network;
    throw e;
  }
  return { ...r, data: direct.asBatch(level, ids, r) };
}
/** Tenta pelo DirectAds; se ele estiver indisponível, direto na Meta. Devolve { data, done, failed }. */
async function changeStatus(level, tool, args, accountId, ids, action, scope) {
  try { const data = await call(tool, args); return { data, ...batchOutcome(data, ids) }; }
  catch (e) { if (!unavailable(e)) throw readOnlyError(e); return statusViaMeta(level, accountId, ids, action, e, scope); }
}
const refusal = (what, ids, done, failed, data) => { const err = batchError(what, ids, done, failed); err.via = data && data.via; return err; };

/** Pausa/ativa campanhas no Meta pelo DirectAds (exige chave MCP com permissão de escrita). */
async function setCampaignStatus(accountId, ids, action) {
  const tool = action === 'activate' ? 'activate_campaign' : 'pause_campaign';
  const { data, done, failed } = await changeStatus('campaign', tool, { adAccountId: accountId, ids }, accountId, ids, action);
  const status = action === 'activate' ? 'ACTIVE' : 'PAUSED';
  for (const id of done) {
    store.run('UPDATE da_campaigns SET status = ?, updated_at = ? WHERE id = ?', status, new Date().toISOString(), id);
    require('../meta-catalog').updateConfirmed(id, id, { status });
  }
  if (failed.size) throw refusal('campanha(s)', ids, done, failed, data);
  return data;
}

/** Pausa/ativa conjuntos de anúncios de uma campanha (mesma exigência de chave com escrita). */
async function setAdsetStatus(accountId, campaignId, ids, action) {
  const tool = action === 'activate' ? 'activate_adset' : 'pause_adset';
  const { data, done, failed } = await changeStatus('adset', tool, { adAccountId: accountId, ids, ...(campaignId ? { campaignId } : {}) }, accountId, ids, action, { campaignId });
  const status = action === 'activate' ? 'ACTIVE' : 'PAUSED';
  for (const id of done) store.run('UPDATE da_adsets SET status = ?, updated_at = ? WHERE id = ?', status, new Date().toISOString(), id);
  if (failed.size) throw refusal('conjunto(s)', ids, done, failed, data);
  return data;
}

/** Pausa/ativa anúncios (mesma exigência de chave com escrita). */
async function setAdStatus(accountId, ids, action, { adSetId, campaignId } = {}) {
  const tool = action === 'activate' ? 'activate_ad' : 'pause_ad';
  const { data, done, failed } = await changeStatus('ad', tool, { adAccountId: accountId, ids, ...(adSetId ? { adSetId } : {}), ...(campaignId ? { campaignId } : {}) }, accountId, ids, action, { adSetId, campaignId });
  if (failed.size) throw refusal('anúncio(s)', ids, done, failed, data);
  return data;
}

/** Procura um campo em qualquer nível da resposta (o DirectAds às vezes embrulha em data/preview). */
function deepFind(obj, key, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 5) return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
  for (const v of Object.values(obj)) { const r = deepFind(v, key, depth + 1); if (r !== undefined) return r; }
  return undefined;
}

/**
 * Orçamento diário absoluto (na moeda da conta) de uma campanha (CBO) ou de um conjunto (ABO).
 * O DirectAds trabalha em duas etapas: sem confirmToken devolve só a prévia; repetir com o token executa.
 */
async function setDailyBudget(level, { accountId, campaignId, adSetId, amount, idempotencyKey }) {
  const cents = Math.round(Number(amount) * 100);
  if (!(cents > 0)) throw new Error('Orçamento inválido.');
  const tool = level === 'adset' ? 'update_adset_budget' : 'update_campaign_budget';
  const args = level === 'adset' ? { adAccountId: accountId, adSetId, ...(campaignId ? { campaignId } : {}), dailyBudgetCents: cents, idempotencyKey }
    : { adAccountId: accountId, campaignId, dailyBudgetCents: cents, idempotencyKey };
  let preview; let data;
  try {
    preview = await call(tool, args);
    const token = deepFind(preview, 'confirmToken');
    if (!token) throw new Error(`O DirectAds não devolveu a confirmação da mudança de orçamento: ${JSON.stringify(preview).slice(0, 300)}`);
    data = await call(tool, { ...args, confirmToken: token });
  } catch (e) { throw readOnlyError(e); }
  const failedMsg = deepFind(data, 'error') || (deepFind(data, 'success') === false ? JSON.stringify(data).slice(0, 300) : null);
  if (failedMsg) { const err = new Error(`O Meta recusou a mudança de orçamento: ${typeof failedMsg === 'string' ? failedMsg : JSON.stringify(failedMsg)}`); err.status = 502; throw err; }
  const now = new Date().toISOString();
  if (level === 'adset') store.run('UPDATE da_adsets SET daily_budget = ?, updated_at = ? WHERE id = ?', cents / 100, now, adSetId);
  else store.run('UPDATE da_campaigns SET daily_budget = ?, updated_at = ? WHERE id = ?', cents / 100, now, campaignId);
  return data;
}

async function test() {
  mcp().reset();
  const tools = await mcp().listTools({ maxAgeMs: 0 });
  const dash = await call('get_dashboard_stats');
  const total = dash && dash.accounts ? dash.accounts.total : '?';
  return { ok: true, message: `MCP DirectAds conectado: ${tools.length} ferramentas, ${total} contas de anúncio.` };
}

module.exports = { configured, sync, syncAdsets, call, mcp, setCampaignStatus, setAdsetStatus, setAdStatus, setDailyBudget, batchOutcome, test, quota, unavailable, statusViaMeta };
