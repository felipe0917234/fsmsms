'use strict';
// Ações no Meta pedidas pelo Claude (conector MCP) ou pelo painel: pausar/ativar, orçamento e lance.
// Toda ação fica em actions_log com o valor de antes, para poder desfazer. Travas: número máximo de alvos por vez,
// mudança máxima de orçamento/lance de uma vez (sem "forcar") e nunca pausar todas as campanhas ativas sem confirmar.
const crypto = require('node:crypto');
const store = require('./db');
const directads = require('./integrations/directads');
const meta = require('./integrations/meta');
const { HttpError } = require('./util');

const LEVELS = { campanha: 'campaign', campaign: 'campaign', conjunto: 'adset', adset: 'adset', anuncio: 'ad', 'anúncio': 'ad', ad: 'ad' };
const LEVEL_PT = { campaign: 'campanha', adset: 'conjunto', ad: 'anúncio' };
const iso = () => new Date().toISOString();
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const fmt = (v) => (v === null || v === undefined ? '—' : `US$ ${Number(v).toFixed(2)}`);

function limits() {
  return {
    targets: Math.max(1, Number(store.getSetting('actions.max_targets')) || 25),
    budgetPct: Math.max(1, Number(store.getSetting('actions.max_budget_change_pct')) || 50),
    bidPct: Math.max(1, Number(store.getSetting('actions.max_bid_change_pct')) || 30),
  };
}

// ---- de quem é cada id ----------------------------------------------------------------
function accountOfCampaign(campaignId) {
  const c = store.get(`SELECT c.*, a.fb_id AS acc_fb_id, a.currency AS acc_currency, a.name AS account_name FROM da_campaigns c
                       LEFT JOIN da_accounts a ON a.id = c.account_id WHERE c.id = ?`, String(campaignId));
  return c || null;
}
function resolve(level, id) {
  id = String(id || '').trim();
  if (!/^[\w:.-]{3,40}$/.test(id)) throw new HttpError(400, `Id inválido: "${id}".`);
  if (level === 'campaign') {
    const c = accountOfCampaign(id);
    if (!c) throw new HttpError(404, `Campanha ${id} não encontrada no painel (ela precisa ter aparecido numa sincronização do DirectAds).`);
    return { level, id, name: c.name, account_id: c.account_id, campaign_id: id, adset_id: null, status: c.status, daily_budget: num(c.daily_budget), bid: null,
      fb_account_id: c.fb_account_id || c.acc_fb_id, currency: c.currency || c.acc_currency || 'USD', account_name: c.account_name };
  }
  if (level === 'adset') {
    let s = store.get('SELECT * FROM da_adsets WHERE id = ?', id);
    let campaignId = s ? s.campaign_id : null;
    if (!campaignId) { const r = store.get('SELECT rt_campaign_id FROM rt_ad_daily WHERE rt_adgroup_id = ? ORDER BY date DESC LIMIT 1', id); campaignId = r && r.rt_campaign_id; }
    const c = campaignId ? accountOfCampaign(campaignId) : null;
    if (!c) throw new HttpError(404, `Conjunto ${id} não encontrado no painel.`);
    const name = (s && s.name) || ((store.get("SELECT name FROM rt_names WHERE kind = 'adgroup' AND id = ?", id) || {}).name) || id;
    const live = store.get('SELECT status FROM meta_adsets WHERE adset_id = ?', id); // lido da Meta a cada 15 minutos: mais recente que o cadastro
    return { level, id, name, account_id: c.account_id, campaign_id: String(campaignId), adset_id: id, status: (live && live.status) || (s ? s.status : null), daily_budget: s ? num(s.daily_budget) : null,
      bid: s ? num(s.bid_amount) : null, fb_account_id: c.fb_account_id || c.acc_fb_id, currency: (s && s.currency) || c.currency || c.acc_currency || 'USD', campaign_name: c.name, account_name: c.account_name };
  }
  if (level === 'ad') {
    const seen = store.get('SELECT campaign_id, adset_id, name, own_status FROM meta_ad_review WHERE ad_id = ?', id);
    const r = store.get('SELECT rt_campaign_id, rt_adgroup_id FROM rt_ad_daily WHERE rt_ad_id = ? ORDER BY date DESC LIMIT 1', id) || (seen ? { rt_campaign_id: seen.campaign_id, rt_adgroup_id: seen.adset_id } : null);
    const c = r ? accountOfCampaign(r.rt_campaign_id) : null;
    if (!c) throw new HttpError(404, `Anúncio ${id} não encontrado no painel.`);
    const name = (store.get("SELECT name FROM rt_names WHERE kind = 'ad' AND id = ?", id) || {}).name || (seen && seen.name) || id;
    return { level, id, name, account_id: c.account_id, campaign_id: String(r.rt_campaign_id), adset_id: String(r.rt_adgroup_id || ''), status: (seen && seen.own_status) || null, daily_budget: null, bid: null,
      fb_account_id: c.fb_account_id || c.acc_fb_id, currency: c.currency || c.acc_currency || 'USD', campaign_name: c.name, account_name: c.account_name };
  }
  throw new HttpError(400, 'Nível inválido: use campanha, conjunto ou anúncio.');
}

