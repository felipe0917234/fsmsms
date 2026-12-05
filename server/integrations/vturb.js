'use strict';
// VTurb (player da VSL) — Analytics API oficial (https://vturb.gitbook.io/analytics-api).
// O que o painel busca: os vídeos da conta, os números de cada vídeo por dia (visitas, plays, quem chegou ao pitch,
// cliques no botão) e os mesmos números separados pelos parâmetros da URL (utm_id = campanha do Meta,
// utm_content = anúncio, utm_term = conjunto). Retenção segundo a segundo e cortes por país/aparelho são consultados
// na hora, com cache.
const config = require('../config');
const store = require('../db');
const panelTz = require('../timezone');
const { RateLimiter } = require('../ratelimit');
const { fetchJson, dateInTz, addDays, num, HttpError, sleep, redact } = require('../util');
const redtrack = () => require('./redtrack'); // carregado sob demanda (evita dependência circular)

// O plano básico do VTurb libera 60 consultas por minuto: o painel fica bem abaixo disso.
const limiter = new RateLimiter(Number(process.env.VT_BURST) || 20, Number(process.env.VT_REFILL_MS) || 2500);
const key = () => store.getSecret('vturb.api_key');
const configured = () => !!key();

async function call(method, path, payload, attempt = 0) {
  if (!configured()) throw new HttpError(400, 'Cadastre a chave da API do VTurb em Configurações.');
  await limiter.take();
  let url = config.VTURB_API.replace(/\/$/, '') + path;
  const opts = { method, headers: { 'X-Api-Token': key(), 'X-Api-Version': 'v1', Accept: 'application/json' }, timeout: 60000 };
  if (method === 'GET') { const q = new URLSearchParams(Object.entries(payload || {}).filter(([, v]) => v !== undefined && v !== null && v !== '')); if ([...q].length) url += `?${q}`; }
  else { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(payload || {}); }
  try {
    return await fetchJson(url, opts);
  } catch (e) {
    if (e.status === 429 && attempt < 2) { await sleep(Number(process.env.VT_RETRY_MS) || 20000); return call(method, path, payload, attempt + 1); }
    if (e.status === 401) throw new HttpError(400, 'O VTurb recusou a chave da API. Gere uma nova em VTurb › Configurações › Analytics API e cadastre de novo.');
    if (e.status === 429) throw new Error('O VTurb limitou as consultas (cota por minuto/dia do seu plano). O painel tenta de novo na próxima sincronização.');
    throw e;
  }
}

const day0 = (d) => `${d} 00:00:00`;
const day1 = (d) => `${d} 23:59:59`;
const list = (r) => (Array.isArray(r) ? r : (r && Array.isArray(r.data) ? r.data : (r && typeof r === 'object' && Object.keys(r).length ? [r] : [])));
const first = (o, ...names) => { for (const n of names) if (o[n] !== undefined && o[n] !== null) return num(o[n]); return 0; };

/** Linha de números no formato do painel, a partir de um objeto "Stats" do VTurb. */
function statsRow(o) {
  return {
    views: first(o, 'total_viewed'), visitors: first(o, 'total_viewed_device_uniq', 'total_viewed_session_uniq', 'total_viewed'),
    plays: first(o, 'total_started'), players: first(o, 'total_started_device_uniq', 'total_started_session_uniq', 'total_started'),
    finished: first(o, 'total_finished_device_uniq', 'total_finished_session_uniq', 'total_finished'),
    clicks: first(o, 'total_clicked'), clickers: first(o, 'total_clicked_device_uniq', 'total_clicked_session_uniq', 'total_clicked'),
    over_pitch: first(o, 'total_over_pitch'), under_pitch: first(o, 'total_under_pitch'),
    conversions: first(o, 'total_conversions'), amount_usd: first(o, 'total_amount_usd') / 100, engagement: first(o, 'engagement_rate'), // valores vêm em centavos
  };
}
const dateKey = (o) => String(o.date_key || o.date || o.day || '').slice(0, 10);

