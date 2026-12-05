'use strict';
// Duplicar campanhas pela ferramenta duplicate_campaign do DirectAds (a mesma fila de duplicação da tela dele).
// A cópia leva conjuntos e anúncios, fica na mesma conta e nasce sempre PAUSADA. O painel não ativa nada.
//
// Cuidados:
// - cada cópia vai com uma chave de idempotência própria e estável: repetir o mesmo pedido (clique duplo, nova
//   tentativa depois de uma queda de rede) não cria outra cópia;
// - se a criação passar da cota de anúncios do plano do DirectAds, ele devolve só uma prévia. O custo extra só é
//   aceito quando o usuário confirma na tela (confirm_extra), nunca sozinho;
// - o formato da resposta de sucesso não está documentado: o id da cópia é procurado de forma tolerante e a resposta
//   resumida fica guardada no resultado. Sem id, a cópia aparece na próxima leitura do DirectAds.
const store = require('./db');
const directads = require('./integrations/directads');
const { HttpError, redact } = require('./util');

const PREFIX = 'campaign-duplicate:';
const MAX_TOTAL = 10; const MAX_COPIES = 5;
const running = new Set();
const safe = (v) => redact(String(v === undefined || v === null ? '' : v).split(store.getSecret('directads.api_key') || '\0').join('***'));
const brief = (data) => { try { return safe(JSON.stringify(data)).slice(0, 600); } catch { return ''; } };

/** Procura o id da campanha criada numa resposta de formato desconhecido (qualquer id numérico diferente da origem). */
function copyId(data, sourceId) {
  let found = null;
  const walk = (v, key, depth) => {
    if (found || depth > 5 || v === null || v === undefined) return;
    if (typeof v === 'string' || typeof v === 'number') {
      const s = String(v);
      if (/^\d{8,25}$/.test(s) && s !== String(sourceId) && /id$/i.test(key) && !/account|adset|ad_?id|bulk|request|page|pixel|business/i.test(key)) found = s;
      return;
    }
    if (Array.isArray(v)) { for (const x of v) walk(x, key, depth + 1); return; }
    if (typeof v === 'object') {
      // Primeiro as chaves que falam de cópia/criação; depois o resto.
      const keys = Object.keys(v).sort((a, b) => Number(/new|cop|duplic|creat|target/i.test(b)) - Number(/new|cop|duplic|creat|target/i.test(a)));
      for (const k of keys) walk(v[k], k, depth + 1);
    }
  };
  walk(data, '', 0);
  return found;
}

/** Lê a resposta do DirectAds: prévia por cota, fila de espera ou cópia criada. */
function interpret(data, sourceId) {
  const d = data && typeof data === 'object' ? data : {};
  if (d.pending === true) return { result: 'pending', bulk_id: d.bulkDuplicateId ? String(d.bulkDuplicateId) : null, message: 'A Meta pediu espera: a cópia está na fila do DirectAds e sai sozinha.' };
  const preview = d.preview || d.requiresConfirmation === true || d.needsConfirmation === true || d.confirmationRequired === true;
  if (preview && !copyId(d, sourceId)) {
    const p = d.preview && typeof d.preview === 'object' ? d.preview : d;
    return { result: 'needs_confirmation', message: safe(d.message || p.message || 'A duplicação passa da cota de anúncios do plano do DirectAds e gera custo extra.').slice(0, 400), detail: brief(p) };
  }
  if (d.success === false || d.error) return { result: 'failed', message: safe(d.error || d.message || 'O DirectAds não criou a cópia.').slice(0, 400) };
  return { result: 'created', copy_id: copyId(d, sourceId), bulk_id: d.bulkDuplicateId ? String(d.bulkDuplicateId) : null, detail: brief(d) };
}

function target(id) {
  const c = require('./metrics').daCampaigns().get(String(id));
  if (!c) return { id, name: id, blocked: 'Campanha não encontrada no painel.' };
  const base = { id: String(id), name: c.name, account_id: c.account_id, account_name: c.account_name || '' };
  if (!c.account_id) return { ...base, blocked: 'Conta não identificada no DirectAds.' };
  if (c.status === 'ACCOUNT_BLOCKED') return { ...base, blocked: 'A conta está bloqueada na Meta e não aceita criar campanhas.' };
  if (!['ACTIVE', 'PAUSED'].includes(c.status)) return { ...base, blocked: 'Só dá para duplicar campanha ativa ou pausada com status confirmado.' };
  return base;
}

/**
 * @param {{ids: string[], copies?: number, request_id: string, confirm_extra?: boolean, origin?: string}} input
 * Repetir com o mesmo request_id devolve o que já foi feito e só tenta de novo o que falhou ou ficou sem resposta.
 */