function log(t, { origin, kind, before, after, result, error = null, reason = null, undoOf = null }) {
  const r = store.run(`INSERT INTO actions_log (at, origin, kind, level, target_id, target_name, account_id, campaign_id, adset_id, before, after, result, error, reason, undo_of)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, iso(), origin, kind, t.level, t.id, t.name, t.account_id, t.campaign_id, t.adset_id,
  before === undefined ? null : JSON.stringify(before), after === undefined ? null : JSON.stringify(after), result, error, reason ? String(reason).slice(0, 500) : null, undoOf);
  return Number(r.lastInsertRowid);
}

/**
 * Depois de pausar ou ativar, acerta o que o painel guarda da Meta para a tela mostrar na hora (a próxima leitura confirma).
 * O status efetivo só muda nos casos óbvios: pausar algo que estava veiculando e ativar algo que só estava pausado.
 */
function remember(level, id, after) {
  const eff = "CASE WHEN ? = 'PAUSED' AND {c} = 'ACTIVE' THEN 'PAUSED' WHEN ? = 'ACTIVE' AND {c} = 'PAUSED' THEN 'ACTIVE' ELSE {c} END";
  if (level === 'adset') store.run(`UPDATE meta_adsets SET status = ?, effective_status = ${eff.split('{c}').join('effective_status')} WHERE adset_id = ?`, after, after, after, id);
  if (level === 'ad') store.run(`UPDATE meta_ad_review SET own_status = ?, status = ${eff.split('{c}').join('status')} WHERE ad_id = ?`, after, after, after, id);
  // O que está dentro acompanha na hora (a leitura da Meta confirma depois): só troca entre ligado e pausado pelo pai.
  if (level === 'campaign' && after === 'PAUSED') {
    store.run("UPDATE meta_adsets SET effective_status = 'CAMPAIGN_PAUSED' WHERE campaign_id = ? AND effective_status = 'ACTIVE'", id);
    store.run("UPDATE meta_ad_review SET status = 'CAMPAIGN_PAUSED' WHERE campaign_id = ? AND status IN ('ACTIVE', 'ADSET_PAUSED')", id);
  }
  if (level === 'campaign' && after === 'ACTIVE') {
    store.run("UPDATE meta_adsets SET effective_status = 'ACTIVE' WHERE campaign_id = ? AND effective_status = 'CAMPAIGN_PAUSED' AND status = 'ACTIVE'", id);
    store.run("UPDATE meta_ad_review SET status = CASE WHEN adset_id IN (SELECT adset_id FROM meta_adsets WHERE status = 'PAUSED') THEN 'ADSET_PAUSED' ELSE 'ACTIVE' END WHERE campaign_id = ? AND status = 'CAMPAIGN_PAUSED' AND own_status = 'ACTIVE'", id);
  }
  if (level === 'adset' && after === 'PAUSED') store.run("UPDATE meta_ad_review SET status = 'ADSET_PAUSED' WHERE adset_id = ? AND status = 'ACTIVE'", id);
  if (level === 'adset' && after === 'ACTIVE') store.run("UPDATE meta_ad_review SET status = 'ACTIVE' WHERE adset_id = ? AND status = 'ADSET_PAUSED' AND own_status = 'ACTIVE'", id);
}

// ---- pausar / ativar ---------------------------------------------------------------------
async function setStatus({ level: lv, ids, action, reason, origin = 'mcp', confirmAll = false, undoOf = null }) {
  const level = LEVELS[String(lv || '').toLowerCase()];
  if (!level) throw new HttpError(400, 'Nível inválido: use campanha, conjunto ou anúncio.');
  const act = { pausar: 'pause', pause: 'pause', ativar: 'activate', activate: 'activate' }[String(action || '').toLowerCase()];
  if (!act) throw new HttpError(400, 'Ação inválida: use pausar ou ativar.');
  const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map((x) => String(x).trim()).filter(Boolean))];
  if (!list.length) throw new HttpError(400, 'Informe os ids.');
  const lim = limits();
  if (list.length > lim.targets) throw new HttpError(400, `Máximo de ${lim.targets} alvos por vez (pedido: ${list.length}).`);
  const targets = list.map((id) => resolve(level, id));
  if (level === 'campaign' && act === 'pause' && !confirmAll) {
    const active = store.all("SELECT id FROM da_campaigns WHERE status = 'ACTIVE'").map((r) => r.id);
    const left = active.filter((id) => !list.includes(id));
    if (active.length > 1 && !left.length) throw new HttpError(409, `Isso pausaria TODAS as ${active.length} campanhas ativas. Se é isso mesmo, repita com confirmar_tudo = true.`);
  }
  if (!directads.configured()) throw new HttpError(409, 'DirectAds sem chave cadastrada.');
  // Agrupa por conta (e por conjunto, no caso de anúncios): o DirectAds recebe até 50 ids da mesma conta.
  const groups = new Map();
  for (const t of targets) { const k = `${t.account_id}|${level === 'ad' ? t.adset_id : level === 'adset' ? t.campaign_id : ''}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t); }
  const results = [];
  for (const part of groups.values()) {
    const first = part[0]; const pids = part.map((t) => t.id);
    let failed = new Map(); let error = null; let via = null;
    try {
      let data;
      if (level === 'campaign') data = await directads.setCampaignStatus(first.account_id, pids, act);
      else if (level === 'adset') data = await directads.setAdsetStatus(first.account_id, first.campaign_id, pids, act);
      else data = await directads.setAdStatus(first.account_id, pids, act, { adSetId: first.adset_id || undefined, campaignId: first.campaign_id });
      via = (data && data.via) || null;
    } catch (e) {
      via = e.via || null;
      if (e.failed instanceof Map) failed = e.failed; else { error = e.message; for (const id of pids) failed.set(id, e.message); }
    }
    // O DirectAds não pôde atender e a mudança foi feita direto na Meta: fica anotado na ação.
    const direct = via === 'meta' ? 'direto na Meta (DirectAds indisponível)' : null;
    for (const t of part) {
      const after = act === 'pause' ? 'PAUSED' : 'ACTIVE';
      const err = failed.get(t.id) || null;
      // Conta bloqueada na Meta (pagamento pendente, desabilitada): a pausa fica agendada para quando a conta for liberada.
      let queued = null;
      if (err && level === 'campaign' && act === 'pause') { try { queued = require('./pause-pending').schedule(t.id, { origin, reason }); } catch { queued = null; } }
      if (!err) remember(level, t.id, after);
      const logId = log(t, { origin, kind: 'status', before: t.status, after, result: err ? 'failed' : 'ok', error: err, reason: direct && !err ? [reason, direct].filter(Boolean).join(' · ') : reason, undoOf });
      results.push({ acao_id: logId, nivel: LEVEL_PT[level], id: t.id, nome: t.name, conta: t.account_name, antes: t.status, depois: err ? t.status : after, ok: !err, erro: err || undefined, ...(direct && !err ? { obs: direct } : {}),
        ...(queued ? { agendada: true, obs: 'A conta está bloqueada na Meta e não aceita alterações. A pausa ficou agendada: o painel pausa assim que a conta for liberada. Enquanto isso a campanha aparece como pausada pela conta.' } : {}) });
    }
    if (error && /somente leitura/i.test(error)) break; // chave sem escrita: não adianta tentar as outras contas
  }
  return summary(results);
}

