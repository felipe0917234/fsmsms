'use strict';
// Somente GET na Meta. Persistência por conta/janela só após todas as páginas válidas.
// A leitura oficial é sempre gravada: diferença entre o relatório por hora e o total do dia não bloqueia nada (o total
// oficial por campanha manda). Só erro que inviabiliza a consulta (sem permissão, falha da Meta, resposta inválida)
// deixa a conta com a leitura anterior e, nos dias nunca lidos, com a fonte alternativa.
const store = require('../db');
const meta = require('./meta');
const panelTz = require('../timezone');
const { addDays, dateInTz, zonedToUtc } = require('../util');

const dateOK = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
function dates(from, to) { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; }
function knownAccounts() {
  // Inclui contas arquivadas/desabilitadas: ainda podem ter gasto histórico.
  const all = store.all("SELECT id, fb_id, name FROM da_accounts WHERE fb_id != '' ORDER BY listed DESC, archived ASC, id");
  const map = new Map();
  for (const a of all) { const id = meta.accountId(a.fb_id); if (/^\d+$/.test(id) && !map.has(id)) map.set(id, { ...a, fb_id: id }); }
  return [...map.values()];
}
async function pages(path, token, params) {
  const out = []; const seen = new Set(); let after;
  for (let p = 0; p < 200; p++) {
    const r = await meta.graph('GET', path, { token, params: { ...params, limit: 1000, ...(after ? { after } : {}) }, timeout: 60000 });
    if (!Array.isArray(r.data)) throw new Error('Meta: relatório sem lista de dados. Última leitura preservada.');
    out.push(...r.data);
    if (!r.paging?.next) return out;
    after = r.paging.cursors?.after;
    // Não segue URLs de paginação (podem conter tokens). Reutiliza endpoint e Bearer originais.
    if (typeof after !== 'string' || !after || seen.has(after)) throw new Error('Meta: paginação incompleta/repetida. Última leitura preservada.');
    seen.add(after);
  }
  throw new Error('Meta: relatório excedeu o limite de paginação. Reduza o período.');
}
function amount(value) {
  if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) || Number(value) < 0) throw new Error('Meta: gasto inválido. Última leitura preservada.');
  return Number(value);
}
async function context(a) {
  let error;
  for (const token of meta.tokens()) {
    try {
      const info = await meta.graph('GET', `act_${a.fb_id}`, { token, params: { fields: 'id,name,currency,timezone_name,created_time' } });
      if (meta.accountId(info.id) !== a.fb_id) throw new Error('Meta: conta retornada não corresponde à solicitada.');
      if (info.currency !== 'USD') throw new Error(`Meta: moeda ${info.currency || 'ausente'} não suportada na importação de gastos USD.`);
      new Intl.DateTimeFormat('en-US', { timeZone: info.timezone_name }).format();
      if (!info.timezone_name) throw new Error('Meta: fuso ausente.');
      // Dia em que a conta foi criada, no fuso dela (quando a Meta informa): o relatório por hora não pode começar antes.
      const created = Date.parse(info.created_time || '');
      return { token, info, born: Number.isFinite(created) ? dateInTz(new Date(created), info.timezone_name) : null };
    } catch (e) { error = e; }
  }
  throw error || new Error('Meta: nenhum token disponível para leitura.');
}
const sumOf = (map) => { let s = 0; for (const n of map.values()) s += n; return s; };
/**
 * Acerta as horas de uma campanha num dia da conta com o total oficial da campanha naquele dia.
 * O relatório por hora da Meta atrasa e às vezes vem com buracos (horas finais ou o dia inteiro sem linha), enquanto o
 * total por campanha/dia vem completo. O valor do dia é sempre o total oficial; as horas só dizem como ele se reparte.
 *  - falta gasto: vai para as horas depois da última com linha (ou para o dia todo, se não veio hora nenhuma);
 *    sem hora livre, as horas existentes são ajustadas na mesma proporção;
 *  - sobra gasto: em dia fechado as horas são ajustadas para baixo; em dia aberto ficam (a leitura por hora é a mais nova).
 */
