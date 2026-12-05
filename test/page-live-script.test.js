'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const crypto = require('node:crypto').webcrypto;
const source = fs.readFileSync(require('node:path').join(__dirname, '../public/page-live.js'), 'utf8');
function browser() {
  let now = 0; const listeners = {}, winListeners = {}, calls = [], clarity = [];
  const document = { cookie: '', visibilityState: 'visible', referrer: 'https://source.test/?private=1', documentElement: { scrollHeight: 2000 }, body: { scrollHeight: 2000 },
    currentScript: { src: 'https://dash.test/page-live.js', getAttribute: (k) => ({ 'data-site': 'a'.repeat(32), 'data-clarity': 'true' })[k] },
    addEventListener: (k, cb) => { (listeners[k] ||= []).push(cb); } };
  const window = { scrollY: 0, innerHeight: 500, clarity: (...args) => clarity.push(args), addEventListener: (k, cb) => { winListeners[k] = cb; } };
  let interval;
  const context = vm.createContext({ document, window, location: { origin: 'https://page.test', pathname: '/vsl', search: '?utm_source=facebook&clickid=1234567890&email=private' }, crypto, URL, URLSearchParams,
    performance: { now: () => now }, setInterval: (cb) => { interval = cb; }, fetch: (url, opts) => { calls.push({ url, opts, body: JSON.parse(opts.body) }); return Promise.resolve({ ok: true }); } });
  vm.runInContext(source, context);
  return { calls, clarity, document, window, context, pulse: () => interval(), time: (t) => { now = t; }, event: (k, e = {}) => listeners[k] ? listeners[k].forEach(cb => cb(e)) : winListeners[k](e) };
}
test('script mede visível e ativo separadamente, sem enviar parâmetros privados ou cookies', () => {
  const b = browser();
  b.time(15000); b.pulse();
  b.time(20000); b.document.visibilityState = 'hidden'; b.event('visibilitychange');
  b.time(45000); b.pulse();
  let row = b.calls.at(-1).body;
  assert.equal(row.elapsed_ms, 45000); assert.equal(row.visible_ms, 20000); assert.equal(row.active_ms, 20000); assert.equal(row.visible, false);
  assert.equal(row.page, 'https://page.test/vsl'); assert.equal(row.referrer, 'https://source.test'); assert.equal(row.clickid, '1234567890');
  assert.ok(!JSON.stringify(row).includes('private')); assert.equal(b.calls.at(-1).opts.credentials, 'omit');
  assert.equal(b.clarity.length, 1); assert.equal(b.clarity[0][1], 'dtc-' + row.id);
  b.time(50000); b.document.visibilityState = 'visible'; b.event('visibilitychange');
  b.time(120000); b.pulse(); row = b.calls.at(-1).body;
  assert.equal(row.visible_ms, 90000); assert.equal(row.active_ms, 80000); assert.equal(row.active, false);
});
test('instalação duplicada, saída, BFCache e navegação não duplicam ou inflam a visita', () => {
  const b = browser(); const initial = b.calls[0].body.id;
  vm.runInContext(source, b.context); assert.equal(b.calls.length, 1);
  b.time(10000); b.event('pagehide'); assert.equal(b.calls.at(-1).body.closed, true);
  b.time(60000); b.pulse(); assert.equal(b.calls.length, 2);
  b.time(100000); b.event('pageshow', { persisted: true }); assert.equal(b.calls.at(-1).body.id, initial);
  assert.equal(b.calls.at(-1).body.elapsed_ms, 10000);
  b.context.location.pathname = '/second'; b.time(115000); b.pulse();
  assert.notEqual(b.calls.at(-1).body.id, initial); assert.equal(b.calls.at(-1).body.elapsed_ms, 0);
  assert.equal(b.calls.at(-2).body.closed, true);
});
test('clickid que chega depois do script é capturado e outros cookies nunca são enviados', () => {
  const b = browser();
  b.context.location.pathname = '/cookie-test'; b.context.location.search = '';
  b.time(15000); b.pulse(); assert.equal(b.calls.at(-1).body.clickid, '');
  b.document.cookie = 'secret=private; rtkclickid-store=late-click-123456';
  b.time(30000); b.pulse(); assert.equal(b.calls.at(-1).body.clickid, 'late-click-123456');
  assert.ok(!JSON.stringify(b.calls.at(-1).body).includes('private'));
  b.document.cookie = 'rtkclickid-store=other-tab-click';
  b.time(45000); b.pulse(); assert.equal(b.calls.at(-1).body.clickid, 'late-click-123456');
});

