'use strict';
// Gasto mesclado: o TRACKING vem do RedTrack, o GASTO das campanhas do Meta vem do DirectAds.
//
// O DirectAds entrega o gasto de cada campanha por DIA DA CONTA DE ANÚNCIO (fuso da conta, ex.: Los Angeles),
// e o painel trabalha em dias do fuso do RedTrack (ex.: São Paulo). Para juntar os dois sem distorcer os dias:
//   1. pegamos o total da campanha no dia da conta (DirectAds);
//   2. repartimos esse total pelas horas daquele dia usando o formato hora a hora do RedTrack
//      (custo já sincronizado onde existe; cliques x CPC da campanha nas horas em que o custo ainda não chegou);
//   3. somamos as horas de volta por dia do fuso do painel.
// Assim o total de cada dia da conta bate com o Meta, e cada hora cai no dia certo do painel.
// Onde o DirectAds não tem número (dias antes de o painel ser ligado, outras fontes de tráfego), vale o RedTrack.
const store = require('./db');
const fx = require('./fx');
const panelTz = require('./timezone');
const official = require('./meta-spend');
const { addDays, dateInTz, zonedToUtc, safeTz } = require('./util');

const HOUR = 3600000;
const enabled = () => ['directads', 'meta'].includes(store.getSetting('spend.source'));

/** Reparte o total `T` entre as horas (cada uma com cost e clicks do RedTrack). Devolve o gasto por hora. */
function allocate(hours, T) {
  const rtSum = hours.reduce((a, h) => a + h.cost, 0);
  if (T <= rtSum) {
    const f = rtSum > 0 ? T / rtSum : 0;
    return hours.map((h) => h.cost * f);
  }
  const missing = T - rtSum;
  const costed = hours.filter((h) => h.cost > 0 && h.clicks > 0);
  if (!costed.length) {
    // Nenhuma hora com custo ainda: reparte pelos cliques (ou por igual, se nem cliques há).
    const K = hours.reduce((a, h) => a + h.clicks, 0);
    return hours.map((h) => h.cost + missing * (K > 0 ? h.clicks / K : 1 / hours.length));
  }
  const cpc = costed.reduce((a, h) => a + h.cost, 0) / costed.reduce((a, h) => a + h.clicks, 0);
  // Horas "atrasadas": têm cliques e o custo está bem abaixo do normal da campanha (o RedTrack ainda não recebeu do Meta).
  const est = hours.map((h) => (h.clicks > 0 && h.cost < 0.5 * h.clicks * cpc ? h.clicks * cpc - h.cost : 0));
  const E = est.reduce((a, b) => a + b, 0);
  // O que falta cabe nas horas atrasadas: vai todo para elas, na proporção do que cada uma deve.
  if (E > 0 && missing <= E) return hours.map((h, i) => h.cost + missing * (est[i] / E));
  // Falta mais do que as horas atrasadas explicam: elas recebem a estimativa cheia e o resto sobe tudo por igual (em %).
  const base = rtSum + E;
  return hours.map((h, i) => (h.cost + est[i]) * (T / base));
}

/** Data e hora (0-23) de um instante em um fuso. */
const hourFmt = new Map();
function localHour(instant, tz) {
  if (!hourFmt.has(tz)) hourFmt.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }));
  const p = Object.fromEntries(hourFmt.get(tz).formatToParts(instant).map((x) => [x.type, x.value]));
  return [`${p.year}-${p.month}-${p.day}`, Number(p.hour) % 24];
}

/** Primeiro índice de `list` (ordenada por `t`) com t >= x. */
function lowerBound(list, x) {
  let lo = 0; let hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid].t < x) lo = mid + 1; else hi = mid; }
  return lo;
}