// ---- vídeos ------------------------------------------------------------------------------------
const simple = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
/** Produtos que o painel conhece (primeira etiqueta do nome das campanhas do Meta). */
function knownProducts() {
  const metrics = require('../metrics'); const fix = require('../products').canonical;
  const names = new Set();
  for (const r of store.all("SELECT DISTINCT name FROM rt_names WHERE kind = 'campaign'")) { const p = fix(metrics.parseName(r.name).product); if (p) names.add(p); }
  for (const r of store.all('SELECT DISTINCT name FROM da_campaigns')) { const p = fix(metrics.parseName(r.name).product); if (p) names.add(p); }
  return [...names];
}
function guessProduct(playerName, products = knownProducts()) {
  const n = simple(playerName);
  if (!n) return '';
  // o nome de produto mais longo que aparece no nome do vídeo (evita "Memo" ganhar de "MemoFlow")
  return products.filter((p) => simple(p).length >= 3 && n.includes(simple(p))).sort((a, b) => b.length - a.length)[0] || '';
}

async function syncPlayers() {
  const raw = list(await call('GET', '/players/list'));
  const now = new Date().toISOString();
  const products = knownProducts();
  const known = new Map(store.all('SELECT id, product, product_manual FROM vt_players').map((p) => [p.id, p]));
  const rows = raw.filter((p) => p && p.id).map((p) => {
    const old = known.get(String(p.id));
    return { id: String(p.id), name: String(p.name || ''), pitch_time: Math.round(num(p.pitch_time)), duration: Math.round(num(p.duration)), created_at: String(p.created_at || ''),
      product: old && old.product_manual ? old.product : (guessProduct(p.name, products) || (old && old.product) || ''), product_manual: old ? old.product_manual : 0, updated_at: now };
  });
  store.upsert('vt_players', rows);
  return rows;
}
/** Vídeos conhecidos. Quem ainda não tem produto ganha o palpite pelo nome (as campanhas podem ter chegado depois do vídeo). */
function players() {
  const rows = store.all('SELECT * FROM vt_players ORDER BY created_at DESC');
  if (rows.some((p) => !p.product && !p.product_manual)) {
    const products = knownProducts();
    for (const p of rows) {
      if (p.product || p.product_manual) continue;
      const g = guessProduct(p.name, products);
      if (g) { p.product = g; store.run('UPDATE vt_players SET product = ? WHERE id = ?', g, p.id); }
    }
  }
  return rows;
}
const player = (id) => store.get('SELECT * FROM vt_players WHERE id = ?', id);

// ---- sincronização ----------------------------------------------------------------------------
const queryKeys = () => { const k = store.getSetting('vturb.query_keys'); return Array.isArray(k) && k.length ? k.map(String).slice(0, 8) : ['utm_id', 'utm_content', 'utm_term']; };

/** Vídeos com visitas no período (uma consulta para a conta toda). */
async function activePlayers(from, to, all) {
  try {
    const raw = list(await call('POST', '/events/total_by_company_players', { events: ['viewed'], start_date: day0(from), end_date: day1(to) }));
    const views = new Map();
    for (const r of raw) if (r && r.player_id) views.set(String(r.player_id), (views.get(String(r.player_id)) || 0) + num(r.total));
    const active = all.filter((p) => (views.get(p.id) || 0) > 0).sort((a, b) => views.get(b.id) - views.get(a.id));
    if (active.length) return active.slice(0, 12);
  } catch (e) { if (e instanceof HttpError) throw e; /* cai para a lista por data de criação */ }
  // Sem a resposta acima: os que já tiveram dados e os mais novos.
  const withData = new Set(store.all('SELECT DISTINCT player_id FROM vt_daily WHERE date >= ?', addDays(to, -14)).map((r) => r.player_id));
  return [...all.filter((p) => withData.has(p.id)), ...all.filter((p) => !withData.has(p.id))].slice(0, 6);
}

