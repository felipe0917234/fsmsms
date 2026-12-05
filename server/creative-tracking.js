'use strict';
// Rastreio de criativos: liga cada criativo do Estúdio aos anúncios que rodam com ele.
//
// O nome do anúncio é um vínculo fraco: a mesma imagem já rodou como "AD03" e "limpa_AD03", e o nome "AD03" já foi
// usado em três imagens diferentes. O vínculo forte é o código que a Meta dá a cada imagem (image_hash): ele é igual
// em todas as contas e não muda com o nome do anúncio, da campanha ou da conta.
//
//   meta_ad_images   anúncio → código(s) da imagem, lido junto com a revisão dos anúncios (só GET)
//   meta_images      código → nome do arquivo na Meta, tamanho e uma cópia da imagem para a tela
//   studio_links     criativo ↔ código da imagem (kind = hash) ou ↔ nome do anúncio dentro de um produto (kind = name);
//                    kind = skip marca uma imagem de apoio, que acompanha vários anúncios e não é um criativo
//
// O vínculo por nome só vale para anúncio cuja imagem a Meta não informa (conta sem acesso, anúncio em vídeo, histórico
// antigo). Um criativo é um validado enviado ao Estúdio (ref v:<id>) ou uma imagem gerada que virou criativo (ref i:<id>).
// Nada aqui cria ou altera anúncio.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const store = require('./db');
const config = require('./config');
const meta = require('./integrations/meta');
const { HttpError, dateInTz, addDays } = require('./util');

const HASH = /^[0-9a-f]{32}$/;
const STATE = 'creative_tracking.last_sync';
const EVERY = 30 * 60000;
const IMAGE_MAX = 8 * 1024 * 1024;
const PER_RUN = 150;
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const NO_LINK = '(sem criativo vinculado)';
const DIR = () => { const d = path.join(config.DATA_DIR, 'studio'); fs.mkdirSync(d, { recursive: true }); return d; };
const now = () => new Date().toISOString();
const line = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const nameKey = (product, name) => `${line(product, 80).toLowerCase()}\u0001${line(name, 160).toLowerCase()}`;
let cache = null; let running = null;
const reset = () => { cache = null; };

/** Códigos de imagem de um anúncio, na ordem em que a Meta devolve: imagem simples, link_data e opções do asset feed. */
function hashesOf(creative) {
  const c = creative || {}; const out = [];
  const push = (v) => { const s = String(v || '').toLowerCase(); if (HASH.test(s) && !out.includes(s)) out.push(s); };
  push(c.image_hash);
  if (c.object_story_spec && c.object_story_spec.link_data) push(c.object_story_spec.link_data.image_hash);
  if (c.asset_feed_spec && Array.isArray(c.asset_feed_spec.images)) for (const im of c.asset_feed_spec.images.slice(0, 10)) push(im && im.hash);
  return out;
}

/** Guarda o que a leitura dos anúncios trouxe. Não apaga nada: anúncio que some da conta continua com a imagem conhecida. */
function recordAds(accountId, ads) {
  const at = now(); let n = 0;
  store.tx(() => {
    for (const a of ads) {
      if (!a || !/^\d+$/.test(String(a.ad_id)) || !Array.isArray(a.hashes)) continue;
      a.hashes.forEach((h, pos) => { if (HASH.test(h)) { store.run('INSERT INTO meta_ad_images(ad_id, hash, pos, account_id, seen_at) VALUES(?,?,?,?,?) ON CONFLICT(ad_id, hash) DO UPDATE SET pos = excluded.pos, account_id = excluded.account_id, seen_at = excluded.seen_at', String(a.ad_id), h, pos, String(accountId), at); n++; } });
    }
  });
  if (n) reset();
  return n;
}

