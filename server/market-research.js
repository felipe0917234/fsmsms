'use strict';
// Pesquisa de mercado do Estúdio: busca na biblioteca de anúncios do GetHookd (API pública, com a chave do usuário) e
// guarda os anúncios escolhidos num arquivo de referências ("swipe file"), separados por tipo de funil (VSL, lead, loja).
// O que fica guardado entra como contexto na pesquisa da oferta (resumo e avatares) e nos pedidos de ângulos e prompts.
// Só leitura no GetHookd: nada é salvo, seguido ou alterado na conta de lá.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const config = require('./config');
const store = require('./db');
const { HttpError, redact } = require('./util');

const SECRET = 'gethookd.api_token';
const API = () => (process.env.GETHOOKD_API_URL || 'https://app.gethookd.ai').replace(/\/+$/, '');
const DIR = () => { const d = path.join(config.DATA_DIR, 'studio'); fs.mkdirSync(d, { recursive: true }); return d; };
const IMAGE_MAX = 8 * 1024 * 1024;
const TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const MIME = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

// Nichos da biblioteca (ids do GetHookd). Suplementos é o padrão da operação.
const NICHES = { 30: 'Suplementos', 16: 'Saúde e bem-estar', 22: 'Médico', 5: 'Beleza', 13: 'Comida e bebida', 9: 'Infoprodutos', 12: 'Finanças', 18: 'Seguros', 23: 'Pets', 26: 'Esporte', 17: 'Casa e jardim', 11: 'Moda', 27: 'Tecnologia', 29: 'Outros' };
const FORMATS = { image: 'Imagem', video: 'Vídeo', carousels: 'Carrossel' };
const SCORES = { winning: 'Vencedor', optimized: 'Otimizado', scaling: 'Escalando', growing: 'Crescendo', testing: 'Em teste' };
const SORTS = { popularity: 'Mais populares', days_active: 'Mais tempo no ar', used_count: 'Mais vezes reutilizado', start_date: 'Mais recentes' };
const CATEGORIES = { vsl: 'VSL', leadgen: 'Captura de lead', ecom: 'Loja' };

const text = (v, max) => String(v ?? '').replace(/\r/g, '').trim().slice(0, max);
const line = (v, max) => text(v, max).replace(/\s+/g, ' ');
const now = () => new Date().toISOString();
const parse = (s, d) => { try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : d; } catch { return d; } };
const configured = () => !!store.getSecret(SECRET);
const int = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.round(Number(v)) : null);

