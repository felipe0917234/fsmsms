'use strict';
// Limite diário de gasto de cada conta de anúncio, informado no painel.
// A Meta não entrega esse limite pela API com o acesso do painel (o campo adtrust_dsl não existe; spend_cap é outro
// limite, o teto total da conta) e o DirectAds também não. Quem sabe o valor é quem opera a conta: ele informa uma
// vez, e o painel acompanha quanto do limite já foi usado no dia. Nada aqui é enviado à Meta.
const store = require('./db');
const accountDirectory = require('./account-directory');
const accountScope = require('./account-scope');
const meta = require('./integrations/meta');
const { HttpError, dateInTz, addDays } = require('./util');

const NEAR = 0.8; const REACHED = 0.98; const MAX = 10000000;
const all = () => new Map(store.all('SELECT * FROM account_limits').map((r) => [r.account_key, r]));

/** Quanto do limite já foi usado hoje. Sem limite informado devolve null. */
function usageOf(limit, spent) {
  if (!limit || !(limit.daily_limit > 0)) return null;
  const s = Math.max(0, Number(spent) || 0); const pct = s / limit.daily_limit;
  return { daily_limit: limit.daily_limit, set_at: limit.set_at, origin: limit.origin, note: limit.note, spent_today: s, pct,
    remaining: Math.max(0, limit.daily_limit - s), state: pct >= REACHED ? 'reached' : pct >= NEAR ? 'near' : 'ok' };
}

/** Gasto de hoje no fuso da conta: total diário oficial da Meta quando existe, senão o do DirectAds (a regra da tela Contas). */
function spentToday(aliases, now = new Date()) {
  const a = aliases[0];
  let d; try { d = dateInTz(now, a.timezone || 'UTC'); } catch { d = dateInTz(now, 'UTC'); }
  const official = store.getSetting('spend.source') === 'meta' ? store.get('SELECT daily_spend FROM meta_spend_checks WHERE account_id=? AND date=?', meta.accountId(a.fb_id), d) : null;
  if (official) return { date: d, spend: official.daily_spend, source: 'meta' };
  return { date: d, spend: accountDirectory.dailySpend(aliases.map((x) => x.id), d, addDays(d, -1)).get(d) || 0, source: 'directads' };
}

/** Contas com limite informado e o uso de hoje. */
function list(now = new Date()) {
  const limits = all(); if (!limits.size) return [];
  const scopes = new Map(accountScope.directory().map((s) => [s.key, s]));
  const out = [];
  for (const aliases of accountDirectory.groups()) {
    const key = accountDirectory.keyOf(aliases[0]); const limit = limits.get(key); if (!limit) continue;
    const t = spentToday(aliases, now); const org = scopes.get(key);
    out.push({ key, name: aliases[0].name, currency: aliases[0].currency || 'USD', timezone: aliases[0].timezone || 'UTC', scope: org ? org.scope : 'operation', watched: accountScope.watched(org),
      date: t.date, spend_source: t.source, ...usageOf(limit, t.spend) });
  }
  return out;
}

/** Informa, troca ou remove (valor vazio) o limite diário de uma conta. */
function set(key, value, { origin = 'painel', note = '' } = {}) {
  const item = accountScope.directory().find((x) => x.key === String(key || ''));
  if (!item) throw new HttpError(404, 'Conta não encontrada no cadastro do painel.');
  const previous = (store.get('SELECT daily_limit FROM account_limits WHERE account_key=?', item.key) || {}).daily_limit ?? null;
  if (value === null || value === undefined || value === '' || Number(value) === 0) {
    store.run('DELETE FROM account_limits WHERE account_key=?', item.key);
    return { key: item.key, name: item.name, daily_limit: null, previous };
  }
  const n = Math.round(Number(value) * 100) / 100;
  if (!Number.isFinite(n) || n <= 0 || n > MAX) throw new HttpError(400, 'Limite diário inválido: informe um valor maior que zero, na moeda da conta.');
  const at = new Date().toISOString();
  store.run(`INSERT INTO account_limits(account_key,daily_limit,set_at,origin,note) VALUES(?,?,?,?,?)
    ON CONFLICT(account_key) DO UPDATE SET daily_limit=excluded.daily_limit,set_at=excluded.set_at,origin=excluded.origin,note=excluded.note`,
  item.key, n, at, String(origin || 'painel').slice(0, 40), String(note || '').replace(/\s+/g, ' ').trim().slice(0, 240));
  return { key: item.key, name: item.name, daily_limit: n, previous, at };
}

const cash = (v, currency) => `${currency === 'USD' ? 'US$' : currency} ${v.toFixed(2)}`;
/** Avisos só para contas em operação (ou históricas que voltaram): perto do limite e limite atingido. */
function alerts(now = new Date()) {
  return list(now).filter((x) => x.watched && x.state !== 'ok').map((x) => {
    const used = `${cash(x.spent_today, x.currency)} de ${cash(x.daily_limit, x.currency)} hoje, no fuso da conta`;
    return x.state === 'reached'
      ? { id: `account_limit_${x.key}_${x.date}_reached`, level: 'warn', title: `${x.name}: limite diário de gasto atingido`, detail: `Gastou ${used}. A conta deixa de entregar até o dia virar no fuso dela. Limite informado no painel.`, link: '#/contas' }
      : { id: `account_limit_${x.key}_${x.date}_near`, level: 'info', title: `${x.name}: ${Math.round(x.pct * 100)}% do limite diário usado`, detail: `Gastou ${used}; restam ${cash(x.remaining, x.currency)}. Limite informado no painel.`, link: '#/contas' };
  });
}

module.exports = { all, usageOf, spentToday, list, set, alerts, NEAR, REACHED };