async function grab(url) {
  let u; try { u = new URL(url); } catch { return null; }
  const local = process.env.META_IMAGES_ALLOW_LOCAL === '1';
  if (!local && (u.protocol !== 'https:' || net.isIP(u.hostname.replace(/^\[|\]$/g, '')) || !/(^|\.)(fbcdn\.net|facebook\.com)$/i.test(u.hostname))) return null;
  let res; try { res = await fetch(u, { signal: AbortSignal.timeout(25000), redirect: 'error' }); } catch { return null; }
  const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!res.ok || !TYPES[type] || Number(res.headers.get('content-length')) > IMAGE_MAX) return null;
  const data = Buffer.from(await res.arrayBuffer());
  return data.length && data.length <= IMAGE_MAX ? { data, ext: TYPES[type] } : null;
}

async function readLibrary(accountId, token) {
  const out = []; const seen = new Set(); let after;
  for (let page = 0; page < 20; page++) {
    const r = await meta.graph('GET', `act_${accountId}/adimages`, { token, timeout: 60000, params: { limit: 200, fields: 'hash,name,width,height,created_time,url', ...(after ? { after } : {}) } });
    if (!Array.isArray(r.data)) throw new Error('Meta: biblioteca de imagens inválida.');
    for (const im of r.data) { const h = String((im && im.hash) || '').toLowerCase(); if (HASH.test(h)) out.push({ hash: h, name: line(im.name, 160), width: Number(im.width) || null, height: Number(im.height) || null, created_time: line(im.created_time, 40), url: typeof im.url === 'string' ? im.url : '' }); }
    if (!r.paging || !r.paging.next) return out;
    after = r.paging.cursors && r.paging.cursors.after;
    if (typeof after !== 'string' || !after || seen.has(after)) return out;
    seen.add(after);
  }
  return out;
}

/**
 * Busca, na biblioteca de imagens de cada conta, a figura das imagens que já apareceram em anúncio e ainda não têm
 * cópia no painel. Só leitura. No máximo a cada 30 minutos e 60 imagens por rodada.
 */
async function sync(opts = {}) {
  if (running) return running;
  if (!meta.configured()) return { skipped: true, message: 'Meta: token não cadastrado.' };
  const last = store.snapshot(STATE)?.value;
  if (!opts.force && last && Date.now() - Date.parse(last.at) < EVERY) return { skipped: true, message: 'Leitura ainda recente.' };
  running = (async () => {
    // imagem que não veio é tentada de novo depois de 6 horas; o botão "Ler anúncios agora" tenta todas na hora
    const retry = opts.force ? new Date(Date.now() + 60000).toISOString() : new Date(Date.now() - 6 * 3600000).toISOString();
    const missing = store.all(`SELECT a.hash, a.account_id FROM meta_ad_images a LEFT JOIN meta_images m ON m.hash = a.hash
      WHERE a.account_id != '' AND (m.hash IS NULL OR (m.file = '' AND (m.tried_at IS NULL OR m.tried_at < ?))) GROUP BY a.hash, a.account_id`, retry);
    const want = new Set(missing.map((r) => r.hash)); const byAccount = new Map();
    for (const r of missing) { if (!byAccount.has(r.account_id)) byAccount.set(r.account_id, 0); byAccount.set(r.account_id, byAccount.get(r.account_id) + 1); }
    const errors = []; let saved = 0; let same = 0; let read = 0;
    for (const [account] of [...byAccount].sort((a, b) => b[1] - a[1])) {
      if (!want.size || saved >= PER_RUN) break;
      let lib, failure;
      for (const token of meta.tokens()) { try { lib = await readLibrary(String(account).replace(/^act_/, ''), token); break; } catch (e) { failure = e; } }
      if (!lib) { errors.push(meta.safeError(String((failure && failure.message) || 'sem resposta')).slice(0, 160)); continue; }
      read++;
      for (const im of lib) {
        if (!want.has(im.hash) || saved >= PER_RUN) continue;
        const pic = im.url ? await grab(im.url) : null; const at = now(); let file = '';
        if (pic) { file = `meta-${im.hash}.${pic.ext}`; fs.writeFileSync(path.join(DIR(), file), pic.data); saved++; if (crypto.createHash('md5').update(pic.data).digest('hex') === im.hash) same++; }
        store.run(`INSERT INTO meta_images(hash, name, width, height, created_time, account_id, file, tried_at, seen_at) VALUES(?,?,?,?,?,?,?,?,?)
          ON CONFLICT(hash) DO UPDATE SET name = CASE WHEN excluded.name != '' THEN excluded.name ELSE meta_images.name END, width = excluded.width, height = excluded.height,
            created_time = excluded.created_time, account_id = excluded.account_id, file = CASE WHEN excluded.file != '' THEN excluded.file ELSE meta_images.file END, tried_at = excluded.tried_at, seen_at = excluded.seen_at`,
        im.hash, im.name, im.width, im.height, im.created_time, String(account), file, at, at);
        if (file) want.delete(im.hash);
      }
    }
    // imagem que nenhuma biblioteca devolveu: marca a tentativa para não perguntar de novo a cada rodada
    if (read && saved < PER_RUN) for (const h of want) store.run("INSERT INTO meta_images(hash, tried_at, seen_at) VALUES(?,?,?) ON CONFLICT(hash) DO UPDATE SET tried_at = excluded.tried_at", h, now(), now());
    const auto = autoLink();
    const result = { at: now(), accounts: read, saved, same_bytes: same, pending: want.size, auto_linked: auto, errors: errors.slice(0, 10) };
    store.snapshot(STATE, result); reset();
    return result;
  })();
  try { return await running; } finally { running = null; }
}