// ---- GetHookd ----------------------------------------------------------------------------------------------
function explain(status, msg) {
  if (status === 401) return 'O GetHookd recusou a chave. Confira o token em Configurações › GetHookd.';
  if (status === 402) return 'Os créditos do GetHookd acabaram neste ciclo do plano.';
  if (status === 403) return /scope/i.test(msg) ? `O token do GetHookd não tem a permissão necessária (${msg}). Gere outro token com a permissão de leitura da biblioteca (explore:read).` : `O plano do GetHookd não libera o acesso por API. (${msg})`;
  if (status === 429) return 'Limite de pedidos do GetHookd atingido. Tente de novo em instantes.';
  if (status === 404) return 'Anúncio não encontrado no GetHookd.';
  if (status === 422) return `O GetHookd não aceitou os filtros. (${msg})`;
  return `GetHookd: ${msg}`;
}
async function get(pathname, params = {}) {
  const key = store.getSecret(SECRET);
  if (!key) throw new HttpError(409, 'Cadastre o token da API do GetHookd em Configurações para pesquisar o mercado.');
  const url = new URL(`${API()}${pathname}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  let res; let body;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(40000), redirect: 'error', headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } });
    body = await res.json().catch(() => null);
  } catch (e) { throw new HttpError(502, `O GetHookd não respondeu (${redact(String(e.message || e)).slice(0, 120)}).`); }
  if (res.ok && body && body.errors !== true) {
    if (body.remaining_credits !== undefined && body.remaining_credits !== null) store.setSetting('gethookd.credits', { remaining: Number(body.remaining_credits), at: now() });
    return body;
  }
  const msg = redact(line((body && (body.message || body.code)) || `HTTP ${res.status}`, 240)).split(key).join('***');
  throw new HttpError(res.status === 401 || res.status === 403 ? 409 : res.status === 402 ? 402 : res.status === 429 ? 429 : res.status === 404 ? 404 : 502, explain(res.status, msg));
}
async function test() {
  await get('/api/v1/authcheck');
  const c = store.getSetting('gethookd.credits');
  return { ok: true, message: `Conectado ao GetHookd${c && Number.isFinite(c.remaining) ? ` · ${c.remaining} créditos restantes` : ''}.` };
}

// ---- anúncios ----------------------------------------------------------------------------------------------
function pictureUrl(a) {
  const all = [...(Array.isArray(a.media) ? a.media : []), ...(Array.isArray(a.ad_cards) ? a.ad_cards : []).flatMap((c) => (Array.isArray(c && c.media) ? c.media : []))].filter((m) => m && typeof m === 'object');
  const img = all.find((m) => /image/i.test(String(m.type || '')) && (m.resized_url || m.url));
  if (img) return String(img.resized_url || img.url);
  const vid = all.find((m) => m.thumbnail_url);
  return vid ? String(vid.thumbnail_url) : '';
}
const hostOf = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return ''; } };
const guessCategory = (pageType) => (/vsl|video|advertorial|listicle|article/i.test(pageType) ? 'vsl' : /quiz|lead|form|survey|webinar|opt/i.test(pageType) ? 'leadgen' : 'ecom');
function adOf(a) {
  const card = (Array.isArray(a.ad_cards) ? a.ad_cards : []).find((c) => c && (c.body || c.title)) || {};
  return { ad_id: int(a.id), brand: line(a.brand && a.brand.name, 120), title: line(a.title || card.title, 300), body: text(a.body || card.body, 6000), landing: text(a.landing_page || card.landing_page, 600),
    page_type: line(a.page_type, 40), cta: line(a.cta_text || a.cta_type, 40), format: line(a.display_format, 30), start_date: line(a.start_date, 10), days_active: int(a.days_active), active: a.active_in_library === 1 || a.active_in_library === true ? 1 : 0,
    used_count: int(a.used_count), score: line(a.performance_score_title, 30), spend: line(a.ad_spend_range_score_title, 40), reach: int(a.eu_total_reach), share_url: text(a.share_url, 600), media_url: text(pictureUrl(a), 1200) };
}
// As miniaturas vêm de fora; a tela só carrega imagem do próprio painel, então o servidor busca e repassa as dos anúncios da última busca.
const seen = new Map();
function remember(ad) { if (!ad.ad_id) return; seen.delete(ad.ad_id); seen.set(ad.ad_id, ad); while (seen.size > 600) seen.delete(seen.keys().next().value); }
const savedIds = () => new Set(store.all('SELECT ad_id FROM studio_swipes').map((r) => r.ad_id));
const view = (ad, saved) => ({ ...ad, media_url: undefined, landing_host: hostOf(ad.landing), has_image: !!ad.media_url, image: ad.media_url ? `/api/studio/market/ad/${ad.ad_id}/image` : null, saved: saved ? saved.has(ad.ad_id) : undefined, category_guess: guessCategory(ad.page_type) });

const csv = (v, allowed) => (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => String(x).trim()).filter((x) => (allowed ? allowed.includes(x) : x)).join(',');
/** Busca na biblioteca. Cada resultado gasta crédito do plano do GetHookd. */
async function search(q = {}) {
  const per = Math.min(40, Math.max(1, Math.round(Number(q.per_page)) || 20)); const page = Math.min(50, Math.max(1, Math.round(Number(q.page)) || 1));
  const niche = q.niche === undefined ? '30' : csv(q.niche, Object.keys(NICHES));
  const country = csv(String(q.country || '').toUpperCase()).split(',').filter((c) => /^[A-Z]{2}$/.test(c)).join(',');
  const params = { query: line(q.query, 200), page, per_page: per, niche, status: q.status === 'inactive' ? 'inactive' : q.status === 'all' ? '' : 'active',
    'ad-format': csv(q.format, Object.keys(FORMATS)), performance_scores: csv(q.scores, Object.keys(SCORES)), 'run-time': Math.max(0, Math.round(Number(q.min_days)) || 0) || '',
    location: country, language: csv(String(q.language || '').toUpperCase()).split(',').filter((c) => /^[A-Z]{2,3}$/.test(c)).join(','),
    sort_column: SORTS[q.sort] ? q.sort : 'popularity', sort_direction: 'desc', collapse_variants: 1, ads_per_brand_limit: Math.min(50, Math.max(1, Math.round(Number(q.per_brand)) || 3)) };
  const r = await get('/api/v1/explore', params);
  const ads = (Array.isArray(r.data) ? r.data : []).map(adOf).filter((a) => a.ad_id);
  ads.forEach(remember); const saved = savedIds();
  return { ads: ads.map((a) => view(a, saved)), page, per_page: per, more: ads.length >= per, used_credits: Number(r.used_credits) || 0, remaining_credits: r.remaining_credits !== undefined && r.remaining_credits !== null ? Number(r.remaining_credits) : null };
}
async function fetchAd(id) {
  const n = int(id); if (!n) throw new HttpError(400, 'Anúncio inválido.');
  if (seen.has(n)) return seen.get(n);
  const r = await get(`/api/v1/ads/${n}`); const ad = adOf(r.data || {}); if (!ad.ad_id) throw new HttpError(404, 'Anúncio não encontrado no GetHookd.'); remember(ad); return ad;
}

/** Baixa uma imagem de anúncio. Só https, só imagem, tamanho limitado e nunca endereço interno. */
async function grab(url) {
  let u; try { u = new URL(url); } catch { throw new HttpError(400, 'Endereço de imagem inválido.'); }
  const local = process.env.GETHOOKD_ALLOW_LOCAL === '1';
  if (!local && (u.protocol !== 'https:' || net.isIP(u.hostname.replace(/^\[|\]$/g, '')) || /^(localhost|.*\.local|.*\.internal)$/i.test(u.hostname))) throw new HttpError(400, 'Endereço de imagem não permitido.');
  let res; try { res = await fetch(u, { signal: AbortSignal.timeout(25000), redirect: local ? 'follow' : 'error' }); } catch (e) { throw new HttpError(502, 'Não deu para baixar a imagem do anúncio.'); }
  const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!res.ok || !TYPES[type]) throw new HttpError(502, 'O anúncio não tem uma imagem que dê para guardar.');
  if (Number(res.headers.get('content-length')) > IMAGE_MAX) throw new HttpError(413, 'A imagem do anúncio é grande demais.');
  const data = Buffer.from(await res.arrayBuffer());
  if (!data.length || data.length > IMAGE_MAX) throw new HttpError(413, 'A imagem do anúncio é grande demais.');
  return { data, type };
}
async function adImage(id) {
  const n = int(id); const row = store.get('SELECT * FROM studio_swipes WHERE ad_id = ? AND file != \'\' LIMIT 1', n);
  if (row) { const f = picture(row); if (f) return f; }
  const ad = seen.get(n); if (!ad || !ad.media_url) throw new HttpError(404, 'Imagem indisponível. Refaça a busca.');
  return grab(ad.media_url);
}

// ---- arquivo de referências (swipe file) -------------------------------------------------------------------
const ANALYSIS_FIELDS = { summary: 'O que é', text_in_image: 'Texto na imagem', hook: 'Gancho', idea: 'Ideia por trás', layout: 'Arrumação', style: 'Estilo visual', why: 'Por que funciona' };
const rowOf = (id) => { const r = store.get('SELECT * FROM studio_swipes WHERE id = ?', Number(id)); if (!r) throw new HttpError(404, 'Referência não encontrada.'); return r; };
function picture(r) {
  if (!/^swipe-\d+\.(jpg|png|webp)$/.test(r.file)) return null;
  try { return { data: fs.readFileSync(path.join(DIR(), r.file)), type: MIME[path.extname(r.file)] || 'image/jpeg', name: r.file }; } catch { return null; }
}
function swipeView(r) {
  const a = parse(r.analysis, {});
  return { id: r.id, ad_id: r.ad_id, product: r.product, category: r.category, category_label: CATEGORIES[r.category] || r.category, brand: r.brand, title: r.title, body: r.body, landing: r.landing, landing_host: hostOf(r.landing), page_type: r.page_type, cta: r.cta,
    format: r.format, start_date: r.start_date, days_active: r.days_active, active: !!r.active, used_count: r.used_count, score: r.score, spend: r.spend, share_url: r.share_url, note: r.note, learn: !!r.learn, query: r.query,
    analysis: a, analyzed: !!a.summary, analyzed_at: r.analyzed_at, added_at: r.added_at, image: r.file ? `/api/studio/market/swipe/${r.id}/file` : null };
}
const productCode = (v) => { const c = String(v || '').trim().toUpperCase(); if (!c) return ''; if (!store.get('SELECT 1 AS x FROM studio_products WHERE code = ?', c)) throw new HttpError(404, 'Produto não cadastrado no Estúdio.'); return c; };

/** Guarda um anúncio como referência. product vazio = vale para todos os produtos. */
async function saveSwipe({ ad_id: adId, product, category, note, query } = {}) {
  const ad = await fetchAd(adId); const code = productCode(product);
  if ((store.get('SELECT COUNT(*) AS n FROM studio_swipes') || {}).n >= 1500) throw new HttpError(409, 'O arquivo de referências chegou a 1.500 anúncios. Apague os que não usa mais.');
  const cat = CATEGORIES[category] ? category : guessCategory(ad.page_type);
  const had = store.get('SELECT id FROM studio_swipes WHERE ad_id = ? AND product = ?', ad.ad_id, code);
  if (had) { store.run('UPDATE studio_swipes SET category = ?, note = CASE WHEN ? != \'\' THEN ? ELSE note END WHERE id = ?', cat, text(note, 1500), text(note, 1500), had.id); return swipeView(rowOf(had.id)); }
  const id = Number(store.run(`INSERT INTO studio_swipes(ad_id,product,category,brand,title,body,landing,page_type,cta,format,start_date,days_active,active,used_count,score,spend,share_url,media_url,note,query,added_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ad.ad_id, code, cat, ad.brand, ad.title, ad.body, ad.landing, ad.page_type, ad.cta, ad.format, ad.start_date, ad.days_active, ad.active, ad.used_count, ad.score, ad.spend, ad.share_url, ad.media_url, text(note, 1500), line(query, 200), now()).lastInsertRowid);
  if (ad.media_url) {
    try { const f = await grab(ad.media_url); const name = `swipe-${id}${TYPES[f.type]}`; fs.writeFileSync(path.join(DIR(), name), f.data); store.run('UPDATE studio_swipes SET file = ? WHERE id = ?', name, id); } catch { /* fica só o texto */ }
  }
  return swipeView(rowOf(id));
}
function updateSwipe(id, body = {}) {
  const r = rowOf(id);
  const cat = body.category !== undefined ? (CATEGORIES[body.category] ? body.category : r.category) : r.category;
  const code = body.product !== undefined ? productCode(body.product) : r.product;
  if (code !== r.product && store.get('SELECT 1 AS x FROM studio_swipes WHERE ad_id = ? AND product = ? AND id != ?', r.ad_id, code, r.id)) throw new HttpError(409, 'Este anúncio já está guardado para esse produto.');
  store.run('UPDATE studio_swipes SET category = ?, product = ?, note = ?, learn = ? WHERE id = ?', cat, code, body.note !== undefined ? text(body.note, 1500) : r.note, body.learn !== undefined ? (body.learn ? 1 : 0) : r.learn, r.id);
  return swipeView(rowOf(r.id));
}
function removeSwipe(id) { const r = rowOf(id); store.run('DELETE FROM studio_swipes WHERE id = ?', r.id); if (/^swipe-\d+\.(jpg|png|webp)$/.test(r.file)) { try { fs.unlinkSync(path.join(DIR(), r.file)); } catch { /* já não existe */ } } return { ok: true }; }
function swipeFile(id) { const f = picture(rowOf(id)); if (!f) throw new HttpError(404, 'Esta referência não tem imagem guardada.'); return f; }
/** Referências de um produto: as dele e as gerais. */
function swipes({ product, category, scope } = {}) {
  const code = String(product || '').trim().toUpperCase(); const where = []; const args = [];
  if (scope === 'product') { where.push('product = ?'); args.push(code); } else if (scope === 'general') where.push("product = ''"); else if (code) { where.push("(product = ? OR product = '')"); args.push(code); }
  if (CATEGORIES[category]) { where.push('category = ?'); args.push(category); }
  return store.all(`SELECT * FROM studio_swipes ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT 400`, ...args).map(swipeView);
}

