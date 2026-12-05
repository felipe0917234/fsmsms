'use strict';
// Saúde das páginas: o que o script informa (carregamento, erros, vídeo, toques), a verificação pelo servidor e o
// diagnóstico do dia. Tudo com banco temporário e respostas simuladas; nenhuma página real é pedida.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
let dir, store, pages, health, check, site, util;
const home = 'https://loja-exemplo.com', vsl = home + '/pr1m3ml02/', ad = 'https://www.anuncio.test/ph-01/';
const DAY = 86400000, UA = 'Mozilla/5.0 (iPhone) Mobile Safari';
let seq = 0;
const hex = () => (++seq).toString(16).padStart(32, '0');
test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-saude-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0' });
  store = require('../server/db'); pages = require('../server/page-live'); health = require('../server/page-health'); check = require('../server/page-check'); util = require('../server/util');
  site = pages.configure({ origins: [home] }).site;
});
test.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
test.beforeEach(() => {
  for (const table of ['page_taps', 'page_checkouts', 'page_visits', 'page_checks', 'page_changes', 'meta_ad_review']) store.run('DELETE FROM ' + table);
  store.run("DELETE FROM snapshots WHERE key = 'page_check.state'");
  pages._resetCache();
});
/** Visita já pronta, direto no banco. */
function visit(at, o = {}) {
  const id = hex();
  store.upsert('page_visits', [{ id, site, page: vsl, shown: '', referrer: '', from_page: '', source: 'facebook', medium: '', campaign: '', content: '', clickid: 'clique-' + id.slice(-8), device: 'Celular', browser: 'Safari',
    first_at: at, last_at: at + 60000, seq: 5, elapsed_ms: 60000, visible_ms: 60000, active_ms: 30000, raw_elapsed: 60000, raw_visible: 60000, raw_active: 30000, visible: 1, active: 1, closed: 0, scroll: 40, clicks: 0, clarity: 0,
    sv: 6, ttfb_ms: 150, fcp_ms: 900, lcp_ms: 1400, load_ms: 2500, vw: 390, vh: 800, doc_h: 1500, has_player: 1, buttons: 3, player_ms: 1800, play_ms: null, video_max: null, pitch_s: 3488, ...o }]);
  return id;
}
const dayStart = (date) => util.zonedToUtc(date, 0, 'America/Los_Angeles').getTime();