function imageFile(hash) {
  const h = String(hash || '').toLowerCase(); if (!HASH.test(h)) throw new HttpError(400, 'Imagem inválida.');
  const r = store.get('SELECT file FROM meta_images WHERE hash = ?', h);
  if (!r || !/^meta-[0-9a-f]{32}\.(jpg|png|webp)$/.test(r.file)) throw new HttpError(404, 'O painel ainda não tem a cópia desta imagem.');
  try { return { data: fs.readFileSync(path.join(DIR(), r.file)), type: MIME[path.extname(r.file).slice(1)] || 'image/jpeg', ext: path.extname(r.file).slice(1) }; } catch { throw new HttpError(404, 'O arquivo desta imagem não está mais no servidor.'); }
}

/** Nome de anúncio ou de criativo para comparar: minúsculas, sem a extensão do arquivo. */
const ownKey = (n) => String(n || '').trim().toLowerCase().replace(/\.(mp4|m4v|mov|webm|jpe?g|png|webp)$/, '');

/** Todos os criativos do Estúdio: validados enviados e imagens geradas que viraram criativo. */
function creatives() {
  const studio = require('./creative-studio'); const F = studio.FORMATS; const out = [];
  const parse = (v) => { try { return JSON.parse(v || '') || {}; } catch { return {}; } };
  for (const r of store.all("SELECT id, product, name, code, format, angle, avatar, analysis, file, created_at, kind, orig FROM studio_validated WHERE status = 'ready' ORDER BY name")) {
    const f = F[r.format] ? r.format : (F[parse(r.analysis).format] ? parse(r.analysis).format : '');
    out.push({ ref: `v:${r.id}`, origin: 'validated', id: r.id, product: r.product, name: r.name, alias: r.code || '', format: f, format_label: f ? F[f].label : '', angle: r.angle || '', avatar: r.avatar || '', url: `/api/studio/validated/${r.id}/file`, file: r.file, created_at: r.created_at, orig: r.orig || '', kind: r.kind === 'video' ? 'video' : 'image', video_url: r.kind === 'video' ? `/api/studio/validated/${r.id}/video` : '' });
  }
  for (const r of store.all(`SELECT i.id, i.product, i.code, i.format, i.file, i.created_at, g.name AS angle, a.name AS avatar FROM studio_images i
      LEFT JOIN studio_angles g ON g.id = i.angle_id LEFT JOIN studio_avatars a ON a.id = i.avatar_id WHERE COALESCE(i.code, '') != '' AND i.status = 'done' ORDER BY i.code`)) {
    out.push({ ref: `i:${r.id}`, origin: 'studio', id: r.id, product: r.product, name: `${r.code}-V1`, alias: '', format: F[r.format] ? r.format : '', format_label: F[r.format] ? F[r.format].label : '', angle: r.angle || '', avatar: r.avatar || '', url: `/api/studio/images/${r.id}/file`, file: r.file, created_at: r.created_at });
  }
  return out;
}