async function syncPlayer(p, from, to, tz, now) {
  const base = { player_id: p.id, start_date: day0(from), end_date: day1(to), timezone: tz, ...(p.duration ? { video_duration: p.duration } : {}), ...(p.pitch_time ? { pitch_time: p.pitch_time } : {}) };
  let rows = 0;
  // O VTurb costuma devolver também uma linha zerada do dia anterior ao pedido: só vale o que está dentro do período.
  const inRange = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= from && d <= to;
  const days = list(await call('POST', '/sessions/stats_by_day', base)).map((o) => ({ date: dateKey(o), player_id: p.id, ...statsRow(o), synced_at: now })).filter((r) => inRange(r.date));
  store.tx(() => { store.run('DELETE FROM vt_daily WHERE player_id = ? AND date >= ? AND date <= ?', p.id, from, to); store.upsert('vt_daily', days); });
  rows += days.length;
  // Origem do tráfego: os mesmos números por parâmetro da URL (campanha, conjunto, anúncio). Precisa da duração do vídeo.
  // Um dia por consulta: nesta rota o VTurb agrupa pelo dia em UTC (parte das visitas da noite sai com a data de
  // "amanhã"), então o que vale é o dia PEDIDO, no fuso do painel — não o dia que vem escrito na resposta.
  const keys = queryKeys();
  const merged = new Map();
  for (const day of days.filter((d) => d.visitors > 0).map((d) => d.date)) {
    const body = { ...base, start_date: day0(day), end_date: day1(day), video_duration: p.duration || 1 };
    let origin = [];
    try { origin = list(await call('POST', '/traffic_origin/stats_by_day', { ...body, query_keys: keys })); }
    catch (e) {
      if (e instanceof HttpError || e.status === 429) throw e;
      // Algumas contas só aceitam uma chave por consulta.
      for (const k of keys) { try { origin.push(...list(await call('POST', '/traffic_origin/stats_by_day', { ...body, query_keys: [k] })).map((o) => ({ query_key: k, ...o }))); } catch (e2) { if (e2 instanceof HttpError) throw e2; } }
    }
    for (const o of origin) {
      const qkey = String(o.query_key || o.field || ''); const qvalue = String(o.grouped_field ?? o.value ?? '').slice(0, 300);
      if (!qkey || !qvalue || qvalue === 'null') continue;
      const k = `${day}|${qkey}|${qvalue}`;
      const r = statsRow(o); const prev = merged.get(k);
      if (prev) { for (const m of Object.keys(r)) if (m !== 'engagement') prev[m] += r[m]; } else merged.set(k, { date: day, player_id: p.id, qkey, qvalue, ...r, synced_at: now });
    }
  }
  store.tx(() => { store.run('DELETE FROM vt_origin_daily WHERE player_id = ? AND date >= ? AND date <= ?', p.id, from, to); store.upsert('vt_origin_daily', [...merged.values()]); });
  return rows + merged.size;
}

/**
 * A VSL clique a clique: para cada click ID do RedTrack (parâmetro "rtkcid" na URL), o que aquela pessoa fez no vídeo.
 * Cruzado com o registro de cliques do RedTrack, dá a VSL por anúncio, conjunto, campanha, posicionamento, país…
 * — sem depender de UTM na página e valendo também para os dias passados.
 */
async function syncClickSessions(p, dates, tz, now) {
  let rows = 0;
  for (const date of dates) {
    const raw = list(await call('POST', '/traffic_origin/stats', { player_id: p.id, start_date: day0(date), end_date: day1(date), timezone: tz, query_key: 'rtkcid', video_duration: p.duration || 1, ...(p.pitch_time ? { pitch_time: p.pitch_time } : {}) }));
    const out = [];
    const seen = new Set();
    for (const o of raw) {
      const clickid = String(o.grouped_field ?? '').trim();
      if (!/^[\w-]{8,80}$/.test(clickid) || seen.has(clickid)) continue;
      seen.add(clickid);
      out.push({ clickid, player_id: p.id, date, viewed: first(o, 'total_viewed'), started: first(o, 'total_started'), finished: first(o, 'total_finished'), clicked: first(o, 'total_clicked'),
        over_pitch: first(o, 'total_over_pitch'), conversions: first(o, 'total_conversions'), amount_usd: first(o, 'total_amount_usd') / 100, watched: Math.max(0, Math.min(100, first(o, 'engagement_rate'))), synced_at: now });
    }
    store.tx(() => { store.run('DELETE FROM vt_clicks WHERE player_id = ? AND date = ?', p.id, date); store.upsert('vt_clicks', out); });
    rows += out.length;
  }
  return rows;
}

