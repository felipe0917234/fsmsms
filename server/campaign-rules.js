'use strict';
// Regras do Gerenciador de campanhas: o usuário escolhe campanhas, uma ação (ativar ou pausar) e quando ela acontece.
//   • por horário ...... numa data, todo dia ou em dias da semana, na hora do painel (a mesma do Gerenciador da Meta)
//   • por resultado .... quando as condições (gasto, compras, ROAS, CPA, resultado, checkouts) valem para a campanha
// A execução usa o mesmo caminho do botão Pausar/Ativar (actions.setStatus): fica no histórico de ações e dá para
// desfazer. Nada roda com a regra desligada; regra de uma vez se desliga depois de executar.
const store = require('./db');
const panelTz = require('./timezone');
const { HttpError, redact } = require('./util');

const ACTIONS = { activate: 'Ativar', pause: 'Pausar' };
const METRICS = {
  spend: { label: 'Gasto', money: true }, purchases: { label: 'Compras' }, roas: { label: 'ROAS' }, cpa: { label: 'CPA', money: true },
  profit: { label: 'Resultado após mídia', money: true }, ic: { label: 'Checkouts' },
};
const OPS = { gte: '≥', gt: '>', lte: '≤', lt: '<' };
const WINDOWS = { today: 'hoje', d3: 'nos últimos 3 dias', d7: 'nos últimos 7 dias' };
const DAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const MAX_TARGETS = 25; const MAX_RULES = 100;
const GRACE_MIN = 90;          // o painel estava fora do ar na hora marcada: ainda executa até 90 min depois
const RETRY_MIN = 5; const MAX_TRIES = 3;
const METRIC_EVERY_MS = 5 * 60000;
const STALE_MS = 45 * 60000;   // regra por resultado não decide com dados velhos

const iso = (ms = Date.now()) => new Date(ms).toISOString();
const parse = (text, fallback) => { try { const v = JSON.parse(text); return v === null || v === undefined ? fallback : v; } catch { return fallback; } };
const pad = (n) => String(n).padStart(2, '0');

