'use strict';
// Rastreio do texto principal (primary text) dos anúncios da Meta. Só leitura (GET).
//   meta_texts        cada texto distinto, pelo md5 do texto normalizado
//   meta_ad_texts     quais textos cada anúncio tem (um anúncio pode ter vários; hash '' = anúncio lido e sem texto)
//   meta_text_daily   entrega por anúncio, dia e texto, do relatório da Meta com a quebra body_asset (só existe para
//                     anúncio com mais de um texto; para anúncio de um texto só, vale a entrega do próprio anúncio)
// O resultado de cada texto soma os anúncios que rodam com ele. Em anúncio com vários textos, gasto, compras e comissão
// são repartidos pela parte do gasto que a Meta atribuiu a cada texto (estimativa: a compra não vem marcada por texto).
const crypto = require('node:crypto');
const store = require('./db');
const meta = require('./integrations/meta');
const { addDays, dateInTz } = require('./util');

const STATE = 'text_tracking.last_sync';
const EVERY = 30 * 60000;   // intervalo mínimo entre leituras
const PER_RUN = 80;         // pedidos de lista de anúncios por rodada (50 anúncios cada)
const FIRST = 35;           // dias da primeira leitura de entrega por texto
const CHUNK = 7;
const NONE = '(sem texto lido)'; const MIXED = '(vários textos, sem divisão da Meta)';
const now = () => new Date().toISOString();
const norm = (s) => String(s ?? '').replace(/\r/g, '').replace(/[ \t ]+/g, ' ').replace(/ ?\n ?/g, '\n').trim();
const hashOf = (s) => { const n = norm(s); return n ? crypto.createHash('md5').update(n).digest('hex') : ''; };
const int = (v) => Math.max(0, Math.round(Number(v) || 0));
const dateOK = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const words = (s) => (String(s || '').match(/\S+/g) || []).length;

/** Os textos de um criativo da Meta, sem repetir: opções do anúncio (asset_feed_spec), texto do post e corpo. */
function textsOf(c) {
  const out = []; const seen = new Set(); if (!c || typeof c !== 'object') return out;
  const add = (t) => { const n = norm(t); if (!n) return; const h = hashOf(n); if (seen.has(h)) return; seen.add(h); out.push({ hash: h, body: n.slice(0, 12000) }); };
  for (const b of (c.asset_feed_spec && Array.isArray(c.asset_feed_spec.bodies) ? c.asset_feed_spec.bodies : [])) add(b && b.text);
  add(c.object_story_spec && c.object_story_spec.link_data && c.object_story_spec.link_data.message); add(c.body);
  return out;
}
const remember = (hash, body, at) => store.run('INSERT INTO meta_texts(hash, body, chars, seen_at) VALUES(?,?,?,?) ON CONFLICT(hash) DO UPDATE SET seen_at = excluded.seen_at', hash, body, body.length, at);
function recordAd(adId, accountId, list, at) {
  store.run('DELETE FROM meta_ad_texts WHERE ad_id = ?', adId);
  if (!list.length) { store.run("INSERT INTO meta_ad_texts(ad_id, hash, pos, account_id, seen_at) VALUES(?, '', 0, ?, ?)", adId, accountId, at); return; }
  list.forEach((t, i) => { remember(t.hash, t.body, at); store.run('INSERT OR REPLACE INTO meta_ad_texts(ad_id, hash, pos, account_id, seen_at) VALUES(?,?,?,?,?)', adId, t.hash, i, accountId, at); });
}

