'use strict';
const store = require('./db');
const tz = require('./timezone');
const { dateInTz, isDate, zonedToUtc, addDays } = require('./util');
const checkoutKey = require('./checkout-key');
const ORIGIN = 'https://loja-exemplo.com';
const BACK = [ORIGIN + '/ph-bk', ORIGIN + '/ph-bk/', ORIGIN + '/cogni-bk', ORIGIN + '/cogni-bk/'];
const BACK_SQL = BACK.map(() => '?').join(',');
const WINDOW = 7 * 86400000;
// O evento do RedTrack tem resolução de segundos e o sinal da página pode chegar um pouco antes ou depois do clique.
const BUTTON_BEFORE = 10000, BUTTON_AFTER = 3000;
const validId = v => typeof v === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(v);
function kind(page) {
  try { const u = new URL(page); return u.origin === ORIGIN && /^\/(pr1m3|pr1m3ml02|ph-bk|c0gn1|cogni-bk|n3ur0t4m1n3|n3ur0t4m1n3ml02)\/?$/.test(u.pathname) ? (/^\/(ph-bk|cogni-bk)\/?$/.test(u.pathname) ? 'backredirect' : 'page') : ''; } catch { return ''; }
}
function fromPage(value, origin) {
  try { const u = new URL(value); return u.origin === origin && !u.username && !u.password && u.pathname.length <= 500 ? u.origin + u.pathname : ''; } catch { return ''; }
}
// Chamado só depois das validações de instalação, origem e identidade da visita.
function record(visit, body, now) {
  const route = kind(visit.page);
  if (!route || !Array.isArray(body.checkouts) || !Number.isFinite(body.elapsed_ms)) return;
  for (const event of body.checkouts.slice(-8)) {
    if (!event || !Number.isSafeInteger(event.n) || event.n < 1 || event.n > 10000 || !validId(event.clickid) || event.clickid !== visit.clickid) continue;
    if (event.checkout_key && !checkoutKey.belongs(event.checkout_key, visit.id, event.n)) continue;
    let target; try { target = new URL(event.target); } catch { continue; }
    const cogni = /^\/(c0gn1|cogni-bk)\/?$/.test(new URL(visit.page).pathname);
    const neuro = /^\/n3ur0t4m1n3(ml02)?\/?$/.test(new URL(visit.page).pathname); // as duas VSLs do Neurotamine (split no RedTrack)
    const kits = cogni ? { '/click': 'Kit selecionado no checkout' } : neuro ? { '/click/1': '6 potes', '/click/2': '3 potes' } : { '/click/1': '2 potes', '/click/2': '3 potes', '/click/3': '6 potes' };
    const kit = kits[target.pathname.replace(/\/$/, '')];
    if (target.origin !== 'https://trk.loja-exemplo.com' || target.username || target.password || !kit) continue;
    if (!Number.isFinite(event.elapsed_ms) || event.elapsed_ms < 0 || event.elapsed_ms > body.elapsed_ms) continue;
    const age = body.elapsed_ms - event.elapsed_ms;
    if (age > 120000) continue; // Não reconstrói cliques antigos com sinais atrasados indefinidamente.
    const at = Math.max(visit.first_at, Math.floor(now - age));
    store.run('INSERT OR IGNORE INTO page_checkouts(visit_id,n,site,page,kind,from_page,clickid,kit,at,entry_at,checkout_key,shown) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      visit.id, event.n, visit.site, visit.page, route, visit.from_page, event.clickid, kit, at, visit.first_at, event.checkout_key || '', visit.shown || '');
  }
}
function stage(c) {
  const names = store.getSetting('redtrack.conversion_types') || {};
  return c.is_purchase ? 3 : c.type === (names.type2 || 'AddPaymentInfo') ? 2 : c.type === (names.type1 || 'InitiateCheckout') ? 1 : 0;
}
function evidence(c, purchaseOnly = true) {
  purchaseOnly = purchaseOnly !== false; // Array.map também passa o índice como segundo argumento.
  const at = Date.parse(c.conv_time);
  if ((purchaseOnly ? !c.is_purchase : !stage(c)) || !validId(c.clickid) || !Number.isFinite(at) || /^(true|1|yes)$/i.test(c.dup || '') || /^(rejected|declined|canceled|cancelled)$/i.test(c.status || '')) return null;
  // A chave identifica a saída específica: outra aba ou um clique posterior não toma sua venda.
  if (c.checkout_key) {
    if (checkoutKey.identify(c.checkout_key).checkout_key_status !== 'valid') return null;
    const row = store.get("SELECT * FROM page_checkouts WHERE checkout_key = ? AND checkout_key != ''", c.checkout_key);
    // Eventos da API têm resolução de segundos; o sinal do browser pode chegar um pouco depois.
    if (!row || row.at > at + 2000 || row.at < at - WINDOW) return null;
    return { ...row, method: 'checkout_key' };
  }
  if (c.checkout_key_status && c.checkout_key_status !== 'missing') return null;
  // Checkout marcado pelo botão da página (checkout-ic.js): o evento chega no clique da própria página, sem a referência,
  // no mesmo instante em que o painel grava a saída. Vale só para eventos que não são compra, e só colado no horário.
  if (!c.is_purchase) {
    const near = store.all("SELECT * FROM page_checkouts WHERE clickid = ? AND checkout_key != '' AND at <= ? AND at >= ? ORDER BY ABS(at - ?) ASC, n DESC LIMIT 1", c.clickid, at + BUTTON_AFTER, at - BUTTON_BEFORE, at);
    if (near.length && store.get('SELECT COUNT(DISTINCT page) n FROM page_checkouts WHERE clickid = ? AND at = ?', c.clickid, near[0].at).n === 1) return { ...near[0], method: 'button' };
  }
  // Compatibilidade com checkouts antigos de ID estável, sem inferir vínculos entre IDs distintos.
  const rows = store.all("SELECT * FROM page_checkouts WHERE clickid = ? AND checkout_key = '' AND at <= ? AND at >= ? ORDER BY at DESC, n DESC LIMIT 2", c.clickid, at, at - WINDOW);
  if (!rows.length || store.get('SELECT COUNT(DISTINCT page) n FROM page_checkouts WHERE clickid = ? AND at = ?', c.clickid, rows[0].at).n > 1) return null;
  return { ...rows[0], method: 'clickid' };
}
function decorate(c, purchaseOnly = true) {
  const e = evidence(c, purchaseOnly);
  return { ...c, checkout_origin: e?.kind || '', checkout_page: e?.page || '', checkout_from: e?.from_page || '', checkout_at: e?.at || null, checkout_kit: e?.kit || '', checkout_method: e?.method || '', checkout_shown: e?.shown || '' };
}
function eventsForVisit(v) {
  return store.all(`SELECT * FROM rt_conversions WHERE
    (checkout_key != '' AND checkout_key IN (SELECT checkout_key FROM page_checkouts WHERE visit_id = ? AND checkout_key != ''))
    OR (clickid = ? AND clickid != '') ORDER BY is_purchase DESC, conv_time DESC`, v.id, v.clickid || '')
    .filter(c => evidence(c, false)?.visit_id === v.id).sort((a, b) => stage(b) - stage(a) || String(b.conv_time).localeCompare(a.conv_time));
}
function stageLabel(c) {
  return ['Sem evento vinculado', 'Entrou no checkout', 'Adicionou Pagamento', 'Venda registrada'][c ? stage(c) : 0];
}
function snapshot(query = {}, now = Date.now()) {
  const timezone = tz.current();
  const date = isDate(query.date) ? query.date : dateInTz(new Date(now), timezone);
  const start = zonedToUtc(date, 0, timezone).getTime(), end = zonedToUtc(addDays(date, 1), 0, timezone).getTime();
  const kpis = {
    ...store.get(`SELECT COUNT(*) entries, COALESCE(AVG(elapsed_ms),0) avg_time FROM page_visits WHERE page IN (${BACK_SQL}) AND first_at >= ? AND first_at < ?`, ...BACK, start, end),
    ...store.get(`SELECT COUNT(*) online FROM page_visits WHERE page IN (${BACK_SQL}) AND last_at > ? AND closed = 0`, ...BACK, now - 60000),
    ...store.get("SELECT COUNT(DISTINCT visit_id) checkout_visits FROM page_checkouts WHERE kind = 'backredirect' AND at >= ? AND at < ?", start, end),
  };
  const sales = store.all('SELECT * FROM rt_conversions WHERE date = ? AND is_purchase = 1 ORDER BY conv_time DESC', date).map(decorate).filter(c => c.checkout_origin === 'backredirect');
  kpis.sales = sales.length; kpis.commission = sales.reduce((n, c) => n + (c.payout || 0), 0);
  const sessions = store.all(`SELECT * FROM page_visits WHERE page IN (${BACK_SQL}) AND first_at >= ? AND first_at < ? ORDER BY first_at DESC LIMIT 100`, ...BACK, start, end).map(v => {
    const out = store.get('SELECT at, kit FROM page_checkouts WHERE visit_id = ? ORDER BY at DESC LIMIT 1', v.id);
    const events = eventsForVisit(v), purchases = events.filter(c => c.is_purchase);
    return { id: v.id, from_page: v.from_page, first_at: v.first_at, last_at: v.last_at, elapsed_ms: v.elapsed_ms, visible_ms: v.visible_ms, source: v.source, campaign: v.campaign,
      online: !v.closed && v.last_at > now - 60000, has_clickid: !!v.clickid, checkout_at: out?.at || null, kit: out?.kit || '', purchases: purchases.length,
      checkout: events.length ? stageLabel(events[0]) : '', checkout_confirmed: events.length > 0 };
  });
  return { date, timezone, generated_at: now, window_days: 7, currency: store.snapshot('redtrack.account')?.value?.currency || 'USD', kpis, sessions,
    sales: sales.slice(0, 100).map(c => ({ id: c.id, order_id: c.order_id, conv_time: c.conv_time, payout: c.payout, offer: c.offer, campaign: c.rt_campaign || c.campaign,
      checkout_from: c.checkout_from, checkout_at: c.checkout_at, checkout_kit: c.checkout_kit })) };
}
module.exports = { kind, fromPage, record, evidence, decorate, snapshot, eventsForVisit, stageLabel };
