'use strict';
// Gasto oficial do NewsBreak, lido direto da API de anúncios (Advertising API) — só leitura.
//
// Sem esta leitura, o gasto do NewsBreak chega pelo RedTrack, que busca o custo de tempos em tempos (6 h na conta) e
// reparte o valor igualmente pelos cliques. Aqui o painel pede ao NewsBreak o relatório de cada dia, por hora e por
// campanha, já no fuso do painel; o total de cada campanha/dia lido daqui passa a ser o gasto do painel (ver
// metrics.loadDaily). Cliques, checkouts e vendas continuam vindo do RedTrack.
//
// Endpoint: POST {base}/reports/getIntegratedReport, cabeçalho Access-Token. Custo em centavos. Hoje: dados em tempo
// real (REALTIME); dias anteriores: relatório por hora (HOURLY), que é a base oficial de cobrança do NewsBreak.
// Uma leitura só é gravada depois de a resposta inteira do dia ser válida; falha preserva a leitura anterior.
const store = require('../db');
const panelTz = require('../timezone');
const { addDays, dateInTz, redact } = require('../util');

const BASE = () => (process.env.NEWSBREAK_API_URL || 'https://business.newsbreak.com/business-api/v1').replace(/\/+$/, '');
const SECRET = 'newsbreak.token';
const FIRST_DAYS = 30;      // primeira leitura: últimos 30 dias
const ROUTINE_DAYS = 3;     // depois: hoje e os dois dias anteriores
const CODES = { 403: 'sem permissão', 4031: 'não autenticado', 4033: 'chave de acesso inválida', 4034: 'limite de consultas atingido', '-1': 'erro desconhecido do NewsBreak' };

const configured = () => !!store.getSecret(SECRET);
const enabled = () => configured() && store.getSetting('newsbreak.official') !== false;

class NbError extends Error { constructor(message, code) { super(message); this.code = code; } }

async function call(path, { method = 'GET', body } = {}) {
  const token = store.getSecret(SECRET);
  if (!token) throw new NbError('NewsBreak: falta a chave de acesso.', 4033);
  let res;
  try {
    res = await fetch(`${BASE()}${path}`, { method, headers: { 'Access-Token': token, 'Content-Type': 'application/json', Accept: 'application/json' }, body, signal: AbortSignal.timeout(45000) });
  } catch (e) { throw new NbError(`NewsBreak fora do ar ou sem resposta (${e.name === 'TimeoutError' ? 'tempo esgotado' : 'falha de conexão'}).`); }
  const text = await res.text();
  let j; try { j = JSON.parse(text); } catch { throw new NbError(`NewsBreak respondeu HTTP ${res.status} sem JSON.`, res.status); }
  const code = Number(j && j.code);
  if (!res.ok || code !== 0) {
    const why = CODES[String(code)] || (j && j.errMsg ? String(j.errMsg).slice(0, 200) : `HTTP ${res.status}`);
    throw new NbError(redact(`NewsBreak: ${why}${j && j.errMsg && CODES[String(code)] ? ` (${String(j.errMsg).slice(0, 120)})` : ''}.`), Number.isFinite(code) ? code : res.status);
  }
  return j.data || {};
}

/** Organizações em que a chave é administradora (para filtrar o relatório). Lista vazia não impede a leitura. */
async function orgs() {
  try {
    const d = await call('/org/admin-orgs');
    return (Array.isArray(d.list) ? d.list : []).filter((o) => /^\d+$/.test(String(o.id))).map((o) => ({ id: String(o.id), name: String(o.name || '') }));
  } catch (e) { if (e.code === 4033 || e.code === 4031) throw e; return []; }
}

/** Hora (0–23) de uma linha do relatório. O formato documentado é "string": aceita "5", "05", "05:00", "2026-11-23 05:00:00" e "5 AM". */
function hourOf(v) {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 23) return v;
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{1,2})\s*(AM|PM)$/i);
  if (m) { const h = Number(m[1]) % 12; return m[2].toUpperCase() === 'PM' ? h + 12 : h; }
  m = s.match(/(?:^|[ T])(\d{1,2})(?::\d{2}){0,2}$/);
  if (m) { const h = Number(m[1]); if (h >= 0 && h <= 23) return h; }
  return null;
}
const cents = (r) => { const v = r.costDecimal ?? r.cost; const n = Number(v); if (v === null || v === undefined || v === '' || !Number.isFinite(n) || n < 0) throw new NbError('NewsBreak: gasto inválido no relatório. Leitura anterior preservada.'); return n; };

