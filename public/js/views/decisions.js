// Decisões: o que escalar, manter e cortar — com a conta que justifica cada veredito.
import { api } from '../api.js';
import { h, card, dataTable, badge, tabs, field, toast, modal } from '../ui.js';
import { money, int, pct, roas, dateShort, parseNum } from '../format.js';
import { columnChart } from '../charts.js';

const view = { days: 7, product: '', tab: 'creatives' };
const KIND = { cut: ['Cortar', 'bad'], scale: ['Escalar', 'good'], fix: ['Corrigir', 'info'], watch: ['Ficar de olho', 'warn'] };
const VERDICT = { escalar: 'good', lucrativo: 'good', promissor: 'info', empate: 'warn', observar: '', atencao: 'warn', cortar: 'bad', novo: 'plain' };
const ORDER = { escalar: 0, lucrativo: 1, promissor: 2, empate: 3, observar: 4, atencao: 5, cortar: 6, novo: 7 };
const m = (v) => money(v, 'USD');
const chance = (p) => (p < 0.01 ? '<1%' : `${Math.round(p * 100)}%`);

function tile(label, value, foot, hint) {
  return h('div', { class: 'tile', title: hint || null }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'foot' }, foot || h('span')));
}

function verdictCols(extra = []) {
  return [
    { key: 'label', label: 'Nome', align: 'l', class: 'name', render: (r) => h('span', { title: r.label }, r.label, r.sub ? h('span', { class: 'sub' }, r.sub) : null) },
    { key: 'verdict', label: 'Veredito', align: 'l', value: (r) => ORDER[r.verdict], render: (r) => h('span', { title: r.why || '' }, badge(r.verdict_label, VERDICT[r.verdict] || '')) },
    { key: 'spend', label: 'Gasto', render: (r) => m(r.spend) },
    { key: 'purchases', label: 'Vendas', render: (r) => int(r.purchases) },
    { key: 'need', label: 'P/ empatar', title: 'Quantas vendas esse gasto precisava ter trazido para empatar', render: (r) => r.need.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) },
    { key: 'cpa', label: 'CPA', render: (r) => (r.cpa === null ? '—' : m(r.cpa)) },
    { key: 'roas', label: 'ROAS', render: (r) => roas(r.roas) },
    { key: 'profit', label: 'Lucro', render: (r) => h('span', { class: r.profit >= 0 ? 'pos' : 'neg' }, m(r.profit)) },
    ...extra,
    { key: 'p_low', label: 'Acaso?', title: 'Chance de este resultado ser só sorte (para os bons) ou azar (para os ruins) de algo que na verdade empata. Quanto menor, mais certo o veredito.',
      value: (r) => Math.min(r.p_low, r.p_high), render: (r) => (r.verdict === 'novo' ? '—' : chance(Math.min(r.p_low, r.p_high))) },
  ];
}

// País, posicionamento e sistema vêm de consultas ao RedTrack (alguns segundos): a tela abre com o resto e completa depois.
const full = { key: '', at: 0, data: null };

