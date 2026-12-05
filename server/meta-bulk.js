'use strict';
// Um lote usa a lista completa da Meta, congela a prévia e para na primeira falha.
// Não existe transação entre conjuntos: cada confirmação tem seu próprio histórico/desfazer.
const crypto = require('node:crypto');
const controls = require('./meta-controls');
const meta = require('./integrations/meta');
const actions = require('./actions');
const { HttpError } = require('./util');
const previews = new Map(); const jobs = new Map();
const TTL = 120000;
function clean() {
  for (const [id, p] of previews) if (p.expires <= Date.now()) previews.delete(id);
  for (const [id, j] of jobs) if (j.finished && j.finished < Date.now() - 3600000) jobs.delete(id);
}
const states = (adsets) => Object.fromEntries(adsets.map(s => [s.row.id, controls.fingerprint(s)]).sort(([a], [b]) => a.localeCompare(b)));
async function preview({ campaign_id, amount }) {
  clean();
  if (previews.size >= 100) throw new HttpError(429, 'Muitas prévias abertas. Aguarde dois minutos.');
  const value = controls.amountOf(amount);
  const { s, adsets } = await controls.snapshot(campaign_id);
  const limit = actions.limits().bidPct;
  const rows = adsets.map(x => {
    const d = controls.describe(x); const reason = d.bid_blocked; const same = d.bid === value;
    const percent = d.bid > 0 ? (value / d.bid - 1) * 100 : null;
    return { id: d.id, name: d.name, status: d.status, strategy: d.strategy, before: d.bid, after: value, percent,
      action: reason ? 'blocked' : same ? 'unchanged' : 'change', reason: reason || (same ? 'Já está neste valor.' : null),
      large: !reason && !same && (Math.abs(percent) > limit + 0.000001 || value > 1000) };
  });
  if (!rows.some(r => r.action === 'change')) throw new HttpError(409, 'Nenhum conjunto pode ser alterado para esse valor. Confira a estratégia, o acesso e os valores atuais.');
  const id = crypto.randomUUID(); const expires = Date.now() + TTL;
  const large = rows.some(r => r.large);
  previews.set(id, { campaign_id, amount: value, expires, large, rows, fingerprints: states(adsets) });
  return { preview_id: id, expires_at: new Date(expires).toISOString(), campaign_name: s.campaign.name, account_name: s.account.name,
    currency: s.account.currency, after: value, rows, limit, requires_override: large };
}
function read(id) {
  clean(); const j = jobs.get(id);
  if (!j) throw new HttpError(404, 'Lote indisponível ou servidor reiniciado. Confira os valores atuais e o histórico antes de tentar novamente.');
  return { job_id: id, campaign_id: j.campaign_id, status: j.status, message: j.message, rows: j.rows,
    confirmed: j.rows.filter(r => r.result === 'ok').length, total: j.rows.filter(r => r.action === 'change').length };
}
async function run(p, j) {
  try {
    await controls.withCampaignLock(p.campaign_id, async () => {
      const current = await controls.snapshot(p.campaign_id);
      if (JSON.stringify(states(current.adsets)) !== JSON.stringify(p.fingerprints)) throw new HttpError(409, 'Os conjuntos, valores ou configurações mudaram desde a prévia. Nenhuma alteração foi enviada. Prepare outra prévia.');
      j.status = 'running';
      for (const r of j.rows.filter(r => r.action === 'change')) {
        r.result = 'running';
        try {
          const result = await controls.execute({ campaign_id: p.campaign_id, level: 'adset', id: r.id, kind: 'bid', amount: p.amount, before: r.before, fingerprint: p.fingerprints[r.id] }, null, true);
          r.result = result.ok ? 'ok' : 'unverified'; r.message = result.message; r.acao_id = result.acao_id;
          if (!result.ok) throw new Error('A Meta não confirmou um dos conjuntos. O restante do lote não foi enviado.');
        } catch (e) {
          if (r.result === 'running') { r.result = 'failed'; r.message = meta.safeError(e.message); }
          throw e;
        }
      }
      j.status = 'completed'; j.message = 'Lances confirmados pela Meta. Cada conjunto está registrado no histórico.';
    });
  } catch (e) {
    j.status = j.rows.some(r => ['ok', 'unverified'].includes(r.result)) ? 'partial' : 'failed';
    j.message = `${meta.safeError(e.message)} O lote foi interrompido; confira o resultado por conjunto. Não há reenvio ou reversão automática.`;
    for (const r of j.rows) if (r.result === 'pending') r.result = 'not_sent';
  } finally { j.finished = Date.now(); }
}
function apply({ preview_id, confirm, override }) {
  clean();
  if (confirm !== true) throw new HttpError(409, 'Confirme a prévia do lote antes de aplicar.');
  const p = previews.get(preview_id);
  if (!p) throw new HttpError(409, 'Prévia expirada ou já utilizada. Prepare uma nova.');
  if (p.large && override !== true) throw new HttpError(409, 'Confirme também a alteração acima do limite de lance.');
  if ([...jobs.values()].filter(j => !j.finished).length >= 4 || jobs.size >= 100) throw new HttpError(429, 'Há muitos lotes em andamento ou recentes. Aguarde antes de aplicar.');
  previews.delete(preview_id);
  const id = crypto.randomUUID();
  const j = { campaign_id: p.campaign_id, status: 'checking', message: 'Conferindo novamente todos os conjuntos antes de enviar.',
    rows: p.rows.map(r => ({ ...r, result: r.action === 'change' ? 'pending' : r.action })) };
  jobs.set(id, j);
  // A resposta é imediata; o cliente acompanha a execução sem repetir o POST.
  void run(p, j);
  return read(id);
}