/**
 * Faz a mescla para os dias [from, to] (fuso do painel), sem gravar nada. Devolve:
 *  - rows: uma linha por (dia, campanha do Meta) em que alguma hora usou o número do DirectAds;
 *  - hourDelta: por hora, quanto o gasto mesclado difere do custo do RedTrack (gráfico de hoje, hora a hora);
 *  - covered: por dia e campanha, as horas que já estão cobertas por uma leitura do DirectAds.
 */
function compute({ from, to }) {
  const tz = panelTz.current();
  const now = new Date();
  const hourlyFrom = store.getSetting('redtrack.hourly_from');
  const hourDelta = new Map(); // "dia|hora" -> gasto mesclado − custo do RedTrack
  const covered = new Map();   // "dia|campanha" -> Set(horas)
  const byAccDate = new Map(); // "dia do painel|dia da conta" -> gasto (de qual dia do Meta veio o gasto de cada dia do painel)
  if (hourlyFrom && from < hourlyFrom) from = hourlyFrom;
  if (!enabled() || !hourlyFrom || from > to) return { from, to, rows: [], hourDelta, covered, byAccDate };
  const credit = (date, accDate, v) => { const k = `${date}|${accDate}`; byAccDate.set(k, (byAccDate.get(k) || 0) + v); };
  const bump = (date, hour, v) => { const k = `${date}|${hour}`; hourDelta.set(k, (hourDelta.get(k) || 0) + v); };
  const cover = (date, c, hour) => { const k = `${date}|${c}`; if (!covered.has(k)) covered.set(k, new Set()); covered.get(k).add(hour); };

  // Horas do RedTrack por campanha (um dia a mais de cada lado: o dia da conta atravessa dois dias do painel).
  const hFrom = addDays(from, -1) < hourlyFrom ? hourlyFrom : addDays(from, -1);
  const hTo = addDays(to, 1);
  const hours = store.all(`SELECT date, hour, rt_campaign_id AS c, SUM(clicks) AS clicks, SUM(cost) AS cost
                           FROM rt_hourly WHERE date >= ? AND date <= ? AND rt_campaign_id != '' GROUP BY date, hour, rt_campaign_id`, hFrom, hTo);
  // Instante do começo de cada hora do painel (em cache: são poucas horas distintas).
  const startCache = new Map();
  const startOf = (date, hour) => { const k = `${date}|${hour}`; if (!startCache.has(k)) startCache.set(k, zonedToUtc(date, hour, tz).getTime()); return startCache.get(k); };
  const byCampaign = new Map();
  for (const h of hours) { if (!byCampaign.has(h.c)) byCampaign.set(h.c, []); byCampaign.get(h.c).push({ ...h, t: startOf(h.date, h.hour), adj: null, final: false }); }
  for (const list of byCampaign.values()) list.sort((a, b) => a.t - b.t);

  // Totais do DirectAds por campanha e dia da conta.
  const da = store.all(`SELECT d.campaign_id AS c, d.date AS acc_date, d.spend, d.final, d.updated_at, c.account_id, a.timezone AS acc_tz, COALESCE(c.currency, a.currency, 'USD') AS currency
                        FROM da_campaign_daily d JOIN da_campaigns c ON c.id = d.campaign_id LEFT JOIN da_accounts a ON a.id = c.account_id
                        WHERE d.date >= ? AND d.date <= ?`, addDays(from, -2), addDays(to, 1));
  const synthetic = []; // [{date, hour, c, spend, account_id, final}] campanhas com gasto no Meta e nenhuma linha no RedTrack
  const meta = new Map(); // c -> account_id

  for (const row of da) {
    const accTz = safeTz(row.acc_tz);
    let T = Number(row.spend) || 0;
    if (row.currency === 'BRL') T = fx.toUsd(T, 'BRL', row.acc_date);
    else if (row.currency !== 'USD') continue; // moeda sem conversão conhecida: fica o custo do RedTrack
    // O dia da conta precisa estar inteiro dentro das horas que temos do RedTrack.
    const dayStart = zonedToUtc(row.acc_date, 0, accTz).getTime(); const dayEnd = zonedToUtc(addDays(row.acc_date, 1), 0, accTz).getTime();
    if (dateInTz(new Date(dayStart), tz) < hourlyFrom) continue;
    // Dia fechado cobre o dia inteiro; dia parcial cobre só até o instante em que o DirectAds foi lido.
    const read = Date.parse(row.updated_at) || now.getTime();
    const coverEnd = row.final ? dayEnd : Math.min(dayEnd, read);
    if (coverEnd <= dayStart) continue;
    meta.set(row.c, row.account_id);
    const all = byCampaign.get(row.c) || [];
    const list = all.slice(lowerBound(all, dayStart), lowerBound(all, coverEnd));
    const rtSum = list.reduce((a, h) => a + h.cost, 0);
    // Dia fechado: vale o número do DirectAds. Parcial: o gasto só cresce, então nunca fica abaixo do que o RedTrack já tem.
    if (!row.final && !official.enabled()) T = Math.max(T, rtSum);
    // DirectAds devolveu zero para uma campanha em que o RedTrack tem custo: mais provável leitura falha do que gasto zero.
    if (T <= 0.005 && rtSum > 0.005) continue;
    if (!list.length) {
      if (T <= 0.005) continue;
      // Sem nenhuma linha no RedTrack: reparte por igual nas horas já decorridas do dia da conta.
      const nHours = Math.max(1, Math.round((coverEnd - dayStart) / HOUR));
      for (let i = 0; i < nHours; i++) {
        const [date, hour] = localHour(new Date(dayStart + i * HOUR + HOUR / 2), tz);
        synthetic.push({ date, hour, c: row.c, spend: T / nHours, account_id: row.account_id, final: !!row.final, accDate: row.acc_date });
      }
      continue;
    }
    const adj = allocate(list, T);
    list.forEach((h, i) => { h.adj = adj[i]; h.final = !!row.final; h.accDate = row.acc_date; });
  }

  // De volta para os dias do painel.
  const out = new Map();
  const key = (d, c) => `${d}|${c}`;
  for (const [c, list] of byCampaign) {
    for (const h of list) {
      if (h.date < from || h.date > to) continue;
      const k = key(h.date, c);
      let o = out.get(k);
      if (!o) { o = { date: h.date, rt_campaign_id: c, spend: 0, rt_cost: 0, covered: false, open: 0, untracked: 0, account_id: meta.get(c) || null }; out.set(k, o); }
      o.rt_cost += h.cost;
      if (h.adj !== null) { o.spend += h.adj; o.covered = true; bump(h.date, h.hour, h.adj - h.cost); cover(h.date, c, h.hour); credit(h.date, h.accDate, h.adj); if (!h.final) o.open = 1; } else { o.spend += h.cost; o.open = 1; }
    }
  }
  for (const s of synthetic) {
    if (s.date < from || s.date > to) continue;
    const k = key(s.date, s.c);
    let o = out.get(k);
    if (!o) { o = { date: s.date, rt_campaign_id: s.c, spend: 0, rt_cost: 0, covered: true, open: 0, untracked: 1, account_id: s.account_id }; out.set(k, o); }
    o.spend += s.spend; o.covered = true; if (!s.final) o.open = 1; bump(s.date, s.hour, s.spend); cover(s.date, s.c, s.hour); credit(s.date, s.accDate, s.spend);
  }
  const stamp = now.toISOString();
  // open = 1: o dia ainda tem horas sem o número fechado do DirectAds (parciais ou só RedTrack). Na leitura, essas
  // linhas nunca ficam abaixo do custo que o RedTrack tem para o dia (ver metrics.mergedSpend).
  const rows = [...out.values()].filter((o) => o.covered).map((o) => ({ date: o.date, rt_campaign_id: o.rt_campaign_id, spend: o.spend, rt_cost: o.rt_cost, untracked: o.untracked, open: o.open, account_id: o.account_id, updated_at: stamp }));
  return { from, to, rows, hourDelta, covered, byAccDate };
}

