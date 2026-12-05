'use strict';
// Checkout que parou de registrar eventos.
// O que acontece: as compras continuam chegando, porque vêm por um envio separado, mas os
// eventos de checkout (InitiateCheckout) e de pagamento (AddPaymentInfo) somem. O painel fica com custo por checkout e
// taxa de conversão errados, e ninguém percebe até olhar uma campanha com mais vendas do que checkouts.
//
// Como o painel percebe, por produto, olhando só o que aconteceu DEPOIS do último checkout registrado:
//  - compras cujo clique não tem checkout registrado;
//  - pessoas que clicaram no botão de compra da página (page_checkouts, visto pelo page-live) sem que nenhum checkout
//    tenha sido registrado em seguida. Normalmente ~80% desses cliques viram checkout em menos de 30 segundos.
// Os limites foram calibrados com tráfego real:
// a maior sequência normal de cliques sem checkout foi de 3 a 4 pessoas, e compra sem checkout aparece isolada
// (uma a cada poucos dias). Só leitura: não reenvia evento, não mexe em campanha.
//
// Dois jeitos de o checkout ser registrado, e o alerta reconhece os dois:
//  - pelo checkout (H&W): o InitiateCheckout chega no MESMO clique da compra (o clique de saída para o checkout);
//  - pelo botão da página (checkout-ic.js, usado quando o checkout não avisa): o InitiateCheckout chega no clique da
//    PÁGINA, que é outro. A compra é ligada a ele pela referência da saída (sub13): compra -> page_checkouts -> clique
//    da página. Sem isso toda compra pareceria "sem checkout".
const store = require('./db');

const MIN = 60000; const HOUR = 60 * MIN; const DAY = 24 * HOUR;
const KEY = 'checkout_health.state';
const RULES = {
  history: 10,      // checkouts registrados em 14 dias para o produto contar como "este checkout registra eventos"
  purchases: 2,     // compras sem checkout, seguidas, bastam
  visits: 6,        // pessoas que clicaram no botão de compra sem nenhum checkout registrado depois
  span: 15 * MIN,   // ...espalhadas por pelo menos este tempo (rajada de cliques não conta)
  mixedVisits: 3,   // ou 1 compra sem checkout + este número de pessoas
  settle: 3 * MIN,  // um clique só conta depois de dar tempo de o checkout chegar e ser lido
  stale: 2 * HOUR,  // leitura do RedTrack mais velha que isto: não dá para julgar
};
/** "PrimeHoney 6 potes - VSL Buygoods" -> "PrimeHoney"; "CogniClear - Checkout Novo" -> "CogniClear". */
const productOf = (offer) => String(offer || '').trim().split(/\s+/)[0] || '';
const brt = (ms) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(ms)).replace(', ', ' às ');

/**
 * Produtos cujo checkout parou de registrar. Devolve [] quando está tudo normal ou quando não dá para julgar.
 * Cada item: { product, last_ic (ISO), visits, purchases, first_at (ISO), read_at (ISO) }.
 */
