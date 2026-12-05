// Vendas e conversões: o registro evento a evento do RedTrack + conciliação com o H&W Hub.
import { api, qs } from '../api.js';
import { originCell } from '../checkout-origin.js';
import { h, card, dataTable, tabs, badge, downloadLink } from '../ui.js';
import { money, int, dateTime } from '../format.js';

const view = { type: 'purchase', q: '', page: 1 };
const TYPE_LABEL = { Purchase: 'Compra', InitiateCheckout: 'Checkout iniciado', AddPaymentInfo: 'Dados de pagamento' };

export async function render(root, { rangeParams, refresh, same }) {
  if (!same) view.page = 1;
  const p = rangeParams({ type: view.type, q: view.q, page: view.page, per: 100 });
  const [data, rec] = await Promise.all([api.get('/api/conversions', p), api.get('/api/reconcile', rangeParams())]);
  const cur = data.currency; const m = (v) => money(v, cur);
  const count = (t) => (data.types.find((x) => x.type === t) || {}).n || 0;
  const all = data.types.reduce((a, x) => a + x.n, 0);
  const items = [{ id: 'purchase', label: `Compras (${int(count('Purchase'))})` }, ...data.types.filter((x) => x.type !== 'Purchase').map((x) => ({ id: x.type, label: `${TYPE_LABEL[x.type] || x.type} (${int(x.n)})` })), { id: 'all', label: `Tudo (${int(all)})` }];

  const search = h('input', { type: 'search', placeholder: 'Campanha, anúncio, país, click ID…', value: view.q, style: { width: '260px' }, 'aria-label': 'Buscar',
    onkeydown: (e) => { if (e.key === 'Enter') { view.q = e.target.value.trim(); view.page = 1; refresh(); } } });
  root.append(h('div', { class: 'row' }, search, h('span', { class: 'spacer' }), downloadLink(`/api/export?${qs({ ...rangeParams(), what: 'conversions' })}`)));
  root.append(tabs(items, view.type, (id) => { view.type = id; view.page = 1; refresh(); }));

  const pages = Math.max(1, Math.ceil(data.total / data.per));
  const pager = pages > 1 ? h('div', { class: 'row', style: { padding: '10px 16px' } },
    h('button', { class: 'btn sm', disabled: view.page <= 1, onclick: () => { view.page--; refresh(); } }, '← Anteriores'),
    h('span', { class: 'small muted' }, `Página ${view.page} de ${pages}`),
    h('button', { class: 'btn sm', disabled: view.page >= pages, onclick: () => { view.page++; refresh(); } }, 'Próximas →')) : null;

  root.append(card(null, { flush: true, sub: `${int(data.total)} evento(s)${view.type === 'purchase' || view.type === 'all' ? ` · ${m(data.payout)} em comissões` : ''}` }, dataTable({
    rows: data.rows, sort: { key: 'conv_time', dir: 'desc' }, maxHeight: '62vh', emptyText: 'Nenhuma conversão neste período com esses filtros.',
    columns: [
      { key: 'conv_time', label: 'Quando', align: 'l', render: (r) => dateTime(r.conv_time) },
      { key: 'type', label: 'Evento', align: 'l', render: (r) => badge(TYPE_LABEL[r.type] || r.type || '—', r.is_purchase ? 'good' : 'plain') },
      { key: 'panel_order', label: 'Pedido', align: 'l', render: r => r.panel_order || '—' },
      { key: 'ledger_source', label: 'Registro', align: 'l', render: r => r.ledger_source === 'H&W' ? badge('Pedido H&W', 'good') : 'RedTrack' },
      { key: 'checkout_origin', label: 'Origem do checkout', align: 'l', render: r => r.is_purchase ? originCell(r) : '—' },
      { key: 'payout', label: 'Comissão', render: (r) => (r.payout ? m(r.payout) : '—') },
      { key: 'offer', label: 'Oferta', align: 'l' },
      { key: 'rt_campaign', label: 'Campanha (Meta)', align: 'l', class: 'name', render: (r) => h('span', { title: r.rt_campaign }, r.rt_campaign || '—', h('span', { class: 'sub' }, [r.rt_adgroup, r.rt_ad].filter(Boolean).join(' · '))) },
      { key: 'placement', label: 'Posicionamento', align: 'l', render: (r) => (r.placement || '—').replace(/_/g, ' ') },
      { key: 'country', label: 'País', align: 'l', render: (r) => [r.country, r.region].filter(Boolean).join(' · ') || '—' },
      { key: 'device', label: 'Aparelho', align: 'l' },
      { key: 'clickid', label: 'Click ID', align: 'l', render: (r) => h('span', { class: 'mono small' }, r.clickid || '—') },
    ],
  }), pager));

  // ---- conciliação ----
  if (!rec.has_hw) {
    root.append(card('Conciliação com o H&W Hub', {}, h('p', { class: 'note', style: { margin: 0 } },
      'Sem pedidos do H&W neste período. Rode o ', h('a', { href: '#/hwhub' }, 'Sincronizador H&W'), ' para conferir se toda venda do H&W chegou ao RedTrack (e vice-versa).')));
  } else {
    const okAll = !rec.only_rt.length && !rec.only_hw.length;
    root.append(card('Conciliação com o H&W Hub', { sub: 'compras do RedTrack × pedidos com comissão no H&W, casados pelo click ID (sub1)' },
      h('div', { class: 'kpis' },
        h('div', { class: 'tile' }, h('div', { class: 'label' }, 'RedTrack'), h('div', { class: 'value' }, int(rec.rt.count)), h('div', { class: 'foot' }, money(rec.rt.revenue, 'USD'))),
        h('div', { class: 'tile' }, h('div', { class: 'label' }, 'H&W Hub'), h('div', { class: 'value' }, int(rec.hw.count)), h('div', { class: 'foot' }, money(rec.hw.revenue, 'USD'))),
        h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Casadas'), h('div', { class: 'value' }, int(rec.matched)), h('div', { class: 'foot' }, okAll ? badge('Tudo bate', 'good') : badge('Há diferenças', 'warn'))),
        h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Reembolsos no H&W'), h('div', { class: 'value' }, int(rec.refunded.length)), h('div', { class: 'foot' }, rec.refunded.length ? 'veja a lista abaixo' : 'nenhum no período'))),
      rec.only_hw.length ? h('div', null, h('h3', { style: { margin: '14px 0 6px' } }, `No H&W, mas não no RedTrack (${rec.only_hw.length})`), h('p', { class: 'small muted', style: { marginTop: 0 } }, 'Vendas que renderam comissão e o tracker não registrou — recorrências, postback que falhou ou venda sem click ID. Pedidos pagos distintos no mesmo clique são incluídos no financeiro do painel, mesmo quando o RedTrack registrou apenas uma compra.'),
        dataTable({ rows: rec.only_hw, columns: [{ key: 'order_number', label: 'Pedido', align: 'l' }, { key: 'paid_at', label: 'Pago em', align: 'l', render: (r) => dateTime(r.paid_at) }, { key: 'product', label: 'Produto', align: 'l' }, { key: 'type', label: 'Tipo', align: 'l', render: (r) => (r.type === 'RECURRING' ? 'Recorrência' : 'Venda inicial') }, { key: 'net', label: 'Comissão', render: (r) => money(r.net, 'USD') }, { key: 'utm_campaign', label: 'Campanha (UTM)', align: 'l', class: 'name' }] })) : null,
      rec.only_rt.length ? h('div', null, h('h3', { style: { margin: '14px 0 6px' } }, `No RedTrack, mas não no H&W (${rec.only_rt.length})`), h('p', { class: 'small muted', style: { marginTop: 0 } }, 'Pode ser só o H&W desatualizado (rode o sincronizador) ou uma conversão duplicada/teste no tracker.'),
        dataTable({ rows: rec.only_rt, columns: [{ key: 'conv_time', label: 'Quando', align: 'l', render: (r) => dateTime(r.conv_time) }, { key: 'payout', label: 'Comissão', render: (r) => money(r.payout, 'USD') }, { key: 'offer', label: 'Oferta', align: 'l' }, { key: 'rt_campaign', label: 'Campanha', align: 'l', class: 'name' }, { key: 'clickid', label: 'Click ID', align: 'l', render: (r) => h('span', { class: 'mono small' }, r.clickid) }] })) : null,
      rec.refunded.length ? h('div', null, h('h3', { style: { margin: '14px 0 6px' } }, `Pedidos reembolsados (${rec.refunded.length})`), h('p', { class: 'small muted', style: { marginTop: 0 } }, 'No modelo CPA do H&W a comissão dos pedidos reembolsados continuou liberada no seu extrato; o painel não desconta. Vale acompanhar a taxa por oferta/campanha.'),
        dataTable({ rows: rec.refunded, columns: [{ key: 'order_number', label: 'Pedido', align: 'l' }, { key: 'paid_at', label: 'Pago em', align: 'l', render: (r) => dateTime(r.paid_at) }, { key: 'product', label: 'Produto', align: 'l' }, { key: 'net', label: 'Comissão', render: (r) => money(r.net, 'USD') }, { key: 'commission_kept', label: 'Comissão mantida?', align: 'l', render: (r) => (r.commission_kept === null ? '—' : r.commission_kept ? 'Sim' : 'Não (cancelada)') }, { key: 'utm_campaign', label: 'Campanha (UTM)', align: 'l', class: 'name' }] })) : null));
  }
}
