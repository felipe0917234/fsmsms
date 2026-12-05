// Explorador: qualquer recorte do tracking direto do RedTrack (país, posicionamento, aparelho, hora...).
import { api } from '../api.js';
import { h, card, dataTable, field } from '../ui.js';
import { money, int, pct, roas, ago } from '../format.js';

const view = { group: 'country', group2: '', campaign_id: '', offer_id: '' };

export async function render(root, { rangeParams, refresh, state }) {
  const mixed = ['directads', 'meta'].includes(state.status?.spend?.source);
  const [dims, filters] = await Promise.all([api.get('/api/explore/dims'), api.get('/api/filters')]);
  const sel = (value, options, onchange, first) => h('select', { onchange: (e) => onchange(e.target.value) }, first && h('option', { value: '' }, first), options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
  const dimOpts = Object.entries(dims);
  root.append(card(null, {}, h('div', { class: 'form-grid' },
    field('Agrupar por', sel(view.group, dimOpts, (v) => { view.group = v; refresh(); })),
    field('E depois por (opcional)', sel(view.group2, dimOpts.filter(([v]) => v !== view.group), (v) => { view.group2 = v; refresh(); }, '— nada —')),
    field('Campanha RedTrack', sel(view.campaign_id, filters.campaigns.map((c) => [c.id, c.title]), (v) => { view.campaign_id = v; refresh(); }, 'Todas')),
    field('Oferta', sel(view.offer_id, filters.offers.map((c) => [c.id, c.title]), (v) => { view.offer_id = v; refresh(); }, 'Todas')))));

  let data;
  try {
    data = await api.get('/api/explore', rangeParams({ group: [view.group, view.group2].filter(Boolean).join(','), campaign_id: view.campaign_id, offer_id: view.offer_id }));
  } catch (e) {
    root.append(card(null, {}, h('div', { class: 'empty' }, h('strong', null, 'O RedTrack não respondeu a esta consulta'), e.message)));
    return;
  }
  const cur = data.currency; const m = (v) => money(v, cur);
  const metric = (key, label, title, format) => ({ key, label, title, render: (r) => format(r[key]), total: (t) => format(t[key]) });
  const percent = (v) => pct(v, 2);
  const hourly = view.group === 'hour_of_day' && !view.group2;
  // O gasto vem da Meta: total oficial de cada campanha, dividido como a Meta informa quando ela informa o recorte.
  const byMeta = data.cost_source === 'meta';
  const SPLIT = { country: 'país', placement: 'posicionamento', region: 'região', hour: 'hora do dia', date: 'dia' };
  const split = byMeta ? SPLIT[data.cost_split] || null : null;
  const partial = byMeta && data.cost_note && data.cost_note.redtrack_spend > 1;
  root.append(card('Desempenho por '+[dims[view.group], view.group2 && dims[view.group2]].filter(Boolean).join(' e ').toLocaleLowerCase('pt-BR'), { flush: true, sub: `${byMeta ? `Gasto: Meta${split ? ` por ${split}` : ''} · volumes: RedTrack` : 'RedTrack'} · ${data.cached ? `em cache (${ago(data.at)})` : 'agora'}${data.fx_note ? ` · ${data.fx_note}` : ''}` }, dataTable({
    rows: data.rows, total: data.total, sort: hourly ? { key: 'label', dir: 'asc' } : { key: 'spend', dir: 'desc' }, maxHeight: '70vh', sticky: true,
    columns: [
      { key: 'label', label: [dims[view.group], view.group2 && dims[view.group2]].filter(Boolean).join(' · '), align: 'l', class: 'name', pin: true, value: (r) => (hourly ? Number(r.hour_of_day) : r.label), render: (r) => (hourly ? `${r.hour_of_day}h` : r.label) },
      { key: 'spend', label: byMeta ? 'Gasto (Meta)' : mixed ? 'Custo RedTrack' : 'Gasto', title: byMeta ? (split ? `Gasto oficial de cada campanha, dividido por ${split} como a Meta informa` : 'Gasto oficial de cada campanha na Meta, repartido dentro da campanha pela proporção de cliques do RedTrack (a Meta não informa este recorte)') : mixed ? 'Custo sincronizado pelo RedTrack (pode estar atrasado em relação ao Meta)' : null, render: (r) => m(r.spend), total: (t) => m(t.spend) },
      metric('ic', 'IC', 'Checkouts iniciados (InitiateCheckout) no período.', int),
      metric('cpic', 'Custo por IC', `${byMeta ? 'Gasto da Meta' : 'Custo do RedTrack'} ÷ checkouts iniciados no recorte.`, m),
      metric('payinfo', 'IC qualificados', 'Checkouts em que os dados de pagamento foram adicionados (AddPaymentInfo).', int),
      metric('purchases', 'Compras', 'Compras registradas pelo RedTrack no período.', int),
      metric('ic_to_purchase', 'IC → compra', 'Compras ÷ checkouts iniciados.', percent),
      metric('pay_to_purchase', 'IC qualif. → compra', 'Compras ÷ checkouts qualificados.', percent),
      metric('ic_to_pay', 'IC → qualificado', 'Checkouts qualificados ÷ checkouts iniciados.', percent),
      { key: 'revenue', label: 'Receita', render: (r) => m(r.revenue), total: (t) => m(t.revenue) },
      { key: 'profit', label: 'Lucro', render: (r) => h('span', { class: r.profit >= 0 ? 'pos' : 'neg' }, m(r.profit)), total: (t) => m(t.profit) },
      { key: 'roas', label: 'ROAS', render: (r) => roas(r.roas), total: (t) => roas(t.roas) },
      { key: 'clicks', label: 'Cliques', render: (r) => int(r.clicks), total: (t) => int(t.clicks) },
      { key: 'cpc', label: 'CPC', render: (r) => m(r.cpc) },
      { key: 'lp_clicks', label: 'Cliques na página', render: (r) => int(r.lp_clicks), total: (t) => int(t.lp_clicks) },
      { key: 'cpa', label: 'CPA', render: (r) => m(r.cpa), total: (t) => m(t.cpa) },
      metric('cr', 'Clique → compra', 'Compras ÷ cliques.', percent),
    ],
  })));
  const tail = partial ? ` ${m(data.cost_note.redtrack_spend)} deste recorte ainda usam o custo do RedTrack (campanhas sem leitura na Meta, como as de outras fontes).` : '';
  if (byMeta && split) root.append(h('div', { class: 'small muted' }, `O gasto, o lucro e o ROAS usam o gasto oficial de cada campanha, dividido por ${split} como a Meta informa. Cliques, checkouts, compras e receita são do RedTrack.${tail}`));
  else if (byMeta) root.append(h('div', { class: 'small muted' }, `O total de cada campanha é o gasto oficial da Meta. A Meta não informa este recorte (ela só detalha país, posicionamento, região, hora e dia), então dentro de cada campanha o gasto é repartido pela proporção de cliques do RedTrack: serve para comparar volumes, mas o custo por clique sai igual em todas as linhas da mesma campanha.${tail}`));
  else if (mixed) root.append(h('div', { class: 'small muted' }, 'Nesta tela o custo, o lucro e o ROAS usam o custo do RedTrack, que reparte o gasto pela quantidade de cliques. Para o gasto oficial e sua cobertura, use Visão geral e Campanhas.'));
}