test('CogniClear aguarda o clique desta visita e envia chave da saída sem disparar IC', () => {
  const b = browser();
  b.context.location.origin = 'https://loja-exemplo.com'; b.context.location.pathname = '/cogni-bk/'; b.context.location.search = '';
  b.window.__cogniClearTracking = { status: 'loading' }; b.document.cookie = 'rtkclickid-store=stale-meta-click';
  b.time(15000); b.pulse(); assert.equal(b.calls.at(-1).body.clickid, '');
  b.window.__cogniClearClickId = 'cogni-newsbreak-click';
  b.time(16000); b.pulse(); assert.equal(b.calls.at(-1).body.clickid, 'cogni-newsbreak-click');
  const link = { href: 'https://trk.loja-exemplo.com/click?clickid=cogni-newsbreak-click&sub12=vturb-key', hasAttribute: () => false, getAttribute: () => '' };
  b.event('click', { type: 'click', button: 0, isTrusted: true, target: { closest: () => link } });
  const query = new URL(link.href).searchParams, row = b.calls.at(-1).body;
  assert.match(query.get('sub13'), /^dtc1_[a-f0-9]{32}_1$/); assert.equal(query.get('sub12'), 'vturb-key');
  assert.equal(row.checkouts[0].checkout_key, query.get('sub13')); assert.equal(row.checkouts[0].clickid, 'cogni-newsbreak-click');
  assert.ok(b.calls.every(c => c.url.startsWith('https://dash.test/collect/page/')));
});

test('clique de kit associa uma chave à saída, preserva parâmetros e repete a evidência sem duplicar', () => {
  const b = browser();
  b.context.location.origin = 'https://loja-exemplo.com'; b.context.location.pathname = '/ph-bk/';
  b.context.location.search = '?rtkcid=recovery-click-1234';
  b.document.referrer = 'https://loja-exemplo.com/pr1m3ml02/?email=private';
  b.time(15000); b.pulse();
  const link = { href: 'https://trk.loja-exemplo.com/click/3?clickid=recovery-click-1234&sub12=private', hasAttribute: () => false, getAttribute: () => '' };
  const event = { type: 'click', button: 0, isTrusted: true, target: { closest: () => link } };
  const href = link.href;
  b.time(17000); b.event('click', event);
  let payload = b.calls.at(-1).body;
  assert.equal(payload.checkouts.length, 1); assert.equal(payload.checkouts[0].target, 'https://trk.loja-exemplo.com/click/3');
  assert.equal(payload.from_page, 'https://loja-exemplo.com/pr1m3ml02/');
  const tagged = new URL(link.href), key = payload.checkouts[0].checkout_key;
  assert.equal(key, `dtc1_${payload.id}_1`); assert.equal(tagged.searchParams.get('sub13'), key);
  tagged.searchParams.delete('sub13'); assert.equal(tagged.href, href);
  assert.ok(!JSON.stringify(payload).includes('private'));
  b.time(17100); b.event('click', event); assert.equal(b.calls.at(-1).body.checkouts.length, 1);
  b.time(30000); b.pulse(); assert.equal(b.calls.at(-1).body.checkouts[0].n, 1);
  b.event('click', { ...event, isTrusted: false });
  b.event('click', { ...event, defaultPrevented: true });
  link.href = 'https://evil.test/click/3'; b.event('click', event);
  b.pulse(); assert.equal(b.calls.at(-1).body.checkouts.length, 1);
});