/** Relatório de um dia (fuso do painel), por hora, conta e campanha. */
async function report(date, dataSource, orgIds) {
  const body = { name: `controle-dtc ${date}`, timezone: panelTz.current(), dateRange: 'FIXED', startDate: date, endDate: date, dataSource,
    dimensions: ['HOUR', 'AD_ACCOUNT', 'CAMPAIGN'], metrics: ['COST', 'IMPRESSION', 'CLICK'] };
  let json = JSON.stringify(orgIds.length ? { ...body, filter: 'ORG', filterIds: '__IDS__' } : body);
  // IDs do NewsBreak passam de 2^53: vão como números literais, sem passar por Number().
  if (orgIds.length) json = json.replace('"__IDS__"', `[${orgIds.join(',')}]`);
  const d = await call('/reports/getIntegratedReport', { method: 'POST', body: json });
  if (!Array.isArray(d.rows)) throw new NbError('NewsBreak: relatório sem a lista de linhas. Leitura anterior preservada.');
  const rows = [];
  for (const r of d.rows) {
    const hour = hourOf(r.hour);
    if (hour === null) throw new NbError('NewsBreak: hora inválida no relatório. Leitura anterior preservada.');
    if (r.date && /^\d{4}-\d{2}-\d{2}/.test(String(r.date)) && String(r.date).slice(0, 10) !== date) continue;
    const campaign = String(r.campaignId ?? '').trim();
    rows.push({ hour, account_id: String(r.adAccountId ?? ''), account: String(r.adAccount ?? ''), campaign_id: campaign, campaign: String(r.campaign ?? ''),
      spend: cents(r) / 100, impressions: Number(r.impression) || 0, clicks: Number(r.click) || 0 });
  }
  return rows;
}

/** Junta linhas repetidas (mesma hora/conta/campanha). */
function collapse(rows) {
  const m = new Map();
  for (const r of rows) {
    const k = `${r.hour}|${r.account_id}|${r.campaign_id}`;
    const o = m.get(k) || { ...r, spend: 0, impressions: 0, clicks: 0 };
    o.spend += r.spend; o.impressions += r.impressions; o.clicks += r.clicks; m.set(k, o);
  }
  return [...m.values()];
}

let busy = null;
async function sync(opts = {}) {
  if (!configured()) return { skipped: true, message: 'Sem chave de acesso do NewsBreak.' };
  if (busy) return busy;
  busy = (async () => {
    const tz = panelTz.current(); const today = dateInTz(new Date(), tz);
    const known = store.get('SELECT COUNT(*) n FROM nb_spend_days WHERE panel_tz=?', tz).n;
    let from = opts.from || addDays(today, -((known ? ROUTINE_DAYS : FIRST_DAYS) - 1));
    const to = opts.to && opts.to < today ? opts.to : today;
    if (from < addDays(today, -89)) from = addDays(today, -89);
    const orgList = await orgs();
    const ids = orgList.map((o) => o.id);
    const accounts = new Map(); const errors = []; const read = []; let total = 0; let rowsN = 0; let todayTotal = null; let todaySource = null;
    for (let date = to; date >= from; date = addDays(date, -1)) {
      let rows; let source = date === today ? 'REALTIME' : 'HOURLY';
      try {
        try { rows = await report(date, source, ids); }
        catch (e) {
          // Tempo real sem suporte à quebra por hora (ou fora do ar): cai para o relatório por hora.
          if (source !== 'REALTIME' || [4031, 4033, 4034].includes(e.code)) throw e;
          source = 'HOURLY'; rows = await report(date, source, ids);
        }
      } catch (e) {
        errors.push(`${date}: ${e.message}`);
        if ([4031, 4033, 4034].includes(e.code)) break; // chave inválida ou limite: não insiste nos outros dias
        continue;
      }
      rows = collapse(rows);
      const sum = rows.reduce((a, r) => a + r.spend, 0);
      const prev = store.get('SELECT spend, data_source FROM nb_spend_days WHERE panel_tz=? AND date=?', tz, date);
      // Relatório por hora ainda vazio para um dia que o tempo real já tinha lido: a consolidação do NewsBreak atrasou.
      if (source === 'HOURLY' && !rows.length && prev && prev.spend > 0.005) { read.push(date); continue; }
      const at = new Date().toISOString();
      store.tx(() => {
        store.run('DELETE FROM nb_spend_hourly WHERE panel_tz=? AND date=?', tz, date);
        store.upsert('nb_spend_hourly', rows.map((r) => ({ panel_tz: tz, date, hour: r.hour, account_id: r.account_id, campaign_id: r.campaign_id, campaign: r.campaign, spend: r.spend, impressions: r.impressions, clicks: r.clicks })));
        store.upsert('nb_spend_days', [{ panel_tz: tz, date, spend: sum, rows: rows.length, data_source: source, fetched_at: at }]);
      });
      for (const r of rows) if (r.account_id) accounts.set(r.account_id, r.account || accounts.get(r.account_id) || '');
      read.push(date); total += sum; rowsN += rows.length;
      if (date === today) { todayTotal = sum; todaySource = source; }
    }
    const value = { at: new Date().toISOString(), from, to, days: read.length, rows: rowsN, today: todayTotal, today_source: todaySource,
      orgs: orgList.map((o) => o.name || o.id), accounts: [...accounts].map(([id, name]) => ({ id, name })), errors: errors.slice(0, 5) };
    store.snapshot('newsbreak_spend.last_sync', value);
    const fmt = (n) => `US$ ${n.toFixed(2)}`;
    const message = read.length
      ? `${read.length} dia(s) lido(s) do NewsBreak${todayTotal !== null ? `; hoje ${fmt(todayTotal)}${todaySource === 'HOURLY' ? ' (relatório por hora)' : ' (tempo real)'}` : ''}${errors.length ? ` · ${errors.length} dia(s) com falha: ${errors[0]}` : ''}`
      : `Nada lido do NewsBreak: ${errors[0] || 'sem resposta'}`;
    if (!read.length) throw new NbError(message);
    return { rows: rowsN, partial: errors.length > 0, message };
  })();
  try { return await busy; } finally { busy = null; }
}