/** A IA lê a referência (imagem, quando há, e o texto do anúncio) e descreve o que ela é e por que deve funcionar. */
async function analyzeSwipe(id) {
  const studio = require('./creative-studio'); const r = rowOf(id); const pic = picture(r);
  const out = await studio.ask('You are a senior direct-response creative strategist studying a competitor ad that has been running for a while in this market. Break down what it is and why it likely works: the hook, the idea or angle, the exact text in the image, the layout and the visual style. Describe people generically; never identify anyone.',
    `Advertiser: ${r.brand || 'unknown'}\nDays running: ${r.days_active ?? 'unknown'} | Performance label from the ad library: ${r.score || 'unknown'} | Landing page type: ${r.page_type || 'unknown'}\nHeadline: ${r.title}\nPrimary text:\n${r.body.slice(0, 3500)}\n\n${pic ? 'The ad image is attached.' : 'No image available: analyze the copy only and leave "text_in_image", "layout" and "style" empty.'}\n\nReturn JSON: {"summary": "one or two sentences: what the ad shows and says", "text_in_image": "the exact text in the image, as written", "hook": "the hook in one line", "idea": "the idea or angle behind it", "layout": "how the elements are arranged", "style": "visual style", "why": "why it likely works with this audience"}. Write every field in Brazilian Portuguese, except "text_in_image", which stays exactly as it appears.`,
    pic ? [pic] : null, { describe: true });
  const a = Object.fromEntries(Object.keys(ANALYSIS_FIELDS).map((k) => [k, text(out && out[k], 3000)]));
  if (!a.summary) throw new HttpError(502, 'A OpenAI não devolveu a leitura desta referência. Tente de novo.');
  store.run('UPDATE studio_swipes SET analysis = ?, analyzed_at = ? WHERE id = ?', JSON.stringify(a), now(), r.id);
  return swipeView(rowOf(r.id));
}

