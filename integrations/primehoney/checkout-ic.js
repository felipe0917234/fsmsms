/* IC temporário: clique nos kits PrimeHoney → RedTrack. Não comprova que o checkout carregou. */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script || window.__dtcCheckoutIC) return;
  var origin = 'https://trk.loja-exemplo.com';
  var sent = Object.create(null);
  var dryRun = script.getAttribute('data-dry-run') === 'true';
  var api = { version: '1.0.0', enabled: script.getAttribute('data-enabled') !== 'false' };
  window.__dtcCheckoutIC = api;
  function status(value) { script.setAttribute('data-status', value); }
  function validId(value) { return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(value); }
  function key(id) { return 'dtc:primehoney:ic:v1:' + id; }
  function alreadySent(id) {
    if (sent[id]) return true;
    try { return sessionStorage.getItem(key(id)) === '1'; } catch (_) { return false; }
  }
  function mark(id, value) {
    sent[id] = value;
    try { if (value) sessionStorage.setItem(key(id), '1'); else sessionStorage.removeItem(key(id)); } catch (_) {}
  }
  function checkoutClick(event) {
    if (!api.enabled || script.getAttribute('data-enabled') === 'false' || !event.isTrusted || event.defaultPrevented) return;
    if ((event.type === 'click' && event.button !== 0) || (event.type === 'auxclick' && event.button !== 1)) return;
    var target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    var link = target.closest('a[href]');
    if (!link || link.hasAttribute('download') || link.getAttribute('aria-disabled') === 'true') return;
    var checkout;
    try { checkout = new URL(link.href, location.href); } catch (_) { return; }
    if (checkout.origin !== origin || !/^\/click\/[123]\/?$/.test(checkout.pathname) || checkout.username || checkout.password) return;
    // track.js publica a identidade desta visita. Não reutilizamos cookie antigo de outra aba/visita.
    var candidates = [window.__primeHoneyClickId, checkout.searchParams.get('clickid'), new URLSearchParams(location.search).get('rtkcid')];
    var id = candidates.find(validId);
    if (!id) { status('missing-clickid'); return; }
    if (dryRun) { status('dry-run'); return; }
    if (alreadySent(id)) { status('duplicate-suppressed'); return; }
    var url = new URL(origin + '/postback');
    url.searchParams.set('clickid', id);
    url.searchParams.set('type', 'InitiateCheckout');
    // A receita/valor e AddPaymentInfo nunca são enviados por um clique no botão.
    mark(id, true);
    try {
      // GET simples, sem preflight; keepalive permite concluir após sair da página.
      // Resposta no-cors é opaca: "dispatched" indica tentativa, não aceite confirmado.
      fetch(url.href, { method: 'GET', mode: 'no-cors', credentials: 'omit', keepalive: true, cache: 'no-store', referrerPolicy: 'no-referrer' })
        .catch(function () { mark(id, false); status('transport-error'); });
      status('dispatched');
    } catch (_) { mark(id, false); status('transport-error'); }
    // Sem preventDefault, espera ou alteração do href: o checkout segue normalmente.
  }
  document.addEventListener('click', checkoutClick, true);
  document.addEventListener('auxclick', checkoutClick, true);
  status(api.enabled ? 'ready' : 'disabled');
}());