async function run({ ids, copies = 1, request_id: requestId, confirm_extra: confirmExtra = false, origin = 'painel' } = {}) {
  if (typeof requestId !== 'string' || !/^[\w-]{8,64}$/.test(requestId)) throw new HttpError(400, 'Pedido sem identificação válida.');
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string' || !/^\d{5,25}$/.test(id))) throw new HttpError(400, 'Selecione campanhas válidas.');
  const unique = [...new Set(ids)]; const n = Math.round(Number(copies));
  if (!Number.isInteger(n) || n < 1 || n > MAX_COPIES) throw new HttpError(400, `Informe de 1 a ${MAX_COPIES} cópias por campanha.`);
  if (unique.length * n > MAX_TOTAL) throw new HttpError(400, `Máximo de ${MAX_TOTAL} cópias por vez (pedido: ${unique.length * n}).`);
  if (!directads.configured()) throw new HttpError(409, 'Cadastre a chave do DirectAds para duplicar campanhas.');
  if (running.has(requestId)) throw new HttpError(409, 'Esta duplicação ainda está em andamento. Aguarde o resultado.');
  running.add(requestId);
  try {
    const saved = store.snapshot(PREFIX + requestId)?.value;
    const job = saved && JSON.stringify(saved.ids) === JSON.stringify(unique) && saved.copies === n ? saved
      : { request_id: requestId, ids: unique, copies: n, origin, created_at: new Date().toISOString(), rows: [] };
    if (saved && job !== saved) throw new HttpError(409, 'Este pedido já foi usado para outra duplicação. Abra a janela de novo.');
    if (!job.rows.length) for (const id of unique) { const t = target(id); for (let i = 1; i <= n; i++) job.rows.push({ ...t, n: i, result: t.blocked ? 'blocked' : 'waiting', message: t.blocked || '' }); }
    const actions = require('./actions');
    let stop = null;
    for (const r of job.rows) {
      if (['created', 'pending', 'blocked'].includes(r.result)) continue;
      if (stop) { if (r.result === 'waiting') { r.result = 'not_sent'; r.message = stop; } continue; }
      if (r.result === 'needs_confirmation' && !confirmExtra) { stop = 'Aguardando a confirmação do custo extra.'; continue; }
      // Chave estável por cópia; a tentativa com custo extra confirmado é outra operação e ganha outra chave.
      // O custo extra só vale depois de o DirectAds ter mostrado a prévia neste pedido e de o usuário ter aceitado.
      if (confirmExtra && job.extra_asked) r.confirmed = true;
      const key = `${requestId}-${r.id}-${r.n}${r.confirmed ? '-c' : ''}`;
      let out;
      try {
        const data = await directads.call('duplicate_campaign', { adAccountId: r.account_id, campaignId: r.id, deepCopy: true, idempotencyKey: key, ...(r.confirmed ? { confirmExtraCharge: true } : {}) });
        out = interpret(data, r.id);
      } catch (e) {
        const message = safe(e.message).slice(0, 400);
        if (e.limited) { out = { result: 'failed', message }; stop = 'O DirectAds bloqueou a chave pelo limite de chamadas; as demais não foram enviadas.'; }
        else if (e.tool || e.failed) out = { result: 'failed', message };
        else { out = { result: 'uncertain', message: `Sem resposta do DirectAds (${message}). Tentar de novo é seguro: a mesma cópia não é criada duas vezes.` }; stop = 'A anterior ficou sem resposta; as demais não foram enviadas.'; }
      }
      Object.assign(r, out);
      if (out.result === 'needs_confirmation') { job.extra_asked = true; stop = 'Aguardando a confirmação do custo extra.'; }
      if (['created', 'pending', 'failed', 'uncertain'].includes(out.result)) {
        r.action_id = actions.log({ level: 'campaign', id: r.id, name: r.name, account_id: r.account_id, campaign_id: r.id, adset_id: null },
          { origin, kind: 'duplicate', before: null, after: out.copy_id || (out.result === 'pending' ? 'na fila' : out.result === 'created' ? 'criada' : null),
            result: out.result === 'created' ? 'ok' : out.result === 'pending' ? 'pending' : out.result === 'uncertain' ? 'unverified' : 'failed',
            error: ['failed', 'uncertain'].includes(out.result) ? out.message : null, reason: `Duplicação ${requestId}, cópia ${r.n}${r.confirmed ? ' (custo extra confirmado)' : ''}` });
      }
      store.snapshot(PREFIX + requestId, job);
    }
    job.updated_at = new Date().toISOString();
    store.snapshot(PREFIX + requestId, job);
    // A cópia entra no painel pela leitura do DirectAds; adianta a próxima sem prender a resposta.
    if (job.rows.some((r) => r.result === 'created') && !process.env.NO_SCHEDULER) require('./sync').runJob('directads').catch(() => {});
    return view(job);
  } finally { running.delete(requestId); }
}

function view(job) {
  const count = (k) => job.rows.filter((r) => r.result === k).length;
  return { ok: true, request_id: job.request_id, copies: job.copies,
    summary: { total: job.rows.length, created: count('created'), pending: count('pending'), failed: count('failed') + count('blocked'), uncertain: count('uncertain'), not_sent: count('not_sent') + count('waiting'), needs_confirmation: count('needs_confirmation') },
    needs_confirmation: count('needs_confirmation') > 0,
    rows: job.rows.map((r) => ({ id: r.id, name: r.name, account_name: r.account_name, n: r.n, result: r.result, message: r.message || '', copy_id: r.copy_id || null, bulk_id: r.bulk_id || null, detail: r.detail || '' })) };
}

/** Andamento de uma duplicação que ficou na fila do DirectAds (somente leitura). */
async function progress(bulkId) {
  if (typeof bulkId !== 'string' || !/^[\w-]{1,64}$/.test(bulkId)) throw new HttpError(400, 'Identificação da fila inválida.');
  const data = await directads.call('get_bulk_duplicate_progress', { bulkDuplicateId: bulkId });
  const d = data && typeof data === 'object' ? data : {};
  const pick = (...keys) => { for (const k of keys) if (d[k] !== undefined && d[k] !== null && typeof d[k] !== 'object') return d[k]; return null; };
  return { ok: true, bulk_id: bulkId, status: pick('status', 'state'), total: pick('total', 'totalItems'), done: pick('completed', 'done', 'succeeded', 'success'), failed: pick('failed', 'errors'), detail: brief(d) };
}

module.exports = { run, progress, interpret, copyId };