const pick = (code, limit) => store.all("SELECT * FROM studio_swipes WHERE learn = 1 AND (product = ? OR product = '') ORDER BY (product = ?) DESC, COALESCE(days_active, 0) DESC, id DESC LIMIT ?", code, code, limit);
const oneLine = (r, max) => { const a = parse(r.analysis, {});
  return [`[${CATEGORIES[r.category] || r.category}] ${r.brand || 'advertiser'}`, r.days_active ? `${r.days_active} days running` : '', r.score && `library label: ${r.score}`, r.page_type && `landing: ${r.page_type}`, r.title && `headline: "${r.title}"`,
    r.body && `primary text: "${line(r.body, max)}"`, a.text_in_image && `text in the image: "${line(a.text_in_image, 400)}"`, a.hook && `hook: ${a.hook}`, a.idea && `idea: ${a.idea}`, a.style && `style: ${line(a.style, 200)}`, r.note && `advertiser's note: ${r.note}`].filter(Boolean).join(' | '); };
/** Anúncios do mercado em texto, para a pesquisa da oferta (resumo e avatares). */
function researchBlock(code) {
  const rows = pick(code, 40); if (!rows.length) return '';
  return `MARKET ADS (competitor ads running in this market right now, taken from an ad library; use them to learn the common angles, hooks, mechanisms, promises and the exact words this market responds to. They are NOT facts about our product):\n${rows.map((r) => `- ${oneLine(r, 700)}`).join('\n')}`.slice(0, 40000);
}
/** Versão curta, para os pedidos de ângulos e de prompts de imagem. */
function knowledge(code) {
  const rows = pick(code, 10); if (!rows.length) return '';
  return `MARKET SWIPES (competitor ads that have been running for a long time in this market; use them as inspiration for hook style, structure and format. Never copy their wording, brand or product):\n${rows.map((r) => `- ${oneLine(r, 280)}`).join('\n')}`.slice(0, 7000);
}

function state(product) {
  const code = String(product || '').trim().toUpperCase();
  const n = store.get("SELECT COUNT(*) AS total, SUM(analysis != '{}') AS read, SUM(learn = 1) AS learning FROM studio_swipes WHERE (product = ? OR product = '')", code) || {};
  return { configured: configured(), credits: store.getSetting('gethookd.credits') || null, niches: NICHES, formats: FORMATS, scores: SCORES, sorts: SORTS, categories: CATEGORIES, analysis_fields: ANALYSIS_FIELDS,
    counts: { total: n.total || 0, read: n.read || 0, learning: n.learning || 0 }, swipes: swipes({ product: code }) };
}

module.exports = { SECRET, NICHES, CATEGORIES, configured, test, search, fetchAd, adImage, saveSwipe, updateSwipe, removeSwipe, swipeFile, swipes, analyzeSwipe, researchBlock, knowledge, state };