// ---- orçamento -------------------------------------------------------------------------------
async function setBudget({ level: lv, id, amount, reason, origin = 'mcp', force = false, undoOf = null }) {
  const level = LEVELS[String(lv || '').toLowerCase()];
  if (level !== 'campaign' && level !== 'adset') throw new HttpError(400, 'Orçamento muda em campanha (CBO) ou conjunto (ABO).');
  const value = Number(amount);
  if (!(value > 0)) throw new HttpError(400, 'Informe o novo orçamento diário em dólares (maior que zero).');
  const t = resolve(level, id);
  if (t.currency && t.currency !== 'USD') throw new HttpError(409, `A conta ${t.account_name || ''} usa ${t.currency}; por segurança o painel só altera orçamento em contas em dólar.`);
  const before = t.daily_budget;
  if (level === 'campaign' && !(before > 0)) throw new HttpError(409, `A campanha "${t.name}" não tem orçamento diário de campanha (deve ser ABO: mude no conjunto).`);
  if (level === 'adset' && !(before > 0)) throw new HttpError(409, `O conjunto "${t.name}" não tem orçamento diário próprio (a campanha deve ser CBO: mude na campanha).`);
  const lim = limits();
  if (!force && !undoOf) {
    const pct = Math.abs(value / before - 1) * 100;
    if (pct > lim.budgetPct) throw new HttpError(409, `Mudança de ${pct.toFixed(0)}% (de ${fmt(before)} para ${fmt(value)}) passa da trava de ${lim.budgetPct}% de uma vez. Faça em etapas ou repita com forcar = true.`);
    if (value > 10000) throw new HttpError(409, 'Orçamento acima de US$ 10.000/dia: repita com forcar = true se for isso mesmo.');
  }
  let err = null;
  try { await directads.setDailyBudget(level, { accountId: t.account_id, campaignId: t.campaign_id, adSetId: t.adset_id, amount: value, idempotencyKey: crypto.randomUUID() }); }
  catch (e) { err = e.message; }
  const logId = log(t, { origin, kind: 'budget', before, after: value, result: err ? 'failed' : 'ok', error: err, reason, undoOf });
  const out = { acao_id: logId, nivel: LEVEL_PT[level], id: t.id, nome: t.name, conta: t.account_name, orcamento_antes: before, orcamento_depois: err ? before : value, ok: !err };
  if (err) { const e = new HttpError(502, err); e.extra = out; throw e; }
  return out;
}