/** Índice em memória (20 s): anúncio → imagens, imagem → criativo, nome → criativo. */
function index() {
  if (cache && Date.now() - cache.at < 20000) return cache;
  const byRef = new Map(creatives().map((c) => [c.ref, c]));
  const byHash = new Map(); const byName = new Map(); const skip = new Set();
  // nome do próprio criativo: anúncio que se chama exatamente como um criativo é dele (nome repetido em dois criativos não vale)
  const byOwn = new Map(); for (const c of byRef.values()) { const k = ownKey(c.name); if (k) byOwn.set(k, byOwn.has(k) ? null : c); }
  for (const l of store.all('SELECT creative, kind, value FROM studio_links')) { if (l.kind === 'skip') { skip.add(l.value); continue; } const c = byRef.get(l.creative); if (!c) continue; (l.kind === 'hash' ? byHash : byName).set(l.value, c); }
  const ads = new Map();
  for (const r of store.all('SELECT ad_id, hash FROM meta_ad_images ORDER BY ad_id, pos')) { const a = ads.get(r.ad_id); if (a) a.push(r.hash); else ads.set(r.ad_id, [r.hash]); }
  // imagens da Meta de que o painel já tem cópia (servem de miniatura do anúncio que ainda não tem criativo ligado)
  const pics = new Set(store.all("SELECT hash FROM meta_images WHERE COALESCE(file, '') != ''").map((r) => r.hash));
  cache = { at: Date.now(), byRef, byHash, byName, byOwn, ads, skip, pics };
  return cache;
}

/**
 * Miniatura de um anúncio já resolvido: a do criativo do Estúdio (imagem, ou a capa do vídeo) ou, sem criativo ligado,
 * a cópia da imagem lida da Meta. Sem nenhuma das duas, null.
 */
function thumbOf(sc) {
  if (!sc) return null; const c = sc.creative;
  if (c) return { url: c.url, kind: c.kind || 'image', video: c.video_url || '', name: c.name };
  if (sc.hash && index().pics.has(sc.hash)) return { url: `/api/studio/results/image/${sc.hash}`, kind: 'image', video: '', name: '' };
  return null;
}

/**
 * De qual criativo é este anúncio. Com imagem conhecida vale o vínculo da imagem (a primeira vinculada); sem imagem
 * conhecida vale o nome do anúncio dentro do produto. `key` identifica o grupo quando ainda não há vínculo.
 */
function resolve(adId, product, adName) {
  // imagem de apoio (a mesma em vários anúncios, ao lado da imagem de cada um) não identifica o criativo
  const ix = index(); const all = ix.ads.get(String(adId || '')); const hs = all && ix.skip.size ? all.filter((h) => !ix.skip.has(h)) : all;
  const own = adName ? ix.byOwn.get(ownKey(adName)) || null : null;
  if (hs && hs.length) { for (const h of hs) { const c = ix.byHash.get(h); if (c) return { creative: c, key: `h:${h}`, hash: h, via: 'hash' }; } return { creative: own, key: `h:${hs[0]}`, hash: hs[0], via: own ? 'own' : 'hash' }; }
  const k = nameKey(product, adName); const c = adName ? ix.byName.get(k) : null;
  return { creative: c || own, key: `n:${k}`, hash: '', via: c || !own ? 'name' : 'own' };
}