const FIELDS = 'creative{body,object_story_spec{link_data{message}},asset_feed_spec{bodies}}';
const DENIED = new Set([10, 100, 200]);        // sem permissão ou conta que não existe mais: os anúncios dela ficam sem texto
const LIMITED = new Set([4, 17, 32, 613, 80000, 80004]); // limite de chamadas: para a rodada
const MISSING = 'NOT EXISTS (SELECT 1 FROM meta_ad_texts t WHERE t.ad_id = r.ad_id)';
/** A lista de anúncios de uma conta com o texto de cada um. Página pequena: cada anúncio pode trazer vários textos longos. */
async function readAccount(id, token, limit, spend) {
  const list = new Map(); const seen = new Set(); let after;
  for (let p = 0; p < 400; p++) {
    if (!spend()) return { list, partial: true };
    const r = await meta.graph('GET', `act_${id}/ads`, { token, timeout: 60000, params: { fields: `id,${FIELDS}`, limit, ...(after ? { after } : {}) } });
    if (!Array.isArray(r.data)) throw new Error('Meta: lista de anúncios inválida.');
    for (const ad of r.data) if (ad && /^\d+$/.test(String(ad.id || ''))) list.set(String(ad.id), ad.creative);
    if (!r.paging || !r.paging.next) return { list, partial: false };
    after = r.paging.cursors && r.paging.cursors.after;
    if (typeof after !== 'string' || !after || seen.has(after)) throw new Error('Meta: paginação incompleta na lista de anúncios.');
    seen.add(after);
  }
  return { list, partial: true };
}
/** Lê o texto dos anúncios que o painel conhece e ainda não leu, conta por conta (só as contas com anúncio por ler). */
async function readAdTexts(budget, errors) {
  const accounts = store.all(`SELECT r.account_id, COUNT(*) AS n FROM meta_ad_review r WHERE ${MISSING} GROUP BY r.account_id ORDER BY n DESC`);
  let read = 0; let calls = 0; const spend = () => (calls < budget ? (calls++, true) : false);
  for (const m of accounts) {
    if (calls >= budget) break;
    const id = String(m.account_id).replace(/^act_/, ''); let out = null; let failure = null;
    for (const token of meta.tokens()) {
      for (const limit of [50, 15]) { try { out = await readAccount(id, token, limit, spend); break; } catch (e) { failure = e; out = null; if (e.code !== 1) break; } }
      if (out) break;
    }
    const pend = store.all(`SELECT r.ad_id FROM meta_ad_review r WHERE r.account_id = ? AND ${MISSING}`, m.account_id).map((r) => r.ad_id); const at = now();
    if (!out) {
      if (failure && DENIED.has(failure.code)) { store.tx(() => { for (const ad of pend) recordAd(ad, m.account_id, [], at); }); continue; }
      errors.push(`textos (${id.slice(-5)}): ${meta.safeError(String((failure && failure.message) || 'sem resposta')).slice(0, 160)}`);
      if (failure && LIMITED.has(failure.code)) break;
      continue;
    }
    // anúncio que a conta não lista mais fica marcado como lido e sem texto (só quando a lista veio inteira)
    store.tx(() => { for (const ad of pend) { if (out.list.has(ad)) { recordAd(ad, m.account_id, textsOf(out.list.get(ad)), at); read++; } else if (!out.partial) recordAd(ad, m.account_id, [], at); } });
  }
  const left = (store.get(`SELECT COUNT(*) AS n FROM meta_ad_review r WHERE ${MISSING}`) || {}).n || 0;
  return { read, pending: left };
}
const PURCHASE = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'];
async function readDelivery(account, token, from, to) {
  const out = []; const seen = new Set(); let after;
  for (let p = 0; p < 100; p++) {
    const r = await meta.graph('GET', `act_${account.id}/insights`, { token, timeout: 60000, params: { level: 'ad', breakdowns: 'body_asset', fields: 'ad_id,spend,impressions,inline_link_clicks,actions', time_increment: 1,
      time_range: JSON.stringify({ since: from, until: to }), limit: 200, ...(after ? { after } : {}) } });
    if (!Array.isArray(r.data)) throw new Error('Meta: relatório por texto sem lista de dados. Última leitura preservada.');
    for (const x of r.data) {
      const ad = String(x.ad_id || ''); const date = String(x.date_start || ''); const spend = Number(x.spend || 0); const body = norm(x.body_asset && x.body_asset.text);
      if (!/^\d+$/.test(ad) || !dateOK(date) || date < from || date > to || !Number.isFinite(spend) || spend < 0) throw new Error('Meta: linha inválida no relatório por texto. Última leitura preservada.');
      if (!body) continue;
      const acts = Array.isArray(x.actions) ? x.actions : []; const buy = PURCHASE.map((k) => acts.find((a) => a && a.action_type === k)).find(Boolean);
      out.push({ ad_id: ad, date, hash: hashOf(body), body: body.slice(0, 12000), spend, impressions: int(x.impressions), link_clicks: int(x.inline_link_clicks), purchases: int(buy && buy.value) });
    }
    if (!r.paging || !r.paging.next) return out;
    after = r.paging.cursors && r.paging.cursors.after;
    if (typeof after !== 'string' || !after || seen.has(after)) throw new Error('Meta: paginação incompleta no relatório por texto. Última leitura preservada.');
    seen.add(after);
  }
  throw new Error('Meta: relatório por texto excedeu o limite de páginas.');
}

