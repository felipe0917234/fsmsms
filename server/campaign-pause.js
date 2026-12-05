'use strict';
// Prévia com alvos fixos; execução por conta, resultado persistido e nenhuma repetição automática de pausas.
const crypto = require('node:crypto');
const store = require('./db');
const actions = require('./actions');
const directads = require('./integrations/directads');
const { HttpError, redact } = require('./util');
const previews = new Map(); const running = new Map(); const locked = new Set();
const PREFIX = 'campaign-pause:'; const TTL = 120000;
const safe = e => redact(String(e.message || e).split(store.getSecret('directads.api_key') || '\0').join('***')).slice(0, 500);
const persist = j => store.snapshot(PREFIX + j.job_id, j);
const campaign = id => store.get(`SELECT c.id, c.name, c.account_id, c.status, a.name AS account_name
  FROM da_campaigns c LEFT JOIN da_accounts a ON a.id=c.account_id WHERE c.id=?`, id) || require('./meta-catalog').campaigns(id)[0];
function allActive(ids) {
  const active = new Set(store.all("SELECT id FROM da_campaigns WHERE status='ACTIVE'").map(c => c.id));
  for (const c of require('./meta-catalog').campaigns()) if (c.status === 'ACTIVE') active.add(c.id);
  return active.size > 1 && [...active].every(id => ids.includes(id));
}
function preview({ ids }) {
  for (const [id, p] of previews) if (p.expires <= Date.now()) previews.delete(id);
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !/^[\w:.-]{3,40}$/.test(id))) throw new HttpError(400, 'Selecione campanhas válidas.');
  const unique = [...new Set(ids)]; const max = Math.min(50, actions.limits().targets);
  if (unique.length > max) throw new HttpError(400, `Selecione até ${max} campanhas por lote (selecionadas: ${unique.length}).`);
  if (!directads.configured()) throw new HttpError(409, 'Cadastre a chave do DirectAds para pausar campanhas.');
  if (previews.size >= 100) throw new HttpError(429, 'Muitas revisões abertas. Aguarde dois minutos.');
  const rows = unique.map(id => {
    const c = campaign(id);
    const reason = !c?.account_id || !c.account_name ? 'Conta não identificada no DirectAds.' : c.status === 'PAUSED' ? 'Já está pausada.' : c.status !== 'ACTIVE' ? 'Esta campanha não está ativa.' : '';
    return { id, name: c?.name || id, account_id: c?.account_id || '', account_name: c?.account_name || '', before: c?.status || '',
      action: !reason ? 'pause' : c?.status === 'PAUSED' ? 'unchanged' : 'blocked', message: reason };
  });
  const pauseIds = rows.filter(r => r.action === 'pause').map(r => r.id);
  const preview_id = crypto.randomUUID(); const expires = Date.now() + TTL;
  const p = { preview_id, expires, rows, requires_all: allActive(pauseIds) };
  previews.set(preview_id, p);
  return { preview_id, expires_at: new Date(expires).toISOString(), rows, requires_all: p.requires_all };
}

// Só uma resposta explícita e consistente pode confirmar a pausa de cada ID.
function outcome(data, ids) {
  const uncertain = () => ids.map(id => ({ id, result: 'unverified', message: 'Resposta sem confirmação individual suficiente. Confira o status antes de tentar novamente.' }));
  if (!data || typeof data !== 'object') return uncertain();
  if (data.updated === ids.length && !data.summary && !data.errors?.length) return ids.map(id => ({ id, result: 'ok' }));
  const s = data.summary;
  if (!s || ![s.total, s.success, s.failed].every(Number.isInteger) || s.total !== ids.length || s.success < 0 || s.failed < 0 || s.success + s.failed !== ids.length) return uncertain();
  const failures = new Map();
  for (const e of Array.isArray(data.errors) ? data.errors : []) {
    const text = typeof e === 'string' ? e : JSON.stringify(e);
    const matched = ids.filter(id => new RegExp(`(^|[^\\w])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[^\\w]|$)`).test(text));
    if (matched.length !== 1) return uncertain();
    failures.set(matched[0], safe(text));
  }
  if (failures.size !== s.failed) return uncertain();
  return ids.map(id => ({ id, result: failures.has(id) ? 'failed' : 'ok', message: failures.get(id) || '' }));
}

function read(id) {
  if (!/^[a-f0-9-]{36}$/.test(String(id))) throw new HttpError(404, 'Lote não encontrado.');
  const j = running.get(id) || store.snapshot(PREFIX + id)?.value;
  if (!j) throw new HttpError(404, 'Lote não encontrado. Consulte o status das campanhas antes de repetir a pausa.');
  if (!running.has(id) && j.status === 'running') {
    j.status = 'interrupted'; j.message = 'O servidor reiniciou durante o lote. Nada foi reenviado; confira as campanhas sem confirmação.'; j.finished = Date.now();
    store.tx(() => {
      for (const r of j.rows) {
        if (r.result === 'running') {
          r.result = 'unverified'; r.message = 'Execução interrompida; confira o status no Gerenciador.';
          if (r.action_id) store.run("UPDATE actions_log SET result='unverified', error=? WHERE id=? AND result='pending'", r.message, r.action_id);
        } else if (r.result === 'pending') r.result = 'not_sent';
      }
      persist(j);
    });
  }
  return { ...j, confirmed: j.rows.filter(r => r.result === 'ok').length, total: j.rows.filter(r => r.action === 'pause').length };
}