/** Data, minuto do dia e dia da semana no fuso informado. */
function clock(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute), dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
/** Instante (ms) em que o relógio do fuso marca a data e o minuto dados. */
function zoned(date, minutes, tz) {
  const [y, m, d] = date.split('-').map(Number);
  let guess = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  for (let i = 0; i < 3; i++) {
    const c = clock(guess, tz); const [cy, cm, cd] = c.date.split('-').map(Number);
    const diff = (Date.UTC(cy, cm - 1, cd) - Date.UTC(y, m - 1, d)) / 60000 + (c.minutes - minutes);
    if (!diff) break;
    guess -= diff * 60000;
  }
  return guess;
}
const addDay = (date, n) => { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const minutesOf = (hhmm) => { const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || '').trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

function campaignsById(ids) {
  if (!ids.length) return new Map();
  const rows = store.all(`SELECT c.id, c.name, c.status, a.name AS account FROM da_campaigns c LEFT JOIN da_accounts a ON a.id = c.account_id WHERE c.id IN (${ids.map(() => '?').join(',')})`, ...ids);
  return new Map(rows.map((r) => [String(r.id), r]));
}

// ---- validação ---------------------------------------------------------------------------------------------------
function clean(body, now = Date.now()) {
  const tz = panelTz.current();
  const action = ACTIONS[body.action] ? body.action : null;
  if (!action) throw new HttpError(400, 'Escolha a ação: ativar ou pausar.');
  const ids = [...new Set((Array.isArray(body.targets) ? body.targets : []).map((t) => String(t && typeof t === 'object' ? t.id : t).trim()).filter((x) => /^\d{5,}$/.test(x)))];
  if (!ids.length) throw new HttpError(400, 'Escolha pelo menos uma campanha.');
  if (ids.length > MAX_TARGETS) throw new HttpError(400, `Até ${MAX_TARGETS} campanhas por regra.`);
  const known = campaignsById(ids);
  const missing = ids.filter((id) => !known.has(id));
  if (missing.length) throw new HttpError(400, `Campanha não encontrada no painel: ${missing.join(', ')}.`);
  const targets = ids.map((id) => ({ id, name: known.get(id).name, account: known.get(id).account || '' }));
  const kind = body.kind === 'metric' ? 'metric' : 'time';
  let spec;
  if (kind === 'time') {
    const minutes = minutesOf(body.time);
    if (minutes === null) throw new HttpError(400, 'Informe a hora no formato 05:00 (hora do painel).');
    const repeat = ['once', 'daily', 'days'].includes(body.repeat) ? body.repeat : 'once';
    spec = { time: `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`, repeat };
    if (repeat === 'once') {
      const today = clock(now, tz).date;
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || '')) ? body.date : (minutes > clock(now, tz).minutes ? today : addDay(today, 1));
      if (zoned(date, minutes, tz) <= now) throw new HttpError(400, 'Esse dia e hora já passaram no fuso do painel. Escolha um horário à frente.');
      if (zoned(date, minutes, tz) - now > 60 * 86400000) throw new HttpError(400, 'Data distante demais (máximo 60 dias).');
      spec.date = date;
    }
    if (repeat === 'days') {
      const days = [...new Set((Array.isArray(body.days) ? body.days : []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
      if (!days.length) throw new HttpError(400, 'Marque pelo menos um dia da semana.');
      spec.days = days;
    }
  } else {
    const window = WINDOWS[body.window] ? body.window : 'today';
    const conditions = (Array.isArray(body.conditions) ? body.conditions : []).slice(0, 4).map((c) => ({ metric: c && c.metric, op: c && c.op, value: Number(c && c.value) }))
      .filter((c) => METRICS[c.metric] && OPS[c.op] && Number.isFinite(c.value));
    if (!conditions.length) throw new HttpError(400, 'Informe pelo menos uma condição (ex.: gasto ≥ 150 e compras < 1).');
    spec = { window, conditions };
  }
  const name = String(body.name || '').trim().slice(0, 80) || describe({ action, kind, spec, targets }, tz).short;
  return { name, action, kind, spec, targets };
}

// ---- leitura -------------------------------------------------------------------------------------------------------
const num = (v, money) => (money ? `US$ ${Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}` : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 2 }));
function describe(rule, tz = panelTz.current()) {
  const who = rule.targets.length === 1 ? '1 campanha' : `${rule.targets.length} campanhas`;
  let when;
  if (rule.kind === 'time') {
    const s = rule.spec;
    when = s.repeat === 'once' ? `em ${s.date.split('-').reverse().join('/')} às ${s.time}` : s.repeat === 'daily' ? `todo dia às ${s.time}` : `${s.days.map((d) => DAYS[d]).join(', ')} às ${s.time}`;
    when += ` (${tz.split('/').pop().replace(/_/g, ' ')})`;
  } else {
    when = `quando ${rule.spec.conditions.map((c) => `${METRICS[c.metric].label.toLowerCase()} ${OPS[c.op]} ${num(c.value, METRICS[c.metric].money)}`).join(' e ')} ${WINDOWS[rule.spec.window]}`;
  }
  return { short: `${ACTIONS[rule.action]} ${who} ${when}`.slice(0, 80), when };
}

/** Próxima execução de uma regra por horário (ms), ou null. */
function nextAt(rule, now = Date.now(), tz = panelTz.current()) {
  if (rule.kind !== 'time' || !rule.enabled) return null;
  const s = rule.spec; const minutes = minutesOf(s.time);
  if (s.repeat === 'once') { const at = zoned(s.date, minutes, tz); return rule.state.key === s.date ? null : at; }
  const c = clock(now, tz);
  for (let i = 0; i < 8; i++) {
    const date = addDay(c.date, i); const at = zoned(date, minutes, tz);
    if (rule.state.key === date || at <= Math.max(now - GRACE_MIN * 60000, Date.parse(rule.updated_at))) continue;
    if (s.repeat === 'days' && !s.days.includes(clock(at, tz).dow)) continue;
    return at;
  }
  return null;
}

function hydrate(row) {
  return { id: row.id, name: row.name, enabled: !!row.enabled, action: row.action, kind: row.kind, spec: parse(row.spec, {}), targets: parse(row.targets, []), state: parse(row.state, {}),
    origin: row.origin, created_at: row.created_at, updated_at: row.updated_at, last_run_at: row.last_run_at, last_result: row.last_result };
}
const rows = (where = '') => store.all(`SELECT * FROM campaign_rules ${where} ORDER BY enabled DESC, id DESC`).map(hydrate);