/**
 * Recalcula a tabela spend_adj para os dias [from, to] (fuso do painel; padrão: os últimos 8 dias).
 * Guarda uma linha por (dia, campanha do Meta) sempre que alguma hora daquele dia usou o número do DirectAds.
 */
function rebuild({ from, to, full = false } = {}) {
  if (!enabled()) { store.run('DELETE FROM spend_adj'); return { rows: 0 }; }
  const today = dateInTz(new Date(), panelTz.current());
  // full = desde o primeiro dia com horas guardadas (usado ao religar a mescla nas Configurações).
  if (full) from = store.getSetting('redtrack.hourly_from') || from;
  const r = compute({ from: from || addDays(today, -8), to: to || today });
  if (!store.getSetting('redtrack.hourly_from') || r.from > r.to) return { rows: 0 };
  store.tx(() => {
    store.run('DELETE FROM spend_adj WHERE date >= ? AND date <= ?', r.from, r.to);
    store.upsert('spend_adj', r.rows);
  });
  return { rows: r.rows.length };
}

/** Para um dia: diferença por hora entre o gasto mesclado e o custo do RedTrack, e as horas cobertas por campanha. */
function dayDetail(date) { return withNewsbreak(date, baseDetail(date)); }
/** Soma ao hora a hora a diferença entre o gasto oficial do NewsBreak e o custo do RedTrack nas linhas do NewsBreak. */
function withNewsbreak(date, det) {
  const nbIds = new Set(store.all("SELECT id, extra FROM rt_entities WHERE kind='source'").filter((r) => { try { return String(JSON.parse(r.extra || '{}').alias || '').toLowerCase() === 'newsbreak'; } catch { return false; } }).map((r) => r.id));
  const nb = require('./integrations/newsbreak-spend').dayDetail(date, nbIds);
  for (const [h, v] of nb.deltas) det.deltas.set(h, (det.deltas.get(h) || 0) + v);
  for (const [c, set] of nb.covered) det.covered.set(c, set);
  return det;
}
function baseDetail(date) {
  if (official.enabled()) return official.dayDetail(date, adjustments(date, date));
  const r = compute({ from: date, to: date });
  const deltas = new Map(); const covered = new Map(); const byAccDate = new Map();
  for (const [k, v] of r.hourDelta) { const [d, h] = k.split('|'); if (d === date) deltas.set(Number(h), v); }
  for (const [k, set] of r.covered) { const i = k.indexOf('|'); if (k.slice(0, i) === date) covered.set(k.slice(i + 1), set); }
  for (const [k, v] of r.byAccDate) { const [d, acc] = k.split('|'); if (d === date) byAccDate.set(acc, v); }
  return { deltas, covered, byAccDate };
}

/** Mapa "dia|campanha" -> ajuste, para o período. Vazio quando a fonte do gasto é o RedTrack. */
function adjustments(from, to) {
  const m = new Map();
  if (!enabled()) return m;
  for (const r of store.all('SELECT * FROM spend_adj WHERE date >= ? AND date <= ?', from, to)) m.set(`${r.date}|${r.rt_campaign_id}`, r);
  return official.enabled() ? official.adjustments(from, to, m) : m;
}

function info(from, to) {
  if (official.enabled()) return official.info(from, to);
  const r = store.get('SELECT MIN(date) AS since, MAX(updated_at) AS updated_at, COUNT(*) AS n FROM spend_adj') || {};
  const last = store.get("SELECT MAX(finished_at) AS t FROM sync_log WHERE integration = 'directads' AND status IN ('ok', 'partial')");
  return { source: store.getSetting('spend.source'), since: r.since || null, rows: r.n || 0, directads_synced_at: last ? last.t : null };
}

module.exports = { rebuild, adjustments, allocate, info, enabled, dayDetail, compute };