/** Rotina: hoje e ontem. Primeira vez (ou "completa"): os últimos 14 dias. */
async function sync(opts = {}) {
  if (!configured()) return { skipped: true, message: 'Sem chave da API do VTurb.' };
  const tz = panelTz.current(); const now = new Date().toISOString();
  const today = dateInTz(new Date(), tz);
  const empty = !store.get('SELECT 1 AS x FROM vt_daily LIMIT 1');
  const to = opts.to || today;
  const from = opts.from || addDays(today, -(opts.full || empty ? 13 : 1));
  const all = await syncPlayers();
  if (!all.length) return { rows: 0, message: 'A conta do VTurb não tem vídeos.' };
  const active = await activePlayers(from, to, all);
  let rows = 0; const failed = [];
  for (const p of active) {
    try { rows += await syncPlayer(p, from, to, tz, now); }
    catch (e) { if (e instanceof HttpError) throw e; failed.push(`${p.name || p.id}: ${redact(e.message)}`); }
  }
  // Clique a clique (só para os vídeos ligados a um produto e com tráfego de verdade no período).
  let clickRows = 0; let clickNote = ''; let clickFailed = false;
  try {
    const firstClicks = !store.get('SELECT 1 AS x FROM vt_clicks LIMIT 1');
    const cFrom = opts.from || addDays(today, -(opts.full || firstClicks ? 13 : 1));
    const busy = store.all('SELECT player_id, date FROM vt_daily WHERE date >= ? AND date <= ? AND visitors >= 20 ORDER BY date', cFrom, to);
    const withProduct = new Map(players().filter((p) => p.product).map((p) => [p.id, p]));
    const byPlayer = new Map();
    for (const r of busy) if (withProduct.has(r.player_id)) { if (!byPlayer.has(r.player_id)) byPlayer.set(r.player_id, []); byPlayer.get(r.player_id).push(r.date); }
    if (byPlayer.size) {
      const dates = [...new Set(busy.map((r) => r.date))].sort();
      const rc = await redtrack().syncClicks({ from: dates[0], to: dates[dates.length - 1], full: !!opts.full });
      for (const [id, ds] of byPlayer) clickRows += await syncClickSessions(withProduct.get(id), ds, tz, now);
      clickNote = ` Clique a clique: ${clickRows} sessão(ões), ${rc.rows} clique(s) novo(s) do RedTrack.`;
    }
  } catch (e) { if (e instanceof HttpError) throw e; clickNote = ` Clique a clique falhou: ${redact(e.message).slice(0, 200)}.`; clickFailed = true; }
  rows += clickRows;
  store.snapshot('vturb.last_sync', { at: now, players: active.length, from, to });
  const message = `${active.length} vídeo(s) com visitas, ${from} a ${to}.${clickNote}${failed.length ? ` Falhou: ${failed.join(' | ').slice(0, 400)}` : ''}`;
  if (failed.length && failed.length === active.length) throw new Error(message);
  return { rows, message, partial: failed.length > 0 || clickFailed };
}

// ---- consultas na hora (com cache) ---------------------------------------------------------------
const cache = new Map();
async function cached(k, ms, fn) {
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < ms) return { ...hit.value, cached: true, at: hit.at };
  const value = await fn();
  if (cache.size > 300) cache.clear();
  cache.set(k, { at: Date.now(), value });
  return { ...value, cached: false, at: Date.now() };
}
function need(id) { const p = player(id); if (!p) throw new HttpError(404, 'Vídeo não encontrado. Sincronize o VTurb.'); return p; }