test('coletor guarda carregamento, erros, vídeo e toques; a primeira medida de tempo vale e os toques não se repetem', () => {
  const start = Date.parse('2026-11-19T18:00:00Z'), id = 'b'.repeat(32);
  const sig = (extra) => ({ id, seq: 1, page: vsl, elapsed_ms: 0, visible: true, ...extra });
  pages.receive(site, home, sig({ v: 6, perf: { ttfb: 120, fcp: 900, vw: 390, vh: 800, dh: 1500, net: '4g' },
    err: { js: 1, res: 1, list: [['r', 'img https://loja-exemplo.com/pr1m3ml02/images/x.png'], ['x', 'tipo inválido'], ['j', 'boom @ a.js:1']] }, vid: { has: 1, buttons: 3, player: 1800 },
    taps: [{ n: 1, t: 500, x: 500, y: 300, h: 1500, w: 390, a: 't:vturb-smartplayer', rx: 500, ry: 400, k: 'video', l: 'vturb-smartplayer' },
      { n: 2, t: 900, x: 100, y: 1200, h: 1500, w: 390, a: 'body > div', rx: 1, ry: 1, k: 'estranho', l: 'div\u0007 texto' }] }), UA, start);
  pages.receive(site, home, sig({ seq: 2, elapsed_ms: 15000, visible_ms: 15000, v: 6, perf: { ttfb: 999, fcp: 5000, load: 2100, lcp: 1500, dh: 4000 }, err: { js: 1, res: 2, list: [] },
    vid: { has: 1, buttons: 3, player: 9999, play: 6000, max: 12, dur: 3600, pitch: 3488, ratio: 178 },
    taps: [{ n: 1, t: 500, x: 999, y: 999, h: 1500, w: 390, k: 'video', l: 'repetido' }, { n: 3, t: 14000, x: 480, y: 3900, h: 4000, w: 390, a: '#offer-cards', rx: 300, ry: 700, k: 'buy', l: 'a Buy now', r: 1 }, { n: 99, x: 1, y: 1 }, { n: 4, t: 14500, x: 10, y: 20, h: 4000, w: 390, k: 'none', l: 'div var s=document.createElement("script");' }] }), UA, start + 15000);
  const v = store.get('SELECT * FROM page_visits WHERE id = ?', id);
  assert.deepEqual([v.sv, v.ttfb_ms, v.fcp_ms, v.load_ms, v.lcp_ms, v.doc_h, v.net, v.vw], [6, 120, 900, 2100, 1500, 4000, '4g', 390]);
  assert.deepEqual([v.js_errors, v.res_errors, v.has_player, v.buttons, v.player_ms, v.play_ms, v.video_max, v.video_dur, v.pitch_s, v.player_ratio], [1, 2, 1, 3, 1800, 6000, 12, 3600, 3488, 178]);
  assert.deepEqual(JSON.parse(v.err_sample), [['r', 'img https://loja-exemplo.com/pr1m3ml02/images/x.png'], ['j', 'boom @ a.js:1']]);
  const taps = store.all('SELECT n, x, y, anchor, rx, ry, kind, label, rage, vw FROM page_taps WHERE visit_id = ? ORDER BY n', id);
  assert.equal(taps.length, 4); assert.equal(taps[3].label, 'div'); // rótulo com cara de código fica só com o nome do elemento
  assert.deepEqual({ ...taps[0] }, { n: 1, x: 500, y: 300, anchor: 't:vturb-smartplayer', rx: 500, ry: 400, kind: 'video', label: 'vturb-smartplayer', rage: 0, vw: 390 });
  assert.deepEqual([taps[1].anchor, taps[1].rx, taps[1].kind, taps[1].label], ['', null, 'none', 'div texto']); // âncora fora do formato não é guardada
  assert.deepEqual([taps[2].anchor, taps[2].kind, taps[2].rage], ['#offer-cards', 'buy', 1]);
  // Sinal do script antigo continua aceito e não inventa medida.
  pages.receive(site, home, { id: 'c'.repeat(32), seq: 1, page: vsl, elapsed_ms: 0, visible: true }, UA, start);
  const old = store.get('SELECT sv, ttfb_ms, player_ms, js_errors FROM page_visits WHERE id = ?', 'c'.repeat(32));
  assert.deepEqual({ ...old }, { sv: 0, ttfb_ms: null, player_ms: null, js_errors: 0 });
  const heat = health.heatmap({ page: vsl, date: '2026-11-19', device: 'mobile' }, start + 3600000);
  assert.equal(heat.total, 4); assert.equal(heat.taps.length, 4); assert.equal(heat.elements[0].taps, 1); assert.equal(heat.visits, 1); assert.equal(heat.player_ratio, 178);
  assert.equal(health.heatmap({ page: vsl, date: '2026-11-19', device: 'desktop' }, start + 3600000).total, 0);
});