const refOk = (ref) => { let c = index().byRef.get(String(ref || '')); if (!c) { reset(); c = index().byRef.get(String(ref || '')); } if (!c) throw new HttpError(404, 'Criativo não encontrado no Estúdio.'); return c; };

/** Liga uma imagem (hash) ou um nome de anúncio (dentro de um produto) a um criativo. Trocar o vínculo é permitido. */
function link({ creative, hash, name, product, origin = 'manual' } = {}) {
  const c = refOk(creative); let kind; let value;
  if (hash) { value = String(hash).toLowerCase(); if (!HASH.test(value)) throw new HttpError(400, 'Código de imagem inválido.'); kind = 'hash'; if (!store.get('SELECT 1 AS x FROM meta_ad_images WHERE hash = ? LIMIT 1', value)) throw new HttpError(404, 'Nenhum anúncio lido usa esta imagem.'); }
  else { if (!line(name, 160)) throw new HttpError(400, 'Informe a imagem ou o nome do anúncio.'); kind = 'name'; value = nameKey(product, name); }
  if (kind === 'hash') store.run("DELETE FROM studio_links WHERE kind = 'skip' AND value = ?", value);
  store.run('INSERT INTO studio_links(creative, kind, value, origin, created_at) VALUES(?,?,?,?,?) ON CONFLICT(kind, value) DO UPDATE SET creative = excluded.creative, origin = excluded.origin, created_at = excluded.created_at', c.ref, kind, value, line(origin, 20) || 'manual', now());
  reset();
  return { linked: true, creative: c.ref, name: c.name, kind, value };
}
function unlink({ hash, name, product } = {}) {
  const kind = hash ? 'hash' : 'name'; const value = hash ? String(hash).toLowerCase() : nameKey(product, name);
  const r = store.run('DELETE FROM studio_links WHERE kind = ? AND value = ?', kind, value); reset();
  return { removed: Number(r.changes) > 0 };
}
/** Marca (ou desmarca) uma imagem como de apoio: ela deixa de identificar criativo e os anúncios passam a valer pela outra imagem (ou pelo nome). */
function ignore({ hash, on = true } = {}) {
  const value = String(hash || '').toLowerCase(); if (!HASH.test(value)) throw new HttpError(400, 'Código de imagem inválido.');
  if (on === false || on === 0 || on === 'false') store.run("DELETE FROM studio_links WHERE kind = 'skip' AND value = ?", value);
  else { store.run("DELETE FROM studio_links WHERE kind = 'hash' AND value = ?", value); store.run("INSERT OR IGNORE INTO studio_links(creative, kind, value, origin, created_at) VALUES('-', 'skip', ?, 'manual', ?)", value, now()); }
  reset(); return { ignored: !(on === false || on === 0 || on === 'false'), hash: value };
}
/** Quando o criativo é apagado do Estúdio, os vínculos dele saem junto. */
function forget(ref) { store.run('DELETE FROM studio_links WHERE creative = ?', String(ref)); reset(); }

/** Liga sozinho o criativo cujo arquivo é, byte a byte, uma imagem que já está em anúncio. */
function autoLink() {
  let n = 0;
  const linked = new Set(store.all("SELECT value FROM studio_links WHERE kind = 'hash'").map((r) => r.value));
  for (const c of creatives()) {
    if (!/^(val|img)-\d+\.(jpg|png|webp)$/.test(c.file || '')) continue;
    let md5; try { md5 = crypto.createHash('md5').update(fs.readFileSync(path.join(DIR(), c.file))).digest('hex'); } catch { continue; }
    if (linked.has(md5) || index().skip.has(md5) || !store.get('SELECT 1 AS x FROM meta_ad_images WHERE hash = ? LIMIT 1', md5)) continue;
    store.run("INSERT OR IGNORE INTO studio_links(creative, kind, value, origin, created_at) VALUES(?, 'hash', ?, 'auto', ?)", c.ref, md5, now()); linked.add(md5); n++;
  }
  if (n) reset();
  return n;
}

