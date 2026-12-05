/* FSFY: presença e origem do checkout. sub13 une a saída ao LP click do RedTrack.
   Também funciona quando a página é exibida dentro de outro endereço: informa qual é a página original.
   Saúde da página: tempos de carregamento, erros, player do vídeo e toques (mapa de calor). Só observa. */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script || window.__dtcPageLive) return;
  var site = script.getAttribute('data-site');
  if (!/^[a-zA-Z0-9_-]{16,80}$/.test(site || '')) return;
  var endpoint = new URL('/collect/page/' + site, script.src).href;
  var linkClarity = script.getAttribute('data-clarity') === 'true';
  var clickParam = script.getAttribute('data-click-param') || 'clickid';
  var id, page, params, seq, elapsed, visible, active, scroll, clicks, clarity, last, lastAction, shown, closed, clickid;
  var lastSent = 0;
  var checkouts, checkoutNumber, lastCheckout;
  var HOME = 'https://loja-exemplo.com', KNOWN = /^\/(pr1m3|pr1m3ml02|ph-bk|c0gn1|cogni-bk|n3ur0t4m1n3|n3ur0t4m1n3ml02)(\/|$)/;
  var shows = '', told = '';
  // Saúde da página. Cada parte é opcional e protegida: uma falha aqui não pode atrapalhar a página nem a presença.
  var perf = {}, errs = { js: 0, res: 0, list: [] }, seenErr = {}, vid = {}, taps = [], tapN = 0, lcp = 0, cls = 0, down = null, recent = [];
  // Página original, quando o conteúdo é exibido dentro de outro endereço (o endereço do anúncio mostra a página sem
  // redirecionar). A pista é de onde vêm os arquivos da página: o endereço-base do documento ou a pasta mais usada.
  function original() {
    if (location.origin === HOME) return ''; // no endereço original a página é ela mesma
    if (shows) return shows;
    var count = {}, best = '', top = 0;
    function note(value, weight) {
      try {
        var u = new URL(value), m = u.origin === HOME && KNOWN.exec(u.pathname);
        if (m) { count[m[1]] = (count[m[1]] || 0) + weight; if (count[m[1]] > top) { top = count[m[1]]; best = m[1]; } }
      } catch (_) { /* endereço inválido não é pista */ }
    }
    try {
      if (document.baseURI && document.baseURI.indexOf(location.origin + '/') !== 0) note(document.baseURI, 1000);
      if (document.querySelectorAll) {
        var nodes = document.querySelectorAll('script[src], link[href]');
        for (var i = 0; i < nodes.length && i < 400; i++) note(nodes[i].src || nodes[i].href, 1);
      }
    } catch (_) { /* sem pista: o servidor guarda o endereço como está */ }
    if (best) shows = HOME + '/' + best + '/';
    return shows;
  }
  // Caminho da página original desta visita: o próprio endereço, a pista dos arquivos ou o que o painel respondeu.
  function knownPath() {
    if (location.origin === HOME && KNOWN.test(location.pathname)) return location.pathname;
    try { var u = new URL(original() || told); return u.origin === HOME && KNOWN.test(u.pathname) ? u.pathname : ''; } catch (_) { return ''; }
  }
  function reset() {
    id = Array.from(crypto.getRandomValues(new Uint8Array(16)), function (n) { return n.toString(16).padStart(2, '0'); }).join('');
    page = location.origin + location.pathname;
    params = new URLSearchParams(location.search);
    clickid = '';
    seq = elapsed = visible = active = scroll = clicks = 0; clarity = false;
    checkouts = []; checkoutNumber = 0; lastCheckout = -Infinity;
    taps = []; tapN = 0;
    last = lastAction = performance.now(); shown = document.visibilityState !== 'hidden'; closed = false;
  }
  function account() {
    var now = performance.now();
    var delta = Math.max(0, Math.min(120000, now - last));
    if (!closed) {
      elapsed += delta;
      if (shown) {
        visible += delta;
        active += Math.max(0, Math.min(delta, lastAction + 60000 - last));
      }
    }
    last = now;
  }
  function depth() {
    var height = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    if (height > 0 && shown) scroll = Math.max(scroll, Math.min(100, Math.round(100 * (window.scrollY + window.innerHeight) / height)));
  }
  function identify() {
    if (!linkClarity || clarity || typeof window.clarity !== 'function') return;
    try {
      var result = window.clarity('identify', 'dtc-' + id, id);
      if (result && typeof result.catch === 'function') result.catch(function () {});
      clarity = true;
    } catch (_) { /* Clarity é opcional e não impede a presença. */ }
  }
  function clickId() {
    if (clickid) return clickid;
    var current = new URLSearchParams(location.search);
    var value = window.__primeHoneyClickId || window.__cogniClearClickId || current.get('rtkcid') || current.get(clickParam) || '';
    // O script universal do RedTrack cria este cookie de primeira parte. Espera sua inicialização.
    if (!value && !window.__primeHoneyTracking && !window.__cogniClearTracking && elapsed >= 1000) {
      try {
        var found = document.cookie.split(';').find(function (part) { return part.trim().indexOf('rtkclickid-store=') === 0; });
        if (found) value = decodeURIComponent(found.trim().slice('rtkclickid-store='.length));
      } catch (_) { /* cookie indisponível: presença continua funcionando */ }
    }
    if (/^[a-zA-Z0-9_-]{8,128}$/.test(value)) clickid = value;
    return clickid;
  }
  function height() { return Math.max(document.documentElement.scrollHeight || 0, document.body ? document.body.scrollHeight || 0 : 0); }
  function ms(v) { return v > 0 && v < 3600000 ? Math.round(v) : undefined; }
  function where(u) { try { var x = new URL(u, location.href); return (x.origin + x.pathname).slice(0, 140); } catch (_) { return String(u || '').slice(0, 60); } }
  // Tempos de carregamento medidos pelo próprio navegador do visitante.
  function timing() {
    try {
      if (typeof performance.getEntriesByType === 'function') {
        var nav = performance.getEntriesByType('navigation')[0];
        if (nav) { perf.ttfb = ms(nav.responseStart); perf.dcl = ms(nav.domContentLoadedEventEnd); perf.load = ms(nav.loadEventEnd); }
        var paints = performance.getEntriesByType('paint');
        for (var i = 0; i < paints.length; i++) if (paints[i].name === 'first-contentful-paint') perf.fcp = ms(paints[i].startTime);
      }
      perf.lcp = ms(lcp); perf.cls = Math.round(cls * 1000);
      perf.vw = window.innerWidth; perf.vh = window.innerHeight; perf.dh = height();
      if (typeof navigator !== 'undefined' && navigator.connection && navigator.connection.effectiveType) perf.net = String(navigator.connection.effectiveType).slice(0, 12);
    } catch (_) { /* navegador sem essas medidas */ }
    return perf;
  }
  function observe(type, cb) {
    try {
      if (typeof PerformanceObserver === 'function') new PerformanceObserver(function (l) { try { cb(l.getEntries()); } catch (_) { /* ignora */ } }).observe({ type: type, buffered: true });
    } catch (_) { /* medida indisponível neste navegador */ }
  }
  // Erros: script que quebrou e arquivo que não carregou (imagem, script, estilo). Guarda só erros diferentes.
  function fault(kind, text) {
    var key = kind + text;
    if (seenErr[key] || errs.js + errs.res >= 50) return;
    seenErr[key] = 1;
    if (kind === 'r') errs.res++; else errs.js++;
    if (errs.list.length < 5) errs.list.push([kind, text]);
  }
  function onError(e) {
    try {
      var t = e && e.target;
      if (t && t !== window && t.tagName) {
        var u = t.currentSrc || t.src || t.href;
        if (u && String(u).indexOf('data:') !== 0) fault('r', t.tagName.toLowerCase() + ' ' + where(u));
      } else if (e && e.message) fault('j', String(e.message).slice(0, 110) + (e.filename ? ' @ ' + where(e.filename).split('/').pop() + ':' + (e.lineno || 0) : ''));
    } catch (_) { /* ignora */ }
  }
  function images() {
    try {
      var list = document.images || [];
      for (var i = 0; i < list.length && i < 400; i++) {
        var im = list[i], src = String(im.currentSrc || im.src || '');
        if (im.complete && im.naturalWidth === 0 && src && src.indexOf('data:') !== 0 && !/\.svg(\?|$)/i.test(src)) fault('r', 'img ' + where(src));
      }
    } catch (_) { /* ignora */ }
  }
  function buy(link) {
    try { var u = new URL(link.href); return u.origin === 'https://trk.loja-exemplo.com' && /^\/click(\/[123])?\/?$/.test(u.pathname); } catch (_) { return false; }
  }
  // Player do vídeo (VTurb), oferta e botões de compra: quando ficaram prontos e até onde o vídeo foi assistido.
  function watch() {
    try {
      var t = Math.round(performance.now()), api = window.smartplayer, p = api && api.instances && api.instances[0];
      if (document.querySelector) {
        var el = document.querySelector('vturb-smartplayer');
        if (el) {
          vid.has = 1;
          if (!vid.ratio && el.getBoundingClientRect) { var box = el.getBoundingClientRect(); if (box.width > 50 && box.height > 50) vid.ratio = Math.round(100 * box.height / box.width); }
        }
        var links = document.querySelectorAll('a[href*="/click"]'), n = 0;
        for (var i = 0; i < links.length && i < 200; i++) {
          if (!buy(links[i])) continue;
          n++;
          if (vid.offer == null && links[i].getClientRects && links[i].getClientRects().length) vid.offer = t;
        }
        vid.buttons = n;
      }
      if (p) { vid.has = 1; if (vid.player == null) vid.player = t; }
      if (p && p.video && !p.smartAutoPlay) {
        var pos = Number(p.video.currentTime), dur = Number(p.video.duration);
        if (pos > 0) { if (vid.play == null) vid.play = t; if (!(vid.max >= pos)) vid.max = Math.round(pos); }
        if (dur > 0 && dur < 86400) vid.dur = Math.round(dur);
      }
      if (Number(window.SECONDS_TO_DISPLAY) > 0) vid.pitch = Math.round(Number(window.SECONDS_TO_DISPLAY));
    } catch (_) { /* player ainda carregando ou ausente */ }
    return vid;
  }
  // Mapa de calor: onde a pessoa tocou. A posição é guardada dentro do bloco da página em que o toque caiu, para
  // continuar valendo em telas de tamanhos diferentes. Nunca lê o que foi digitado.
  function anchorOf(t) {
    for (var i = 0, el = t; el && i < 14 && el !== document.body && el.getAttribute; i++, el = el.parentElement) {
      if (el.tagName === 'VTURB-SMARTPLAYER') return ['t:vturb-smartplayer', el];
      var d = el.getAttribute('data-id');
      if (d && /^[a-f0-9]{5,12}$/.test(d)) return ['d:' + d, el];
      if (el.id && /^[A-Za-z][A-Za-z0-9_-]{0,50}$/.test(el.id)) return ['#' + el.id, el];
    }
    return ['', null];
  }
  function label(el) {
    try {
      var tag = el.tagName.toLowerCase(), text = '';
      if (/^(input|select|textarea)$/.test(tag)) return tag;
      if (tag === 'img') text = el.alt || where(el.currentSrc || el.src).split('/').pop();
      else if ((el.childElementCount || 0) <= 3) text = typeof el.innerText === 'string' ? el.innerText : el.querySelector && el.querySelector('script,style') ? '' : el.textContent || '';
      text = String(text).replace(/\s+/g, ' ').trim().slice(0, 40);
      if (!text && el.querySelector) { var im = el.querySelector('img'); if (im) text = im.alt || where(im.currentSrc || im.src).split('/').pop(); }
      return (tag + (text ? ' ' + text : '')).slice(0, 56);
    } catch (_) { return ''; }
  }
  function tap(e) {
    try {
      var t = e.target && e.target.nodeType === 1 ? e.target : e.target && e.target.parentElement;
      if (!t || !t.closest || tapN >= 60) return;
      account();
      var de = document.documentElement, W = Math.max(de.scrollWidth || 0, de.clientWidth || 0, 1);
      var hit = t.closest('a[href],button,input,select,textarea,label,summary,video,vturb-smartplayer,[role="button"],[onclick]');
      var kind = !hit ? 'none' : hit.tagName === 'A' ? (buy(hit) ? 'buy' : 'link') : /^(VIDEO|VTURB-SMARTPLAYER)$/.test(hit.tagName) ? 'video' : 'control';
      var a = anchorOf(t);
      if (kind === 'none' && document.querySelector) {
        var pl = document.querySelector('vturb-smartplayer'), pb = pl && pl.getBoundingClientRect && pl.getBoundingClientRect();
        if (pb && pb.width > 0 && pb.height > 0 && e.clientX >= pb.left && e.clientX <= pb.left + pb.width && e.clientY >= pb.top && e.clientY <= pb.top + pb.height) { kind = 'video'; hit = pl; a = ['t:vturb-smartplayer', pl]; }
      }
      var item = { n: ++tapN, t: Math.floor(elapsed), x: Math.round(1000 * (e.clientX + (window.scrollX || 0)) / W), y: Math.round(e.clientY + (window.scrollY || 0)),
        h: height(), w: window.innerWidth, a: a[0], k: kind, l: label(hit || t) };
      if (a[1]) {
        var r = a[1].getBoundingClientRect();
        if (r.width > 0 && r.height > 0) { item.rx = Math.round(1000 * (e.clientX - r.left) / r.width); item.ry = Math.round(1000 * (e.clientY - r.top) / r.height); } else item.a = '';
      }
      // Três toques no mesmo ponto em pouco mais de um segundo: a pessoa insistiu em algo que não respondeu.
      var now = performance.now();
      recent = recent.filter(function (p) { return now - p[0] < 1300 && Math.abs(p[1] - e.clientX) < 32 && Math.abs(p[2] - e.clientY) < 32; });
      recent.push([now, e.clientX, e.clientY]);
      if (recent.length >= 3) item.r = 1;
      taps.push(item); if (taps.length > 10) taps.shift();
    } catch (_) { /* o toque segue normalmente */ }
  }
  function pointerDown(e) { if (e.isTrusted && (e.pointerType !== 'mouse' || e.button === 0)) down = [e.pointerId, e.clientX, e.clientY, performance.now()]; }
  function pointerUp(e) {
    var d = down; down = null;
    if (!d || !e.isTrusted || d[0] !== e.pointerId || performance.now() - d[3] > 900 || Math.abs(e.clientX - d[1]) > 12 || Math.abs(e.clientY - d[2]) > 12) return;
    tap(e);
  }
  function send(final) {
    account(); depth(); identify();
    var sentTap = taps.length ? taps[taps.length - 1].n : 0;
    var data = {
      id: id, seq: ++seq, page: page, referrer: document.referrer ? new URL(document.referrer).origin : '',
      from_page: fromPage(), shows: original(),
      source: (params.get('utm_source') || '').slice(0, 120), medium: (params.get('utm_medium') || '').slice(0, 120),
      campaign: (params.get('utm_campaign') || '').slice(0, 120), content: (params.get('utm_content') || '').slice(0, 120),
      clickid: clickId(),
      checkouts: checkouts,
      elapsed_ms: Math.floor(elapsed), visible_ms: Math.floor(visible), active_ms: Math.floor(active),
      idle_ms: Math.floor(Math.max(0, performance.now() - lastAction)),
      visible: shown, active: shown && performance.now() - lastAction < 60000, closed: !!final,
      scroll: scroll, clicks: clicks, clarity: clarity,
      v: 6, perf: timing(), err: { js: errs.js, res: errs.res, list: errs.list }, vid: watch(), taps: taps
    };
    var body = JSON.stringify(data);
    // Presença e saída para o checkout vêm primeiro: se o sinal ficar grande, os detalhes extras ficam para depois.
    if (body.length > 6800) { data.taps = []; data.err = { js: errs.js, res: errs.res, list: [] }; sentTap = 0; body = JSON.stringify(data); }
    lastSent = performance.now();
    // keepalive + credentials:omit não envia cookies da dashboard ao coletor.
    try {
      fetch(endpoint, { method: 'POST', body: body, headers: { 'Content-Type': 'text/plain' }, credentials: 'omit', keepalive: true, referrerPolicy: 'no-referrer' })
        .then(function (r) {
          if (r && r.ok && sentTap) taps = taps.filter(function (x) { return x.n > sentTap; }); // toques já recebidos não são reenviados
          return !told && r && r.ok && typeof r.json === 'function' ? r.json() : null;
        })
        .then(function (d) { if (d && typeof d.page === 'string') told = d.page; })
        .catch(function () {});
    } catch (_) { /* próxima pulsação tenta de novo */ }
  }
  function pulse() {
    if (closed) return;
    if (page !== location.origin + location.pathname || elapsed >= 24 * 3600000) { send(true); reset(); }
    send(false);
  }
  function interaction(e) {
    if (!e.isTrusted) return;
    account(); lastAction = performance.now();
    if (e.type === 'click' && e.target.closest && e.target.closest('a[href]')) clicks++;
  }
  function fromPage() {
    try { var u = new URL(document.referrer); return u.origin === location.origin ? u.origin + u.pathname : ''; } catch (_) { return ''; }
  }
  function checkoutClick(e) {
    if (!e.isTrusted || e.defaultPrevented || (e.type === 'click' ? e.button !== 0 : e.button !== 1)) return;
    var path = knownPath();
    if (!/^\/(pr1m3|pr1m3ml02|ph-bk|c0gn1|cogni-bk|n3ur0t4m1n3|n3ur0t4m1n3ml02)\/?$/.test(path)) return;
    var cogni = /^\/(c0gn1|cogni-bk)\/?$/.test(path);
    var link = e.target && e.target.closest && e.target.closest('a[href]');
    if (!link || link.hasAttribute('download') || link.getAttribute('aria-disabled') === 'true') return;
    var url; try { url = new URL(link.href); } catch (_) { return; }
    if (url.origin !== 'https://trk.loja-exemplo.com' || url.username || url.password || !(cogni ? /^\/click\/?$/ : /^\/click\/[123]\/?$/).test(url.pathname)) return;
    account();
    var id = clickId(), linkId = url.searchParams.get('clickid');
    if (!id || (linkId && linkId !== id) || performance.now() - lastCheckout < 500) return;
    lastCheckout = performance.now();
    if (checkoutNumber >= 10000) return;
    var n = ++checkoutNumber, key = '';
    // Não sobrescreve um sub13 que outra integração já esteja usando.
    var previous = url.searchParams.get('sub13') || params.get('sub13') || '';
    if (!previous || /^dtc1_[a-f0-9]{32}_[1-9][0-9]{0,4}$/.test(previous)) {
      key = 'dtc1_' + window.__dtcPageLive.session() + '_' + n;
      url.searchParams.set('sub13', key);
      link.href = url.href; // preserva clickid, VTurb, UTMs e todos os demais parâmetros
    }
    checkouts.push({ n: n, target: url.origin + url.pathname, elapsed_ms: Math.floor(elapsed), clickid: id, checkout_key: key });
    if (checkouts.length > 8) checkouts.shift();
    send(false); // envia antes de sair; os próximos sinais repetem a evidência com a mesma chave
  }
  reset();
  window.__dtcPageLive = { version: '6', session: function () { return id; } };
  observe('largest-contentful-paint', function (e) { if (e.length) lcp = e[e.length - 1].startTime; });
  observe('layout-shift', function (e) { for (var i = 0; i < e.length; i++) if (!e[i].hadRecentInput) cls += e[i].value; });
  try {
    window.addEventListener('error', onError, true);
    window.addEventListener('unhandledrejection', function (e) { try { var why = e && e.reason; fault('j', 'promise: ' + String(why && why.message || why).slice(0, 110)); } catch (_) { /* ignora */ } });
    document.addEventListener('pointerdown', pointerDown, { passive: true, capture: true });
    document.addEventListener('pointerup', pointerUp, { passive: true, capture: true });
    // Depois que a página termina de carregar, envia os tempos sem esperar a próxima pulsação.
    var settled = function () { if (typeof setTimeout === 'function') setTimeout(function () { images(); if (!closed) send(false); }, 3000); };
    if (document.readyState === 'complete') settled(); else window.addEventListener('load', settled);
  } catch (_) { /* a presença segue funcionando */ }
  document.addEventListener('click', checkoutClick, true);
  document.addEventListener('auxclick', checkoutClick, true);
  ['pointerdown', 'keydown', 'scroll', 'touchstart', 'click'].forEach(function (event) { document.addEventListener(event, interaction, { passive: true }); });
  document.addEventListener('visibilitychange', function () { account(); shown = document.visibilityState !== 'hidden'; if (shown) lastAction = performance.now(); if (!closed) send(false); });
  window.addEventListener('pagehide', function () { if (!closed) send(true); closed = true; });
  window.addEventListener('pageshow', function (e) { if (e.persisted) { last = lastAction = performance.now(); closed = false; shown = document.visibilityState !== 'hidden'; send(false); } });
  window.addEventListener('online', function () { if (!closed && performance.now() - lastSent > 3000) pulse(); });
  setInterval(watch, 2000);
  setInterval(pulse, 15000);
  pulse();
}());