test('dia normal: nada indica problema; taxas do vídeo usam as visitas de 10 s ou mais', () => {
  const start = dayStart('2026-11-18'), now = start + 20 * 3600000;
  for (let d = 1; d <= 7; d++) for (let i = 0; i < 60; i++) visit(start - d * DAY + i * 60000, { play_ms: i % 5 ? 5000 : null, video_max: i % 5 ? 600 : null });
  const ids = [];
  for (let i = 0; i < 80; i++) ids.push(visit(start + 3600000 + i * 60000, { play_ms: i % 5 ? 5000 : null, video_max: i % 5 ? 4000 : null, offer_ms: i % 10 === 1 ? 3500000 : null }));
  visit(start + 3600000, { visible_ms: 3000, player_ms: null }); // saiu em 3 s: não entra na conta do player
  visit(start + 3600000, { source: 'dtc_verificacao', player_ms: null }); // visita de verificação fica de fora
  for (const id of ids.slice(0, 4)) store.run('INSERT INTO page_checkouts (visit_id, n, site, page, kind, from_page, clickid, kit, at, entry_at, checkout_key) VALUES (?,?,?,?,?,?,?,?,?,?,?)', id, 1, site, vsl, 'page', '', 'c', '3', start + 2 * 3600000, start, '');
  for (let i = 0; i < 12; i++) store.run("INSERT INTO page_checks (at, target, kind, ok, status, ms, ttfb_ms, bytes, detail) VALUES (?,?,'page',1,200,300,120,386000,?)", start + i * 300000, vsl, JSON.stringify({ facts: { live: true, track: true, ic: 'ligado', buttons: 3, player: 'vid-1' }, problems: [] }));
  const r = health.report({ date: '2026-11-18' }, now);
  assert.equal(r.day.visits, 81); assert.equal(r.day.measured, 81); assert.equal(r.day.engaged, 80);
  assert.equal(r.day.player_pct, 1); assert.equal(r.day.play_pct, 0.8); assert.equal(r.base.play_pct, 0.8); assert.equal(r.base.days, 7);
  assert.equal(r.day.exits, 4); assert.equal(r.day.pitch_pct, 1); assert.equal(r.day.fcp_p75, 900);
  assert.equal(r.availability.total, 12); assert.equal(r.availability.failed, 0); assert.equal(r.availability.latest[0].check.facts.buttons, 3);
  assert.equal(r.verdict.level, 'ok'); assert.match(r.verdict.headline, /Nada indica problema na página/);
  assert.ok(r.verdict.items.every((i) => i.level === 'ok'), JSON.stringify(r.verdict.items));
  const brief = health.brief({ dia: undefined, date: '2026-11-18' }, now);
  assert.equal(brief.visitantes_do_dia.visits, 81); assert.match(brief.conclusao, /Nada indica/); assert.equal(brief.servidor.paginas[0].no_ar, true);
});

test('caso real de 18/11: o vídeo não inicia só na rota do endereço do anúncio, e o diagnóstico aponta a rota', () => {
  const start = dayStart('2026-11-18'), now = start + 20 * 3600000;
  for (let d = 1; d <= 7; d++) for (let i = 0; i < 60; i++) visit(start - d * DAY + i * 60000, { play_ms: i % 5 ? 5000 : null });
  for (let i = 0; i < 40; i++) visit(start + 3600000 + i * 60000, { play_ms: i % 5 ? 5000 : null });
  for (let i = 0; i < 40; i++) visit(start + 3600000 + i * 60000, { shown: ad, play_ms: i === 0 ? 5000 : null });
  const r = health.report({ date: '2026-11-18' }, now);
  const route = r.groups.route.find((g) => g.key === 'www.anuncio.test');
  assert.equal(route.engaged, 40); assert.equal(route.play_pct, 1 / 40);
  assert.equal(r.verdict.level, 'bad');
  const item = r.verdict.items.find((i) => /Na rota www\.anuncio\.test o vídeo quase não inicia/.test(i.title));
  assert.ok(item, JSON.stringify(r.verdict.items)); assert.match(item.detail, /3% das 40 visitas.*restante, 80%/);
  assert.ok(r.verdict.items.some((i) => i.title === 'Menos gente dando play no vídeo'));
});