// ---- lance (bid) -------------------------------------------------------------------------------
async function setBid({ ids, amount, reason, origin = 'mcp', force = false, undoOf = null }) {
  const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map((x) => String(x).trim()).filter(Boolean))];
  if (!list.length) throw new HttpError(400, 'Informe os conjuntos.');
  const lim = limits();
  if (list.length > Math.min(10, lim.targets)) throw new HttpError(400, `Mude o lance de no máximo ${Math.min(10, lim.targets)} conjuntos por vez.`);
  const value = Number(amount);
  if (!(value > 0)) throw new HttpError(400, 'Informe o novo lance em dólares (maior que zero).');
  if (!meta.configured()) throw new HttpError(409, 'Mudar lance exige a integração direta com o Meta: cadastre o token em Configurações › Integrações › Meta (API direta).');
  const targets = list.map((id) => resolve('adset', id));
  if (!force && !undoOf) {
    for (const t of targets) {
      if (t.currency && t.currency !== 'USD') throw new HttpError(409, `A conta ${t.account_name || ''} usa ${t.currency}; por segurança o painel só altera lance em contas em dólar.`);
      if (t.bid > 0) { const pct = Math.abs(value / t.bid - 1) * 100; if (pct > lim.bidPct) throw new HttpError(409, `"${t.name}": mudança de ${pct.toFixed(0)}% no lance (de ${fmt(t.bid)} para ${fmt(value)}) passa da trava de ${lim.bidPct}%. Faça em etapas ou repita com forcar = true.`); }
      if (value > 1000) throw new HttpError(409, 'Lance acima de US$ 1.000: repita com forcar = true se for isso mesmo.');
    }
  }
  const results = [];
  for (const t of targets) {
    let before = t.bid; let err = null;
    try {
      if (!t.fb_account_id) throw new Error('não sei a conta do Facebook deste conjunto (sincronize o DirectAds).');
      try { const cur = await meta.getAdset(t.id, t.fb_account_id); if (cur && cur.bid_amount !== undefined) before = Number(cur.bid_amount) / 100; } catch { /* segue com o valor do painel */ }
      await meta.setAdsetBid(t.id, t.fb_account_id, value);
    } catch (e) { err = e.message; }
    const logId = log(t, { origin, kind: 'bid', before, after: value, result: err ? 'failed' : 'ok', error: err, reason, undoOf });
    results.push({ acao_id: logId, id: t.id, nome: t.name, campanha: t.campaign_name, lance_antes: before, lance_depois: err ? before : value, ok: !err, erro: err || undefined });
  }
  return summary(results);
}

