// Everflow: vendas e checkouts das ofertas que não passam pelo H&W.
import { api } from '../api.js';
import { h, card, tile, dataTable, badge, tabs } from '../ui.js';
import { money, int, pct, ago, dateTime, dateLong } from '../format.js';
import { countryLabel } from '../countries.js';

const view = { tab: 'sales' };
const where = (r) => h('span', null, r.account ? h('b', null, r.account) : h('span', { class: 'muted' }, 'Conta não identificada'), h('span', { class: 'sub' }, r.campaign || 'Campanha não identificada'), r.ad ? h('span', { class: 'sub' }, r.ad) : null);
const place = (r) => (r.country ? h('span', { class: 'nowrap' }, countryLabel(r.country), r.os ? h('span', { class: 'sub' }, r.os) : null) : '—');

export async function render(root, { rangeParams, refresh }) {
  const d = await api.get('/api/sip', rangeParams({}));
  const m = (v) => money(v, 'USD'); const t = d.totals;
  root.append(h('div', { class: 'row' }, badge('Everflow · DigiStore24', 'info'),
    h('span', { class: 'small muted' }, d.last_notice ? `Último aviso da Everflow ${ago(d.last_notice.received_at)} (${d.last_notice.kind === 'sale' ? 'venda' : d.last_notice.event})` : 'Nenhum aviso direto da Everflow recebido ainda'),
    h('span', { class: 'spacer' }), h('a', { class: 'btn sm', href: 'https://em.everflowclient.io/', target: '_blank', rel: 'noopener' }, 'Abrir Everflow')));
  root.append(h('div', { class: 'kpis' },
    tile({ label: 'Vendas', value: int(t.sales), d: t.sales ? `${m(t.avg)} por venda` : 'Nenhuma venda no período', icon: 'cart' }),
    tile({ label: 'Comissão', value: m(t.payout), d: 'Valor informado pela Everflow em cada venda', icon: 'wallet' }),
    tile({ label: 'Checkouts', value: int(t.checkouts), d: 'Pessoas que abriram o checkout', icon: 'target' }),
    tile({ label: 'Checkout → venda', value: t.checkout_to_sale == null ? '—' : pct(t.checkout_to_sale), d: 'Vendas divididas pelos checkouts do período', icon: 'pulse' })));
  root.append(tabs([{ id: 'sales', label: `Vendas (${int(d.sales.length)})` }, { id: 'checkouts', label: `Checkouts (${int(d.checkouts.length)})` }, { id: 'summary', label: 'Resumo' }], view.tab, (id) => { view.tab = id; refresh(); }));
  if (view.tab === 'sales') {
    root.append(card('Vendas', { sub: 'uma linha por venda · horário no fuso do painel', flush: true }, dataTable({ rows: d.sales, emptyText: 'Nenhuma venda da Everflow neste período.', columns: [
      { key: 'at', label: 'Quando', align: 'l', render: (r) => dateTime(r.at) },
      { key: 'product', label: 'Produto', align: 'l', render: (r) => h('span', null, r.product || '—', r.kit ? h('span', { class: 'sub' }, r.kit) : null) },
      { key: 'payout', label: 'Comissão', render: (r) => m(r.payout) },
      { key: 'account', label: 'Conta · campanha · anúncio', align: 'l', render: where },
      { key: 'country', label: 'País', align: 'l', render: place },
      { key: 'order', label: 'Pedido', align: 'l', render: (r) => r.order || '—' },
      { key: 'via', label: 'Avisada por', align: 'l', render: (r) => h('span', { class: 'small muted' }, r.via) },
    ] })));
  } else if (view.tab === 'checkouts') {
    root.append(card('Checkouts', { sub: 'um por pessoa (clique) · avisados pelo checkout da DigiStore24', flush: true }, dataTable({ rows: d.checkouts, emptyText: 'Nenhum checkout neste período.', columns: [
      { key: 'at', label: 'Quando', align: 'l', render: (r) => dateTime(r.at) },
      { key: 'kit', label: 'Kit', align: 'l', render: (r) => r.kit || '—' },
      { key: 'account', label: 'Conta · campanha · anúncio', align: 'l', render: where },
      { key: 'country', label: 'País', align: 'l', render: place },
      { key: 'bought', label: 'Situação', align: 'l', render: (r) => (r.bought ? badge('Comprou', 'good') : badge('Só checkout', 'plain')) },
      { key: 'via', label: 'Avisado por', align: 'l', render: (r) => h('span', { class: 'small muted' }, r.via) },
    ] })));
  } else {
    const small = (title, rows, label, fmt = (x) => x) => card(title, { flush: true }, dataTable({ rows, emptyText: 'Sem vendas no período.', columns: [
      { key: 'label', label, align: 'l', render: (r) => fmt(r.label) }, { key: 'sales', label: 'Vendas', render: (r) => int(r.sales) }, { key: 'payout', label: 'Comissão', render: (r) => m(r.payout) }] }));
    root.append(h('div', { class: 'grid cols-2' }, small('Por kit', d.by_kit, 'Kit'), small('Por conta de anúncio', d.by_account, 'Conta')), small('Por dia', d.by_day, 'Dia', (x) => (/^\d{4}-\d{2}-\d{2}$/.test(x) ? dateLong(x) : x)));
  }
  root.append(h('p', { class: 'small muted' }, 'As vendas vêm da Everflow por dois caminhos: o aviso direto para o painel (na hora) e a compra registrada no RedTrack (que traz campanha, conjunto e anúncio). O painel junta os dois pelo clique. Gasto e lucro por campanha ficam no Gerenciador de campanhas.'));
}