test('página fora do ar, arquivo que não carrega, alteração no dia e certificado vencido entram no diagnóstico', () => {
  const start = dayStart('2026-11-18'), now = start + 20 * 3600000;
  for (let i = 0; i < 6; i++) visit(start + i * 60000);
  const ins = (at, ok, detail, kind = 'page', target = vsl) => store.run('INSERT INTO page_checks (at, target, kind, ok, status, ms, ttfb_ms, bytes, detail) VALUES (?,?,?,?,?,?,?,?,?)', at, target, kind, ok, ok ? 200 : 503, ok ? 300 : 40, 20, 1000, JSON.stringify(detail));
  ins(start + 10 * 3600000, 1, { facts: { live: true, track: true, ic: 'desligado', buttons: 3, player: 'vid-1' }, problems: [] });
  ins(start + 10 * 3600000 + 300000, 0, { error: 'respondeu 503', retried: true });
  ins(start + 10 * 3600000 + 600000, 0, { error: 'respondeu 503', retried: true });
  ins(start + 10 * 3600000 + 900000, 1, { facts: { live: false, track: true, ic: 'desligado', buttons: 0, player: 'vid-1' }, problems: check.problems({ live: false, track: true, buttons: 0 }) });
  ins(start + 10 * 3600000, 0, { total: 20, failed: [{ url: vsl + 'js/track.js', type: 'script', status: 404 }], skipped: ['www.facebook.com'] }, 'assets');
  ins(now - 3600000, 0, { days: -2, error: 'certificado vencido', role: 'página' }, 'tls', 'loja-exemplo.com');
  store.run('INSERT INTO page_changes (at, page, detail) VALUES (?,?,?)', start + 10 * 3600000 + 900000, vsl, JSON.stringify({ what: ['botões de compra: 3 → 0', 'script do Ao vivo removido'] }));
  const r = health.report({ date: '2026-11-18' }, now), titles = r.verdict.items.map((i) => `${i.level}:${i.title}`);
  assert.equal(r.availability.failed, 2); assert.equal(r.availability.targets[0].incidents.length, 1); assert.equal(r.availability.targets[0].incidents[0].checks, 2);
  assert.ok(titles.includes('bad:A página ficou fora do ar ou respondeu com erro'), titles.join(' | '));
  assert.ok(titles.includes('bad:Falta algo em /pr1m3ml02/')); assert.ok(titles.includes('bad:Arquivos de /pr1m3ml02/ não carregam'));
  assert.ok(titles.includes('warn:/pr1m3ml02/ foi alterada neste dia')); assert.ok(titles.includes('bad:Certificado de loja-exemplo.com com problema'));
  assert.equal(r.verdict.level, 'bad'); assert.match(r.verdict.headline, /4 problemas na página neste dia e um ponto de atenção/);
  assert.match(r.verdict.items.find((i) => /fora do ar/.test(i.title)).detail, /2 de 4 verificações/);
});

test('verificação pelo servidor: itens da página, arquivos, alteração do arquivo e falha confirmada na segunda tentativa', async () => {
  const now = Date.parse('2026-11-19T18:00:00Z');
  for (let i = 0; i < 6; i++) visit(now - 3600000 + i * 1000);
  store.run("INSERT INTO meta_ad_review(ad_id, account_id, campaign_id, status, domain, checked_at) VALUES ('ad1', 'act1', 'c1', 'ACTIVE', 'www.anuncio.test', '2026-11-19T17:00:00Z')");
  const page = (extra = '', buttons = 2) => `<html><head><script defer src="js/track.js?v=1"></script><!-- <script defer src="checkout-ic.js" data-enabled="true"></script> -->${extra}
    <script defer src="https://dash.test/page-live.js" data-site="x"></script><script src="https://connect.facebook.net/en_US/fbevents.js"></script>
    <link rel="stylesheet" href="css/a.css"><link rel="preload" href="https://scripts.converteai.net/p/player.js" as="script"><link rel="dns-prefetch" href="https://cdn.converteai.net"></head>
    <body><noscript><img src="https://www.facebook.com/tr?id=1&ev=PageView"></noscript><img src="images/a.png"><img src="data:image/png;base64,AAAA"><img src="https://www.facebook.com/tr?id=2&amp;ev=PageView">
    <vturb-smartplayer id="vid-1"></vturb-smartplayer>${Array.from({ length: buttons }, (_, i) => `<a href="https://trk.loja-exemplo.com/click/${i + 1}?x=1">Comprar</a>`).join('')}${' '.repeat(400)}</body></html>`;
  let html = page(), fail = false; const calls = [];
  const fetcher = async (url, opts = {}) => {
    calls.push(url);
    if (url === vsl) { if (fail) throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); return { status: 200, url, ttfb: 5, ms: 9, text: html, bytes: html.length, modified: 'Wed, 18 Nov 2026 22:58:29 GMT' }; }
    return { status: /a\.png$/.test(url) ? 404 : 200, url, ttfb: 3, ms: 3, text: '', bytes: 0, modified: '' };
  };
  const certs = []; const cert = async (host) => { certs.push(host); return { ok: true, days: 60, error: '' }; };
  const opts = { fetcher, cert, wait: async () => {} };
  assert.deepEqual(check.pages(now), [vsl]);
  let out = await check.run({ now, ...opts });
  assert.deepEqual(out, { pages: 1, failed: 0, changed: 0, assets_failed: 1 });
  const first = JSON.parse(store.get("SELECT detail FROM page_checks WHERE kind = 'page'").detail);
  assert.deepEqual(first.facts, { live: true, track: true, ic: 'ausente', buttons: 2, button_hosts: ['trk.loja-exemplo.com'], player: 'vid-1' }); assert.deepEqual(first.problems, []);
  const assets = JSON.parse(store.get("SELECT detail FROM page_checks WHERE kind = 'assets'").detail);
  assert.equal(assets.total, 4); assert.deepEqual(assets.failed, [{ url: vsl + 'images/a.png', type: 'imagem', status: 404 }]);
  assert.ok(assets.skipped.includes('connect.facebook.net') && assets.skipped.includes('www.facebook.com'));
  assert.ok(calls.every((u) => !/facebook/.test(u)), 'pixel nunca é pedido'); // nem o do <noscript>, nem o do <img>
  assert.deepEqual(certs, ['loja-exemplo.com', 'trk.loja-exemplo.com', 'www.anuncio.test']);
  assert.ok(calls.every((u) => !/anuncio\.test/.test(u)), 'o domínio do anúncio só tem o certificado conferido');
  // 5 minutos depois o arquivo mudou: o checkout pelo botão foi ligado e um botão sumiu.
  html = page('<script defer src="checkout-ic.js?v=1" data-enabled="true"></script>', 1); calls.length = 0;
  out = await check.run({ now: now + 300000, ...opts });
  assert.equal(out.changed, 1); assert.ok(!calls.some((u) => /a\.png/.test(u)), 'arquivos só são conferidos de novo depois de 1 hora');
  const change = JSON.parse(store.get('SELECT detail FROM page_changes').detail);
  assert.deepEqual(change.what, ['checkout marcado pelo botão: ausente → ligado', 'botões de compra: 2 → 1']);
  // Página fora do ar: tenta de novo antes de registrar a falha.
  fail = true; calls.length = 0;
  out = await check.run({ now: now + 600000, ...opts });
  assert.equal(out.failed, 1); assert.equal(calls.filter((u) => u === vsl).length, 2);
  const last = store.get("SELECT ok, status, detail FROM page_checks WHERE kind = 'page' ORDER BY id DESC LIMIT 1");
  assert.equal(last.ok, 0); assert.deepEqual(JSON.parse(last.detail), { retried: true, error: 'conexão recusada' });
  assert.equal(store.get('SELECT COUNT(*) AS n FROM page_changes').n, 1); // falha não conta como alteração
});

