import { h, card, dataTable, badge } from '../ui.js';
import { int, money, pct, dateBr, timeOf } from '../format.js';

export const videoClock = (s) => {
  if (!(s >= 0) || s === null) return '—';
  const t = Math.round(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};
export const videoLabel = (v) => {
  const ml = (v.name || '').match(/\[ML\s*\d+\]/i);
  return ml ? `${v.product || 'VSL'} · ${ml[0].slice(1, -1)}` : (v.name || v.id || '').replace(/\.(mp4|mov)$/i, '');
};
const STATUS = { pending: 'Histórico ainda não relido', missing: 'Sem chave da VSL', invalid: 'Chave não reconhecida', unknown_player: 'Vídeo fora do catálogo' };

/** A cobertura é global no período; a lista pode ser recortada sem esconder as vendas sem vínculo. */
export function salesPanel(sales, videos) {
  if (!sales) return null;
  const ids = new Set(videos.map((v) => v.id));
  let filter = 'selected'; let query = ''; let limit = 15;
  const rows = sales.rows || [];
  const holder = h('div'); const footer = h('div', { class: 'vsl-sales-foot' });
  const count = h('span', { class: 'small muted' });
  const more = h('button', { class: 'btn sm ghost', onclick: () => { limit += 25; draw(); } }, 'Mostrar mais');
  const draw = () => {
    const filtered = rows.filter((r) => (filter === 'all' || (filter === 'selected' ? r.status === 'identified' && ids.has(r.player_id) : r.status !== 'identified'))
      && (!query || [r.order, r.player_name, r.campaign, r.offer, r.clickid].join(' ').toLowerCase().includes(query)));
    holder.replaceChildren(dataTable({ rows: filtered.slice(0, limit), columns: [
      { key: 'at', label: 'Compra', align: 'l', render: (r) => h('span', { class: 'nowrap' }, `${dateBr(r.date)} · ${timeOf(r.at)}`) },
      { key: 'order', label: 'Pedido H&W / RT', align: 'l', render: (r) => h('span', { title: r.order_match === 'unique_click' ? 'Pedido H&W ligado por clique único: uma compra e um pedido.' : r.order_match === 'order_id' ? 'Pedido H&W ligado pelo número informado pelo RedTrack.' : 'Identificador informado pelo RedTrack, quando disponível.' }, r.order || 'Sem número', r.order_status && r.order_status !== 'PAID' ? h('span', { class: 'sub' }, r.order_status) : null) },
      { key: 'player_name', label: 'VSL identificada', align: 'l', render: (r) => r.status === 'identified'
        ? h('div', { class: 'vsl-sale-video', title: r.player_name }, videoLabel({ name: r.player_name, product: r.product }), h('span', { class: 'sub' }, `Pitch ${videoClock(r.pitch_time)} · chave da compra`))
        : badge(STATUS[r.status] || 'Sem identificação', 'warn') },
      { key: 'revenue', label: 'Receita RT', render: (r) => money(r.revenue, 'USD', 2) },
      { key: 'campaign', label: 'Campanha', align: 'l', render: (r) => h('span', { class: 'vsl-sale-campaign', title: r.campaign }, r.campaign || '—') },
    ], emptyText: filter === 'unassigned' ? 'Nenhuma compra sem VSL nesta lista.' : 'Nenhuma compra neste filtro.' }));
    count.textContent = `${Math.min(limit, filtered.length)} de ${filtered.length} compras neste filtro${sales.total > rows.length ? ` · lista limitada às ${rows.length} mais recentes; reduza o período para consultar as anteriores` : ''}.`;
    more.hidden = limit >= filtered.length;
  };
  const filterEl = h('select', { 'aria-label': 'Filtrar compras por VSL', onchange: (e) => { filter = e.target.value; limit = 15; draw(); } },
    h('option', { value: 'selected' }, 'Vídeos selecionados'), h('option', { value: 'unassigned' }, 'Sem VSL identificada'), h('option', { value: 'all' }, 'Todas as compras'));
  const search = h('input', { type: 'search', placeholder: 'Buscar pedido, vídeo ou campanha', 'aria-label': 'Buscar compras', oninput: (e) => { query = e.target.value.toLowerCase().trim(); limit = 15; draw(); } });
  footer.append(count, more); draw();
  return card('Vendas por VSL', { sub: 'Compras do RedTrack identificadas pela chave do vídeo · sem rateio', flush: true },
    h('div', { class: 'vsl-coverage' },
      h('div', null, h('strong', null, int(sales.identified)), h('span', null, 'com VSL identificada')),
      h('div', null, h('strong', { class: sales.unassigned ? 'warn-text' : '' }, int(sales.unassigned)), h('span', null, 'sem VSL identificada')),
      h('div', null, h('strong', null, pct(sales.coverage)), h('span', null, `de ${int(sales.total)} compras RT · todos os produtos`))),
    h('p', { class: 'vsl-sales-note small muted' }, 'A identificação funciona mesmo se a venda não aparecer no VTurb. Compras sem chave válida ficam sem VSL; nenhuma é distribuída por cliques.',
      sales.pending ? ` ${int(sales.pending)} compra(s) aguardam releitura do histórico.` : ''),
    h('div', { class: 'vsl-sales-filters row' }, filterEl, search), holder, footer);
}
