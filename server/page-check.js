'use strict';
// Verificação das páginas de venda pelo servidor, de tempos em tempos. Só leitura: baixa o HTML como um visitante
// qualquer (sem executar scripts, então não gera clique no RedTrack, visita no Ao vivo nem evento de pixel).
//  - a cada 5 min: a página responde? em quanto tempo? o arquivo mudou? os scripts e botões estão lá?
//  - a cada 1 h: os arquivos que a página usa (scripts, estilos, imagens, player do vídeo) respondem?
//  - a cada 6 h: o certificado dos domínios (das páginas, do rastreamento e dos anúncios) está válido?
// Os domínios de anúncio só têm o certificado conferido: nenhuma página é pedida a eles, para não contar como visita
// em quem exibe a página (cloaker).
const crypto = require('node:crypto');
const tls = require('node:tls');
const store = require('./db');
const config = require('./config');

const MIN = 60000;
const EVERY = 5 * MIN, ASSETS_EVERY = 60 * MIN, TLS_EVERY = 6 * 60 * MIN, RETENTION = 30 * 86400000;
const KEY = 'page_check.state';
const UA = 'ControleDTC-Monitor/1.0 (verificacao da propria pagina)';
// Arquivos de terceiros que podem ser pedidos sem efeito colateral. Pixels e rastreadores nunca são pedidos.
const ASSET_HOSTS = ['converteai.net', 'vturb.com', 'vturb.com.br', 'unpkg.com', 'cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slash = (p) => (p.endsWith('/') ? p : p + '/');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 20);
const reason = (e) => {
  const code = (e && e.cause && e.cause.code) || (e && e.code) || '';
  if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return 'sem resposta em 15 s';
  return ({ ENOTFOUND: 'domínio não encontrado (DNS)', ECONNREFUSED: 'conexão recusada', ECONNRESET: 'conexão interrompida', ETIMEDOUT: 'sem resposta', CERT_HAS_EXPIRED: 'certificado vencido',
    UND_ERR_CONNECT_TIMEOUT: 'sem resposta ao conectar', DEPTH_ZERO_SELF_SIGNED_CERT: 'certificado não confiável', ERR_TLS_CERT_ALTNAME_INVALID: 'certificado de outro domínio' })[code] || String(code || (e && e.message) || 'falha na conexão').slice(0, 120);
};

function origins() {
  const c = store.getSetting('page_live.config') || {};
  return Array.isArray(c.origins) ? c.origins : [];
}
/** Páginas acompanhadas: as dos seus domínios que tiveram visitas nos últimos 7 dias (até 12). */
function pages(now = Date.now()) {
  const own = origins();
  if (!own.length) return [];
  const seen = new Map();
  for (const r of store.all('SELECT page, COUNT(*) AS visits FROM page_visits WHERE first_at >= ? GROUP BY page ORDER BY visits DESC LIMIT 80', now - 7 * 86400000)) {
    let u; try { u = new URL(r.page); } catch { continue; }
    if (!own.includes(u.origin)) continue;
    const key = u.origin + slash(u.pathname);
    const cur = seen.get(key) || { page: key, visits: 0 };
    cur.visits += r.visits; seen.set(key, cur);
  }
  return [...seen.values()].filter((p) => p.visits >= 5).sort((a, b) => b.visits - a.visits).slice(0, 12).map((p) => p.page);
}

/** Pede um endereço e mede o tempo. body=false descarta o conteúdo depois dos cabeçalhos. */
async function timed(url, { body = true, timeout = 15000 } = {}) {
  const t0 = performance.now();
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Cache-Control': 'no-cache', Accept: '*/*' }, redirect: 'follow', signal: AbortSignal.timeout(timeout) });
  const ttfb = Math.round(performance.now() - t0);
  let text = '', bytes = 0;
  if (body) {
    const buf = Buffer.from(await res.arrayBuffer());
    bytes = buf.length; text = buf.subarray(0, 4 * 1024 * 1024).toString('utf8');
  } else { try { await res.body?.cancel(); } catch { /* resposta sem corpo */ } }
  return { status: res.status, url: res.url, ttfb, ms: Math.round(performance.now() - t0), text, bytes, modified: res.headers.get('last-modified') || '' };
}