test('cada kit/aba tem sua própria referência; sub13 alheio e links inválidos não são sobrescritos', () => {
  const make = () => { const b = browser(); b.context.location.origin = 'https://loja-exemplo.com'; b.context.location.pathname = '/pr1m3/'; b.context.location.search = '?rtkcid=click-checkout-123'; b.time(1000); b.pulse(); return b; };
  const b = make(), other = make();
  const link = { href: 'https://trk.loja-exemplo.com/click/1?clickid=click-checkout-123&rtkck=123&sub12=v3_test', hasAttribute: () => false, getAttribute: () => '' };
  const event = { type: 'click', button: 0, isTrusted: true, target: { closest: () => link } };
  b.time(2000); b.event('click', event); const first = b.calls.at(-1).body.checkouts[0];
  b.time(3000); b.event('auxclick', { ...event, type: 'auxclick', button: 1 });
  const second = b.calls.at(-1).body.checkouts[1]; assert.notEqual(second.checkout_key, first.checkout_key);
  other.time(4000); other.event('click', event); assert.notEqual(other.calls.at(-1).body.checkouts[0].checkout_key, first.checkout_key);
  assert.equal(new URL(link.href).searchParams.get('sub12'), 'v3_test');
  link.href = 'https://trk.loja-exemplo.com/click/2?sub13=external-data&clickid=click-checkout-123';
  b.time(5000); b.event('click', event); assert.equal(new URL(link.href).searchParams.get('sub13'), 'external-data');
  assert.equal(b.calls.at(-1).body.checkouts[2].checkout_key, '');
  link.href = 'https://trk.loja-exemplo.com/click/3?clickid=different-click-123';
  b.time(6000); b.event('click', event); assert.equal(b.calls.at(-1).body.checkouts.length, 3);
  assert.ok(b.calls.every(c => c.url.startsWith('https://dash.test/collect/page/')), 'não emite IC ou Purchase');
});

test('PrimeHoney nunca atribui a um cookie antigo enquanto espera o identificador desta visita', () => {
  const b = browser();
  b.context.location.pathname = '/ph-bk'; b.context.location.search = '';
  b.window.__primeHoneyTracking = true; b.document.cookie = 'rtkclickid-store=stale-click-1234';
  b.time(15000); b.pulse(); b.time(30000); b.pulse();
  assert.equal(b.calls.at(-1).body.clickid, '');
  b.window.__primeHoneyClickId = 'current-click-1234'; b.time(45000); b.pulse();
  assert.equal(b.calls.at(-1).body.clickid, 'current-click-1234');
});

// Página exibida dentro de outro endereço (o endereço do anúncio mostra a VSL sem redirecionar).
const elsewhere = (b, path = '/ph-01/') => { b.context.location.origin = 'https://www.anuncio.test'; b.context.location.pathname = path; b.context.location.search = '?rtkcid=click-rota-nova-1234'; };
const kit = (href) => { const link = { href, hasAttribute: () => false, getAttribute: () => '' }; return { link, event: { type: 'click', button: 0, isTrusted: true, target: { closest: () => link } } }; };
test('página exibida em outro endereço informa a página original pelo endereço-base e marca a saída', () => {
  const b = browser(); elsewhere(b);
  b.document.baseURI = 'https://loja-exemplo.com/pr1m3ml02/?x=private';
  b.time(15000); b.pulse();
  const row = b.calls.at(-1).body;
  assert.equal(row.page, 'https://www.anuncio.test/ph-01/'); assert.equal(row.shows, 'https://loja-exemplo.com/pr1m3ml02/');
  assert.ok(!JSON.stringify(row).includes('private'));
  const { link, event } = kit('https://trk.loja-exemplo.com/click/2?clickid=click-rota-nova-1234&sub12=v3_key');
  b.time(20000); b.event('click', event);
  const out = b.calls.at(-1).body.checkouts[0];
  assert.match(out.checkout_key, /^dtc1_[a-f0-9]{32}_1$/); assert.equal(new URL(link.href).searchParams.get('sub13'), out.checkout_key);
  assert.equal(new URL(link.href).searchParams.get('sub12'), 'v3_key');
});
test('sem endereço-base, a pasta mais usada pelos arquivos da página indica a página original', () => {
  const b = browser(); elsewhere(b, '/cc-01/');
  const files = ['https://loja-exemplo.com/cogni-bk/assets/offer-config.js', 'https://loja-exemplo.com/cogni-bk/assets/track.js', 'https://loja-exemplo.com/c0gn1/assets/js/a.js',
    'https://loja-exemplo.com/c0gn1/assets/js/b.js', 'https://loja-exemplo.com/c0gn1/assets/css/c.css', 'https://cdn.test/jquery.js', 'https://dash.test/page-live.js', 'não é endereço'];
  b.document.baseURI = 'https://www.anuncio.test/cc-01/';
  b.document.querySelectorAll = () => files.map((f, i) => i % 2 ? { href: f } : { src: f });
  b.time(15000); b.pulse();
  assert.equal(b.calls.at(-1).body.shows, 'https://loja-exemplo.com/c0gn1/');
  const { link, event } = kit('https://trk.loja-exemplo.com/click?clickid=click-rota-nova-1234');
  b.time(16000); b.event('click', event);
  assert.equal(b.calls.at(-1).body.checkouts.length, 1); assert.match(new URL(link.href).searchParams.get('sub13'), /^dtc1_/);
  // Kit de outro produto não vale nesta página.
  const wrong = kit('https://trk.loja-exemplo.com/click/3?clickid=click-rota-nova-1234');
  b.time(18000); b.event('click', wrong.event); assert.equal(b.calls.at(-1).body.checkouts.length, 1);
});
test('sem pista o botão só é marcado depois que o painel responde qual é a página; no endereço original não há pista', async () => {
  const b = browser(); elsewhere(b);
  b.time(15000); b.pulse();
  assert.equal(b.calls.at(-1).body.shows, '');
  const { link, event } = kit('https://trk.loja-exemplo.com/click/1?clickid=click-rota-nova-1234');
  b.time(16000); b.event('click', event);
  assert.equal(b.calls.at(-1).body.checkouts.length, 0); assert.equal(new URL(link.href).searchParams.get('sub13'), null);
  b.context.fetch = (url, opts) => { b.calls.push({ url, opts, body: JSON.parse(opts.body) }); return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, page: 'https://loja-exemplo.com/pr1m3/' }) }); };
  b.time(30000); b.pulse(); await new Promise((r) => setImmediate(r));
  b.time(31000); b.event('click', event);
  assert.equal(b.calls.at(-1).body.checkouts.length, 1);
  const home = browser(); home.context.location.origin = 'https://loja-exemplo.com'; home.context.location.pathname = '/pagina-nova/';
  home.document.baseURI = 'https://loja-exemplo.com/cogni-bk/'; home.document.querySelectorAll = () => [{ src: 'https://loja-exemplo.com/cogni-bk/assets/track.js' }];
  home.time(15000); home.pulse(); assert.equal(home.calls.at(-1).body.shows, '');
});

