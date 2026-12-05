'use strict';
// Organização interna do painel: contas em operação x históricas (fora de operação).
// É uma escolha de exibição feita por você. Não lê nem altera status de conta ou campanha na Meta,
// não apaga cadastro, gasto, cobrança ou venda, e não muda fonte de gasto ou cálculo.
// Sem registro, a conta está em operação: falha de acesso nunca move uma conta sozinha.
const store = require('./db');
const panelTz = require('./timezone');
const { HttpError, dateInTz, zonedToUtc, safeTz, addDays } = require('./util');

const SCOPES = ['operation', 'historical'];
const LABEL = { operation: 'em operação', historical: 'histórica / fora de operação' };
const SOURCE = { meta: 'API oficial da Meta', directads: 'DirectAds' };
const MIN = 0.005;
const usd = (v, currency = 'USD') => `${currency === 'USD' ? 'US$' : currency} ${Number(v).toFixed(2)}`;
const br = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

function saved() { return new Map(store.all('SELECT * FROM account_scope').map((r) => [r.account_key, r])); }

/** Uma entrada por conta real (mesmo agrupamento por ID Meta da lista de contas). */
function directory() {
  const accounts = require('./account-directory');
  const rows = saved();
  const list = accounts.groups().map((aliases) => {
    const a = aliases[0], key = accounts.keyOf(a), s = rows.get(key);
    return { key, account_id: key.startsWith('meta:') ? key.slice(5) : null, name: a.name, ids: aliases.map((x) => x.id),
      timezone: a.timezone || null, currency: a.currency || 'USD', scope: s ? 'historical' : 'operation',
      set_at: s ? s.set_at : null, origin: s ? s.origin : null, note: s ? s.note : '', returning: null };
  });
  attachActivity(list.filter((x) => x.scope === 'historical'));
  return list;
}

/**
 * Atividade observada DEPOIS da classificação de uma conta histórica:
 *  - gasto oficial da Meta em horas iniciadas após a classificação;
 *  - gasto lido pelo DirectAds em dias da conta posteriores ao dia da classificação;
 *  - campanha com status efetivo Ativo confirmado diretamente na Meta após a classificação.
 * Nada aqui reclassifica a conta: apenas devolve a evidência para ela voltar à sua atenção.
 */
function attachActivity(hist) {
  if (!hist.length) return;
  const tz = panelTz.current();
  const oldest = hist.reduce((m, x) => (x.set_at < m ? x.set_at : m), hist[0].set_at);
  const from = addDays(oldest.slice(0, 10), -1); // folga de fuso; o corte fino é feito por instante/dia da conta
  const byMeta = new Map(hist.filter((x) => x.account_id).map((x) => [x.account_id, x]));
  const byLocal = new Map(); for (const x of hist) for (const id of x.ids) byLocal.set(id, x);
  const found = new Map(); // conta -> fonte -> dia -> valor
  const note = (x, source, date, value) => {
    if (!found.has(x.key)) found.set(x.key, new Map());
    const m = found.get(x.key); if (!m.has(source)) m.set(source, new Map());
    m.get(source).set(date, Math.max(m.get(source).get(date) || 0, value));
  };
  const official = new Map();
  for (const r of store.all(`SELECT account_id,date,hour,SUM(spend) AS spend FROM meta_spend_hourly
      WHERE panel_tz=? AND date>=? GROUP BY account_id,date,hour HAVING SUM(spend)>?`, tz, from, MIN)) {
    const x = byMeta.get(r.account_id);
    if (!x || zonedToUtc(r.date, r.hour, tz).getTime() < Date.parse(x.set_at)) continue;
    const k = `${x.key}|${r.date}`; official.set(k, (official.get(k) || 0) + r.spend);
  }
  const byKey = new Map(hist.map((x) => [x.key, x]));
  for (const [k, v] of official) { const i = k.lastIndexOf('|'); note(byKey.get(k.slice(0, i)), 'meta', k.slice(i + 1), v); }
  const after = (x, date) => date > dateInTz(new Date(x.set_at), safeTz(x.timezone));
  // Cadastros repetidos da mesma conta trazem o mesmo dia: vale a maior leitura, nunca a soma.
  for (const r of store.all('SELECT account_id,date,spend FROM da_account_daily WHERE date>=? AND spend>?', from, MIN)) {
    const x = byLocal.get(r.account_id); if (x && after(x, r.date)) note(x, 'directads', r.date, r.spend);
  }
  const campaigns = new Map();
  for (const r of store.all(`SELECT c.account_id,d.date,SUM(d.spend) AS spend FROM da_campaign_daily d JOIN da_campaigns c ON c.id=d.campaign_id
      WHERE d.date>=? GROUP BY c.account_id,d.date HAVING SUM(d.spend)>?`, from, MIN)) {
    const x = byLocal.get(r.account_id); if (!x || !after(x, r.date)) continue;
    const k = `${x.key}|${r.date}`; campaigns.set(k, (campaigns.get(k) || 0) + r.spend);
  }
  for (const [k, v] of campaigns) { const i = k.lastIndexOf('|'); note(byKey.get(k.slice(0, i)), 'directads', k.slice(i + 1), v); }
  const active = new Map();
  for (const p of Object.values(require('./campaign-status').saved())) {
    const x = p && !p.error && p.effective_status === 'ACTIVE' ? byMeta.get(String(p.account_id || '')) : null;
    if (!x || !(Date.parse(p.checked_at) > Date.parse(x.set_at))) continue;
    const g = active.get(x.key) || { count: 0, at: p.checked_at };
    g.count++; if (p.checked_at > g.at) g.at = p.checked_at; active.set(x.key, g);
  }
  for (const x of hist) {
    const signals = [];
    for (const [source, days] of found.get(x.key) || []) {
      const dates = [...days.keys()].sort();
      signals.push({ kind: 'spend', source, amount: [...days.values()].reduce((a, b) => a + b, 0), currency: source === 'meta' ? 'USD' : x.currency,
        first_date: dates[0], last_date: dates[dates.length - 1], days: dates.length });
    }
    if (active.has(x.key)) signals.push({ kind: 'delivery', source: 'meta', campaigns: active.get(x.key).count, at: active.get(x.key).at });
    if (!signals.length) continue;
    x.returning = { since: x.set_at, signals, summary: signals.map((s) => (s.kind === 'spend'
      ? `gasto de ${usd(s.amount, s.currency)} ${s.days > 1 ? `entre ${br(s.first_date)} e ${br(s.last_date)}` : `em ${br(s.last_date)}`} (${SOURCE[s.source]})`
      : `${s.campaigns} campanha(s) com status efetivo Ativo confirmado na Meta`)).join(' · ') };
  }
}

