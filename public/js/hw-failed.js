// Pagamentos recusados no checkout (aviso ORDER_FAILED do H&W): cartão da tela H&W Hub.
import { h, card, dataTable, badge } from './ui.js';
import { int, pct, dateTime, dateBr } from './format.js';
import { countryLabel } from './countries.js';

const PLATFORM = { INTERNAL_PAYMENTS: 'checkout do H&W', BUY_GOODS: 'BuyGoods' };
const rate = (g) => (g.rate === null || g.rate === undefined ? '—' : pct(g.rate));
const tile = (label, value, foot, hint) => h('div', { class: 'tile', title: hint || null }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'foot' }, foot));

function groupTable(rows, label, render) {
  return dataTable({
    rows, tight: true, maxHeight: '36vh', emptyText: 'Sem recusas neste período.',
    columns: [
      { key: 'key', label, align: 'l', render: (g) => (render ? render(g.key) : (g.key || 'Não identificado')) },
      { key: 'failed', label: 'Recusados', render: (g) => int(g.failed) },
      { key: 'recovered', label: 'Voltaram', title: 'Recusados que compraram depois, no mesmo clique.', render: (g) => (g.recovered ? int(g.recovered) : h('span', { class: 'muted' }, '0')) },
      { key: 'paid', label: 'Pagos', title: 'Pedidos pagos no mesmo período, desde que o painel passou a receber os avisos de falha.', render: (g) => int(g.paid) },
      { key: 'rate', label: 'Taxa', title: 'Recusados que não compraram depois ÷ (esses + pagos).', value: (g) => (g.rate === null ? -1 : g.rate), render: rate },
    ],
  });
}

/** Cartão "Pagamentos recusados" ou null quando o painel nunca recebeu um aviso de falha. */
export function failedCard(d) {
  if (!d || !d.since) return null;
  const t = d.totals;
  const products = d.products_reporting.length ? d.products_reporting.join(', ') : '—';
  const list = dataTable({
    rows: d.rows, tight: true, maxHeight: '50vh', sort: { key: 'failed_at', dir: 'desc' }, emptyText: 'Nenhum pagamento recusado neste período.',
    columns: [
      { key: 'failed_at', label: 'Quando', align: 'l', render: (r) => h('span', { class: 'nowrap' }, dateTime(r.failed_at)) },
      { key: 'order', label: 'Pedido', align: 'l', render: (r) => h('span', { class: 'mono small' }, r.order) },
      { key: 'product', label: 'Produto', align: 'l', render: (r) => h('span', { title: r.offer || r.product }, r.product || '—', r.platform ? h('span', { class: 'sub' }, PLATFORM[r.platform] || r.platform) : null), class: 'name' },
      { key: 'tries', label: 'Tentativas', render: (r) => (r.tries > 1 ? h('span', { class: 'neg', title: `Tentou pagar ${r.tries} vezes e foi recusado em todas` }, `${r.tries}×`) : h('span', { class: 'muted' }, '1')) },
      { key: 'recovered', label: 'Depois', align: 'l', value: (r) => (r.recovered ? 1 : 0), render: (r) => (r.recovered ? badge('comprou depois', 'good') : badge('não comprou', 'bad')) },
      { key: 'campaign', label: 'Conta · campanha · anúncio', align: 'l', class: 'name', render: (r) => h('span', { title: r.campaign }, r.campaign || 'Campanha não identificada', h('span', { class: 'sub' }, [r.account, r.adset, r.ad].filter(Boolean).join(' · '))) },
      { key: 'country', label: 'Local', align: 'l', render: (r) => (r.country ? countryLabel(r.country, r.region) : h('span', { class: 'muted' }, '—')) },
      { key: 'os', label: 'Aparelho', align: 'l', render: (r) => h('span', { class: 'small' }, r.os || '—') },
      { key: 'clickid', label: 'Clique', align: 'l', render: (r) => (r.clickid ? h('span', { class: 'mono small', title: r.clickid }, `${r.clickid.slice(0, 10)}…`) : h('span', { class: 'muted small' }, 'sem clique')) },
    ],
  });
  return card('Pagamentos recusados', { sub: `pedidos criados no checkout que não foram aprovados · avisos do H&W desde ${dateBr(d.since.slice(0, 10))}` },
    h('p', { class: 'small muted', style: { marginTop: 0 } }, 'O H&W avisa quando alguém preenche o checkout e o pagamento não é aprovado. O aviso não traz o motivo nem o valor. Antes de ',
      dateBr(d.since.slice(0, 10)), ' o painel não recebia esses avisos, então não existe taxa para dias anteriores. Até agora avisaram: ', h('b', null, products), '. Quem comprou depois no mesmo clique não conta como recusa.'),
    h('div', { class: 'kpis', style: { marginBottom: '14px' } },
      tile('Recusados no período', int(t.failed), t.recovered ? `${int(t.recovered)} comprou depois` : 'nenhum comprou depois'),
      tile('Recusas sem compra', int(t.lost), 'pedidos perdidos no pagamento'),
      tile('Pagos no mesmo período', int(t.paid), 'produtos que avisam falha'),
      tile('Taxa de recusa', t.rate === null ? '—' : pct(t.rate), t.attempts ? `de ${int(t.attempts)} tentativa${t.attempts === 1 ? '' : 's'} com resposta` : 'sem tentativas no período',
        'Recusas sem compra ÷ (recusas sem compra + pedidos pagos). Com poucos casos a taxa oscila muito.')),
    t.failed ? h('div', { class: 'failed-groups' },
      h('div', null, h('h3', null, 'Por país'), groupTable(d.by_country, 'País', (k) => (k ? countryLabel(k) : 'Não identificado'))),
      h('div', null, h('h3', null, 'Por produto'), groupTable(d.by_product, 'Produto')),
      h('div', null, h('h3', null, 'Por dia'), groupTable(d.by_day, 'Dia', (k) => dateBr(k)))) : null,
    h('h3', { style: { margin: '14px 0 6px' } }, 'Pedidos recusados'), list);
}