/** Cria um criativo no Estúdio a partir de uma imagem que já está em anúncio (a cópia que o painel baixou da Meta) e vincula. */
function adopt({ hash, product, name, format, angle, avatar } = {}) {
  const f = imageFile(hash); const studio = require('./creative-studio');
  const v = studio.saveValidated({ product, name, image: `data:${f.type};base64,${f.data.toString('base64')}`, format, angle, avatar });
  reset(); link({ creative: `v:${v.id}`, hash, origin: 'manual' });
  return { created: true, creative: `v:${v.id}`, name: v.name };
}

const pick = (r) => ({ spend: r.spend, revenue: r.revenue, profit: r.profit, roas: r.roas, purchases: r.purchases, cpa: r.cpa, clicks: r.clicks, ic: r.ic, cpc: r.cpc,
  ...(r.fb ? { impressions: r.fb.impressions, cpm: r.fb.cpm, ctr: r.fb.ctr, link_cpc: r.fb.cpc } : {}) });
const panelDay = () => dateInTz(new Date(), require('./timezone').current());

/**
 * Resultado de cada criativo no período, somando todo anúncio ligado a ele (qualquer nome, conta ou campanha), o que
 * rodou e ainda não tem criativo (por imagem e por nome) e os resumos por formato, ângulo e avatar.
 * days: 0 = desde o primeiro dia com dados.
 */
