'use strict';
// Campanha "ativa" em conta bloqueada, e pausa agendada.
//
// Motivação: conta com pagamento pendente na Meta. A campanha constava ACTIVE, mas a conta não
// veiculava, e nem o DirectAds nem a Meta aceitavam a pausa ("O status da conta de anúncios não é qualificado para
// operações de gravação"). Só que a conta saía desse estado quase todo dia, e aí a campanha voltava a gastar.
//
// 1. Enquanto a última leitura da Meta mostra a conta bloqueada, a campanha ACTIVE aparece no painel como
//    ACCOUNT_BLOCKED ("Pausada pela conta") e sai das ativas. Nada é alterado na Meta; quando a conta volta, o status
//    volta sozinho.
// 2. Pausa agendada: a pedido, o painel guarda a campanha e envia a pausa direto na Meta (só o campo status) assim que
//    a conta aceitar alterações, conferido a cada leitura do status das contas (5 minutos).
const store = require('./db');
const meta = require('./integrations/meta');
const { HttpError } = require('./util');

const KEY = 'campaign_pause.pending';
const FRESH = 6 * 3600000;      // leitura do status da conta mais velha que isso não sustenta o "bloqueada"
const RETRY = 30 * 60000;       // depois de uma falha com a conta liberada, nova tentativa a cada 30 minutos
const iso = (t = Date.now()) => new Date(t).toISOString();

const saved = () => ({ ...(store.snapshot(KEY)?.value || {}) });

/** Contas que a Meta confirmou como bloqueadas (desabilitada, pagamento pendente, análise de risco, encerramento). */
function blockedAccounts(now = Date.now()) {
  const health = require('./meta-account-health');
  const out = new Map();
  for (const r of store.all('SELECT account_id, account_status, disable_reason, checked_at, changed_at, error FROM meta_account_health WHERE account_status IS NOT NULL')) {
    const age = now - Date.parse(r.checked_at || '');
    if (r.error || !Number.isFinite(age) || age > FRESH) continue;
    const c = health.classify(r);
    if (c.blocked === true) out.set(String(r.account_id), { label: c.status_label, checked_at: r.checked_at, changed_at: r.changed_at });
  }
  return out;
}

/** Aplica o status do painel a uma campanha já lida (usado por metrics.daCampaigns). */
function decorate(c, blocked, pending) {
  const p = pending[c.id];
  if (c.status !== 'ACTIVE') return p ? { ...c, pause_pending: true } : c;
  const b = blocked.get(meta.accountId(c.fb_account_id));
  if (!b) {
    return p ? { ...c, pause_pending: true, status_reason: `Pausa agendada: a conta aceita alterações e o painel está tentando pausar.${p.last_error ? ` Última tentativa: ${p.last_error}` : ''}` } : c;
  }
  return { ...c, status: 'ACCOUNT_BLOCKED', meta_status: 'ACTIVE', status_source: 'account', status_checked_at: b.checked_at, pause_pending: !!p,
    status_reason: `Consta ativa na Meta, mas a conta está com "${b.label}": não veicula, e a Meta não aceita alterações enquanto estiver assim. ${p ? 'Pausa agendada: o painel pausa assim que a conta for liberada.' : 'Se a conta for liberada, a campanha volta a veicular.'}` };
}

const campaignOf = (id) => require('./metrics').daCampaigns().get(String(id));

/** Agenda a pausa de uma campanha ativa cuja conta está bloqueada. */
function schedule(id, { origin = 'painel', reason = null } = {}) {
  id = String(id || '').trim();
  const c = /^\d+$/.test(id) ? campaignOf(id) : null;
  if (!c) throw new HttpError(404, 'Campanha não encontrada no painel.');
  if (c.status !== 'ACCOUNT_BLOCKED') throw new HttpError(409, c.status === 'ACTIVE' ? 'A conta desta campanha aceita alterações: use Pausar.' : 'Só dá para agendar a pausa de campanha ativa em conta bloqueada.');
  const all = saved();
  if (!all[id]) all[id] = { id, name: c.name, account_name: c.account_name || null, fb_account_id: meta.accountId(c.fb_account_id), requested_at: iso(), origin, reason: reason ? String(reason).slice(0, 300) : null };
  store.snapshot(KEY, all);
  return all[id];
}