// ---- várias campanhas de uma vez (seleção do Gerenciador) ----
// Cada campanha é um lote como o de cima: lista completa de conjuntos lida da Meta, prévia congelada, releitura antes
// de enviar e parada na primeira falha DENTRO da campanha. Uma campanha que falha não impede as seguintes.
const MANY_MAX = 40; const MANY_TTL = 300000; const manyPreviews = new Map(); const manyJobs = new Map();
function cleanMany() {
  for (const [id, p] of manyPreviews) if (p.expires <= Date.now()) manyPreviews.delete(id);
  for (const [id, j] of manyJobs) if (j.finished && j.finished < Date.now() - 3600000) manyJobs.delete(id);
}
function plan(adsets, value, limit) {
  return adsets.map(x => {
    const d = controls.describe(x); const reason = d.bid_blocked; const same = d.bid === value;
    const percent = d.bid > 0 ? (value / d.bid - 1) * 100 : null;
    return { id: d.id, name: d.name, status: d.status, strategy: d.strategy, before: d.bid, after: value, percent,
      action: reason ? 'blocked' : same ? 'unchanged' : 'change', reason: reason || (same ? 'Já está neste valor.' : null),
      large: !reason && !same && (Math.abs(percent) > limit + 0.000001 || value > 1000) };
  });
}
async function pool(items, size, fn) { let i = 0; await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k]); } })); }
// Orçamento: uma linha por campanha (o orçamento diário da própria campanha, CBO). Campanha com orçamento nos conjuntos
// (ABO) ou vitalício fica de fora, com o motivo: dar o mesmo valor a cada conjunto multiplicaria o gasto.
function planBudget(s, value, limit) {
  const d = controls.describe(s); const reason = d.budget_blocked; const same = d.daily_budget === value;
  const percent = d.daily_budget > 0 ? (value / d.daily_budget - 1) * 100 : null;
  return [{ id: d.id, name: d.name, level: 'campaign', status: d.status, strategy: d.strategy, before: d.daily_budget, after: value, percent,
    action: reason ? 'blocked' : same ? 'unchanged' : 'change', reason: reason || (same ? 'Já está neste valor.' : null),
    large: !reason && !same && (Math.abs(percent) > limit + 0.000001 || value > 10000) }];
}
async function previewMany({ campaign_ids, amount, kind = 'bid' }) {
  cleanMany();
  if (!['bid', 'budget'].includes(kind)) throw new HttpError(400, 'Alteração inválida.');
  const budget = kind === 'budget';
  if (manyPreviews.size >= 50) throw new HttpError(429, 'Muitas prévias abertas. Aguarde alguns minutos.');
  const value = controls.amountOf(amount);
  const ids = [...new Set((Array.isArray(campaign_ids) ? campaign_ids : []).map(x => String(x || '').trim()).filter(Boolean))];
  if (!ids.length) throw new HttpError(400, 'Selecione ao menos uma campanha.');
  if (ids.length > MANY_MAX) throw new HttpError(400, `Até ${MANY_MAX} campanhas por vez.`);
  const limit = budget ? actions.limits().budgetPct : actions.limits().bidPct;
  const campaigns = ids.map(id => ({ campaign_id: id, name: `ID ${id}`, account_name: '', currency: 'USD', rows: [], fingerprints: null, error: null }));
  await pool(campaigns, 3, async (c) => {
    if (!/^\d+$/.test(c.campaign_id)) { c.error = `Só campanhas da Meta aceitam alteração de ${budget ? 'orçamento' : 'lance'} por aqui.`; return; }
    try {
      const { s, adsets } = await controls.snapshot(c.campaign_id);
      c.name = s.campaign.name; c.account_name = s.account.name; c.currency = s.account.currency;
      if (budget) { c.rows = planBudget(s, value, limit); c.fingerprints = { [c.campaign_id]: controls.fingerprint(s) }; if (c.rows[0].action === 'blocked') c.error = c.rows[0].reason; return; }
      c.rows = plan(adsets, value, limit); c.fingerprints = states(adsets);
      if (!c.rows.length) c.error = 'A Meta não devolveu conjuntos nesta campanha.';
      else if (!c.rows.some(r => r.action !== 'blocked')) c.error = c.rows[0].reason || 'Nenhum conjunto aceita limite de lance.';
    } catch (e) { c.error = meta.safeError(e.message); }
  });
  const changes = campaigns.reduce((n, c) => n + (c.error ? 0 : c.rows.filter(r => r.action === 'change').length), 0);
  if (!changes) { const why = [...new Set(campaigns.map(c => c.error).filter(Boolean))]; throw new HttpError(409, why.length === 1 ? (campaigns.length === 1 ? why[0] : `Nenhuma das campanhas marcadas pode ser alterada: ${why[0]}`) : `${budget ? 'Nenhuma das campanhas marcadas' : 'Nenhum conjunto das campanhas marcadas'} pode ser alterad${budget ? 'a' : 'o'} para esse valor.${why.length ? ` Motivos: ${why.slice(0, 3).join(' · ')}` : (budget ? ' Todas já estão nele.' : ' Todos já estão nele.')}`); }
  const large = campaigns.some(c => !c.error && c.rows.some(r => r.large));
  const id = crypto.randomUUID(); const expires = Date.now() + MANY_TTL;
  manyPreviews.set(id, { kind, amount: value, expires, large, campaigns });
  return { kind, preview_id: id, expires_at: new Date(expires).toISOString(), after: value, limit, requires_override: large, changes,
    campaigns: campaigns.map(({ fingerprints, ...c }) => c) };
}
const countOf = (rows, result) => rows.filter(r => r.result === result).length;
function readMany(id) {
  cleanMany(); const j = manyJobs.get(id);
  if (!j) throw new HttpError(404, 'Lote indisponível ou servidor reiniciado. Confira os valores atuais e o histórico antes de tentar novamente.');
  const all = j.campaigns.flatMap(c => c.rows);
  return { job_id: id, kind: j.kind, status: j.status, message: j.message, after: j.amount, campaigns: j.campaigns,
    confirmed: countOf(all, 'ok'), total: all.filter(r => r.action === 'change').length };
}
// Limite de chamadas da Meta: a campanha espera e tenta de novo (o que a Meta recusou por limite não foi alterado).
const limitWaits = () => String(process.env.META_LIMIT_WAITS || '45000,90000,180000').split(',').map(Number).filter(n => n >= 0);
const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));
async function runMany(j) {
  j.status = 'running';
  for (const c of j.campaigns) {
    if (c.status !== 'pending') continue;
    c.status = 'running';
    const waits = limitWaits();
    for (let attempt = 0; ; attempt++) {
    try {
      await controls.withCampaignLock(c.campaign_id, async () => {
        // lance: confere todos os conjuntos de uma vez antes do primeiro envio; orçamento: é uma linha só, e o envio confere a impressão digital dela
        if (j.kind !== 'budget' && !c.rows.some(r => r.result === 'ok')) {
          const current = await controls.snapshot(c.campaign_id);
          if (JSON.stringify(states(current.adsets)) !== JSON.stringify(c.fingerprints)) throw new HttpError(409, 'Os conjuntos, valores ou configurações mudaram desde a prévia. Nada foi enviado nesta campanha.');
        }
        for (const r of c.rows.filter(r => r.action === 'change' && r.result !== 'ok')) {
          r.result = 'running';
          try {
            const result = await controls.execute({ campaign_id: c.campaign_id, level: r.level || 'adset', id: r.id, kind: j.kind, amount: j.amount, before: r.before, fingerprint: c.fingerprints[r.id] }, null, true);
            r.result = result.ok ? 'ok' : 'unverified'; r.message = result.message; r.acao_id = result.acao_id;
            if (!result.ok) throw new Error(j.kind === 'budget' ? 'A Meta não confirmou o orçamento desta campanha.' : 'A Meta não confirmou um dos conjuntos. O restante desta campanha não foi enviado.');
          } catch (e) { if (r.result === 'running') { r.result = 'failed'; r.message = meta.safeError(e.message); } throw e; }
        }
      });
      c.status = 'completed'; c.message = null; break;
    } catch (e) {
      // só repete quando nada ficou incerto: linha que falhou por limite volta para a fila, as confirmadas ficam como estão
      if (meta.isLimit(e) && !e.uncertain && attempt < waits.length && !c.rows.some(r => r.result === 'unverified')) {
        for (const r of c.rows) if (r.result === 'failed' || r.result === 'running') { r.result = 'pending'; r.message = null; }
        c.status = 'waiting'; c.message = `A Meta limitou as chamadas. Nova tentativa em ${Math.round(waits[attempt] / 1000)} s (${attempt + 1} de ${waits.length}).`;
        await pause(waits[attempt]); c.status = 'running'; c.message = null; continue;
      }
      c.status = c.rows.some(r => ['ok', 'unverified'].includes(r.result)) ? 'partial' : 'failed';
      c.message = meta.isLimit(e) && !e.limited ? `A Meta limitou as chamadas do painel (${meta.safeError(e.message)}). O que não aparece como confirmado não foi alterado; tente de novo em alguns minutos.` : meta.safeError(e.message);
      for (const r of c.rows) if (r.result === 'pending') r.result = 'not_sent';
      break;
    }
    }
  }
  const sent = j.campaigns.filter(c => c.status !== 'skipped'); const bad = sent.filter(c => c.status !== 'completed').length;
  j.status = !bad ? 'completed' : bad === sent.length && !sent.some(c => c.status === 'partial') ? 'failed' : 'partial';
  j.message = !bad ? (j.kind === 'budget' ? 'Orçamentos confirmados pela Meta. Cada campanha está registrada no histórico.' : 'Lances confirmados pela Meta. Cada conjunto está registrado no histórico.') : `${bad} de ${sent.length} campanha(s) não foram concluídas; veja o motivo em cada uma. Não há reenvio nem reversão automática.`;
  j.finished = Date.now();
}
function applyMany({ preview_id, confirm, override }) {
  cleanMany();
  if (confirm !== true) throw new HttpError(409, 'Confirme a prévia do lote antes de aplicar.');
  const p = manyPreviews.get(preview_id);
  if (!p) throw new HttpError(409, 'Prévia expirada ou já utilizada. Prepare uma nova.');
  if (p.large && override !== true) throw new HttpError(409, 'Confirme também a alteração acima do limite.');
  if ([...manyJobs.values()].some(j => !j.finished)) throw new HttpError(429, 'Já há um lote de várias campanhas em andamento. Aguarde terminar.');
  manyPreviews.delete(preview_id);
  const id = crypto.randomUUID();
  const j = { kind: p.kind, amount: p.amount, status: 'checking', message: 'Conferindo novamente cada campanha antes de enviar.', campaigns: p.campaigns.map(c => {
    const go = !c.error && c.rows.some(r => r.action === 'change');
    return { ...c, status: go ? 'pending' : 'skipped', message: c.error || (go ? null : 'Nada a alterar nesta campanha.'), rows: c.rows.map(r => ({ ...r, result: go && r.action === 'change' ? 'pending' : r.action })) };
  }) };
  manyJobs.set(id, j);
  void runMany(j).catch((e) => { j.status = 'failed'; j.message = meta.safeError(e.message); j.finished = Date.now(); });
  return readMany(id);
}
module.exports = { preview, apply, read, previewMany, applyMany, readMany };
