'use strict';
// Aviso de venda no celular: monta o texto (personalizável em Notificações) e entrega pelos aparelhos cadastrados.
const store = require('./db');
const push = require('./push');
const hwhub = require('./integrations/hwhub');
const panelTz = require('./timezone');
const { dateInTz } = require('./util');

const KINDS = { sale: 'Venda', upsell: 'Upsell', renewal: 'Renovação', refund: 'Reembolso' };
const VARS = {
  valor: 'comissão desta venda', produto: 'nome do produto', pedido: 'número do pedido', campanha: 'campanha (UTM)', tipo: 'Venda, Upsell ou Renovação',
  total_hoje: 'comissões de hoje no H&W', vendas_hoje: 'quantidade de vendas de hoje', hora: 'hora da venda (fuso do painel)',
  moeda: 'sigla da moeda (USD)', valor_num: 'comissão só em número, com ponto (120.00)',
};
const money = (v, currency = 'USD') => {
  try { return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: currency || 'USD' }).format(v || 0); } catch { return `US$ ${(v || 0).toFixed(2)}`; }
};
const fill = (tpl, vars) => String(tpl || '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)).replace(/\\n/g, '\n').trim();

function varsOf(row, kind, tz = panelTz.current()) {
  const today = dateInTz(new Date(), tz);
  // O total do dia soma as vendas do H&W com as que só existem no RedTrack (ofertas fora do H&W, como as da Everflow).
  const hw = hwhub.dayTotals(today), direct = require('./direct-sales').dayTotals(today), xp = require('./explodely').dayTotals(today);
  const day = { count: hw.count + direct.count + xp.count, net: hw.net + direct.net + xp.net };
  let hora = '';
  try { hora = new Intl.DateTimeFormat('pt-BR', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date(row.paid_at || Date.now())); } catch { hora = ''; }
  return {
    valor: money(row.net, row.currency), produto: row.product || 'produto', pedido: row.order_number || row.id || '', campanha: row.utm_campaign || '—',
    tipo: KINDS[kind] || 'Venda', total_hoje: money(day.net, row.currency), vendas_hoje: String(day.count), hora,
    moeda: String(row.currency || 'USD').toUpperCase(), valor_num: (Number(row.net) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  };
}

/** Texto da notificação para um pedido. */
function compose(row, kind) {
  const vars = varsOf(row, kind);
  if (kind === 'refund') return { title: 'Reembolso no H&W', body: fill('{produto} · {valor}\nPedido {pedido}', vars) };
  let title = fill(store.getSetting('notify.title'), vars) || 'Venda Aprovada!';
  if (kind !== 'sale' && !/\{tipo\}/.test(String(store.getSetting('notify.title')))) title = `${KINDS[kind]} · ${title}`;
  if (row.is_test) title = `[teste] ${title}`;
  return { title: title.slice(0, 120), body: fill(store.getSetting('notify.body'), vars).slice(0, 400) };
}

async function deliver(kind, msg, opts = {}) {
  const results = await push.sendAll({ ...msg, url: msg.url || '/#/hwhub', tag: msg.tag }, opts);
  const sent = results.filter((r) => r.ok).length;
  if (!results.length) return results; // nenhum aparelho cadastrado: nada foi enviado, nada a registrar
  store.run('INSERT INTO push_log (at, kind, title, body, sent, failed) VALUES (?, ?, ?, ?, ?, ?)', new Date().toISOString(), kind, msg.title, msg.body, sent, results.length - sent);
  store.run('DELETE FROM push_log WHERE id <= (SELECT MAX(id) FROM push_log) - 500');
  return results;
}

/** Persiste o compromisso de aviso. Chamado dentro da transação de recebimento, antes do HTTP 200. */
function onEvent(ev, { maxAge = 48 * 3600 * 1000 } = {}) {
  if (!ev || !ev.order || !KINDS[ev.kind]) return null;
  if (!store.getSetting('notify.enabled')) return null;
  const kinds = store.getSetting('notify.kinds') || {};
  // O H&W manda o aviso de upsell com o mesmo número de pedido e a mesma comissão da venda, e às vezes ele chega um
  // segundo ANTES do "pedido concluído". Nesse caso o aviso é a própria venda: sai como Venda, uma vez só (o concluído
  // que vem em seguida encontra o pedido já pago e não avisa de novo). Upsell de verdade é comissão a mais num pedido pago.
  const kind = ev.kind === 'upsell' && !ev.was_paid ? 'sale' : ev.kind;
  if (kinds[kind] === false) return null;
  // Só é novidade o que mudou agora: pedido que o painel já tinha como pago (ex.: evento de assinatura de um pedido
  // antigo, reenvio) não vira "venda aprovada" de novo; upsell só avisa se o valor subiu; reembolso, uma vez.
  if ((kind === 'sale' || kind === 'renewal') && ev.was_paid) return null;
  if (kind === 'upsell' && !(ev.order.net > (ev.previous_net || 0) + 0.005)) return null;
  if (kind === 'refund' && ev.was_refunded) return null;
  const paidAt = Date.parse(ev.order.paid_at || '');
  if (kind !== 'refund' && Number.isFinite(paidAt) && Date.now() - paidAt > maxAge) return null; // pedido antigo reenviado
  // Upsell chega como o mesmo pedido com o valor maior: o aviso mostra só o que o upsell acrescentou.
  const added = kind === 'upsell' && ev.previous_net > 0 ? ev.order.net - ev.previous_net : 0;
  const msg = compose(added > 0.005 ? { ...ev.order, net: added } : ev.order, kind);
  const queue = require('./push-queue');
  const key = `${kind}:${ev.order.id}${kind === 'upsell' ? `:${Math.round((ev.order.net || 0) * 100)}` : ''}`;
  const addedToQueue = store.tx(() => {
    if (!hwhub.firstTime(kind, ev.order)) return false;
    return queue.enqueue(key, kind, ev.order.id, msg);
  });
  if (addedToQueue) queue.wake();
  return addedToQueue;
}

/** Notificação de teste, com o texto configurado e uma venda de exemplo. */
function test() {
  const sample = { id: 'teste', order_number: 'HW-0000', net: 97, currency: 'USD', product: 'Produto de exemplo', utm_campaign: 'Campanha de exemplo', paid_at: new Date().toISOString(), is_test: 1 };
  const msg = compose(sample, 'sale');
  return deliver('test', { ...msg, tag: `teste-${Date.now()}` }, { retry: false });
}

const recent = (limit = 20) => store.all('SELECT at, kind, title, body, sent, failed FROM push_log ORDER BY id DESC LIMIT ?', limit);

module.exports = { onEvent, test, compose, recent, deliver, VARS, KINDS, fill };