function list(now = Date.now()) {
  const tz = panelTz.current();
  const rules = rows();
  const status = campaignsById([...new Set(rules.flatMap((r) => r.targets.map((t) => t.id)))]);
  return {
    tz, now: iso(now),
    rules: rules.map((r) => {
      const next = nextAt(r, now, tz);
      return { id: r.id, name: r.name, enabled: r.enabled, action: r.action, action_label: ACTIONS[r.action], kind: r.kind, spec: r.spec, when: describe(r, tz).when,
        targets: r.targets.map((t) => ({ ...t, status: status.has(t.id) ? status.get(t.id).status : null })),
        next_at: next ? iso(next) : null, last_run_at: r.last_run_at, last_result: r.last_result, origin: r.origin, created_at: r.created_at };
    }),
    log: store.all('SELECT l.at, l.rule_id, l.rule_name, l.campaign_id, l.campaign_name, l.action, l.result, l.detail FROM campaign_rule_log l ORDER BY l.id DESC LIMIT 40'),
    options: { actions: ACTIONS, metrics: Object.fromEntries(Object.entries(METRICS).map(([k, v]) => [k, v.label])), ops: OPS, windows: WINDOWS, days: DAYS, max_targets: MAX_TARGETS },
  };
}

/** Campanhas que podem entrar numa regra (as vistas pelo DirectAds nos últimos 45 dias). */
function candidates() {
  const since = iso(Date.now() - 45 * 86400000);
  return store.all(`SELECT c.id, c.name, c.status, a.name AS account FROM da_campaigns c LEFT JOIN da_accounts a ON a.id = c.account_id
    WHERE c.updated_at >= ? AND c.status IN ('ACTIVE', 'PAUSED') ORDER BY c.updated_at DESC, c.name LIMIT 400`, since);
}

// ---- gravação ------------------------------------------------------------------------------------------------------
function save(body, { origin = 'painel', now = Date.now() } = {}) {
  const r = clean(body || {}, now);
  const id = Number(body.id) || 0;
  const at = iso(now);
  if (id) {
    const old = store.get('SELECT id FROM campaign_rules WHERE id = ?', id);
    if (!old) throw new HttpError(404, 'Regra não encontrada.');
    // Mudou a regra: o que já tinha sido executado ou tentado deixa de valer.
    store.run("UPDATE campaign_rules SET name = ?, action = ?, kind = ?, spec = ?, targets = ?, state = '{}', enabled = ?, updated_at = ? WHERE id = ?",
      r.name, r.action, r.kind, JSON.stringify(r.spec), JSON.stringify(r.targets), body.enabled === false ? 0 : 1, at, id);
    return one(id, now);
  }
  if (store.get('SELECT COUNT(*) AS n FROM campaign_rules').n >= MAX_RULES) throw new HttpError(400, `Limite de ${MAX_RULES} regras. Apague as que não usa mais.`);
  const res = store.run("INSERT INTO campaign_rules (name, enabled, action, kind, spec, targets, state, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?, ?)",
    r.name, body.enabled === false ? 0 : 1, r.action, r.kind, JSON.stringify(r.spec), JSON.stringify(r.targets), String(origin).slice(0, 20), at, at);
  return one(Number(res.lastInsertRowid), now);
}
const one = (id, now = Date.now()) => list(now).rules.find((r) => r.id === id);

function toggle(id, enabled, now = Date.now()) {
  const row = store.get('SELECT * FROM campaign_rules WHERE id = ?', Number(id));
  if (!row) throw new HttpError(404, 'Regra não encontrada.');
  const r = hydrate(row);
  if (enabled && r.kind === 'time' && r.spec.repeat === 'once' && zoned(r.spec.date, minutesOf(r.spec.time), panelTz.current()) <= now) throw new HttpError(400, 'O horário desta regra já passou. Edite a data e a hora para ligar de novo.');
  // Religar conta como regra nova a partir de agora: não executa um horário que ficou para trás.
  store.run("UPDATE campaign_rules SET enabled = ?, updated_at = ?, state = '{}' WHERE id = ?", enabled ? 1 : 0, iso(now), r.id);
  return one(r.id, now);
}
function remove(id) {
  const r = store.run('DELETE FROM campaign_rules WHERE id = ?', Number(id));
  if (!r.changes) throw new HttpError(404, 'Regra não encontrada.');
  return { ok: true };
}