function cancel(id) {
  const all = saved(); const had = !!all[String(id)];
  if (had) { delete all[String(id)]; store.snapshot(KEY, all); }
  return { ok: true, canceled: had };
}

const list = () => Object.values(saved());

/** Tenta as pausas agendadas cuja conta já aceita alterações. Chamado depois de cada leitura do status das contas. */
async function run(now = Date.now()) {
  const all = saved(); const ids = Object.keys(all);
  if (!ids.length) return { pending: 0, paused: [] };
  const blocked = blockedAccounts(now);
  const paused = []; const failures = []; let changed = false;
  for (const id of ids) {
    const p = all[id];
    const local = store.get('SELECT c.status, c.account_id, c.name FROM da_campaigns c JOIN da_accounts a ON a.id = c.account_id WHERE c.id = ? ORDER BY a.listed DESC LIMIT 1', id);
    // Já não está ativa (pausada por fora, arquivada, excluída): nada a fazer.
    if (!local || local.status !== 'ACTIVE') { delete all[id]; changed = true; continue; }
    if (blocked.has(p.fb_account_id)) continue;
    const health = store.get('SELECT changed_at FROM meta_account_health WHERE account_id = ?', p.fb_account_id);
    const reopened = health && p.last_attempt_at && Date.parse(health.changed_at) > Date.parse(p.last_attempt_at);
    if (p.last_error && !reopened && now - Date.parse(p.last_attempt_at) < RETRY) continue;
    p.last_attempt_at = iso(now); p.attempts = (p.attempts || 0) + 1; changed = true;
    try {
      const r = await require('./meta-status').setStatus('campaign', local.account_id, [id], 'pause');
      if (r.failed.has(id)) throw new Error(r.failed.get(id));
      store.run("UPDATE da_campaigns SET status = 'PAUSED', updated_at = ? WHERE id = ?", iso(), id);
      require('./meta-catalog').updateConfirmed(id, id, { status: 'PAUSED' });
      require('./actions').log({ level: 'campaign', id, name: local.name, account_id: local.account_id, campaign_id: id, adset_id: null },
        { origin: 'agendada', kind: 'status', before: 'ACTIVE', after: 'PAUSED', result: 'ok', reason: `Pausa agendada em ${p.requested_at.slice(0, 16).replace('T', ' ')} UTC, feita direto na Meta quando a conta foi liberada${p.reason ? ` · ${p.reason}` : ''}` });
      delete all[id]; paused.push({ id, name: local.name });
    } catch (e) {
      if (!p.last_error) failures.push(p);
      p.last_error = meta.safeError(e.message).slice(0, 300);
    }
  }
  if (changed) store.snapshot(KEY, all);
  if (store.getSetting('notify.enabled')) {
    const notify = require('./notify'); const messages = [];
    for (const c of paused) messages.push({ title: 'Pausa agendada feita', body: `${c.name}: a conta foi liberada pela Meta e a campanha foi pausada.`, tag: `pause-pending-${c.id}` });
    for (const p of failures) {
      messages.push({ title: 'Pausa agendada não foi feita', body: `${p.name}: a conta aceita alterações, mas a pausa falhou (${p.last_error}). A campanha pode estar gastando.`, tag: `pause-pending-${p.id}` });
    }
    for (const m of messages) { try { await notify.deliver('alert', { ...m, url: '/#/campanhas' }); } catch { console.error('[pausa agendada] aviso no celular não enviado'); } }
  }
  return { pending: Object.keys(all).length, paused };
}

/** Avisos da tela: pausa agendada que falhou com a conta liberada (a campanha pode estar gastando). */
function alerts(now = Date.now()) {
  const blocked = blockedAccounts(now);
  return list().filter((p) => p.last_error && !blocked.has(p.fb_account_id)).map((p) => ({
    id: `pause_pending_failed_${p.id}`, level: 'danger', title: `Pausa agendada não foi feita: ${p.account_name || p.name}`,
    detail: `${p.name}: a conta aceita alterações, mas a pausa falhou (${p.last_error}). A campanha pode estar gastando; o painel tenta de novo a cada 30 minutos.`, link: '#/campanhas' }));
}

module.exports = { blockedAccounts, decorate, schedule, cancel, list, run, alerts, saved };