test('saúde da página: sinal traz versão, tempos, erros e player; a prévia sem som não conta como play', () => {
  const b = browser();
  b.context.performance.getEntriesByType = (t) => (t === 'navigation' ? [{ responseStart: 180.4, domContentLoadedEventEnd: 900, loadEventEnd: 0 }] : [{ name: 'first-paint', startTime: 600 }, { name: 'first-contentful-paint', startTime: 640.2 }]);
  const player = { smartAutoPlay: true, video: { currentTime: 3, duration: 3600 } };
  b.window.smartplayer = { instances: [player] }; b.window.SECONDS_TO_DISPLAY = 3488; b.window.innerWidth = 390;
  const kit = { href: 'https://trk.loja-exemplo.com/click/1?clickid=abc', getClientRects: () => [] }, other = { href: 'https://outro.test/click/1', getClientRects: () => [1] };
  b.document.querySelector = (s) => (s === 'vturb-smartplayer' ? { getBoundingClientRect: () => ({ width: 300, height: 534 }) } : null);
  b.document.querySelectorAll = () => [kit, other];
  b.time(15000); b.pulse();
  let row = b.calls.at(-1).body;
  assert.equal(row.v, 6); assert.deepEqual([row.perf.ttfb, row.perf.dcl, row.perf.fcp, row.perf.load, row.perf.vw], [180, 900, 640, undefined, 390]);
  assert.deepEqual([row.vid.has, row.vid.buttons, row.vid.ratio, row.vid.pitch, row.vid.play, row.vid.offer], [1, 1, 178, 3488, undefined, undefined]); assert.equal(row.vid.player, 15000);
  player.smartAutoPlay = false; player.video.currentTime = 42.6; kit.getClientRects = () => [1];
  b.time(30000); b.pulse(); row = b.calls.at(-1).body;
  assert.deepEqual([row.vid.player, row.vid.play, row.vid.max, row.vid.dur, row.vid.offer], [15000, 30000, 43, 3600, 30000]);
  // Arquivo que não carregou e erro de script: guarda só o endereço, sem parâmetros, e cada erro uma vez.
  b.event('error', { target: { tagName: 'IMG', src: 'https://loja-exemplo.com/pr1m3ml02/images/x.png?secret=private' } });
  b.event('error', { target: { tagName: 'IMG', src: 'https://loja-exemplo.com/pr1m3ml02/images/x.png?secret=private' } });
  b.event('error', { message: 'x is not defined', filename: 'https://loja-exemplo.com/pr1m3ml02/js/a.js?v=2', lineno: 7 });
  b.time(45000); b.pulse(); row = b.calls.at(-1).body;
  assert.deepEqual(row.err, { js: 1, res: 1, list: [['r', 'img https://loja-exemplo.com/pr1m3ml02/images/x.png'], ['j', 'x is not defined @ a.js:7']] });
  assert.ok(!JSON.stringify(row).includes('private'));
});
test('mapa de calor: toque vira um ponto dentro do bloco tocado, arrasto não conta e o ponto já recebido não é reenviado', async () => {
  const b = browser();
  b.document.documentElement.scrollWidth = 400; b.window.innerWidth = 390; b.window.scrollY = 1000;
  const block = { nodeType: 1, tagName: 'DIV', id: '', parentElement: null, childElementCount: 0, textContent: '  Só   hoje ', closest: () => null,
    getAttribute: (k) => (k === 'data-id' ? '6b87509' : null), getBoundingClientRect: () => ({ left: 50, top: 150, width: 200, height: 100 }) };
  const at = (x, y, id = 1) => ({ isTrusted: true, pointerType: 'touch', pointerId: id, clientX: x, clientY: y, target: block });
  b.time(5000); b.event('pointerdown', at(100, 200)); b.time(5100); b.event('pointerup', at(102, 201));
  b.time(6000); b.event('pointerdown', at(100, 200, 2)); b.time(6200); b.event('pointerup', at(100, 260, 2)); // rolou a página: não é toque
  b.time(15000); b.pulse();
  let row = b.calls.at(-1).body;
  assert.equal(row.taps.length, 1);
  assert.deepEqual(row.taps[0], { n: 1, t: 5100, x: 255, y: 1201, h: 2000, w: 390, a: 'd:6b87509', k: 'none', l: 'div Só hoje', rx: 260, ry: 510 });
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  b.time(30000); b.pulse(); assert.deepEqual(b.calls.at(-1).body.taps, []);
  // Três toques seguidos no mesmo ponto marcam insistência; campo de formulário nunca tem o texto lido.
  const input = { ...block, tagName: 'INPUT', value: 'segredo', textContent: 'segredo', closest: (s) => (/input/.test(s) ? input : null), getAttribute: () => null };
  for (let i = 0; i < 3; i++) { b.time(31000 + i * 300); b.event('pointerdown', { ...at(120, 220, 5 + i), target: input }); b.event('pointerup', { ...at(120, 220, 5 + i), target: input }); }
  b.time(45000); b.pulse(); row = b.calls.at(-1).body;
  assert.deepEqual(row.taps.map((t) => [t.n, t.k, t.l, t.r, t.a]), [[2, 'control', 'input', undefined, ''], [3, 'control', 'input', undefined, ''], [4, 'control', 'input', 1, '']]);
  assert.ok(!JSON.stringify(row).includes('segredo'));
  // Toque numa camada por cima do player conta como vídeo; o código de um script dentro do bloco nunca vira rótulo.
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  b.window.scrollY = 0;
  b.document.querySelector = (s) => (s === 'vturb-smartplayer' ? { tagName: 'VTURB-SMARTPLAYER', getBoundingClientRect: () => ({ left: 40, top: 100, width: 300, height: 500 }) } : null);
  const cover = { ...block, textContent: 'var s=document.createElement("script");', querySelector: (s) => (s === 'script,style' ? {} : null) };
  b.time(46000); b.event('pointerdown', { ...at(190, 350, 20), target: cover }); b.event('pointerup', { ...at(190, 350, 20), target: cover });
  b.time(47000); b.event('pointerdown', { ...at(30, 700, 21), target: cover }); b.event('pointerup', { ...at(30, 700, 21), target: cover });
  b.time(60000); b.pulse(); row = b.calls.at(-1).body;
  assert.deepEqual(row.taps.map((x) => [x.k, x.a, x.rx, x.ry, x.l]), [['video', 't:vturb-smartplayer', 500, 500, 'vturb-smartplayer'], ['none', 'd:6b87509', -100, 5500, 'div']]);
});