let running = null;
/** Lê os textos dos anúncios novos e a entrega por texto das contas que têm anúncio com mais de um texto. */
async function sync(opts = {}) {
  if (running) return running;
  if (!meta.configured()) return { skipped: true, message: 'Meta: token não cadastrado.' };
  const last = store.snapshot(STATE)?.value;
  if (!opts.force && last && Date.now() - Date.parse(last.at) < EVERY) return { skipped: true, message: 'Leitura ainda recente.' };
  running = (async () => {
    if (!last || last.v !== 2) store.run("DELETE FROM meta_ad_texts WHERE hash = ''");
    const errors = []; const texts = await readAdTexts(opts.force ? PER_RUN * 3 : PER_RUN, errors);
    const known = { ...((last && last.read) || {}) }; let rows = 0; let ok = 0;
    const multi = new Set(store.all("SELECT DISTINCT account_id FROM meta_ad_texts WHERE hash != '' GROUP BY ad_id HAVING COUNT(*) > 1").map((r) => String(r.account_id)));
    const accounts = store.all('SELECT id, name, timezone FROM meta_spend_accounts WHERE error IS NULL AND succeeded_at IS NOT NULL AND timezone IS NOT NULL').filter((a) => multi.has(String(a.id)));
    for (const a of accounts) {
      try {
        const today = dateInTz(new Date(), a.timezone); const from = addDays(today, known[a.id] ? -2 : -FIRST); let data; let failure;
        for (const token of meta.tokens()) {
          try { data = []; for (let start = from; start <= today; start = addDays(start, CHUNK)) data.push(...await readDelivery(a, token, start, addDays(start, CHUNK - 1) < today ? addDays(start, CHUNK - 1) : today)); break; }
          catch (e) { failure = e; data = null; }
        }
        if (!data) throw failure || new Error('Meta: nenhum token disponível.');
        const at = now();
        store.tx(() => {
          store.run('DELETE FROM meta_text_daily WHERE account_id = ? AND date >= ? AND date <= ?', a.id, from, today);
          for (const r of data) { if (!(r.spend > 0 || r.impressions > 0)) continue; rows++; remember(r.hash, r.body, at);
            store.run(`INSERT INTO meta_text_daily(account_id, ad_id, date, hash, spend, impressions, link_clicks, purchases, updated_at) VALUES(?,?,?,?,?,?,?,?,?)
              ON CONFLICT(ad_id, date, hash) DO UPDATE SET spend = meta_text_daily.spend + excluded.spend, impressions = meta_text_daily.impressions + excluded.impressions, link_clicks = meta_text_daily.link_clicks + excluded.link_clicks, purchases = meta_text_daily.purchases + excluded.purchases`,
            a.id, r.ad_id, r.date, r.hash, r.spend, r.impressions, r.link_clicks, r.purchases, at); }
        });
        known[a.id] = at; ok++;
      } catch (e) { errors.push(`${a.name} (entrega por texto): ${meta.safeError(String(e.message)).slice(0, 160)}`); }
    }
    const result = { v: 2, at: now(), ads_read: texts.read, ads_pending: texts.pending, accounts: accounts.length, ok, rows, read: known, errors: errors.slice(0, 10) };
    store.snapshot(STATE, result);
    return result;
  })();
  try { return await running; } finally { running = null; }
}

const panelDay = () => dateInTz(new Date(), require('./timezone').current());
const ZERO = () => ({ spend: 0, revenue: 0, purchases: 0, clicks: 0, ic: 0, m_spend: 0, impressions: 0, link_clicks: 0, m_purchases: 0 });