const visible = (html) => html.replace(/<!--[\s\S]*?-->/g, '');
const attr = (tag, name) => (new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag) || [])[1] || '';
/** O que a página precisa ter para vender e para o painel enxergá-la. Lido do HTML, sem executar nada. */
function facts(html) {
  const clean = visible(html);
  const scripts = clean.match(/<script\b[^>]*>/gi) || [];
  const src = scripts.map((t) => attr(t, 'src'));
  const ic = scripts.find((t) => /checkout-ic\.js/.test(attr(t, 'src')));
  const buttons = new Set((clean.match(/href\s*=\s*["']https:\/\/[a-z0-9.-]+\/click(?:\/\d+)?\/?(?:\?[^"']*)?["']/gi) || []).map((m) => m.replace(/^href\s*=\s*["']/i, '').replace(/[?"'].*$/, '')));
  return {
    live: src.some((s) => /\/page-live\.js/.test(s)),
    track: src.some((s) => /(^|\/)track\.js/.test(s)),
    ic: !ic ? 'ausente' : /data-enabled\s*=\s*["']true["']/i.test(ic) ? 'ligado' : 'desligado',
    buttons: buttons.size,
    button_hosts: [...new Set([...buttons].map((b) => { try { return new URL(b).host; } catch { return ''; } }).filter(Boolean))].slice(0, 4),
    player: (/<vturb-smartplayer\b[^>]*\bid\s*=\s*["']([^"']+)["']/i.exec(clean) || [])[1] || '',
  };
}
function problems(f) {
  const out = [];
  if (!f.buttons) out.push('Nenhum botão de compra encontrado no HTML da página.');
  if (!f.live) out.push('A página está sem o script do Ao vivo: o painel deixa de enxergar visitas, cliques e origem do checkout.');
  if (!f.track) out.push('A página está sem o script de rastreamento (track.js).');
  return out;
}
/** Arquivos que a página carrega e que podem ser conferidos sem efeito colateral. */
function assets(html, page) {
  const clean = visible(html).replace(/<noscript\b[\s\S]*?<\/noscript\s*>/gi, '');
  const base = new URL(page), own = String(config.PUBLIC_HOST || '');
  const list = new Map(), skipped = new Set();
  const add = (raw, type) => {
    if (!raw || /^(data|blob|javascript):/i.test(raw)) return;
    let u; try { u = new URL(raw.replace(/&amp;/g, '&'), page); } catch { return; }
    if (!/^https?:$/.test(u.protocol)) return;
    const host = u.hostname.toLowerCase();
    if (u.origin !== base.origin && host !== own && !ASSET_HOSTS.some((h) => host === h || host.endsWith('.' + h))) { skipped.add(host); return; }
    u.hash = '';
    if (!list.has(u.href) && list.size < 90) list.set(u.href, type);
  };
  for (const m of clean.matchAll(/<script\b[^>]*>/gi)) add(attr(m[0], 'src'), 'script');
  for (const m of clean.matchAll(/<link\b[^>]*>/gi)) {
    const rel = attr(m[0], 'rel').toLowerCase(), as = attr(m[0], 'as').toLowerCase();
    if (rel.includes('stylesheet')) add(attr(m[0], 'href'), 'estilo');
    else if (rel.includes('preload') && ['script', 'fetch', 'style'].includes(as)) add(attr(m[0], 'href'), as === 'style' ? 'estilo' : 'vídeo');
  }
  let images = 0;
  for (const m of clean.matchAll(/<img\b[^>]*>/gi)) { if (images++ < 40) add(attr(m[0], 'src'), 'imagem'); }
  return { list: [...list].map(([url, type]) => ({ url, type })), skipped: [...skipped].slice(0, 20) };
}
async function checkAssets(html, page, fetcher) {
  const { list, skipped } = assets(html, page);
  const failed = [];
  let i = 0;
  const worker = async () => {
    while (i < list.length) {
      const item = list[i++];
      try {
        let r = await fetcher(item.url, { body: false, timeout: 12000 });
        if (r.status >= 400) { await sleep(800); r = await fetcher(item.url, { body: false, timeout: 12000 }); }
        if (r.status >= 400) failed.push({ url: item.url.slice(0, 300), type: item.type, status: r.status });
      } catch (e) {
        try { await sleep(800); const r = await fetcher(item.url, { body: false, timeout: 12000 }); if (r.status >= 400) failed.push({ url: item.url.slice(0, 300), type: item.type, status: r.status }); }
        catch (e2) { failed.push({ url: item.url.slice(0, 300), type: item.type, error: reason(e2) }); }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, list.length) }, worker));
  return { total: list.length, failed: failed.slice(0, 30), skipped };
}

/** Certificado de um domínio: só a conexão segura, sem pedir nenhuma página. */
function certificate(host, timeout = 10000) {
  return new Promise((resolve) => {
    let done = false, socket;
    const end = (r) => { if (done) return; done = true; try { socket.destroy(); } catch { /* já fechado */ } resolve(r); };
    try {
      socket = tls.connect({ host, port: 443, servername: host, timeout }, () => {
        const until = Date.parse((socket.getPeerCertificate() || {}).valid_to || '');
        end({ ok: socket.authorized && Number.isFinite(until) && until > Date.now(), days: Number.isFinite(until) ? Math.floor((until - Date.now()) / 86400000) : null, error: socket.authorized ? '' : reason({ code: socket.authorizationError }) });
      });
      socket.on('error', (e) => end({ ok: false, days: null, error: reason(e) }));
      socket.on('timeout', () => end({ ok: false, days: null, error: 'sem resposta' }));
    } catch (e) { end({ ok: false, days: null, error: reason(e) }); }
  });
}
function tlsHosts(list, state, now) {
  const hosts = new Map();
  const add = (value, role) => { try { const u = new URL(value.includes('://') ? value : 'https://' + value); if (u.protocol === 'https:' && !hosts.has(u.hostname)) hosts.set(u.hostname, role); } catch { /* ignora */ } };
  for (const page of list) add(page, 'página');
  for (const page of list) for (const h of ((state.pages[page] || {}).facts || {}).button_hosts || []) add(h, 'rastreamento');
  try { for (const r of store.all("SELECT DISTINCT domain FROM meta_ad_review WHERE status = 'ACTIVE' AND domain != '' LIMIT 15")) add(r.domain, 'anúncio'); } catch { /* sem leitura de anúncios */ }
  for (const r of store.all("SELECT DISTINCT shown FROM page_visits WHERE shown != '' AND first_at >= ? LIMIT 40", now - 3 * 86400000)) add(r.shown, 'anúncio');
  return [...hosts].slice(0, 30);
}

function describeChange(prev, next) {
  const what = [], a = prev.facts || {}, b = next.facts || {};
  if (a.live !== b.live) what.push(b.live ? 'script do Ao vivo recolocado' : 'script do Ao vivo removido');
  if (a.track !== b.track) what.push(b.track ? 'script de rastreamento recolocado' : 'script de rastreamento removido');
  if (a.ic !== b.ic) what.push(`checkout marcado pelo botão: ${a.ic || '?'} → ${b.ic}`);
  if (a.buttons !== b.buttons) what.push(`botões de compra: ${a.buttons ?? '?'} → ${b.buttons}`);
  if (a.player !== b.player) what.push(b.player ? (a.player ? 'player do vídeo trocado' : 'player do vídeo colocado') : 'player do vídeo removido');
  if (!what.length) what.push('conteúdo alterado, sem mudança nos scripts, botões ou player');
  return what;
}

let running = false;
/**
 * Uma rodada. force = confere também os arquivos e os certificados agora. fetcher e cert existem para os testes.
 * Devolve um resumo; os resultados ficam em page_checks.
 */
async function run({ now = Date.now(), force = false, fetcher = timed, cert = certificate, wait = sleep } = {}) {
  if (running) return { skipped: true };
  running = true;
  try {
    const saved = (store.snapshot(KEY) || {}).value || {};
    const state = { pages: { ...(saved.pages || {}) }, assets_at: { ...(saved.assets_at || {}) }, tls_at: saved.tls_at || 0 };
    const list = pages(now);
    const began = performance.now(), clock = () => now + Math.round(performance.now() - began);
    const out = { pages: list.length, failed: 0, changed: 0, assets_failed: 0 };
    for (const page of list) {
      const origin = new URL(page).origin;
      let r = null, error = '', retried = false;
      const attempt = async () => { try { r = await fetcher(page); error = ''; } catch (e) { r = null; error = reason(e); } };
      const good = () => !!r && r.status === 200 && r.bytes > 300 && (() => { try { return new URL(r.url || page).origin === origin; } catch { return false; } })();
      await attempt();
      if (!good()) { retried = true; await wait(3000); await attempt(); } // uma falha isolada de rede não vira alarme
      const ok = good();
      const at = clock();
      const detail = { retried };
      if (!r) detail.error = error;
      else if (!ok) detail.error = r.status !== 200 ? `respondeu ${r.status}` : r.bytes <= 300 ? 'respondeu sem conteúdo' : `foi redirecionada para ${(() => { try { return new URL(r.url).host; } catch { return 'outro endereço'; } })()}`;
      if (ok) {
        const f = facts(r.text), next = { hash: sha(r.text), facts: f, bytes: r.bytes, modified: r.modified, seen_at: at };
        const prev = state.pages[page];
        if (prev && prev.hash !== next.hash) {
          store.run('INSERT INTO page_changes (at, page, detail) VALUES (?,?,?)', at, page, JSON.stringify({ what: describeChange(prev, next), bytes_from: prev.bytes, bytes_to: next.bytes, modified: next.modified, last_seen_same: prev.seen_at }));
          out.changed++;
        }
        state.pages[page] = next;
        Object.assign(detail, { hash: next.hash, modified: r.modified, facts: f, problems: problems(f) });
        if (force || now - (state.assets_at[page] || 0) >= ASSETS_EVERY) {
          const a = await checkAssets(r.text, page, fetcher);
          store.run('INSERT INTO page_checks (at, target, kind, ok, detail) VALUES (?,?,?,?,?)', at, page, 'assets', a.failed.length ? 0 : 1, JSON.stringify(a));
          state.assets_at[page] = now; out.assets_failed += a.failed.length;
        }
      } else out.failed++;
      store.run('INSERT INTO page_checks (at, target, kind, ok, status, ms, ttfb_ms, bytes, detail) VALUES (?,?,?,?,?,?,?,?,?)', at, page, 'page', ok ? 1 : 0, r ? r.status : null, r ? r.ms : null, r ? r.ttfb : null, r ? r.bytes : null, JSON.stringify(detail));
    }
    if (list.length && (force || now - state.tls_at >= TLS_EVERY)) {
      for (const [host, role] of tlsHosts(list, state, now)) {
        const c = await cert(host);
        store.run('INSERT INTO page_checks (at, target, kind, ok, detail) VALUES (?,?,?,?,?)', now, host, 'tls', c.ok ? 1 : 0, JSON.stringify({ days: c.days, error: c.error, role }));
      }
      state.tls_at = now;
    }
    for (const page of Object.keys(state.pages)) if (!list.includes(page) && now - (state.pages[page].seen_at || 0) > RETENTION) { delete state.pages[page]; delete state.assets_at[page]; }
    store.snapshot(KEY, state);
    store.run('DELETE FROM page_checks WHERE at < ?', now - RETENTION);
    store.run('DELETE FROM page_changes WHERE at < ?', now - 6 * RETENTION);
    return out;
  } finally { running = false; }
}

let timer = null;
function start() {
  stop();
  if (config.NO_SCHEDULER || store.getSetting('page_check.enabled') === false) return;
  const tick = () => { run().catch((e) => console.error(`[páginas] verificação não concluída: ${String(e && e.message).slice(0, 160)}`)); };
  timer = setInterval(tick, EVERY); timer.unref();
  setTimeout(tick, 20000).unref();
}
function stop() { if (timer) clearInterval(timer); timer = null; }

module.exports = { run, start, stop, pages, facts, assets, problems, timed, certificate, EVERY, ASSET_HOSTS };