// ---- execução ------------------------------------------------------------------------------------------------------
function note(rule, target, result, detail) {
  store.run('INSERT INTO campaign_rule_log (at, rule_id, rule_name, campaign_id, campaign_name, action, result, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    iso(), rule.id, rule.name, target ? target.id : '', target ? target.name : '', rule.action, result, detail ? String(detail).slice(0, 300) : null);
  store.run('DELETE FROM campaign_rule_log WHERE id <= (SELECT MAX(id) FROM campaign_rule_log) - 2000');
}
const setState = (rule, state, result) => store.run('UPDATE campaign_rules SET state = ?, last_run_at = ?, last_result = ? WHERE id = ?', JSON.stringify(state), iso(), result ? String(result).slice(0, 200) : null, rule.id);

async function warn(title, body) {
  try { await require('./notify').deliver('alert', { title, body, url: '/#/campanhas', tag: `regra-${Date.now()}` }); } catch (e) { console.error('[regras] aviso:', redact(e.message)); }
}

/** Envia a ação para as campanhas; devolve os ids que falharam. */
async function apply(rule, ids, { always = false } = {}) {
  const wanted = rule.action === 'pause' ? 'PAUSED' : 'ACTIVE';
  const now = campaignsById(ids); const byId = new Map(rule.targets.map((t) => [t.id, t]));
  const todo = [];
  for (const id of ids) {
    const c = now.get(id);
    if (!c) { note(rule, byId.get(id), 'skipped', 'Campanha não está mais no cadastro do painel.'); continue; }
    if (!always && c.status === wanted) { note(rule, byId.get(id), 'already', rule.action === 'pause' ? 'Já estava pausada.' : 'Já estava ativa.'); continue; }
    todo.push(id);
  }
  if (!todo.length) return [];
  let out;
  try {
    out = await require('./actions').setStatus({ level: 'campanha', ids: todo, action: rule.action === 'pause' ? 'pausar' : 'ativar', reason: `Regra: ${rule.name}`, origin: 'regra', confirmAll: true });
  } catch (e) {
    const msg = redact(e.message || String(e));
    for (const id of todo) note(rule, byId.get(id), 'failed', msg);
    return todo;
  }
  const failed = [];
  for (const r of out.resultados || []) {
    const t = byId.get(String(r.id)) || { id: String(r.id), name: r.nome };
    if (r.ok) note(rule, t, 'ok', r.obs || null);
    else if (r.agendada) note(rule, t, 'queued', 'Conta bloqueada na Meta: a pausa ficou agendada para quando ela for liberada.');
    else { note(rule, t, 'failed', r.erro); failed.push(String(r.id)); }
  }
  return failed;
}

async function runTime(rule, now, tz) {
  const s = rule.spec; const minutes = minutesOf(s.time); const c = clock(now, tz);
  const date = s.repeat === 'once' ? s.date : c.date;
  const at = zoned(date, minutes, tz);
  const state = rule.state || {};
  if (state.key === date) return;                                  // já resolvido para esse dia
  if (now < at) return;
  if (s.repeat === 'days' && !s.days.includes(clock(at, tz).dow)) return;
  if (s.repeat !== 'once' && at <= Date.parse(rule.updated_at)) return; // criada ou religada depois da hora de hoje: começa amanhã
  const finish = (result, off) => {
    setState(rule, { key: date }, result);
    if (off || s.repeat === 'once') store.run('UPDATE campaign_rules SET enabled = 0 WHERE id = ?', rule.id);
  };
  if (now - at > GRACE_MIN * 60000 && !state.tries) {
    note(rule, null, 'missed', `O painel não estava rodando às ${s.time}; passou de ${GRACE_MIN} minutos e a regra não foi executada.`);
    finish('Não executada: passou do horário');
    await warn('Regra não executada', `"${rule.name}" passou do horário (${s.time}) sem rodar.`);
    return;
  }
  if (state.next_try && now < state.next_try) return;
  const ids = state.pending && state.pending.length ? state.pending : rule.targets.map((t) => t.id);
  // Por horário a ação é enviada mesmo que o cadastro já mostre o status pedido: ele pode estar atrasado em relação à Meta.
  const failed = await apply(rule, ids, { always: true });
  const tries = (state.tries || 0) + 1;
  if (!failed.length) { finish(`${ACTIONS[rule.action]}: ${rule.targets.length} campanha(s) em ${date.split('-').reverse().join('/')} ${s.time}`); return; }
  if (tries >= MAX_TRIES) {
    finish(`Falhou em ${failed.length} campanha(s) depois de ${tries} tentativas`);
    await warn('Regra com falha', `"${rule.name}": ${failed.length} campanha(s) não ${rule.action === 'pause' ? 'pausaram' : 'ativaram'}. Confira no Gerenciador de campanhas.`);
    return;
  }
  setState(rule, { tries, pending: failed, next_try: now + RETRY_MIN * 60000 }, `Tentativa ${tries} falhou em ${failed.length} campanha(s); nova tentativa em ${RETRY_MIN} min`);
}

/** As leituras de que as regras por resultado dependem estão recentes? */
function fresh(now) {
  const last = (job) => { const r = store.get("SELECT MAX(finished_at) AS t FROM sync_log WHERE job = ? AND status IN ('ok', 'partial')", job); return r && r.t ? Date.parse(r.t) : 0; };
  if (now - last('redtrack') > STALE_MS) return 'leitura do RedTrack com mais de 45 minutos';
  if (store.getSetting('spend.source') === 'meta' && now - last('meta_spend') > STALE_MS) return 'gasto da Meta com mais de 45 minutos';
  return null;
}
const compare = (a, op, b) => (a === null || a === undefined || !Number.isFinite(a) ? false : op === 'gte' ? a >= b : op === 'gt' ? a > b : op === 'lte' ? a <= b : a < b);

async function runMetric(rules, now, tz) {
  const stale = fresh(now);
  if (stale) { for (const r of rules) store.run('UPDATE campaign_rules SET last_result = ? WHERE id = ?', `Aguardando dados: ${stale}`, r.id); return; }
  const today = clock(now, tz).date;
  const metrics = require('./metrics');
  const cache = new Map();
  const load = (window) => {
    if (!cache.has(window)) {
      const from = window === 'd7' ? addDay(today, -6) : window === 'd3' ? addDay(today, -2) : today;
      const data = metrics.breakdown({ from, to: today, dim: 'meta_campaign' });
      cache.set(window, new Map(data.rows.filter((x) => x.rt_campaign_id).map((x) => [String(x.rt_campaign_id), x])));
    }
    return cache.get(window);
  };
  for (const rule of rules) {
    const data = load(rule.spec.window); const state = rule.state || {}; const acted = state.acted || {};
    const hit = [];
    for (const t of rule.targets) {
      if (acted[t.id] === today) continue;   // uma vez por campanha por dia: se você desfizer, a regra não insiste no mesmo dia
      const m = data.get(t.id) || { spend: 0, purchases: 0, revenue: 0, ic: 0 };
      const v = { spend: m.spend || 0, purchases: m.purchases || 0, ic: m.ic || 0, profit: (m.revenue || 0) - (m.spend || 0), roas: m.spend ? (m.revenue || 0) / m.spend : null, cpa: m.purchases ? (m.spend || 0) / m.purchases : null };
      if (rule.spec.conditions.every((c) => compare(v[c.metric], c.op, c.value))) hit.push(t.id);
    }
    if (!hit.length) { store.run('UPDATE campaign_rules SET last_result = ? WHERE id = ?', `Conferida às ${iso(now).slice(11, 16)} UTC: nenhuma campanha na condição`, rule.id); continue; }
    const failed = await apply(rule, hit);
    for (const id of hit) if (!failed.includes(id)) acted[id] = today;
    for (const k of Object.keys(acted)) if (acted[k] < addDay(today, -2)) delete acted[k];
    setState(rule, { acted }, failed.length ? `Falhou em ${failed.length} de ${hit.length} campanha(s)` : `${ACTIONS[rule.action]}: ${hit.length} campanha(s) na condição`);
    if (failed.length) await warn('Regra com falha', `"${rule.name}": ${failed.length} campanha(s) não ${rule.action === 'pause' ? 'pausaram' : 'ativaram'}.`);
  }
}

let running = false; let lastMetric = 0;
/** Chamado a cada minuto pelo agendador. */
async function tick({ now = Date.now(), force = false } = {}) {
  if (running) return { skipped: true };
  running = true;
  try {
    const tz = panelTz.current();
    const active = rows('WHERE enabled = 1');
    for (const rule of active.filter((r) => r.kind === 'time')) {
      try { await runTime(rule, now, tz); } catch (e) { console.error('[regras]', rule.id, redact(e.message || String(e))); }
    }
    const metric = active.filter((r) => r.kind === 'metric');
    if (metric.length && (force || now - lastMetric >= METRIC_EVERY_MS)) {
      lastMetric = now;
      try { await runMetric(metric, now, tz); } catch (e) { console.error('[regras] resultado:', redact(e.message || String(e))); }
    }
    return { rules: active.length };
  } finally { running = false; }
}

module.exports = { list, candidates, save, toggle, remove, tick, describe, nextAt, clock, zoned, ACTIONS, METRICS, OPS, WINDOWS, GRACE_MIN };