/** Teste da chave (Configurações): só leitura, consulta o relatório de hoje. */
async function test() {
  try {
    const list = await orgs();
    const rows = collapse(await report(dateInTz(new Date(), panelTz.current()), 'REALTIME', list.map((o) => o.id)).catch(() => report(dateInTz(new Date(), panelTz.current()), 'HOURLY', list.map((o) => o.id))));
    const sum = rows.reduce((a, r) => a + r.spend, 0); const camps = new Set(rows.map((r) => r.campaign_id)).size;
    require('../sync').runJob('newsbreak_spend').catch(() => {});
    return { ok: true, message: `Conectado ao NewsBreak${list.length ? ` (${list.map((o) => o.name || o.id).join(', ')})` : ''}. Hoje: US$ ${sum.toFixed(2)} em ${camps} campanha(s). A primeira leitura dos últimos ${FIRST_DAYS} dias começou.` };
  } catch (e) { return { ok: false, message: e.message }; }
}

/** Gasto oficial por campanha/dia do período (fuso do painel). Só dias com leitura válida. */
function adjustments(from, to) {
  const out = { days: new Map(), spend: new Map(), names: new Map() };
  if (!enabled()) return out;
  const tz = panelTz.current();
  for (const d of store.all('SELECT date, fetched_at, data_source FROM nb_spend_days WHERE panel_tz=? AND date>=? AND date<=?', tz, from, to)) out.days.set(d.date, d);
  if (!out.days.size) return out;
  for (const r of store.all('SELECT date, campaign_id, MAX(campaign) name, SUM(spend) spend FROM nb_spend_hourly WHERE panel_tz=? AND date>=? AND date<=? GROUP BY date, campaign_id', tz, from, to)) {
    out.spend.set(`${r.date}|${r.campaign_id}`, r.spend);
    if (r.name) out.names.set(r.campaign_id, r.name);
  }
  return out;
}

/** Para o hora a hora de um dia: diferença por hora entre o gasto do NewsBreak e o custo do RedTrack nas linhas do NewsBreak. */
function dayDetail(date, sourceIds) {
  const deltas = new Map(); const covered = new Map();
  if (!enabled() || !sourceIds.size) return { deltas, covered };
  const tz = panelTz.current();
  if (!store.get('SELECT 1 FROM nb_spend_days WHERE panel_tz=? AND date=?', tz, date)) return { deltas, covered };
  const all = new Set(Array.from({ length: 24 }, (_, h) => h));
  const ids = [...sourceIds]; const marks = ids.map(() => '?').join(',');
  for (const r of store.all(`SELECT hour, rt_campaign_id c, SUM(cost) cost FROM rt_hourly WHERE date=? AND source_id IN (${marks}) GROUP BY hour, rt_campaign_id`, date, ...ids)) {
    deltas.set(r.hour, (deltas.get(r.hour) || 0) - (r.cost || 0)); if (r.c) covered.set(r.c, all);
  }
  for (const r of store.all('SELECT hour, campaign_id c, SUM(spend) spend FROM nb_spend_hourly WHERE panel_tz=? AND date=? GROUP BY hour, campaign_id', tz, date)) {
    deltas.set(r.hour, (deltas.get(r.hour) || 0) + r.spend); if (r.c) covered.set(r.c, all);
  }
  return { deltas, covered };
}

function status() {
  const tz = panelTz.current(); const today = dateInTz(new Date(), tz);
  const day = store.get('SELECT spend, fetched_at, data_source FROM nb_spend_days WHERE panel_tz=? AND date=?', tz, today);
  const range = store.get('SELECT MIN(date) since, COUNT(*) n FROM nb_spend_days WHERE panel_tz=?', tz) || {};
  const snap = store.snapshot('newsbreak_spend.last_sync');
  return { configured: configured(), enabled: enabled(), since: range.since || null, days: range.n || 0,
    today: day ? { spend: day.spend, read_at: day.fetched_at, data_source: day.data_source, stale: Date.now() - Date.parse(day.fetched_at) > 20 * 60000 } : null,
    last_sync: snap ? snap.value : null };
}

module.exports = { sync, test, adjustments, dayDetail, status, enabled, configured, hourOf, call, orgs, SECRET };