function report({ from, to, days } = {}) {
  const metrics = require('./metrics'); const today = panelDay();
  const first = (store.get("SELECT MIN(date) AS d FROM rt_ad_daily") || {}).d || today;
  const end = /^\d{4}-\d{2}-\d{2}$/.test(String(to || '')) ? to : today;
  const start = /^\d{4}-\d{2}-\d{2}$/.test(String(from || '')) ? from : Number(days) > 0 ? addDays(end, -(Math.min(800, Number(days)) - 1)) : first;
  const rows = metrics.applyFilters(metrics.loadAdDaily(start, end), {});
  const by = (dim) => metrics.breakdown({ from: start, to: end, dim, rows });
  const ix = index();
  // por criativo: produtos, contas, campanhas e dias vêm das mesmas linhas
  const extra = new Map();
  for (const r of rows) {
    if (!r.sc_ref) continue; let e = extra.get(r.sc_ref);
    if (!e) { e = { products: new Map(), accounts: new Set(), campaigns: new Set(), ads: new Set(), names: new Map(), first: null, last: null }; extra.set(r.sc_ref, e); }
    if (r.spend > 0 || r.clicks > 0) { if (!e.first || r.date < e.first) e.first = r.date; if (!e.last || r.date > e.last) e.last = r.date; }
    const p = e.products.get(r.product) || { product: r.product, spend: 0, revenue: 0, purchases: 0 }; p.spend += r.spend; p.revenue += r.revenue; p.purchases += r.purchases || 0; e.products.set(r.product, p);
    e.accounts.add(r.account); e.campaigns.add(r.rt_campaign_id); e.ads.add(r.rt_ad_id); if (r.ad) e.names.set(r.ad, (e.names.get(r.ad) || 0) + r.spend);
  }
  const rejected = new Map();
  for (const r of store.all("SELECT ad_id, status, name FROM meta_ad_review")) { const x = resolve(r.ad_id, '', r.name); if (!x.creative) continue; const g = rejected.get(x.creative.ref) || { ads: 0, rejected: 0, active: 0 }; g.ads++; if (r.status === 'DISAPPROVED') g.rejected++; if (r.status === 'ACTIVE') g.active++; rejected.set(x.creative.ref, g); }
  const links = new Map();
  for (const l of store.all("SELECT creative, kind, value, origin FROM studio_links WHERE kind != 'skip' ORDER BY id")) { if (!links.has(l.creative)) links.set(l.creative, []); const [prod, nm] = l.kind === 'name' ? l.value.split('\u0001') : []; links.get(l.creative).push(l.kind === 'hash' ? { kind: 'hash', hash: l.value, origin: l.origin } : { kind: 'name', product: prod, name: nm, origin: l.origin }); }
  const imgs = new Map(store.all('SELECT hash, name, width, height, file FROM meta_images').map((r) => [r.hash, r]));
  const perf = new Map(by('studio_creative').rows.map((r) => [r.key, r]));
  const list = [...ix.byRef.values()].map((c) => {
    const r = perf.get(c.ref); const e = extra.get(c.ref); const rv = rejected.get(c.ref) || { ads: 0, rejected: 0, active: 0 };
    return { ref: c.ref, origin: c.origin, product: c.product, name: c.name, alias: c.alias || c.orig || '', kind: c.kind || 'image', video_url: c.video_url || '', own: !!(e && [...e.names.keys()].some((n) => ownKey(n) === ownKey(c.name))), format: c.format, format_label: c.format_label, angle: c.angle, avatar: c.avatar, url: c.url,
      links: (links.get(c.ref) || []).map((l) => (l.kind === 'hash' ? { ...l, has_image: !!(imgs.get(l.hash) && imgs.get(l.hash).file), file_name: (imgs.get(l.hash) || {}).name || '' } : l)),
      perf: r && (r.spend > 0 || r.clicks > 0 || r.purchases > 0) ? pick(r) : null,
      ads: e ? e.ads.size : 0, accounts: e ? e.accounts.size : 0, campaigns: e ? e.campaigns.size : 0, first: e ? e.first : null, last: e ? e.last : null,
      ad_names: e ? [...e.names].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([n]) => n) : [],
      products: e ? [...e.products.values()].filter((p) => p.spend > 0 || p.purchases > 0).map((p) => ({ ...p, roas: p.spend > 0 ? p.revenue / p.spend : null })).sort((a, b) => b.spend - a.spend) : [],
      in_meta: rv.ads, active: rv.active, rejected: rv.rejected };
  }).sort((a, b) => ((b.perf ? b.perf.spend : -1) - (a.perf ? a.perf.spend : -1)) || a.name.localeCompare(b.name));
  // o que rodou e ainda não tem criativo
  const groups = new Map();
  for (const r of rows) {
    if (r.sc_ref || r.untracked || !r.sc_key) continue; let g = groups.get(r.sc_key);
    if (!g) { g = { key: r.sc_key, hash: r.image_hash || '', product: r.product, name: r.ad, spend: 0, revenue: 0, purchases: 0, clicks: 0, ads: new Set(), accounts: new Set(), names: new Map(), products: new Map(), first: r.date, last: r.date }; groups.set(r.sc_key, g); }
    g.spend += r.spend; g.revenue += r.revenue; g.purchases += r.purchases || 0; g.clicks += r.clicks || 0; g.ads.add(r.rt_ad_id); g.accounts.add(r.account);
    g.names.set(r.ad, (g.names.get(r.ad) || 0) + r.spend); g.products.set(r.product, (g.products.get(r.product) || 0) + r.spend);
    if (r.date < g.first) g.first = r.date; if (r.date > g.last) g.last = r.date;
  }
  const unlinked = [...groups.values()].filter((g) => g.spend > 0 || g.purchases > 0).map((g) => { const im = g.hash ? imgs.get(g.hash) : null;
    return { key: g.key, kind: g.hash ? 'hash' : 'name', hash: g.hash, product: g.hash ? [...g.products].sort((a, b) => b[1] - a[1])[0][0] : g.product, name: g.hash ? '' : g.name,
      has_image: !!(im && im.file), file_name: im ? im.name : '', size: im && im.width ? `${im.width}×${im.height}` : '',
      names: [...g.names].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n]) => n), products: [...g.products].sort((a, b) => b[1] - a[1]).map(([p]) => p).slice(0, 4),
      spend: g.spend, revenue: g.revenue, profit: g.revenue - g.spend, purchases: g.purchases, clicks: g.clicks, roas: g.spend > 0 ? g.revenue / g.spend : null, cpa: g.purchases > 0 ? g.spend / g.purchases : null,
      ads: g.ads.size, accounts: g.accounts.size, first: g.first, last: g.last }; }).sort((a, b) => b.spend - a.spend);
  const total = by('product').total; const linkedSpend = list.reduce((s, c) => s + (c.perf ? c.perf.spend : 0), 0);
  const sum = (dim) => by(dim).rows.filter((r) => r.label && !/^\(/.test(r.label)).map((r) => ({ label: r.label, ...pick(r) }));
  const ignored = [...ix.skip].map((h) => ({ hash: h, has_image: !!(imgs.get(h) && imgs.get(h).file), file_name: (imgs.get(h) || {}).name || '', ads: (store.get('SELECT COUNT(*) AS n FROM meta_ad_images WHERE hash = ?', h) || {}).n || 0 }));
  return { from: start, to: end, first_day: first, creatives: list, unlinked: unlinked.slice(0, 200), ignored,
    by_format: sum('studio_format'), by_angle: sum('studio_angle'), by_avatar: sum('studio_avatar'),
    total: pick(total), linked: { spend: linkedSpend, share: total.spend > 0 ? linkedSpend / total.spend : null, creatives: list.filter((c) => c.perf).length },
    counts: { creatives: list.length, with_link: list.filter((c) => c.links.length).length, unlinked_images: unlinked.filter((u) => u.kind === 'hash').length, unlinked_names: unlinked.filter((u) => u.kind === 'name').length,
      ads_with_image: ix.ads.size, images: imgs.size },
    last_sync: store.snapshot(STATE)?.value || null, spend_source: store.getSetting('spend.source') };
}