test('retrato da página para o mapa de calor: sem scripts, com política que impede qualquer execução', async () => {
  const now = Date.parse('2026-11-19T18:00:00Z');
  visit(now - 1000);
  const html = '<html><head><title>x</title><script>alert(1)</script><link rel="preload" href="v.m3u8" as="fetch"><link rel="stylesheet" href="css/a.css"><meta http-equiv="refresh" content="0;url=https://x.test"></head>'
    + '<body onload="x()"><noscript><img src="https://www.facebook.com/tr?id=1"></noscript><iframe src="https://x.test"></iframe><img src="images/a.png" loading="lazy" onerror="y()"><script src="js/track.js"></script><a href="https://trk.loja-exemplo.com/click/1" onclick="z()">Comprar</a></body></html>';
  const clean = health.clean(html, vsl);
  for (const bad of ['<script', 'alert(1)', 'onload', 'onerror', 'onclick', '<iframe', '<noscript', 'facebook', 'refresh', 'v.m3u8']) assert.ok(!clean.includes(bad), bad);
  assert.ok(clean.includes(`<base href="${vsl}">`)); assert.ok(clean.includes('css/a.css')); assert.ok(clean.includes('images/a.png'));
  const r = await health.frame({ page: vsl }, now, async () => ({ status: 200, url: vsl, text: html }));
  assert.match(r.headers['Content-Security-Policy'], /default-src 'none'/); assert.match(r.headers['Content-Security-Policy'], /sandbox allow-same-origin/); assert.ok(!/script-src/.test(r.headers['Content-Security-Policy']));
  assert.equal(r.headers['Content-Type'], 'text/html; charset=utf-8'); assert.ok(!r.__raw.includes('<script'));
  await assert.rejects(health.frame({ page: 'https://outro.test/' }, now, async () => ({ status: 200, url: 'https://outro.test/', text: html })), /sem visitas/);
  await assert.rejects(health.frame({ page: home + '/nunca-visitada/' }, now, async () => ({ status: 200, url: vsl, text: html })), /sem visitas/);
});