function evaluate(now = Date.now()) {
  const iso = (ms) => new Date(ms).toISOString();
  // Até quando as conversões do RedTrack já foram lidas. O que aconteceu depois disso ainda não chegou ao painel.
  const read = Date.parse((store.get('SELECT MAX(synced_at) AS t FROM rt_conversions WHERE conv_time >= ?', iso(now - 3 * DAY)) || {}).t || '');
  if (!Number.isFinite(read) || now - read > RULES.stale) return [];
  const products = new Map(); // produto -> { last, n }
  for (const r of store.all("SELECT offer, MAX(conv_time) AS t, COUNT(*) AS n FROM rt_conversions WHERE type = 'InitiateCheckout' AND conv_time >= ? GROUP BY offer", iso(now - 14 * DAY))) {
    const p = productOf(r.offer), t = Date.parse(r.t); if (!p || !Number.isFinite(t)) continue;
    const cur = products.get(p) || { last: 0, n: 0 };
    products.set(p, { last: Math.max(cur.last, t), n: cur.n + r.n });
  }
  // De que produto é cada página: aprendido dos cliques no botão que casaram, pela referência da saída, com um evento
  // do checkout (checkout, pagamento ou compra; com o checkout marcado pelo botão só a compra traz a referência).
  const pages = new Map(); // produto -> Set(páginas)
  const seen = new Map();  // página -> { produto, n }
  for (const r of store.all(`SELECT pc.page, c.offer, COUNT(*) AS n FROM page_checkouts pc JOIN rt_conversions c ON c.checkout_key = pc.checkout_key
      WHERE pc.checkout_key != '' AND pc.at >= ? AND c.checkout_key != '' GROUP BY pc.page, c.offer`, now - 14 * DAY)) {
    const p = productOf(r.offer); if (!p) continue;
    if (!seen.has(r.page) || seen.get(r.page).n < r.n) seen.set(r.page, { product: p, n: r.n });
  }
  for (const [page, v] of seen) { if (!pages.has(v.product)) pages.set(v.product, new Set()); pages.get(v.product).add(page); }

  const out = [];
  for (const [product, info] of products) {
    if (info.n < RULES.history) continue;
    const offers = store.all("SELECT DISTINCT offer FROM rt_conversions WHERE conv_time > ? AND is_purchase = 1 AND clickid != ''", iso(info.last)).map((r) => r.offer).filter((o) => productOf(o) === product);
    let purchases = [];
    if (offers.length) {
      purchases = store.all(`SELECT p.conv_time FROM rt_conversions p WHERE p.is_purchase = 1 AND p.clickid != '' AND p.conv_time > ? AND COALESCE(p.dup, '0') IN ('0', '')
          AND p.offer IN (${offers.map(() => '?').join(',')}) AND NOT EXISTS (SELECT 1 FROM rt_conversions i WHERE i.clickid = p.clickid AND i.type = 'InitiateCheckout')
          AND NOT EXISTS (SELECT 1 FROM page_checkouts pc JOIN rt_conversions i ON i.clickid = pc.clickid AND i.type = 'InitiateCheckout'
            WHERE p.checkout_key != '' AND pc.checkout_key != '' AND pc.checkout_key = p.checkout_key AND pc.clickid != '')
          ORDER BY p.conv_time`, iso(info.last), ...offers);
    }
    const list = [...(pages.get(product) || [])];
    // Quem clicou no botão e já tem checkout registrado no clique da página (marcado pelo botão) não entra na conta.
    const exits = list.length ? store.all(`SELECT visit_id, MIN(at) AS at FROM page_checkouts pc WHERE at > ? AND at <= ? AND page IN (${list.map(() => '?').join(',')})
        AND NOT (pc.clickid != '' AND EXISTS (SELECT 1 FROM rt_conversions i WHERE i.clickid = pc.clickid AND i.type = 'InitiateCheckout'))
        GROUP BY visit_id ORDER BY at`, info.last, read - RULES.settle, ...list) : [];
    const span = exits.length ? exits[exits.length - 1].at - exits[0].at : 0;
    const byPurchases = purchases.length >= RULES.purchases;
    const byVisits = exits.length >= RULES.visits && span >= RULES.span;
    const mixed = purchases.length >= 1 && exits.length >= RULES.mixedVisits;
    if (!byPurchases && !byVisits && !mixed) continue;
    const firsts = [purchases[0] && Date.parse(purchases[0].conv_time), exits[0] && exits[0].at].filter(Number.isFinite);
    out.push({ product, last_ic: iso(info.last), visits: exits.length, purchases: purchases.length, first_at: iso(Math.min(...firsts)), read_at: iso(read) });
  }
  return out.sort((a, b) => a.product.localeCompare(b.product));
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
function describe(i) {
  const parts = [];
  if (i.visits) parts.push(`${plural(i.visits, 'pessoa clicou', 'pessoas clicaram')} no botão de compra`);
  if (i.purchases) parts.push(`${plural(i.purchases, 'compra chegou', 'compras chegaram')}`);
  return `Último checkout registrado em ${brt(Date.parse(i.last_ic))} (horário de Brasília). Depois disso ${parts.join(' e ')}, sem nenhum checkout nem pagamento registrado.`;
}

/** Avisos para a tela Alertas e para a Visão geral. O id muda a cada ocorrência (excluir um não esconde o próximo). */
function alerts(now = Date.now()) {
  return evaluate(now).map((i) => ({
    id: `checkout_silent_${i.product}_${i.last_ic}`, level: 'danger',
    title: `Checkout do ${i.product} parou de registrar`,
    detail: `${describe(i)} As vendas continuam entrando; o que fica errado é o custo por checkout e a taxa de checkout para compra desse produto. Confira o envio de eventos do checkout (H&W › Postbacks).`,
    link: '#/ao-vivo',
  }));
}

/**
 * Aviso no celular: uma vez quando o problema aparece e uma vez quando o checkout volta a registrar.
 * Usa os aparelhos já cadastrados em Notificações; com as notificações desligadas, só o aviso na tela aparece.
 */
async function check(now = Date.now()) {
  const incidents = evaluate(now);
  const state = { ...(((store.snapshot(KEY) || {}).value) || {}) };
  const messages = [];
  const open = new Set(incidents.map((i) => i.product));
  for (const i of incidents) {
    if (state[i.product] && state[i.product].last_ic === i.last_ic) continue; // já avisado nesta ocorrência
    state[i.product] = { last_ic: i.last_ic, notified_at: new Date(now).toISOString() };
    messages.push({ title: `Checkout do ${i.product} parou de registrar`, body: `${describe(i)} As vendas continuam entrando.`, tag: `checkout-${i.product}-${i.last_ic}` });
  }
  for (const product of Object.keys(state)) {
    if (open.has(product)) continue;
    // Só é "voltou" quando chegou um checkout mais novo que o da ocorrência avisada.
    const last = store.get("SELECT MAX(conv_time) AS t FROM rt_conversions WHERE type = 'InitiateCheckout' AND conv_time > ? AND offer LIKE ?", state[product].last_ic, `${product}%`);
    if (!last || !last.t) continue;
    delete state[product];
    messages.push({ title: `Checkout do ${product} voltou a registrar`, body: `Um checkout foi registrado em ${brt(Date.parse(last.t))} (horário de Brasília). Os checkouts do período parado não são recuperados.`, tag: `checkout-ok-${product}-${last.t}` });
  }
  if (messages.length) store.snapshot(KEY, state);
  if (messages.length && store.getSetting('notify.enabled')) {
    const notify = require('./notify');
    for (const m of messages) { try { await notify.deliver('alert', { ...m, url: '/#/alertas' }); } catch (e) { console.error('[checkout] aviso no celular não enviado'); } }
  }
  return { incidents, messages };
}

module.exports = { evaluate, alerts, check, productOf, RULES };