/** Retenção: quantas pessoas ainda assistiam em cada momento do vídeo, e em que momento clicaram no botão. */
function retention(playerId, from, to) {
  const p = need(playerId); const tz = panelTz.current();
  return cached(`ret|${playerId}|${from}|${to}|${tz}`, 10 * 60 * 1000, async () => {
    const base = { player_id: p.id, start_date: day0(from), end_date: day1(to), timezone: tz };
    const [eng, clk] = await Promise.all([
      call('POST', '/times/user_engagement', { ...base, video_duration: p.duration || 1 }),
      call('POST', '/clicks/total_by_company_timed', base).catch(() => []),
    ]);
    let points = list(eng && eng.grouped_timed ? eng.grouped_timed : eng).map((x) => ({ t: Math.round(num(x.timed)), users: Math.round(num(x.total_users)) })).filter((x) => x.t >= 0).sort((a, b) => a.t - b.t);
    // O VTurb devolve quantas pessoas PARARAM em cada trecho; a curva de retenção é quem ainda estava assistindo
    // naquele momento, ou seja, todos os que pararam dali em diante.
    let left = points.reduce((a, x) => a + x.users, 0);
    points = points.map((x) => { const here = left; left -= x.users; return { t: x.t, users: here, stopped: x.users }; });
    const clicks = list(clk).map((x) => ({ t: Math.round(num(x.timed)), users: Math.round(num(x.total_users)) })).filter((x) => x.users > 0).sort((a, b) => a.t - b.t);
    return { player_id: p.id, duration: p.duration, pitch_time: p.pitch_time, average_watched: num(eng && eng.average_watched_time), engagement_rate: num(eng && eng.engagement_rate), points, clicks };
  });
}

const FIELDS = { country: 'País', device_type: 'Aparelho', browser: 'Navegador' };
/** Os números do vídeo cortados por país, aparelho ou navegador. */
function byField(playerId, from, to, field) {
  if (!FIELDS[field]) throw new HttpError(400, 'Corte desconhecido.');
  const p = need(playerId); const tz = panelTz.current();
  return cached(`fld|${playerId}|${from}|${to}|${field}|${tz}`, 10 * 60 * 1000, async () => {
    const raw = list(await call('POST', '/sessions/stats_by_field', { player_id: p.id, start_date: day0(from), end_date: day1(to), timezone: tz, field, video_duration: p.duration || 1, ...(p.pitch_time ? { pitch_time: p.pitch_time } : {}) }));
    return { field, rows: raw.map((o) => ({ label: String(o.grouped_field ?? o[field] ?? '(vazio)') || '(vazio)', ...statsRow(o) })).filter((r) => r.visitors > 0 || r.plays > 0).sort((a, b) => b.visitors - a.visitors) };
  });
}

/** Pessoas que entraram na página nos últimos minutos. */
function live(playerId, minutes = 30) {
  need(playerId);
  return cached(`live|${playerId}|${minutes}`, 60 * 1000, async () => {
    const raw = list(await call('GET', '/sessions/live_users', { player_id: playerId, minutes }));
    return { minutes, users: raw.reduce((a, r) => a + num(r.live_users), 0), domains: raw.map((r) => ({ domain: String(r.domain || ''), users: num(r.live_users) })) };
  });
}

async function quota() { try { return await call('GET', '/quota/usage'); } catch { return null; } }

async function test() {
  const all = await syncPlayers();
  const q = await quota();
  const day = q && Array.isArray(q.quotas) ? q.quotas.find((x) => x.interval_seconds >= 3600) : null;
  const left = day && day.queries && day.queries.remaining !== null && day.queries.remaining !== undefined ? ` Consultas restantes no período: ${day.queries.remaining}.` : '';
  return { ok: true, message: `Conectado ao VTurb: ${all.length} vídeo(s) na conta.${left}` };
}

/** Consulta livre (só leitura) para conferência: devolve a resposta do VTurb como veio. */
function raw(method, path, payload) {
  if (!/^\/(players|sessions|traffic_origin|times|clicks|events|conversions|headlines|turbo|custom_metrics|comparison_groups|quota)\/[a-z_]+$/.test(String(path))) throw new HttpError(400, 'Caminho não permitido.');
  return call(method === 'GET' ? 'GET' : 'POST', path, payload && typeof payload === 'object' ? payload : {});
}

module.exports = { configured, sync, syncPlayers, players, player, retention, byField, live, quota, test, raw, statsRow, guessProduct, FIELDS, queryKeys };