function reconcile(byHour, total, lastHour, open) {
  const have = sumOf(byHour), gap = total - have;
  if (Math.abs(gap) <= 0.005) return byHour;
  const scaled = () => new Map([...byHour].map(([h, n]) => [h, n * (total / have)]));
  if (gap < 0) return open || !(have > 0) ? byHour : scaled();
  const from = byHour.size ? Math.max(...byHour.keys()) + 1 : 0;
  const free = []; for (let h = from; h <= lastHour; h++) free.push(h);
  if (free.length) { const out = new Map(byHour); for (const h of free) out.set(h, gap / free.length); return out; }
  if (have > 0) return scaled();
  const hours = byHour.size ? [...byHour.keys()] : [lastHour];
  return new Map(hours.map((h) => [h, total / hours.length]));
}
async function window(a, ctx, from, to, tz) {
  const now = new Date();
  const first = zonedToUtc(from, 0, tz);
  const last = new Date(Math.min(zonedToUtc(addDays(to, 1), 0, tz).getTime() - 1, now.getTime()));
  const nativeFrom = dateInTz(first, ctx.info.timezone_name), nativeTo = dateInTz(last, ctx.info.timezone_name);
  const range = (since, until) => ({ time_range: JSON.stringify({ since, until }), time_increment: 1 });
  const insights = (params) => pages(`act_${a.fb_id}/insights`, ctx.token, params);
  const hourly = (since, until) => insights({ ...range(since, until), level: 'campaign', fields: 'account_id,campaign_id,campaign_name,spend,date_start,date_stop', breakdowns: 'hourly_stats_aggregated_by_advertiser_time_zone' });
  // A Meta devolve o relatório POR HORA vazio quando o período começa antes de a conta existir (o total por dia vem
  // certo). Por isso a consulta por hora começa no dia em que a conta nasceu.
  const since = ctx.born && ctx.born > nativeFrom ? ctx.born : nativeFrom;
  const rows = since <= nativeTo ? await hourly(since, nativeTo) : [];
  // Total oficial de cada campanha em cada dia (sem quebra por hora): é ele que manda no valor gravado.
  const perDay = await insights({ ...range(nativeFrom, nativeTo), level: 'campaign', fields: 'account_id,campaign_id,campaign_name,spend,date_start,date_stop' });
  // Total da conta em cada dia: conferência independente, e o número usado no limite diário e nas cobranças.
  const totals = await insights({ ...range(nativeFrom, nativeTo), level: 'account', fields: 'account_id,spend,date_start,date_stop' });
  const native = new Map(dates(nativeFrom, nativeTo).map(d => [d, 0])); const daily = new Map(), official = new Map();
  const campaigns = new Map(), raw = new Map(), seen = new Set();
  const take = (list) => { for (const r of list) {
    const d = r.date_start; const label = r.hourly_stats_aggregated_by_advertiser_time_zone;
    if (String(r.account_id) !== a.fb_id || !/^\d+$/.test(String(r.campaign_id)) || !native.has(d) || r.date_stop !== d || !/^\d{2}:00:00 - \d{2}:59:59$/.test(label || '')) throw new Error('Meta: linha horária incompatível com a conta/período solicitado.');
    const h = Number(label.slice(0, 2)); if (h > 23 || Number(label.slice(11, 13)) !== h) throw new Error('Meta: intervalo de hora inválido.');
    const key = `${d}|${r.campaign_id}`;
    if (seen.has(`${key}|${h}`)) throw new Error('Meta: linha repetida entre páginas. Última leitura preservada.');
    seen.add(`${key}|${h}`); const spend = amount(r.spend); native.set(d, native.get(d) + spend);
    campaigns.set(String(r.campaign_id), { id: String(r.campaign_id), account_id: a.fb_id, name: r.campaign_name || String(r.campaign_id) });
    if (!raw.has(key)) raw.set(key, new Map());
    raw.get(key).set(h, spend);
  } };
  take(rows);
  for (const r of perDay) {
    const key = `${r.date_start}|${r.campaign_id}`;
    if (String(r.account_id) !== a.fb_id || !/^\d+$/.test(String(r.campaign_id)) || !native.has(r.date_start) || r.date_stop !== r.date_start || official.has(key)) throw new Error('Meta: total diário de campanha inválido/repetido. Última leitura preservada.');
    official.set(key, amount(r.spend));
    if (!campaigns.has(String(r.campaign_id))) campaigns.set(String(r.campaign_id), { id: String(r.campaign_id), account_id: a.fb_id, name: r.campaign_name || String(r.campaign_id) });
  }
  for (const r of totals) {
    if (String(r.account_id) !== a.fb_id || !native.has(r.date_start) || r.date_stop !== r.date_start || daily.has(r.date_start)) throw new Error('Meta: total diário inválido/repetido.');
    daily.set(r.date_start, amount(r.spend));
  }
  // Dia com gasto e nenhuma hora devolvida é perguntado de novo, sozinho (a Meta às vezes responde só assim).
  for (const [d, sum] of native) {
    if (sum > 0 || !((daily.get(d) || 0) > 0.05)) continue;
    for (const k of [...seen]) if (k.startsWith(`${d}|`)) seen.delete(k);
    for (const k of [...raw.keys()]) if (k.startsWith(`${d}|`)) raw.delete(k);
    take(await hourly(d, d));
  }
  const stamp = new Date().toISOString(), nativeToday = dateInTz(now, ctx.info.timezone_name);
  const nativeHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: ctx.info.timezone_name, hour: '2-digit', hourCycle: 'h23' }).format(now)) % 24;
  const formatter = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' });
  const hours = new Map(); const campaignDay = new Map(dates(nativeFrom, nativeTo).map(d => [d, 0]));
  for (const key of new Set([...raw.keys(), ...official.keys()])) {
    const cut = key.indexOf('|'), d = key.slice(0, cut), id = key.slice(cut + 1), open = d >= nativeToday;
    const byHour = raw.get(key) || new Map();
    const total = official.has(key) ? official.get(key) : sumOf(byHour);
    const fixed = reconcile(byHour, total, open ? nativeHour : 23, open);
    campaignDay.set(d, campaignDay.get(d) + sumOf(fixed));
    for (const [h, spend] of fixed) {
      const instant = zonedToUtc(d, h, ctx.info.timezone_name);
      const day = dateInTz(instant, tz), hour = Number(formatter.format(instant)) % 24;
      if (day < from || day > to) continue;
      const k = `${day}|${hour}|${id}`;
      if (!hours.has(k)) hours.set(k, { account_id: a.fb_id, date: day, hour, panel_tz: tz, campaign_id: id, spend: 0 });
      hours.get(k).spend += spend;
    }
  }
  // hourly_spend guarda o que o relatório por hora devolveu (antes do acerto); daily_spend, o total da conta no dia.
  const checks = [...native].map(([date, spend]) => ({ account_id: a.fb_id, date, hourly_spend: spend, daily_spend: daily.get(date) || 0, fetched_at: stamp, closed: date < nativeToday ? 1 : 0 }));
  // Nada disto impede a gravação: são avisos para quem lê a sincronização.
  const notes = [];
  for (const c of checks) {
    const total = campaignDay.get(c.date), gap = total - c.hourly_spend, day = `${c.date.slice(8)}/${c.date.slice(5, 7)}`;
    if (gap > (c.closed ? 1 : Math.max(5, total * 0.03))) notes.push(`${a.name}: relatório por hora da Meta incompleto em ${day} (US$ ${c.hourly_spend.toFixed(2)} de US$ ${total.toFixed(2)}); vale o total oficial por campanha, repartido pelas horas que faltam`);
    if (c.closed && Math.abs(c.daily_spend - total) > 0.05) notes.push(`${a.name}: em ${day} o total da conta na Meta (US$ ${c.daily_spend.toFixed(2)}) difere da soma das campanhas (US$ ${total.toFixed(2)})`);
  }
  store.tx(() => {
    store.upsert('meta_spend_campaigns', [...campaigns.values()]);
    store.run('DELETE FROM meta_spend_hourly WHERE account_id = ? AND panel_tz = ? AND date >= ? AND date <= ?', a.fb_id, tz, from, to);
    store.upsert('meta_spend_hourly', [...hours.values()]);
    // Uma resposta completa vazia é zero oficial. Erro ou página ausente nunca é convertido em zero.
    store.upsert('meta_spend_days', dates(from, to).map(date => ({ account_id: a.fb_id, date, panel_tz: tz, fetched_at: stamp })));
    store.upsert('meta_spend_checks', checks);
  });
  return { rows: hours.size, notes };
}
async function sync(opts = {}) {
  if (!meta.configured()) return { skipped: true, message: 'Meta: token não cadastrado.' };
  const tz = panelTz.current(), today = dateInTz(new Date(), tz);
  const from = opts.from || addDays(today, -2), to = opts.to || today;
  if (!dateOK(from) || !dateOK(to) || from > to || to > today || dates(from, to).length > 62) throw new Error('Meta: escolha um período de até 62 dias, sem datas futuras.');
  // Históricas continuam sendo lidas (gasto antigo e eventual retorno); só as contas em operação tornam a rodada "parcial".
  const accountScope = require('../account-scope'), scopes = accountScope.byMetaId();
  const accounts = knownAccounts(); const errors = [], opErrors = [], notes = []; let rows = 0, ok = 0;
  const op = { ok: 0, accounts: 0 }, hist = { ok: 0, accounts: 0 };
  for (const a of accounts) {
    const attempted = new Date().toISOString();
    const group = accountScope.watched(scopes.get(a.fb_id)) ? op : hist; group.accounts++;
    try {
      const ctx = await context(a);
      store.run(`INSERT INTO meta_spend_accounts (id,da_id,name,timezone,currency,attempted_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET da_id=excluded.da_id,name=excluded.name,timezone=excluded.timezone,currency=excluded.currency,attempted_at=excluded.attempted_at`, a.fb_id, a.id, a.name || ctx.info.name, ctx.info.timezone_name, ctx.info.currency, attempted);
      for (let start = from; start <= to; start = addDays(start, 7)) {
        const w = await window(a, ctx, start, addDays(start, 6) < to ? addDays(start, 6) : to, tz);
        rows += w.rows; if (group === op) notes.push(...w.notes);
      }
      store.run('UPDATE meta_spend_accounts SET succeeded_at=?, error=NULL WHERE id=?', new Date().toISOString(), a.fb_id); ok++; group.ok++;
    } catch (e) {
      const error = meta.safeError(e.message).slice(0, 500); errors.push(`${a.name}: ${error}`);
      if (group === op) opErrors.push(`${a.name}: ${error}`);
      store.run(`INSERT INTO meta_spend_accounts (id,da_id,name,attempted_at,error) VALUES (?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET attempted_at=excluded.attempted_at,error=excluded.error`, a.fb_id, a.id, a.name, attempted, error);
    }
  }
  const result = { rows, accounts: accounts.length, ok, operation: op, historical: hist, partial: opErrors.length > 0, from, to,
    message: `${op.ok}/${op.accounts} contas em operação com leitura oficial Meta; ${rows} linhas horárias.${hist.accounts ? ` Históricas: ${hist.ok}/${hist.accounts} com leitura (diagnóstico em Contas de anúncio).` : ''} ${opErrors.join(' | ')}${notes.length ? ` Avisos (não impedem a leitura oficial): ${notes.slice(0, 6).join(' | ')}${notes.length > 6 ? ` | e mais ${notes.length - 6}` : ''}.` : ''}`.trim() };
  store.snapshot('meta_spend.last_sync', { ...result, errors, notes });
  return result;
}
module.exports = { sync, pages, dates, knownAccounts, reconcile };