/** Resultado de cada texto principal no período. days: 0 = desde o primeiro dia com dados. */
function report({ from, to, days } = {}) {
  const metrics = require('./metrics'); const today = panelDay();
  const first = (store.get('SELECT MIN(date) AS d FROM rt_ad_daily') || {}).d || today;
  const end = dateOK(String(to || '')) ? to : today;
  const start = dateOK(String(from || '')) ? from : Number(days) > 0 ? addDays(end, -(Math.min(800, Number(days)) - 1)) : first;
  const rows = metrics.applyFilters(metrics.loadAdDaily(start, end), {});
  const adTexts = new Map(); for (const r of store.all("SELECT ad_id, hash FROM meta_ad_texts WHERE hash != '' ORDER BY ad_id, pos")) { const a = adTexts.get(r.ad_id); if (a) a.push(r.hash); else adTexts.set(r.ad_id, [r.hash]); }
  const read = new Set(store.all('SELECT DISTINCT ad_id FROM meta_ad_texts').map((r) => r.ad_id));
  // parte de cada texto no gasto do anúncio: no período e, sem dado no período, em todo o histórico
  const nest = (list) => { const m = new Map(); for (const r of list) { if (!m.has(r.ad_id)) m.set(r.ad_id, new Map()); m.get(r.ad_id).set(r.hash, r); } return m; };
  const inRange = nest(store.all('SELECT ad_id, hash, SUM(spend) spend, SUM(impressions) impressions, SUM(link_clicks) link_clicks, SUM(purchases) purchases FROM meta_text_daily WHERE date >= ? AND date <= ? GROUP BY ad_id, hash', start, end));
  const ever = nest(store.all('SELECT ad_id, hash, SUM(spend) spend FROM meta_text_daily GROUP BY ad_id, hash'));
  const single = new Map(store.all('SELECT ad_id, SUM(spend) spend, SUM(impressions) impressions, SUM(link_clicks) link_clicks FROM meta_delivery_daily WHERE date >= ? AND date <= ? GROUP BY ad_id', start, end).map((r) => [r.ad_id, r]));
  const sharesOf = (ad) => { for (const src of [inRange.get(ad), ever.get(ad)]) { if (!src) continue; const tot = [...src.values()].reduce((s, x) => s + (x.spend || 0), 0); if (tot > 0) return [...src].filter(([, x]) => x.spend > 0).map(([h, x]) => [h, x.spend / tot]); } return null; };

  const acc = new Map(); const total = ZERO();
  const get = (k) => { let g = acc.get(k); if (!g) { g = { ...ZERO(), ads: new Set(), accounts: new Set(), creatives: new Map(), products: new Map(), first: null, last: null, estimated: false }; acc.set(k, g); } return g; };
  const parts = new Map();
  for (const r of rows) {
    const ad = r.rt_ad_id; total.spend += r.spend; total.revenue += r.revenue; total.purchases += r.purchases || 0;
    let ps = parts.get(ad);
    if (!ps) { const hs = adTexts.get(ad); ps = !hs ? [[read.has(ad) ? '' : NONE, 1, false]] : hs.length === 1 ? [[hs[0], 1, false]] : ((sharesOf(ad) || [[MIXED, 1]]).map(([h, w]) => [h, w, h !== MIXED])); parts.set(ad, ps); }
    for (const [h, w, est] of ps) {
      const g = get(h || NONE); g.spend += r.spend * w; g.revenue += r.revenue * w; g.purchases += (r.purchases || 0) * w; g.clicks += (r.clicks || 0) * w; g.ic += (r.ic || 0) * w;
      if (est) g.estimated = true; g.ads.add(ad); if (r.account) g.accounts.add(r.account);
      if (r.spend > 0 || r.clicks > 0) { if (!g.first || r.date < g.first) g.first = r.date; if (!g.last || r.date > g.last) g.last = r.date; }
      const ck = r.sc_ref || ''; const c = g.creatives.get(ck) || { ref: ck, name: r.sc_ref ? r.studio_creative : '(sem criativo ligado)', spend: 0, revenue: 0, purchases: 0 }; c.spend += r.spend * w; c.revenue += r.revenue * w; c.purchases += (r.purchases || 0) * w; g.creatives.set(ck, c);
      const p = g.products.get(r.product) || { product: r.product, spend: 0 }; p.spend += r.spend * w; g.products.set(r.product, p);
    }
  }
  // entrega na Meta (impressões e cliques no link) de cada texto
  for (const [ad, ps] of parts) {
    if (ps.length === 1 && !ps[0][2]) { const s = single.get(ad); if (s) { const g = get(ps[0][0] || NONE); g.m_spend += s.spend || 0; g.impressions += s.impressions || 0; g.link_clicks += s.link_clicks || 0; } continue; }
    for (const [h, x] of inRange.get(ad) || []) { const g = acc.get(h); if (!g) continue; g.m_spend += x.spend || 0; g.impressions += x.impressions || 0; g.link_clicks += x.link_clicks || 0; g.m_purchases += x.purchases || 0; }
  }
  const bodies = new Map(store.all('SELECT hash, body, chars FROM meta_texts').map((r) => [r.hash, r]));
  const studioTexts = new Map(); for (const t of store.all('SELECT id, product, name, kind, body FROM studio_texts ORDER BY id DESC')) studioTexts.set(hashOf(t.body), { id: t.id, product: t.product, name: t.name, validated: t.kind === 'validated' });
  const r2 = (v) => Math.round(v * 100) / 100;
  const view = (h, g) => { const b = bodies.get(h); const body = b ? b.body : '';
    return { hash: h, body, preview: body.slice(0, 180), chars: body.length, words: words(body), studio: studioTexts.get(h) || null, spend: r2(g.spend), revenue: r2(g.revenue), profit: r2(g.revenue - g.spend), roas: g.spend > 0 ? g.revenue / g.spend : null,
      purchases: r2(g.purchases), cpa: g.purchases > 0 ? g.spend / g.purchases : null, clicks: Math.round(g.clicks), ic: r2(g.ic), impressions: g.impressions, link_clicks: g.link_clicks, ctr: g.impressions > 0 ? g.link_clicks / g.impressions : null, cpm: g.impressions > 0 ? (g.m_spend / g.impressions) * 1000 : null,
      meta_purchases: g.m_purchases, ads: g.ads.size, accounts: g.accounts.size, first: g.first, last: g.last, estimated: g.estimated,
      products: [...g.products.values()].filter((p) => p.spend > 0).sort((a, b) => b.spend - a.spend).map((p) => p.product),
      creatives: [...g.creatives.values()].filter((c) => c.spend > 0.005).sort((a, b) => b.spend - a.spend).slice(0, 12).map((c) => ({ ref: c.ref, name: c.name, spend: r2(c.spend), revenue: r2(c.revenue), purchases: r2(c.purchases), roas: c.spend > 0 ? c.revenue / c.spend : null })) }; };
  const texts = [...acc].filter(([h]) => h !== NONE && h !== MIXED).map(([h, g]) => view(h, g)).filter((t) => t.spend > 0 || t.clicks > 0).sort((a, b) => b.spend - a.spend);
  const rest = (k) => { const g = acc.get(k); return g ? { spend: r2(g.spend), revenue: r2(g.revenue), purchases: r2(g.purchases), ads: g.ads.size } : { spend: 0, revenue: 0, purchases: 0, ads: 0 }; };
  const known = texts.reduce((s, t) => s + t.spend, 0);
  return { from: start, to: end, first_day: first, texts: texts.slice(0, 80), unread: rest(NONE), unsplit: rest(MIXED),
    total: { spend: r2(total.spend), revenue: r2(total.revenue), purchases: total.purchases, roas: total.spend > 0 ? total.revenue / total.spend : null },
    known: { spend: r2(known), share: total.spend > 0 ? known / total.spend : null, texts: texts.length },
    last_sync: (() => { const s = store.snapshot(STATE)?.value; return s ? { at: s.at, ads_pending: s.ads_pending, errors: s.errors } : null; })() };
}

module.exports = { STATE, NONE, MIXED, norm, hashOf, textsOf, sync, report };
