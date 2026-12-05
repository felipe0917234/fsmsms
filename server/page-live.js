'use strict';
const crypto = require('node:crypto');
const store = require('./db');
const { HttpError, dateInTz, isDate, zonedToUtc, addDays } = require('./util');
const tz = require('./timezone');
const backredirect = require('./backredirect');
const health = require('./page-health');
const TTL = 60000;
const RETENTION = 30 * 86400000;
const MAX_TIME = 24 * 3600000;
const ID = /^[a-zA-Z0-9_-]{16,80}$/;
const text = (s, max = 120) => typeof s === 'string' ? s.replace(/[\x00-\x1f\x7f]/g, '').slice(0, max) : '';
const number = (n, max) => Number.isFinite(n) && n >= 0 ? Math.min(max, Math.floor(n)) : 0;
let lastPrune = 0;
const buckets = new Map();
function prune(now) {
  if (now - lastPrune > 3600000) { store.run('DELETE FROM page_visits WHERE last_at < ?', now - RETENTION); store.run('DELETE FROM page_taps WHERE at < ?', now - RETENTION); lastPrune = now; }
}

function originOf(value) {
  try { const u = new URL(value); return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)) ? u.origin : ''; } catch { return ''; }
}
function settings() {
  return store.getSetting('page_live.config') || { site: '', origins: [] };
}
// Domínios para onde os anúncios apontam, lidos da Meta (meta_ad_review). Quando o endereço do anúncio exibe a página
// dentro dele mesmo, em vez de redirecionar, o sinal chega com esse domínio como origem.
let adCache = { at: 0, list: [] };
function adOrigins(now = Date.now()) {
  if (now - adCache.at < 60000 && now >= adCache.at) return adCache.list;
  let list = [];
  try { list = store.all("SELECT DISTINCT domain FROM meta_ad_review WHERE domain != '' LIMIT 300").map((r) => originOf('https://' + r.domain)).filter(Boolean); } catch { list = []; }
  adCache = { at: now, list: [...new Set(list)] };
  return adCache.list;
}
function aliases() {
  const a = store.getSetting('page_live.aliases');
  return a && typeof a === 'object' && !Array.isArray(a) ? a : {};
}
const slash = (p) => p.endsWith('/') ? p : p + '/';
// Página original conhecida (as cinco páginas de venda), sempre com a barra final.
function knownPage(value) {
  try { const u = new URL(value); const page = u.origin + slash(u.pathname); return backredirect.kind(page) ? page : ''; } catch { return ''; }
}
// Qual página original este endereço está exibindo: o que foi informado à mão vale primeiro; depois a pista do script
// (de onde vêm os arquivos da página). Sem nenhuma das duas, a visita fica com o próprio endereço.
// Endereços já reconhecidos por alguma visita: valem para as visitas do mesmo endereço que chegam sem pista (abas
// abertas com o script antigo, pista que o navegador não entregou).
let learned = { at: 0, map: new Map() };
function learnedPage(shown, now = Date.now()) {
  if (now - learned.at > 300000 || now < learned.at) {
    const map = new Map();
    try { for (const r of store.all("SELECT shown, page, MAX(last_at) AS last_at FROM page_visits WHERE shown != '' GROUP BY shown LIMIT 500")) map.set(r.shown, r.page); } catch { /* sem histórico */ }
    learned = { at: now, map };
  }
  return learned.map.get(shown) || '';
}
function canonical(shown, hint) {
  const manual = aliases();
  const told = knownPage(manual[shown] || manual[slash(shown)] || '') || knownPage(typeof hint === 'string' ? hint.slice(0, 600) : '');
  if (told) { if (learned.map.size < 500) learned.map.set(shown, told); return told; }
  return knownPage(learnedPage(shown));
}
function configuration() {
  let c = settings();
  if (!c.site) {
    const origins = new Set();
    for (const row of store.all("SELECT extra FROM rt_entities WHERE kind = 'landing'")) {
      try { const o = originOf(JSON.parse(row.extra || '{}').url); if (o) origins.add(o); } catch { /* entrada sem URL */ }
    }
    c = { site: crypto.randomBytes(16).toString('hex'), origins: [...origins].slice(0, 30) };
    store.setSetting('page_live.config', c);
  }
  const auto = adOrigins().filter((o) => !c.origins.includes(o));
  const seen = store.all("SELECT shown, page, COUNT(*) AS visits, MAX(last_at) AS last_at FROM page_visits WHERE shown != '' GROUP BY shown, page ORDER BY last_at DESC LIMIT 50");
  return { ...c, auto_origins: auto, aliases: aliases(), seen, last_signal: store.get('SELECT MAX(last_at) AS at FROM page_visits')?.at || null, retention_days: 30 };
}
function configure(body) {
  if (!body || !Array.isArray(body.origins) || body.origins.length > 30) throw new HttpError(400, 'Informe até 30 domínios.');
  const origins = body.origins.map((s) => originOf(s));
  if (origins.some((s) => !s)) throw new HttpError(400, 'Use endereços HTTPS válidos, como https://loja-exemplo.com.');
  let map = null;
  if (body.aliases !== undefined) {
    if (!body.aliases || typeof body.aliases !== 'object' || Array.isArray(body.aliases) || Object.keys(body.aliases).length > 100) throw new HttpError(400, 'Informe até 100 endereços.');
    map = {};
    for (const [shown, page] of Object.entries(body.aliases)) {
      let u; try { u = new URL(shown); } catch { throw new HttpError(400, `Endereço inválido: ${text(shown, 80)}`); }
      if (!originOf(u.origin) || u.username || u.password || u.pathname.length > 500) throw new HttpError(400, `Endereço inválido: ${text(shown, 80)}`);
      const known = knownPage(page);
      if (!known) throw new HttpError(400, `A página original de ${u.host}${u.pathname} precisa ser uma das páginas de venda conhecidas.`);
      map[u.origin + slash(u.pathname)] = known;
    }
  }
  const c = configuration();
  store.setSetting('page_live.config', { site: c.site, origins: [...new Set(origins)] });
  if (map) store.setSetting('page_live.aliases', map);
  return configuration();
}
function allow(site, origin) {
  const c = settings();
  return !!c.site && site === c.site && !!origin && (c.origins.includes(origin) || adOrigins().includes(origin));
}
function rateLimit(req, now = Date.now()) {
  // Só confia no proxy local. O último XFF foi acrescentado pelo Caddy.
  let address = req.socket.remoteAddress || '';
  if (['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address)) address = String(req.headers['x-forwarded-for'] || address).split(',').at(-1).trim();
  const key = crypto.createHash('sha256').update(address).digest('hex');
  if (buckets.size > 5000) for (const [k, v] of buckets) if (now - v.at > TTL) buckets.delete(k);
  let b = buckets.get(key);
  if (!b || now - b.at >= TTL) {
    if (buckets.size >= 10000 && !b) throw new HttpError(429, 'Tente novamente em um minuto.');
    b = { at: now, count: 0 }; buckets.set(key, b);
  }
  if (++b.count > 240) throw new HttpError(429, 'Tente novamente em um minuto.');
}
function receive(site, origin, b, ua = '', now = Date.now()) {
  if (!allow(site, origin)) throw new HttpError(403, 'Domínio não autorizado para este script.');
  if (!b || typeof b !== 'object' || Array.isArray(b) || !ID.test(b.id || '') || !Number.isSafeInteger(b.seq) || b.seq < 1 || b.seq > 10000000) throw new HttpError(400, 'Sinal inválido.');
  let url; try { url = new URL(b.page); } catch { throw new HttpError(400, 'Página inválida.'); }
  if (url.origin !== origin || url.username || url.password || url.pathname.length > 500) throw new HttpError(400, 'Página fora do domínio autorizado.');
  // Não guarda query string, fragmento, IP, user-agent completo, texto digitado ou dados de formulário.
  const here = url.origin + url.pathname;
  prune(now);
  const old = store.get('SELECT * FROM page_visits WHERE id = ?', b.id);
  if (old && (old.site !== site || (old.shown || old.page) !== here)) throw new HttpError(409, 'Identificador já utilizado por outra página.');
  // A visita é guardada na página original; shown diz em que endereço ela foi exibida.
  let original = old && old.shown ? old.page : backredirect.kind(here) ? '' : canonical(here, b.shows);
  if (original && new URL(original).origin === url.origin) original = ''; // no domínio original a página é ela mesma
  const page = original || here, shown = original ? here : '';
  if (old && b.seq <= old.seq) { backredirect.record(old, b, now); return { ok: true }; } // preserva clique que chegou fora de ordem
  if (!old && store.get('SELECT COUNT(*) AS n FROM page_visits WHERE first_at >= ?', now - 3600000).n >= 30000) throw new HttpError(429, 'Limite de novas visitas atingido.');
  const rawElapsed = number(b.elapsed_ms, MAX_TIME);
  const rawVisible = Math.min(rawElapsed, number(b.visible_ms, MAX_TIME));
  const rawActive = Math.min(rawVisible, number(b.active_ms, MAX_TIME));
  // Incrementos cumulativos recuperam perdas de pacote, sem aceitar horas inventadas nem retroceder.
  const budget = old ? Math.min(120000, Math.max(0, now - old.last_at) + 2000) : 0;
  const elapsed = Math.min(budget, Math.max(0, rawElapsed - (old?.raw_elapsed || 0)));
  const visible = Math.min(elapsed, Math.max(0, rawVisible - (old?.raw_visible || 0)));
  const active = Math.min(visible, Math.max(0, rawActive - (old?.raw_active || 0)));
  const clicks = number(b.clicks, 10000);
  const scroll = number(b.scroll, 100);
  const action = b.active === true && b.visible === true && number(b.idle_ms, MAX_TIME) < 60000;
  const row = {
    id: b.id, site, page, referrer: old?.referrer || originOf(b.referrer),
    shown,
    from_page: old?.from_page || backredirect.fromPage(b.from_page, origin) || '',
    source: old?.source || text(b.source), medium: old?.medium || text(b.medium),
    campaign: old?.campaign || text(b.campaign), content: old?.content || text(b.content),
    clickid: old?.clickid || (/^[a-zA-Z0-9_-]{8,128}$/.test(b.clickid || '') ? b.clickid : ''),
    device: old?.device || (/iPad|Tablet/i.test(ua) ? 'Tablet' : /Mobi|Android|iPhone/i.test(ua) ? 'Celular' : 'Computador'),
    browser: old?.browser || (/Edg\//.test(ua) ? 'Edge' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : 'Outro'),
    first_at: old?.first_at ?? now, last_at: now, seq: b.seq,
    elapsed_ms: (old?.elapsed_ms || 0) + elapsed, visible_ms: (old?.visible_ms || 0) + visible,
    active_ms: (old?.active_ms || 0) + active,
    raw_elapsed: Math.max(old?.raw_elapsed || 0, rawElapsed), raw_visible: Math.max(old?.raw_visible || 0, rawVisible), raw_active: Math.max(old?.raw_active || 0, rawActive),
    visible: b.visible === true ? 1 : 0, active: action ? 1 : 0, closed: b.closed === true ? 1 : 0,
    scroll: Math.max(old?.scroll || 0, scroll), clicks: Math.max(old?.clicks || 0, clicks),
    last_action_at: action ? Math.max(old?.last_action_at || 0, now - number(b.idle_ms, MAX_TIME)) : old?.last_action_at || null, clarity: old?.clarity || b.clarity === true ? 1 : 0,
    ...health.fields(old, b), // carregamento, erros e player do vídeo medidos pelo script
  };
  // Recuperação aberta a partir de uma página exibida em outro domínio: o navegador só informa o domínio de origem.
  // A página anterior é a última visita do mesmo clique exibida naquele domínio.
  if (!row.from_page && row.clickid && backredirect.kind(page) === 'backredirect' && row.referrer && row.referrer !== origin) {
    const prev = store.get("SELECT page FROM page_visits WHERE clickid = ? AND shown LIKE ? AND first_at <= ? AND id != ? ORDER BY first_at DESC LIMIT 1", row.clickid, row.referrer + '/%', row.first_at, row.id);
    if (prev) row.from_page = prev.page;
  }
  store.tx(() => { store.upsert('page_visits', [row]); backredirect.record(row, b, now); health.recordTaps(row, b, now); });
  // O script usa a página original devolvida aqui para reconhecer os botões de compra em endereços informados à mão.
  return shown ? { ok: true, page } : { ok: true };
}
function snapshot(query = {}, now = Date.now()) {
  prune(now);
  const timezone = tz.current();
  const date = isDate(query.date) ? query.date : dateInTz(new Date(now), timezone);
  const start = zonedToUtc(date, 0, timezone).getTime();
  const end = zonedToUtc(addDays(date, 1), 0, timezone).getTime();
  // Agrega no SQLite e carrega só a página exibida, sem trazer um dia inteiro de visitas à memória.
  const kpis = { ...store.get('SELECT COUNT(*) AS online, COALESCE(SUM(visible),0) AS visible, COALESCE(SUM(active AND visible),0) AS active FROM page_visits WHERE last_at > ? AND closed = 0', now - TTL),
    ...store.get('SELECT COUNT(*) AS visits, COALESCE(AVG(elapsed_ms),0) AS avg_time, COALESCE(AVG(visible_ms),0) AS avg_visible, COALESCE(AVG(active_ms),0) AS avg_active, COALESCE(AVG(scroll),0) AS avg_scroll FROM page_visits WHERE first_at >= ? AND first_at < ?', start, end) };
  const params = query.scope === 'online' ? [now - TTL] : [start, end];
  let where = query.scope === 'online' ? 'last_at > ? AND closed = 0' : 'first_at >= ? AND first_at < ?';
  if (query.page) { where += ' AND page = ?'; params.push(text(query.page, 700)); }
  const q = text(query.q).toLowerCase();
  if (q) { where += " AND instr(lower(id || ' ' || page || ' ' || shown || ' ' || source || ' ' || campaign || ' ' || clickid), ?) > 0"; params.push(q); }
  const total = store.get(`SELECT COUNT(*) AS n FROM page_visits WHERE ${where}`, ...params).n;
  const records = store.all(`SELECT * FROM page_visits WHERE ${where} ORDER BY last_at DESC LIMIT ?`, ...params, Math.floor(Math.min(500, Math.max(50, Number(query.limit) || 100))));
  const sessions = records.map((r) => {
    const knownPage = backredirect.kind(r.page);
    const event = knownPage ? backredirect.eventsForVisit(r)[0] : r.clickid ? store.get('SELECT country, campaign, rt_campaign, is_purchase, type FROM rt_conversions WHERE clickid = ? AND julianday(conv_time) >= julianday(?) ORDER BY is_purchase DESC, conv_time DESC LIMIT 1', r.clickid, new Date(r.first_at).toISOString()) : null;
    const linked = event;
    const exit = store.get('SELECT at FROM page_checkouts WHERE visit_id = ? ORDER BY at DESC LIMIT 1', r.id);
    const status = r.closed ? 'closed' : now - r.last_at >= TTL ? 'offline' : !r.visible ? 'hidden' : r.active ? 'active' : 'visible';
    const { raw_elapsed, raw_visible, raw_active, site, seq, ...safe } = r;
    return { ...safe, status, country: linked?.country || '', campaign_name: linked?.rt_campaign || linked?.campaign || r.campaign,
      checkout: event ? backredirect.stageLabel(event) : exit ? 'Clicou para checkout · sem evento vinculado' : '' };
  });
  const pages = store.all('SELECT DISTINCT page FROM page_visits WHERE (first_at >= ? AND first_at < ?) OR (last_at > ? AND closed = 0) ORDER BY page LIMIT 500', start, end, now - TTL).map((r) => r.page);
  return { date, timezone, generated_at: now, ttl_seconds: 60, retention_days: 30, kpis, sessions, total, pages, routes: routes(start, end) };
}
// Visitas do dia por página e por endereço em que ela foi exibida, com saídas para o checkout e vendas ligadas a elas.
function routes(start, end) {
  const key = (r) => r.page + '|' + r.shown;
  const rows = store.all(`SELECT page, shown, COUNT(*) AS visits, COALESCE(AVG(elapsed_ms),0) AS avg_time, COALESCE(AVG(visible_ms),0) AS avg_visible,
    COALESCE(AVG(scroll),0) AS avg_scroll, SUM(visible_ms >= 60000) AS stayed FROM page_visits WHERE first_at >= ? AND first_at < ? GROUP BY page, shown ORDER BY visits DESC LIMIT 60`, start, end);
  const exits = new Map(store.all(`SELECT v.page, v.shown, COUNT(DISTINCT c.visit_id) AS n FROM page_checkouts c JOIN page_visits v ON v.id = c.visit_id
    WHERE v.first_at >= ? AND v.first_at < ? GROUP BY v.page, v.shown`, start, end).map((r) => [key(r), r.n]));
  const sales = new Map();
  for (const r of store.all(`SELECT v.page, v.shown, r.id, r.payout, r.dup, r.status FROM rt_conversions r JOIN page_checkouts c ON c.checkout_key = r.checkout_key AND c.checkout_key != ''
    JOIN page_visits v ON v.id = c.visit_id WHERE r.is_purchase = 1 AND r.checkout_key != '' AND v.first_at >= ? AND v.first_at < ?`, start, end)) {
    if (/^(true|1|yes)$/i.test(r.dup || '') || /^(rejected|declined|canceled|cancelled)$/i.test(r.status || '')) continue;
    const s = sales.get(key(r)) || { ids: new Set(), payout: 0 };
    if (!s.ids.has(r.id)) { s.ids.add(r.id); s.payout += r.payout || 0; }
    sales.set(key(r), s);
  }
  return rows.map((r) => ({ ...r, kind: backredirect.kind(r.page), exits: exits.get(key(r)) || 0, sales: sales.get(key(r))?.ids.size || 0, commission: sales.get(key(r))?.payout || 0 }));
}
module.exports = { configuration, configure, allow, receive, rateLimit, snapshot, adOrigins, canonical, _resetCache: () => { adCache = { at: 0, list: [] }; learned = { at: 0, map: new Map() }; } };