// ---- desfazer ------------------------------------------------------------------------------------
async function undo(actionId, { origin = 'mcp' } = {}) {
  const a = store.get('SELECT * FROM actions_log WHERE id = ?', Number(actionId));
  if (!a) throw new HttpError(404, `Ação ${actionId} não encontrada.`);
  if (a.result !== 'ok') throw new HttpError(409, 'Essa ação não chegou a ser aplicada; não há o que desfazer.');
  if (a.undone_at) throw new HttpError(409, `Essa ação já foi desfeita em ${a.undone_at}.`);
  if (a.kind === 'duplicate') throw new HttpError(409, 'Duplicação não se desfaz pelo painel: a cópia nasce pausada e pode ser apagada no Gerenciador de Anúncios.');
  const before = a.before === null ? null : JSON.parse(a.before);
  let out;
  if (a.origin === 'painel-meta') {
    const result = await require('./meta-controls').undo(a);
    store.run('UPDATE actions_log SET undone_at = ?, undone_by = ? WHERE id = ?', iso(), result.acao_id, a.id);
    return { desfeita: a.id, nova_acao: result.acao_id, resultado: result };
  }
  if (a.kind === 'status') {
    const back = before === 'ACTIVE' ? 'activate' : before === 'PAUSED' ? 'pause' : JSON.parse(a.after) === 'PAUSED' ? 'activate' : 'pause';
    out = await setStatus({ level: a.level, ids: [a.target_id], action: back, reason: `desfaz a ação ${a.id}`, origin, confirmAll: true, undoOf: a.id });
    if (!out.ok) throw new HttpError(502, `Não consegui desfazer: ${out.resultados[0].erro}`);
  } else if (a.kind === 'budget') {
    if (!(before > 0)) throw new HttpError(409, 'Não sei o orçamento de antes dessa ação.');
    out = await setBudget({ level: a.level, id: a.target_id, amount: before, reason: `desfaz a ação ${a.id}`, origin, undoOf: a.id });
  } else if (a.kind === 'bid') {
    if (!(before > 0)) throw new HttpError(409, 'Não sei o lance de antes dessa ação.');
    out = await setBid({ ids: [a.target_id], amount: before, reason: `desfaz a ação ${a.id}`, origin, undoOf: a.id });
    if (!out.ok) throw new HttpError(502, `Não consegui desfazer: ${out.resultados[0].erro}`);
  } else throw new HttpError(409, 'Tipo de ação desconhecido.');
  const newId = (out.resultados ? out.resultados[0] : out).acao_id;
  store.run('UPDATE actions_log SET undone_at = ?, undone_by = ? WHERE id = ?', iso(), newId, a.id);
  return { desfeita: a.id, nova_acao: newId, resultado: out };
}

function summary(results) {
  const ok = results.filter((r) => r.ok).length;
  const queued = results.filter((r) => r.agendada).length;
  return { ok: ok === results.length, feitas: ok, falharam: results.length - ok, ...(queued ? { agendadas: queued } : {}), resultados: results };
}

const KIND_PT = { status: 'status', budget: 'orçamento', bid: 'lance', duplicate: 'duplicação' };
function recent(limit = 50) {
  return store.all('SELECT * FROM actions_log ORDER BY id DESC LIMIT ?', Math.min(500, Math.max(1, Math.round(Number(limit)) || 50))).map((a) => ({
    id: a.id, quando: a.at, origem: a.origin, tipo: KIND_PT[a.kind] || a.kind, nivel: LEVEL_PT[a.level] || a.level, alvo_id: a.target_id, alvo: a.target_name,
    antes: a.before === null ? null : JSON.parse(a.before), depois: a.after === null ? null : JSON.parse(a.after), resultado: a.result, erro: a.error, motivo: a.reason,
    desfaz: a.undo_of, desfeita_em: a.undone_at, pode_desfazer: a.result === 'ok' && !a.undone_at && !a.undo_of && a.kind !== 'duplicate',
  }));
}

module.exports = { setStatus, setBudget, setBid, undo, recent, resolve, limits, LEVELS, log, remember };