async function run(j) {
  try {
    const groups = new Map();
    for (const r of j.rows.filter(r => r.result === 'pending')) {
      if (!groups.has(r.account_id)) groups.set(r.account_id, []);
      groups.get(r.account_id).push(r);
    }
    for (const group of groups.values()) {
      const send = [];
      for (const r of group) {
        const c = campaign(r.id);
        if (!c || c.account_id !== r.account_id || !['ACTIVE', 'PAUSED'].includes(c.status)) { r.result = 'not_sent'; r.message = 'O vínculo ou status mudou após a revisão.'; }
        else if (c.status === 'PAUSED') { r.result = 'unchanged'; r.message = 'Já está pausada.'; }
        else send.push(r);
      }
      store.tx(() => {
        for (const r of send) {
          r.result = 'running';
          r.action_id = actions.log({ level: 'campaign', id: r.id, name: r.name, account_id: r.account_id, campaign_id: r.id, adset_id: null },
            { origin: 'painel', kind: 'status', before: 'ACTIVE', after: 'PAUSED', result: 'pending', reason: `Pausa em massa ${j.job_id}` });
        }
        persist(j);
      });
      if (!send.length) continue;
      let results;
      try { results = outcome(await directads.call('pause_campaign', { adAccountId: group[0].account_id, ids: send.map(r => r.id) }), send.map(r => r.id)); }
      catch (first) {
        // DirectAds indisponível (limite de chamadas, rede, erro do servidor dele): tenta direto na Meta.
        let e = first; results = null;
        if (directads.unavailable(e)) {
          try { results = outcome((await directads.statusViaMeta('campaign', group[0].account_id, send.map(r => r.id), 'pause', e)).data, send.map(r => r.id)).map(r => ({ ...r, via: 'meta' })); }
          catch (second) { e = second; }
        }
        if (!results) results = send.map(r => ({ id: r.id, result: e.tool ? 'failed' : 'unverified', message: safe(e) }));
      }
      store.tx(() => {
        for (const r of send) {
          Object.assign(r, results.find(x => x.id === r.id));
          store.run('UPDATE actions_log SET result=?, error=? WHERE id=?', r.result, r.message || null, r.action_id);
          if (r.via === 'meta' && r.result === 'ok') store.run("UPDATE actions_log SET reason = COALESCE(reason, '') || ' · direto na Meta (DirectAds indisponível)' WHERE id=?", r.action_id);
          if (r.result === 'ok') {
            store.run("UPDATE da_campaigns SET status='PAUSED', updated_at=? WHERE id=? AND account_id=?", new Date().toISOString(), r.id, r.account_id);
            try { require('./actions').remember('campaign', r.id, 'PAUSED'); } catch { /* a leitura da Meta acerta depois */ }
            require('./meta-catalog').updateConfirmed(r.id, r.id, { status: 'PAUSED' });
          }
        }
        persist(j);
      });
      if (results.some(r => r.result === 'unverified')) throw new Error('Uma conta ficou sem confirmação. O restante não foi enviado.');
    }
    j.status = j.rows.some(r => ['failed', 'not_sent'].includes(r.result)) ? 'partial' : 'completed';
    j.message = 'Execução concluída. Veja o resultado por campanha; as pausas confirmadas pelo DirectAds permanecem aplicadas.';
  } catch (e) {
    j.status = 'partial'; j.message = safe(e);
    for (const r of j.rows) {
      if (r.result === 'pending') r.result = 'not_sent';
      if (r.result === 'running') { r.result = 'unverified'; r.message = 'Não foi possível confirmar a pausa.'; }
    }
  } finally {
    j.finished = Date.now();
    try { store.tx(() => {
      for (const r of j.rows) if (r.action_id) store.run("UPDATE actions_log SET result=?, error=? WHERE id=? AND result='pending'", r.result, r.message || null, r.action_id);
      persist(j);
    }); } finally { running.delete(j.job_id); for (const r of j.rows) locked.delete(r.id); }
  }
}

function apply({ preview_id, confirm, confirm_all }) {
  if (confirm !== true) throw new HttpError(409, 'Confirme as campanhas da revisão.');
  const existing = store.snapshot(PREFIX + String(preview_id));
  if (existing) return read(preview_id); // resposta perdida/duplo clique: consulta, nunca reenvia
  const p = previews.get(preview_id);
  if (!p || p.expires <= Date.now()) throw new HttpError(409, 'Revisão expirada. Selecione as campanhas e revise novamente.');
  const targets = p.rows.filter(r => r.action === 'pause');
  if (!targets.length) throw new HttpError(409, 'Nenhuma campanha ativa selecionada para pausar.');
  if ((p.requires_all || allActive(targets.map(r => r.id))) && confirm_all !== true) throw new HttpError(409, 'Confirme também a pausa de todas as campanhas ativas do painel.');
  if (running.size >= 4 || targets.some(r => locked.has(r.id))) throw new HttpError(409, 'Há uma pausa em andamento para essas campanhas. Aguarde o resultado.');
  for (const r of targets) { const c = campaign(r.id); if (!c || c.account_id !== r.account_id || c.status !== r.before) throw new HttpError(409, 'As campanhas mudaram após a revisão. Revise novamente antes de pausar.'); }
  const j = { job_id: preview_id, status: 'running', message: 'Pausando as campanhas selecionadas…', started: Date.now(), rows: p.rows.map(r => ({ ...r, result: r.action === 'pause' ? 'pending' : r.action })) };
  // Resultados por 30 dias; auditoria de cada pausa permanece em actions_log.
  store.run("DELETE FROM snapshots WHERE key LIKE 'campaign-pause:%' AND updated_at < ?", new Date(Date.now() - 30 * 86400000).toISOString());
  persist(j); previews.delete(preview_id); running.set(j.job_id, j);
  for (const r of targets) locked.add(r.id);
  void run(j).catch(() => {}); // read() recupera a marcação interrompida se a persistência final falhar
  return read(j.job_id);
}
module.exports = { preview, apply, read, outcome };
