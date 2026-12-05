import { api } from '../api.js';
import { h, card, tile, dataTable, badge, tabs, toast } from '../ui.js';
import { money, int, pct, roas, ago } from '../format.js';
import { tableTopScroll } from '../table-scroll.js';

const view = { campaign: 'all', dim: 'campaign' };
export async function render(root, { rangeParams, refresh }) {
  const d = await api.get('/api/newsbreak', rangeParams(view));
  const m = v => money(v, d.currency); const t = d.total;
  const off = d.official || {}; const offToday = off.today;
  const source = d.spend_official > 0 && d.spend_redtrack < 0.005 ? 'Gasto oficial do NewsBreak' : d.spend_official > 0 ? 'Gasto oficial do NewsBreak + RedTrack' : off.enabled ? 'Gasto pelo RedTrack' : 'NewsBreak via RedTrack';
  root.append(h('div', { class: 'row' }, badge(source, d.spend_official > 0 ? 'good' : 'info'),
    offToday ? h('span', { class: `small ${offToday.stale ? 'neg' : 'muted'}` }, `NewsBreak lido ${ago(offToday.read_at)}${offToday.data_source === 'REALTIME' ? ' (tempo real)' : ''}`) : null,
    h('span', { class: 'small muted' }, d.synced_at ? `Dados sincronizados ${ago(d.synced_at)}` : 'Sem tráfego no recorte selecionado'),
    h('span', { class: 'spacer' }), h('a', { class: 'btn sm', href: 'https://admanager.newsbreak.com/ad', target: '_blank', rel: 'noopener' }, 'Abrir NewsBreak')));
  if (!d.configured) root.append(h('div', { class: 'note' }, 'Aguardando a fonte NewsBreak na sincronização do RedTrack. Confira Configurações e Sincronização.'));
  root.append(h('label', { class: 'ctl' }, 'Rastreamento', h('select', { 'aria-label': 'Rastreamento NewsBreak', onchange: e => { view.campaign = e.target.value; refresh(); } },
    h('option', { value: 'primehoney', selected: view.campaign === 'primehoney' }, 'PrimeHoney · as duas VSLs'),
    h('option', { value: 'all', selected: view.campaign === 'all' }, 'Todas as ofertas NewsBreak'),
    d.campaigns.map(c => h('option', { value: c.id, selected: view.campaign === c.id }, c.title)))));
  root.append(h('div', { class: 'kpis' },
    tile({ label: 'Gasto', value: m(t.spend), d: d.spend_official > 0 ? (d.spend_redtrack > 0.005 ? `Oficial do NewsBreak; ${m(d.spend_redtrack)} pelo RedTrack em dias sem leitura` : 'Oficial, lido direto do NewsBreak') : 'Custo NewsBreak informado ao RedTrack' }),
    tile({ label: 'Comissão', value: m(t.revenue), d: 'Receita registrada pelo checkout' }),
    tile({ label: 'Lucro bruto', value: m(t.profit), d: 'Comissão menos gasto' }),
    tile({ label: 'Vendas', value: int(t.purchases), d: `CPA ${m(t.cpa)}` }),
    tile({ label: 'ROAS', value: roas(t.roas), d: `Conversão por clique: ${pct(t.cr)}` }),
    tile({ label: 'Checkouts', value: int(t.ic), d: `${int(t.payinfo)} adicionaram pagamento` })));
  root.append(h('div', { class: 'small muted' }, off.enabled ? 'Gasto lido direto da API do NewsBreak a cada 5 minutos (hoje em tempo real; dias anteriores pelo relatório oficial por hora). Cliques, checkouts e vendas vêm do RedTrack.' : 'Custos seguem a frequência e o nível de atualização configurados no RedTrack; podem chegar depois das vendas. Para ler o gasto direto do NewsBreak, cadastre a chave em Configurações › NewsBreak.', ' Comissões não são o valor total pago pelo comprador. O período usa o fuso da dashboard.'));
  root.append(tabs([{ id: 'campaign', label: 'VSL / campanha RedTrack' }, { id: 'ad_campaign', label: 'Campanhas NewsBreak' }, { id: 'offer', label: 'Kits' }, { id: 'date', label: 'Dias' }], view.dim, id => { view.dim = id; refresh(); }));
  const table = dataTable({ rows: d.rows, total: t, sort: { key: 'spend', dir: 'desc' }, emptyText: 'Nenhum tráfego NewsBreak neste período. Os links abaixo já estão preparados para os anúncios.', columns: [
    { key: 'label', label: 'Nome', align: 'l', pin: true },
    { key: 'spend', label: 'Gasto', render: r => m(r.spend) },
    { key: 'revenue', label: 'Comissão', render: r => m(r.revenue) },
    { key: 'profit', label: 'Lucro bruto', render: r => m(r.profit) },
    { key: 'roas', label: 'ROAS', render: r => roas(r.roas) },
    { key: 'clicks', label: 'Cliques', render: r => int(r.clicks) },
    { key: 'ic', label: 'Checkout', render: r => int(r.ic) },
    { key: 'payinfo', label: 'Adicionou Pagamento', render: r => int(r.payinfo) },
    { key: 'purchases', label: 'Vendas', render: r => int(r.purchases) },
    { key: 'cpa', label: 'CPA', render: r => m(r.cpa) },
    { key: 'cr', label: 'Vendas / cliques', render: r => pct(r.cr) },
  ].map(c => c.render ? { ...c, total: c.render } : c) });
  const scroll = tableTopScroll(table);
  root.append(card('Desempenho NewsBreak', { flush: true }, scroll.element));
  root.append(card('Links para anunciar', { sub: 'PrimeHoney e CogniClear · rotas próprias do NewsBreak' },
    h('p', { class: 'small muted' }, 'Cole o link completo abaixo no destino do anúncio NewsBreak. Ele já inclui campanha, conjunto, anúncio e identificador do clique. Deixe o campo opcional de rastreamento de clique de terceiros vazio neste método, pois a própria página registra a visita.'),
    ...d.links.map(p => h('div', { class: 'grid', style: { gap: '8px', marginBottom: '16px' } }, h('div', { class: 'row' }, h('strong', null, p.label), badge(p.url ? 'Link preparado' : 'Aguardando sincronização', p.url ? 'good' : 'warn'), badge(p.cost_update ? 'Custo automático habilitado' : 'Conferir custo no RedTrack', p.cost_update ? '' : 'warn')),
      p.url && h('textarea', { readOnly: true, rows: 3, value: p.url, 'aria-label': `Link ${p.label}`, style: { width: '100%', resize: 'vertical', fontSize: '12px' } }),
      p.url && h('button', { class: 'btn sm', onclick: async () => { try { await navigator.clipboard.writeText(p.url); toast(`Link ${p.label} copiado.`); } catch { toast('Selecione e copie o link no campo acima.', { error: true }); } } }, `Copiar link ${p.label}`))),
    h('p', { class: 'small muted' }, 'Evento para otimização: Redtrack Purchase (complete_payment). O evento Redtrack IC recebe o início de checkout informado pelo checkout.')));
  return () => scroll.destroy();
}