/** Mapa por ID numérico da Meta, para as rotinas de status e de gasto. */
function byMetaId() { return new Map(directory().filter((x) => x.account_id).map((x) => [x.account_id, x])); }
/** A conta entra nos avisos operacionais? Em operação, ou histórica que voltou a apresentar atividade. */
const watched = (x) => !x || x.scope !== 'historical' || !!x.returning;

function counts(list = directory()) {
  const historical = list.filter((x) => x.scope === 'historical');
  return { total: list.length, operation: list.length - historical.length, historical: historical.length, returning: historical.filter((x) => x.returning).length };
}

/**
 * Move uma conta entre operação e históricas. Repetir "historical" numa conta já histórica confirma a decisão
 * e passa a observar atividade a partir de agora (encerra o aviso de retorno em aberto).
 */
function set(key, scope, { origin = 'painel', note = '' } = {}) {
  if (!SCOPES.includes(scope)) throw new HttpError(400, 'Organização inválida: use operation (em operação) ou historical (histórica).');
  const item = directory().find((x) => x.key === String(key || ''));
  if (!item) throw new HttpError(404, 'Conta não encontrada no cadastro do painel.');
  const at = new Date().toISOString();
  const text = String(note || '').replace(/\s+/g, ' ').trim().slice(0, 240), from = String(origin || 'painel').slice(0, 40);
  store.tx(() => {
    if (scope === 'historical') store.run(`INSERT INTO account_scope(account_key,scope,set_at,origin,note) VALUES(?,?,?,?,?)
      ON CONFLICT(account_key) DO UPDATE SET set_at=excluded.set_at,origin=excluded.origin,note=excluded.note`, item.key, 'historical', at, from, text);
    else store.run('DELETE FROM account_scope WHERE account_key=?', item.key);
    store.run('INSERT INTO account_scope_log(account_key,name,scope,at,origin,note) VALUES(?,?,?,?,?,?)', item.key, item.name, scope, at, from, text);
  });
  return { key: item.key, name: item.name, scope, label: LABEL[scope], previous: item.scope, at };
}

function log(limit = 50) {
  return store.all('SELECT * FROM account_scope_log ORDER BY id DESC LIMIT ?', Math.min(200, Math.max(1, Number(limit) || 50)));
}

/** Uma conta histórica com gasto ou veiculação confirmada volta à atenção; a decisão continua sendo sua. */
function alerts(list = directory()) {
  return list.filter((x) => x.returning).map((x) => ({ id: `account_return_${x.key}_${x.set_at}`, level: 'warn',
    title: `${x.name}: conta histórica voltou a apresentar atividade`,
    detail: `Desde a classificação: ${x.returning.summary}. Os avisos operacionais desta conta voltaram a valer. Ela continua classificada como histórica até você decidir em Contas de anúncio.`,
    link: '#/contas' }));
}

module.exports = { directory, byMetaId, watched, counts, set, log, alerts, LABEL, SCOPES };