export async function render(root, { refresh }) {
  const key = `${view.days}|${view.product}`;
  let d;
  if (full.key === key && Date.now() - full.at < 4 * 60 * 1000) d = full.data;
  else {
    d = await api.get('/api/decisions', { days: view.days, product: view.product, cuts: 0 });
    api.get('/api/decisions', { days: view.days, product: view.product }).then((x) => {
      full.key = key; full.at = Date.now(); full.data = x;
      if (location.hash.startsWith('#/decisoes') && `${view.days}|${view.product}` === key) refresh();
    }).catch(() => { /* fica com a versão sem os recortes */ });
  }
  const sel = (value, options, onchange) => h('select', { onchange: (e) => onchange(e.target.value) }, options.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value) }, l)));
  const controls = h('div', { class: 'row' },
    d.products.length > 1 ? field('Produto', sel(d.product, d.products.map((p) => [p, p]), (v) => { view.product = v; refresh(); })) : null,
    field('Janela de análise', sel(view.days, [[3, 'Últimos 3 dias'], [7, 'Últimos 7 dias'], [14, 'Últimos 14 dias'], [30, 'Últimos 30 dias']], (v) => { view.days = Number(v); refresh(); })),
    h('span', { class: 'spacer' }),
    d.ready ? h('button', { class: 'btn', onclick: () => settings(d, refresh) }, 'Meta e rigor') : null);
  root.append(controls);
  if (!d.ready) { root.append(card('Decisões', {}, h('div', { class: 'empty' }, h('strong', null, 'Ainda não há o que analisar'), d.reason))); return; }

  const e = d.economics; const t = d.total;
  root.append(h('div', { class: 'kpis' },
    tile('Lucro no período', h('span', { class: t.profit >= 0 ? 'pos' : 'neg' }, m(t.profit)), `${m(t.revenue)} de receita − ${m(t.spend)} de gasto`),
    tile('ROAS', roas(t.roas), `meta ${roas(e.target_roas)} · empate 1,00x`),
    tile('CPA', t.cpa === null ? '—' : m(t.cpa), `empata até ${m(e.breakeven_cpa)} · meta ${m(e.target_cpa)}`, 'Cada venda paga a comissão; o CPA de empate é a comissão líquida das taxas configuradas.'),
    tile('Vendas', int(t.purchases), `${m(e.payout)} por venda`),
    tile('Prejuízo evitável', h('span', { class: d.summary.wasted > 0 ? 'neg' : '' }, m(d.summary.wasted)), `em ${d.summary.creatives.cortar} criativo(s) para cortar`, 'Quanto os criativos com veredito "Cortar" perderam no período.')));

  // ---- o que fazer agora ----
  const groups = ['cut', 'scale', 'fix', 'watch'].map((k) => [k, d.actions.filter((a) => a.kind === k)]).filter(([, list]) => list.length);
  root.append(card('O que fazer agora', { sub: d.actions.length ? `${d.actions.length} ponto(s), do maior impacto para o menor` : null },
    d.actions.length ? h('div', { style: { display: 'grid', gap: '10px' } }, groups.map(([k, list]) => list.map((a) => h('div', { class: `alert ${k === 'cut' ? 'danger' : k === 'watch' ? 'warn' : 'info'}`, style: k === 'scale' ? { background: 'var(--good-wash)' } : null },
      h('div', { style: { display: 'grid', gap: '4px', minWidth: 0, flex: '1' } },
        h('div', { class: 'row', style: { gap: '8px' } }, badge(KIND[k][0], KIND[k][1]), h('span', { class: 'small muted' }, a.level), a.impact > 1 ? h('span', { class: 'small muted' }, `≈ ${m(a.impact)}/dia`) : null),
        h('div', { class: 't' }, a.title),
        h('div', { class: 'd' }, a.why),
        a.where && a.where.length ? h('div', { class: 'd' }, 'Onde roda: ', a.where.join(' · ')) : null)))))
      : h('p', { class: 'muted', style: { margin: 0 } }, 'Nada com evidência suficiente para agir agora. Deixe rodar e volte quando houver mais vendas.'),
    d.actions_hidden ? h('p', { class: 'small muted', style: { marginBottom: 0 } }, `Mais ${d.actions_hidden} ponto(s) do mesmo tipo estão nas tabelas abaixo (coluna "Veredito").`) : null,
    d.cuts_loaded ? null : h('p', { class: 'small muted', style: { marginBottom: 0 } }, h('span', { class: 'spin' }), ' Lendo país, posicionamento e sistema no RedTrack — a lista se completa em alguns segundos.')));

  // ---- dia a dia ----
  const box = h('div', { class: 'chart' });
  root.append(card('Lucro por dia', { sub: 'a escala só vale se o lucro subir junto com o gasto' }, box,
    dataTable({ rows: d.daily.slice().reverse(), tight: true, sort: { key: 'date', dir: 'desc' }, columns: [
      { key: 'date', label: 'Dia', align: 'l', render: (r) => (r.date === d.today ? `${dateShort(r.date)} (hoje, em aberto)` : dateShort(r.date)) },
      { key: 'spend', label: 'Gasto', render: (r) => m(r.spend) }, { key: 'purchases', label: 'Vendas', render: (r) => int(r.purchases) },
      { key: 'cpa', label: 'CPA', render: (r) => (r.cpa === null ? '—' : h('span', { class: r.cpa > e.breakeven_cpa ? 'neg' : '' }, m(r.cpa))) },
      { key: 'roas', label: 'ROAS', render: (r) => roas(r.roas) },
      { key: 'profit', label: 'Lucro', render: (r) => h('span', { class: r.profit >= 0 ? 'pos' : 'neg' }, m(r.profit)) }] })));
  columnChart(box, { labels: d.daily.map((r) => r.date), values: d.daily.map((r) => r.profit), name: 'Lucro', height: 180, format: (v) => m(v), xFormat: (s) => dateShort(s),
    color: (v) => (v >= 0 ? 'var(--good)' : 'var(--bad)'), extra: (i) => [{ name: 'Gasto', value: m(d.daily[i].spend) }, { name: 'Vendas', value: int(d.daily[i].purchases) }, { name: 'CPA', value: d.daily[i].cpa === null ? '—' : m(d.daily[i].cpa) }] });

  // ---- funil ----
  const f = d.funnel; const v = d.vsl;
  const step = (label, value, rate, hint) => h('div', { class: 'tile', title: hint || null }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, int(value)), h('div', { class: 'foot' }, rate || h('span')));
  root.append(card('Onde o dinheiro vaza', { sub: v ? 'do clique no anúncio à compra, com a VSL (VTurb)' : 'do clique no anúncio à compra — conecte o VTurb para ver o que acontece dentro da VSL' },
    h('div', { class: 'kpis' },
      step('Cliques no anúncio', f.clicks, `${m(t.spend / Math.max(1, f.clicks))} por clique`),
      v ? step('Abriram a página', v.visitors, `${pct(v.arrive_rate)} dos cliques`) : null,
      v ? step('Deram play', v.players, `${pct(v.play_rate)} dos visitantes`) : null,
      v ? step('Chegaram ao pitch', v.over_pitch, `${pct(v.pitch_rate)} dos plays · ${v.cost_per_pitch === null ? '—' : m(v.cost_per_pitch)} cada`) : null,
      v ? step('Clicaram no botão', v.clickers, `${pct(v.pitch_click_rate)} de quem viu a oferta`) : step('Clicaram no botão', f.lp_clicks, `${pct(f.lp_clicks / Math.max(1, f.clicks), 2)} dos cliques`),
      step('Iniciaram checkout', f.ic, `${pct(f.click_to_ic, 2)} dos cliques`),
      step('Dados de pagamento', f.payinfo, `${pct(f.ic_to_pay)} dos checkouts`),
      step('Compraram', f.purchases, `${pct(f.pay_to_purchase)} de quem pôs o cartão`)),
    d.tracking ? h('p', { class: 'small muted', style: { marginBottom: 0 } }, `H&W no período: ${int(d.tracking.hw)} pedidos · RedTrack: ${int(d.tracking.rt)} compras.`, d.tracking.diff > 0 ? ` ${int(d.tracking.diff)} venda(s) a mais no H&W não entraram em nenhuma campanha.` : '') : null));

  // ---- tabelas ----
  const cutTabs = Object.entries(d.cuts).map(([id, c]) => ({ id: `cut:${id}`, label: c.label }));
  const items = [
    { id: 'creatives', label: `Criativos (${d.creatives.length})` }, { id: 'campaigns', label: `Campanhas (${d.campaigns.length})` },
    { id: 'adsets', label: 'Conjuntos' }, { id: 'accounts', label: `Contas (${d.accounts.length})` }, { id: 'hours', label: 'Horas' }, ...cutTabs,
  ];
  if (!items.some((x) => x.id === view.tab)) view.tab = 'creatives';
  let table;
  const sort = { key: 'spend', dir: 'desc' };
  if (view.tab === 'creatives') {
    table = dataTable({ rows: d.creatives.map((r) => ({ ...r, sub: r.running ? null : 'sem gasto ontem/hoje' })), sort, maxHeight: '70vh', columns: verdictCols() });
  } else if (view.tab === 'campaigns') {
    table = dataTable({ rows: d.campaigns.map((r) => ({ ...r, sub: [r.status === 'ACTIVE' ? null : r.status === 'PAUSED' ? 'pausada' : r.status, r.bid_strategy && /BID_CAP/.test(r.bid_strategy) ? 'bid cap' : null].filter(Boolean).join(' · ') || null })), sort, maxHeight: '70vh',
      columns: verdictCols([
        { key: 'bid_max', label: 'Lance', title: 'Bid cap dos conjuntos desta campanha no Meta (lido pelo DirectAds). Uma faixa aparece quando os conjuntos têm lances diferentes.', render: (r) => (r.bid_max ? (r.bid_min !== r.bid_max ? `${m(r.bid_min)}–${m(r.bid_max)}` : m(r.bid_max)) : '—') },
        { key: 'daily_budget', label: 'Orçamento/dia', render: (r) => (r.daily_budget ? m(r.daily_budget) : '—') },
        { key: 'budget_used', label: 'Usado hoje', title: 'Parte do orçamento de hoje já gasta. Com bid cap, uso baixo significa que quem limita é o lance.', render: (r) => (r.budget_used === null ? '—' : pct(r.budget_used, 0)) },
      ]) });
  } else if (view.tab === 'adsets') {
    table = dataTable({ rows: d.adsets.map((r) => ({ ...r, sub: r.campaign })), sort, maxHeight: '70vh',
      columns: verdictCols(d.adsets.some((r) => r.bid) ? [{ key: 'bid', label: 'Lance', title: 'Bid cap deste conjunto no Meta (lido pelo DirectAds)', render: (r) => (r.bid ? m(r.bid) : '—') }] : []) });
  } else if (view.tab === 'accounts') {
    table = dataTable({ rows: d.accounts, sort, columns: verdictCols([{ key: 'share', label: '% do gasto', render: (r) => pct(r.share, 0) }]) });
  } else if (view.tab === 'hours') {
    const hb = h('div', { class: 'chart', style: { padding: '0 16px' } });
    table = h('div', null, hb, dataTable({ rows: d.hours, sort: { key: 'hour', dir: 'asc' }, tight: true, maxHeight: '60vh',
      columns: [{ key: 'hour', label: `Hora (${d.timezone.split('/').pop().replace(/_/g, ' ')})`, align: 'l', render: (r) => r.label }, ...verdictCols().slice(1)] }),
      h('p', { class: 'small muted', style: { padding: '0 16px 12px' } }, 'Gasto de cada hora: custo do RedTrack ajustado ao gasto real do período. Uma hora sozinha raramente tem volume para veredito; olhe os blocos.'));
    columnChart(hb, { labels: d.hours.map((r) => r.label), values: d.hours.map((r) => r.profit), name: 'Lucro', height: 170, format: (x) => m(x), color: (x) => (x >= 0 ? 'var(--good)' : 'var(--bad)'),
      extra: (i) => [{ name: 'Gasto', value: m(d.hours[i].spend) }, { name: 'Vendas', value: int(d.hours[i].purchases) }] });
  } else {
    const c = d.cuts[view.tab.slice(4)];
    table = h('div', null, dataTable({ rows: c.rows, sort, maxHeight: '70vh', columns: verdictCols() }),
      h('p', { class: 'small muted', style: { padding: '0 16px 12px' } }, 'Gasto por linha: custo do RedTrack ajustado ao gasto real (o Meta, pelo DirectAds, só informa o gasto por campanha).'));
  }
  root.append(h('div', null, tabs(items, view.tab, (id) => { view.tab = id; refresh(); }), card(null, { flush: true }, table)));

  root.append(card('Como o painel decide', {},
    h('p', { style: { marginTop: 0 } }, `Cada venda paga ${m(e.payout)}. Com o gasto de uma campanha dá para saber quantas vendas ela precisava ter feito para empatar ("P/ empatar"). O painel compara com as vendas reais e calcula a chance de aquele resultado ser só sorte ou azar de algo que na verdade empata ("Acaso?").`),
    h('ul', { style: { margin: '0 0 8px', paddingLeft: '20px', display: 'grid', gap: '4px' } },
      h('li', null, h('b', null, 'Cortar: '), `vendeu tão pouco que a chance de ser azar é de até ${chance(e.confidence)}.`),
      h('li', null, h('b', null, 'Escalar: '), `vendeu tanto que a chance de ser sorte é de até ${chance(e.confidence)}, com pelo menos 3 vendas e ROAS na meta de ${roas(e.target_roas)}.`),
      h('li', null, h('b', null, 'Manter (lucro): '), 'lucro comprovado, mas abaixo da meta.'),
      h('li', null, h('b', null, 'No zero a zero: '), 'já gastou o equivalente a 6 vendas e não provou lucro nem prejuízo.'),
      h('li', null, h('b', null, 'Promissor, Observar, Atenção, Pouco gasto: '), 'ainda sem evidência. "Atenção" mostra quanto falta gastar sem vender para virar corte.')),
    h('p', { class: 'small muted', style: { marginBottom: 0 } }, 'O que o painel não vê: vendas que ainda vão cair de cliques de hoje (a VSL é longa), reembolsos futuros e o efeito de mexer numa campanha em aprendizado. Use o veredito como evidência, não como ordem.')));
}

async function settings(d, refresh) {
  const e = d.economics;
  const target = h('input', { type: 'text', inputMode: 'decimal', value: String(e.target_roas).replace('.', ',') });
  const conf = h('select', null, [[0.05, 'Rigoroso — só age com 5% de chance de erro'], [0.1, 'Equilibrado — 10% (padrão)'], [0.2, 'Rápido — 20%, decide com menos dados']].map(([v, l]) => h('option', { value: v, selected: Math.abs(v - e.confidence) < 0.001 }, l)));
  await modal({ title: 'Meta e rigor das decisões', body: h('div', { style: { display: 'grid', gap: '12px' } },
    field('Meta de ROAS para escalar', target, 'abaixo disso, o que dá lucro fica em "Manter"'),
    field('Rigor', conf, 'quanto risco de errar o veredito você aceita')),
  actions: [{ label: 'Cancelar' }, { label: 'Salvar', class: 'primary', onclick: async () => {
    try { await api.put('/api/settings', { settings: { 'decisions.target_roas': parseNum(target.value), 'decisions.confidence': Number(conf.value) } }); toast('Salvo.'); refresh(); return true; }
    catch (err) { toast(err.message, { error: true, ms: 8000 }); return false; }
  } }] });
}