/** Um criativo aberto: por produto × conta, por campanha e por dia, com o que está ligado a ele. */
function detail({ ref, from, to, days } = {}) {
  const c = refOk(ref); const metrics = require('./metrics'); const today = panelDay();
  const first = (store.get("SELECT MIN(date) AS d FROM rt_ad_daily") || {}).d || today;
  const end = /^\d{4}-\d{2}-\d{2}$/.test(String(to || '')) ? to : today;
  const start = /^\d{4}-\d{2}-\d{2}$/.test(String(from || '')) ? from : Number(days) > 0 ? addDays(end, -(Math.min(800, Number(days)) - 1)) : first;
  const rows = metrics.applyFilters(metrics.loadAdDaily(start, end), {}).filter((r) => r.sc_ref === c.ref);
  // CTR e CPM da Meta só entram no recorte por nome de anúncio: nos outros a entrega da Meta é da campanha inteira, não só deste criativo.
  const by = (dim, fb = false) => metrics.breakdown({ from: start, to: end, dim, rows }).rows.map((r) => ({ label: r.label, ...pick(fb ? r : { ...r, fb: null }) }));
  return { ref: c.ref, name: c.name, from: start, to: end, by_product: by('product'), by_account: by('account').slice(0, 40), by_campaign: by('meta_campaign').slice(0, 60), by_structure: by('structure'),
    by_ad_name: by('creative_version', true).slice(0, 30), by_day: by('date').sort((a, b) => String(a.label).localeCompare(String(b.label))) };
}

module.exports = { NO_LINK, STATE, hashesOf, recordAds, sync, imageFile, creatives, resolve, thumbOf, link, unlink, ignore, forget, autoLink, adopt, report, detail, nameKey, reset };
