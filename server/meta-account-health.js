'use strict';
// GET apenas. O horário é da observação; a API não fornece aqui a hora exata do bloqueio.
const store = require('./db');
const meta = require('./integrations/meta');
const accountScope = require('./account-scope');
const STALE_MS = 15 * 60000;
const STATUS = { 1: 'Ativa', 2: 'Desabilitada', 3: 'Pagamento pendente', 7: 'Em análise de risco', 8: 'Liquidação pendente', 9: 'Em carência', 100: 'Encerramento pendente', 101: 'Encerrada' };
// Códigos publicados pela Meta. Novos códigos permanecem explícitos, sem adivinhar o motivo.
const REASONS = { 1: 'Política de integridade de anúncios', 2: 'Análise de propriedade intelectual', 3: 'Risco relacionado ao pagamento', 4: 'Encerramento de conta cinza', 5: 'Análise de anúncios (AFC)', 6: 'Integridade da empresa (RAR)', 7: 'Encerramento permanente', 8: 'Conta de revendedor sem uso', 9: 'Conta sem uso', 10: 'Conta de anúncios guarda-chuva', 11: 'Política de integridade da BM', 12: 'Representação incorreta da conta', 13: 'Desassociação da entidade legal', 14: 'Análise CTX', 15: 'Conta comprometida' };
const safe = value => meta.safeError(String(value || '')).replace(/https?:\/\/\S+/g, '[link Meta]').replace(/<[^>]*>/g, '').slice(0, 600);
const parseChecks = value => { try { const a = JSON.parse(value || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
function known() {
  return require('./account-directory').groups().map(([a]) => ({ id: a.id, name: a.name, account_id: meta.accountId(a.fb_id) }))
    .filter(a => /^\d+$/.test(a.account_id));
}
function classify(row = {}) {
  const status = row.account_status, reason = row.disable_reason;
  const checks = parseChecks(row.checks);
  const knownStatus = Object.hasOwn(STATUS, status);
  const blocked = [2, 3, 7, 100, 101].includes(status) ? true : [1, 8, 9].includes(status) ? false : null;
  let payment = 'unknown', payment_label = 'Sem confirmação de cobrança';
  if (reason === 3) { payment = 'risk'; payment_label = 'Restrição ligada ao pagamento'; }
  else if (status === 3) { payment = 'unsettled'; payment_label = 'Pagamento não liquidado'; }
  else if (status === 8) { payment = 'pending'; payment_label = 'Liquidação pendente'; }
  else if (status === 9) { payment = 'grace'; payment_label = 'Em período de carência'; }
  else if (status === 1 && (reason === 0 || reason === null) && !checks.length && !row.checks_error) { payment = 'no_signal'; payment_label = 'Sem pendência informada'; }
  const reason_label = reason > 0 ? (REASONS[reason] || `Motivo Meta ${reason} — descrição indisponível`) : status === 3 ? 'Saldo não liquidado (UNSETTLED)' : reason === 0 ? 'Nenhum motivo adicional informado' : 'Motivo não informado pela Meta';
  const problem = blocked === true || [8, 9].includes(status) || reason > 0 || checks.length > 0 || (status !== null && status !== undefined && !knownStatus);
  const level = blocked ? 'danger' : problem ? 'warn' : 'info';
  return { status_label: STATUS[status] || (status == null ? 'Não consultada' : `Status Meta ${status}`), reason_label, blocked, problem, level, payment, payment_label, checks };
}
function decorate(row, now = Date.now()) {
  if (!row) row = {};
  const age = now - Date.parse(row.checked_at || '');
  const stale = !Number.isFinite(age) || age > STALE_MS || age < -60000;
  const confirmed = !row.error && !stale && row.account_status != null;
  return { ...row, ...classify(row), stale, confirmed,
    checks_stale: !!row.checks_error || !row.checks_at || now - Date.parse(row.checks_at) > STALE_MS,
    access: row.error ? [10, 200].includes(row.error_code) ? 'denied' : row.error_code === 190 ? 'token' : 'error' : row.checked_at ? 'ok' : 'pending' };
}
// A organização (em operação x histórica) é interna do painel e nunca substitui o status lido da Meta.
function current() {
  const rows = new Map(store.all('SELECT * FROM meta_account_health').map(r => [r.account_id, r]));
  const scopes = accountScope.byMetaId();
  return known().map(a => {
    const s = scopes.get(a.account_id);
    return { ...decorate({ account_id: a.account_id, name: a.name, ...rows.get(a.account_id) }),
      scope: s?.scope || 'operation', returning: s?.returning || null, watched: accountScope.watched(s) };
  });
}
function tally(accounts) {
  return { accounts: accounts.length,
    confirmed: accounts.filter(x => x.confirmed).length,
    active: accounts.filter(x => x.confirmed && x.account_status === 1).length,
    disabled: accounts.filter(x => x.confirmed && x.account_status === 2).length,
    blocked: accounts.filter(x => x.confirmed && x.blocked).length,
    payment_attention: accounts.filter(x => x.confirmed && ['risk','unsettled','pending','grace'].includes(x.payment)).length,
    unavailable: accounts.filter(x => !x.confirmed).length };
}
/** Os contadores do topo valem para as contas EM OPERAÇÃO; total e historical trazem o restante, identificados. */
function info() {
  const all = current(), historical = all.filter(x => x.scope === 'historical');
  return { configured: meta.configured(), interval_minutes: 5, scope: 'operation',
    ...tally(all.filter(x => x.scope !== 'historical')), total: tally(all),
    historical: { ...tally(historical), returning: historical.filter(x => x.returning).length },
    last_sync: store.snapshot('meta_accounts.last_sync')?.value || null };
}
function history(limit = 60) {
  return store.all('SELECT * FROM meta_account_health_history ORDER BY id DESC LIMIT ?', Math.min(100, Math.max(1, limit))).map(r => ({ ...r, ...classify(r) }));
}
function alerts() {
  if (!meta.configured()) return [];
  // Contas históricas ficam fora dos avisos operacionais (o diagnóstico completo fica em Contas de anúncio → Históricas),
  // salvo quando voltam a apresentar gasto ou veiculação: aí os avisos delas voltam a valer.
  const rows = current().filter(x => x.watched), out = [];
  for (const a of rows.filter(x => x.problem)) {
    out.push({ id: `meta_account_${a.account_id}_${a.occurrence || 0}`, level: a.confirmed ? a.level : 'warn',
      title: `${a.name}: ${a.confirmed ? '' : 'última situação conhecida — '}${a.status_label.toLowerCase()}`,
      detail: `${a.reason_label}. ${a.checks.map(x => x.summary || x.description || x.check_name).join(' · ')}${a.confirmed ? ' Fonte: API oficial da Meta.' : ' A consulta atual não confirmou recuperação; última leitura preservada.'}${a.checks_stale ? ' Diagnóstico adicional de entrega indisponível/desatualizado.' : ''}`,
      link: '#/contas' });
  }
  const missing = rows.filter(x => !x.confirmed);
  if (missing.length) out.push({ id: 'meta_account_coverage_operation', level: 'warn', title: `${missing.length} conta(s) em operação sem confirmação atual de status`, detail: `${missing.map(x => x.name).join(', ')}. Falha de acesso ou leitura antiga não significa conta desabilitada. Confira a coluna Consulta em Contas de anúncio.`, link: '#/contas' });
  return out;
}
function normalChecks(list) {
  if (!Array.isArray(list) || list.length > 50) throw Error('Meta: diagnóstico de entrega inválido.');
  return list.map(x => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) throw Error('Meta: diagnóstico de entrega inválido.');
    return { check_name: safe(x.check_name), summary: safe(x.summary), description: safe(x.description) };
  }).filter(x => x.check_name || x.summary || x.description).sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}
async function read(a) {
  let failure;
  for (const token of meta.tokens()) {
    try {
      const r = await meta.graph('GET', `act_${a.account_id}`, { token, params: { fields: 'id,account_status,disable_reason' } });
      if (meta.accountId(r.id) !== a.account_id || !Number.isSafeInteger(r.account_status) || r.account_status < 0 || (r.disable_reason != null && (!Number.isSafeInteger(r.disable_reason) || r.disable_reason < 0))) throw Error('Meta: resposta de status inválida.');
      let checks, checks_error = null;
      try {
        const d = await meta.graph('GET', `act_${a.account_id}`, { token, params: { fields: 'id,failed_delivery_checks' } });
        if (meta.accountId(d.id) !== a.account_id || !Object.hasOwn(d,'failed_delivery_checks')) throw Error('Meta: diagnóstico adicional não informado.');
        checks = normalChecks(d.failed_delivery_checks);
      } catch (e) { checks_error = safe(e.message); }
      return { account_status: r.account_status, disable_reason: r.disable_reason ?? null, checks, checks_error };
    } catch (e) { failure = e; }
  }
  throw failure || Error('Meta: nenhum token cadastrado.');
}
let running;
async function sync() {
  if (running) return running;
  if (!meta.configured()) return { skipped: true, message: 'Cadastre o token Meta para consultar o status das contas.' };
  running = (async () => {
    // Todas as contas continuam sendo consultadas: é assim que uma histórica com acesso recuperado reaparece.
    const accounts = known(), scopes = accountScope.byMetaId(); let ok = 0, changes = 0, diagnostics = 0;
    const op = { ok: 0, accounts: 0 }, hist = { ok: 0, accounts: 0 };
    for (const a of accounts) {
      const group = accountScope.watched(scopes.get(a.account_id)) ? op : hist; group.accounts++;
      const at = new Date().toISOString();
      try {
        const r = await read(a), checked = new Date().toISOString();
        store.tx(() => {
          const previous = store.get('SELECT * FROM meta_account_health WHERE account_id=?',a.account_id);
          const checks = r.checks === undefined ? previous?.checks || '[]' : JSON.stringify(r.checks);
          const changed = !previous?.checked_at || previous.account_status !== r.account_status || previous.disable_reason !== r.disable_reason || (r.checks !== undefined && previous.checks !== checks);
          let occurrence = previous?.occurrence || null;
          if (changed) {
            store.run('INSERT INTO meta_account_health_history(account_id,name,observed_at,kind,account_status,disable_reason,checks) VALUES(?,?,?,?,?,?,?)',a.account_id,a.name,checked,previous?.checked_at ? 'change' : 'initial',r.account_status,r.disable_reason,checks);
            occurrence = store.get('SELECT last_insert_rowid() id').id; changes++;
          }
          store.run(`INSERT OR REPLACE INTO meta_account_health(account_id,da_id,name,account_status,disable_reason,checks,checked_at,attempted_at,checks_at,checks_error,error,error_code,changed_at,occurrence) VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL,?,?)`,a.account_id,a.id,a.name,r.account_status,r.disable_reason,checks,checked,at,r.checks === undefined ? previous?.checks_at || null : checked,r.checks_error,changed ? checked : previous.changed_at,occurrence);
        });
        ok++; group.ok++; if (r.checks_error && group === op) diagnostics++;
      } catch (e) {
        store.run(`INSERT INTO meta_account_health(account_id,da_id,name,attempted_at,error,error_code) VALUES(?,?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET da_id=excluded.da_id,name=excluded.name,attempted_at=excluded.attempted_at,error=excluded.error,error_code=excluded.error_code`,a.account_id,a.id,a.name,at,safe(e.message),Number.isInteger(e.code) ? e.code : null);
      }
    }
    // "Parcial" indica pendência nas contas em operação; históricas sem acesso são informadas à parte, sem repetir aviso.
    const result = { rows: ok, accounts: accounts.length, operation: op, historical: hist, changes, diagnostics, partial: op.ok < op.accounts || diagnostics > 0,
      message: `${op.ok}/${op.accounts} contas em operação com status consultado na Meta; ${op.accounts - op.ok} sem acesso/resposta; ${diagnostics} diagnóstico(s) adicional(is) indisponível(is).${hist.accounts ? ` Históricas: ${hist.ok}/${hist.accounts} com status consultado (diagnóstico em Contas de anúncio).` : ''} Apenas leitura.` };
    store.snapshot('meta_accounts.last_sync',{at:new Date().toISOString(),...result});
    return result;
  })();
  try { return await running; } finally { running = null; }
}
module.exports = { sync, current, info, history, alerts, classify, decorate, normalChecks, configured: meta.configured };
