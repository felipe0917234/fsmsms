// VSL (VTurb): o que acontece dentro da página — visita, play, pitch, clique no botão — ligado ao gasto e às vendas.
import { api } from '../api.js';
import { h, card, dataTable, badge, tabs, field, toast } from '../ui.js';
import { money, int, pct, roas, dateShort, ago } from '../format.js';
import { lineChart, columnChart, funnel, legend } from '../charts.js';
import { renderCompare } from './vsl-compare.js';
import { salesPanel } from './vsl-sales.js';

// mode: 'one' (um vídeo) ou 'compare' (até 4 lado a lado); compare: ids escolhidos; axis: eixo do gráfico comparado
const view = { player: '', tab: 'creative', mode: 'one', compare: [], axis: 'time' };
const m = (v) => (v === null || v === undefined ? '—' : money(v, 'USD'));
const clock = (s) => { const t = Math.max(0, Math.round(s)); const mm = Math.floor(t / 60); return `${mm}:${String(t % 60).padStart(2, '0')}`; };
const flag = (v, text) => (v === 'acima' ? h('span', { class: 'pos', title: `${text}: acima do restante do tráfego (diferença que dificilmente é acaso)` }, ' ▲') : v === 'abaixo' ? h('span', { class: 'neg', title: `${text}: abaixo do restante do tráfego (diferença que dificilmente é acaso)` }, ' ▼') : null);

function tile(label, value, foot, hint) {
  return h('div', { class: 'tile', title: hint || null }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'foot' }, foot || h('span')));
}

/** Um vídeo / comparar vídeos. */
function modeSwitch(refresh) {
  const btn = (id, label, tip) => h('button', { type: 'button', 'aria-pressed': String(view.mode === id), title: tip, onclick: () => { if (view.mode !== id) { view.mode = id; refresh(); } } }, label);
  return h('div', { class: 'seg', role: 'group', 'aria-label': 'Modo da tela' }, btn('one', 'Um vídeo', 'Funil, retenção e origem do tráfego de um vídeo'), btn('compare', 'Comparar VSLs', 'Retenção e métricas de até 4 vídeos lado a lado'));
}

export async function render(root, ctx) {
  const { rangeParams, refresh, state } = ctx;
  if (view.mode === 'compare') {
    return renderCompare(root, ctx, view, (right) => h('div', { class: 'row' }, modeSwitch(refresh), h('span', { class: 'spacer' }), h('span', { class: 'small muted' }, right)));
  }
  const d = await api.get('/api/vsl', rangeParams({ player: view.player }));
  if (!d.configured) {
    root.append(card('Conecte o VTurb', {},
      h('p', { style: { marginTop: 0 } }, 'O VTurb é o player da sua VSL. Ligando a API dele, o painel passa a mostrar o que acontece dentro da página: quantos abrem, quantos dão play, até onde assistem, quantos chegam à oferta e clicam no botão — separado por campanha, conjunto e anúncio.'),
      h('ol', { style: { margin: '0 0 12px', paddingLeft: '20px', display: 'grid', gap: '4px' } },
        h('li', null, 'No VTurb, abra ', h('b', null, 'Configurações › Analytics API'), ' e clique em ', h('b', null, 'Gerar nova chave'), '.'),
        h('li', null, 'Copie a chave.'),
        h('li', null, 'Aqui no painel, abra ', h('a', { href: '#/config' }, 'Configurações'), ', cole no quadro "VTurb" e clique em "Salvar chave" e depois em "Testar conexão".')),
      h('p', { class: 'small muted', style: { marginBottom: 0 } }, 'A chave é só de leitura dos números. Ela fica guardada no servidor do painel e nunca aparece inteira na tela.')));
    return;
  }
  if (!d.player) {
    root.append(card('VSL', {}, h('div', { class: 'empty' }, h('strong', null, 'Ainda sem dados do VTurb'), 'A primeira leitura traz os últimos 14 dias e leva cerca de um minuto. Clique em "Atualizar" no topo.')));
    return;
  }
  const p = d.player;
  const sel = h('select', { onchange: (e) => { view.player = e.target.value; refresh(); } }, d.players.filter((x) => x.visitors > 0 || x.identified_purchases > 0 || x.id === p.id).map((x) => h('option', { value: x.id, selected: x.id === p.id }, `${x.name || x.id}${x.product ? ` · ${x.product}` : ''} — ${int(x.visitors)} visitantes`)));
  const prod = h('select', { onchange: async (e) => { try { await api.put(`/api/vsl/players/${p.id}`, { product: e.target.value }); toast('Vídeo ligado ao produto.'); refresh(); } catch (err) { toast(err.message, { error: true }); } } },
    h('option', { value: '' }, '— não ligado —'), d.products.map((x) => h('option', { value: x, selected: x === p.product }, x)));
  const liveBadge = h('span', { class: 'badge', hidden: true });
  root.append(h('div', { class: 'row' }, modeSwitch(refresh)));
  root.append(h('div', { class: 'row' }, field('Vídeo', sel), field('Produto das campanhas', prod, 'para cruzar com gasto e vendas'), h('span', { class: 'spacer' }), liveBadge,
    h('span', { class: 'small muted' }, d.last_sync ? `VTurb lido ${ago(d.last_sync.at)}` : '')));
  api.get('/api/vsl/live', { player: p.id, minutes: 30 }).then((l) => { liveBadge.hidden = false; liveBadge.className = `badge ${l.users > 0 ? 'good' : ''}`; liveBadge.textContent = `${int(l.users)} na página nos últimos 30 min`; }).catch(() => {});

  if (!p.product) root.append(h('div', { class: 'note warn' }, 'Este vídeo ainda não está ligado a um produto das campanhas. Escolha em "Produto das campanhas" para o painel cruzar a VSL com o gasto e as vendas.'));
  if (d.shared_product) root.append(h('div', { class: 'note' }, `Há ${d.siblings.length} vídeos recebendo tráfego de ${p.product}. As vendas identificadas são só desta VSL. Cliques no anúncio e etapas de checkout são do produto; o gasto da VSL é estimado pelas visitas.`));

  const pan = d.panel;
  root.append(h('div', { class: 'kpis' },
    tile('Vendas identificadas', int(pan.purchases), `${m(pan.revenue)} · receita RT`, 'Compras com este vídeo na chave do RedTrack. Não depende do registro da conversão no VTurb.'),
    tile('Taxa de conversão da VSL', pct(pan.conversion_rate, 2), `${int(pan.purchases)} vendas ÷ ${int(p.players)} plays únicos`, 'Vendas identificadas no RedTrack ÷ plays únicos do VTurb × 100, no período selecionado. Plays únicos somados por dia. Sem plays, a taxa fica indisponível.'),
    tile('Visitantes da página', int(p.visitors), pan.clicks ? `${pct(p.visitors / pan.clicks)} dos ${int(pan.clicks)} cliques no anúncio` : `${int(p.views)} visitas`, 'Pessoas diferentes que abriram a página com o vídeo.'),
    tile('Play rate', pct(p.play_rate), `${int(p.players)} deram play`, 'De quem abriu a página, quantos começaram o vídeo.'),
    tile('Chegam ao pitch', pct(p.pitch_rate), `${int(p.over_pitch)} pessoas · pitch em ${clock(p.pitch_time)}`, 'De quem deu play, quantos assistiram até o momento da oferta (o "pitch" configurado no VTurb).'),
    tile('Clicam no botão', pct(p.pitch_click_rate), `${int(p.clickers)} cliques · ${pct(p.click_rate, 2)} dos visitantes`, 'De quem chegou à oferta, quantos clicaram no botão de compra.'),
    tile('Custo estimado por pitch', pan.spend && p.over_pitch ? m(pan.spend / p.over_pitch) : '—', 'gasto estimado ÷ pessoas no pitch', 'Gasto distribuído pelas visitas das campanhas.')));
  root.append(salesPanel(d.sales, [p]));

  // ---- funil ----
  const steps = d.funnel.filter((s) => s.value !== null && s.value !== undefined);
  root.append(card('Do anúncio à compra', { sub: 'cliques e vendas: RedTrack · dentro da página: VTurb' }, funnel(steps.map((s) => ({ step: s.step, value: s.value })), int),
    h('p', { class: 'small muted', style: { marginBottom: 0 } }, 'Passe o mouse em cada etapa para ver a taxa em relação à anterior. A maior queda entre duas etapas vizinhas é onde mexer primeiro.',
      ' As compras são desta VSL; cliques no anúncio e checkouts são do produto. As datas são as dos eventos, não uma coorte de visitantes.'),
    d.vturb_sales && d.vturb_sales.count > 0 ? h('p', { class: 'small muted', style: { margin: '6px 0 0' } }, `O VTurb registrou ${int(d.vturb_sales.count)} venda(s) no período (${m(d.vturb_sales.amount_usd)}) — só conta a partir do dia em que a plataforma de vendas foi ligada a ele. Veja por anúncio, país e aparelho na coluna "Vendas VTurb" abaixo.`) : null,
    d.utm && d.utm.visitors > 0 ? h('p', { class: 'small muted', style: { margin: '6px 0 0' } }, `UTMs na página: ${int(d.utm.visitors)} visita(s) do período já chegaram com utm_source na URL (desde ${dateShort(d.utm.since)}). O cruzamento abaixo não depende delas — usa o clique do RedTrack — então vale também para os dias anteriores.`) : null));

  // ---- retenção ----
  const retBox = h('div', { class: 'chart' }); const clickBox = h('div', { class: 'chart' });
  const retNote = h('p', { class: 'small muted', style: { marginBottom: 0 } }, 'Carregando a retenção…');
  root.append(card('Retenção da VSL', { sub: 'de quem deu play, quantos ainda assistiam em cada momento' }, retBox, h('h3', { style: { margin: '14px 0 4px' } }, 'Em que momento clicam no botão'), clickBox, retNote));
  api.get('/api/vsl/retention', rangeParams({ player: p.id })).then((r) => {
    if (!r.points.length) { retNote.textContent = 'O VTurb não devolveu a curva de retenção para este período.'; return; }
    const top = Math.max(1, r.points[0].users);
    // no máximo ~120 pontos na tela
    const stepN = Math.max(1, Math.ceil(r.points.length / 120));
    const pts = r.points.filter((_, i) => i % stepN === 0 || i === r.points.length - 1);
    lineChart(retBox, { labels: pts.map((x) => x.t), series: [{ name: 'Ainda assistindo', color: 'var(--s1)', values: pts.map((x) => (x.users / top) * 100) }], height: 230,
      format: (v) => `${Math.round(v)}%`, xFormat: (s) => clock(s), extra: (i) => [{ name: 'Pessoas', value: int(pts[i].users) }, ...(r.pitch_time ? [{ name: 'Pitch', value: clock(r.pitch_time) }] : [])] });
    const at = (sec) => { let best = r.points[0]; for (const x of r.points) if (x.t <= sec) best = x; return best.users / top; };
    const marks = [30, 60, 180, 300, 600].filter((s) => s < (r.duration || 1e9)).map((s) => `${clock(s)} → ${pct(at(s), 0)}`);
    const pitch = r.pitch_time ? ` No pitch (${clock(r.pitch_time)}): ${pct(at(r.pitch_time), 0)}.` : '';
    // cliques por minuto
    const perMin = new Map(); for (const c of r.clicks) perMin.set(Math.floor(c.t / 60), (perMin.get(Math.floor(c.t / 60)) || 0) + c.users);
    const mins = [...perMin.keys()].sort((a, b) => a - b);
    if (mins.length) columnChart(clickBox, { labels: mins, values: mins.map((k) => perMin.get(k)), name: 'Cliques', height: 150, format: (v) => int(v), xFormat: (k) => `${k} min` });
    else clickBox.append(h('p', { class: 'small muted' }, 'Sem cliques registrados pelo VTurb neste período.'));
    retNote.textContent = `Ainda assistindo: ${marks.join(' · ')}.${pitch} Tempo médio assistido: ${clock(r.average_watched)}. Quedas bruscas na curva mostram o trecho do roteiro que está expulsando gente.`;
  }).catch((e) => { retNote.textContent = `Não consegui ler a retenção no VTurb: ${e.message}`; });

  // ---- por origem ----
  const o = d.origins || {};
  const byClick = o.source === 'clickid';
  const n = (k) => (o[k] ? ` (${o[k].length})` : '');
  const items = byClick
    ? [{ id: 'creative', label: `Por anúncio${n('creative')}` }, { id: 'campaign', label: `Por campanha${n('campaign')}` }, { id: 'adset', label: `Por conjunto${n('adset')}` },
      { id: 'placement', label: 'Posicionamento' }, { id: 'country', label: 'País' }, { id: 'os', label: 'Sistema' }, { id: 'device', label: 'Aparelho' }, { id: 'hour', label: 'Hora do clique' },
      { id: 'days', label: 'Por dia' }, { id: 'videos', label: `Vídeos (${d.players.length})` }]
    : [{ id: 'creative', label: `Por anúncio${n('creative')}` }, { id: 'campaign', label: `Por campanha${n('campaign')}` }, { id: 'adset', label: `Por conjunto${n('adset')}` },
      { id: 'days', label: 'Por dia' }, { id: 'country', label: 'País' }, { id: 'device_type', label: 'Aparelho' }, { id: 'videos', label: `Vídeos (${d.players.length})` }];
  if (!items.some((x) => x.id === view.tab)) view.tab = 'creative';
  const vslCols = [
    { key: 'visitors', label: 'Visitantes', render: (r) => int(r.visitors) },
    { key: 'play_rate', label: 'Play', render: (r) => pct(r.play_rate, 0) },
    { key: 'pitch_rate', label: 'Chegam ao pitch', title: 'De quem deu play, quantos chegaram à oferta', render: (r) => h('span', null, pct(r.pitch_rate), flag(r.pitch_vs, 'Retenção até o pitch')) },
    { key: 'over_pitch', label: 'No pitch', render: (r) => int(r.over_pitch) },
    { key: 'pitch_click_rate', label: 'Clique no botão', title: 'De quem chegou à oferta, quantos clicaram', render: (r) => h('span', null, pct(r.pitch_click_rate), flag(r.click_vs, 'Clique no botão')) },
  ];
  const watchCol = { key: 'watch_avg', label: 'Assistem em média', title: 'Tempo médio de vídeo assistido por quem deu play', render: (r) => (r.watch_avg === null || r.watch_avg === undefined ? '—' : clock(r.watch_avg * (p.duration || 0))) };
  const stayCol = { key: 'stay_rate', label: `Passam de ${clock(o.stay_at || 0)}`, title: `De quem deu play, quantos continuaram assistindo depois de ${clock(o.stay_at || 0)} — mede se o começo da VSL segura o público que este anúncio traz`,
    render: (r) => (r.stay_rate === null || r.stay_rate === undefined ? '—' : h('span', null, pct(r.stay_rate, 0), flag(r.stay_vs, 'Ficam depois do começo'))) };
  const convCol = { key: 'conversions', label: 'Vendas VTurb', title: 'Vendas que o próprio VTurb ligou a estas visitas (pela integração com a plataforma de vendas)', render: (r) => (r.conversions ? int(r.conversions) : '—') };
  const arriveCol = { key: 'arrive_rate', label: 'Chegam à página', title: 'Dos cliques no anúncio (RedTrack), quantos abriram a página (VTurb)', render: (r) => (r.arrive_rate === null || r.arrive_rate === undefined ? '—' : pct(Math.min(1, r.arrive_rate), 0)) };
  const salesCols = [
    { key: 'purchases', label: 'Vendas', render: (r) => (r.purchases === null || r.purchases === undefined ? '—' : int(r.purchases)) },
    { key: 'sale_rate', label: 'Compra / pitch', title: 'De quem chegou à oferta, quantos compraram', render: (r) => (r.sale_rate === null || r.sale_rate === undefined ? '—' : h('span', null, pct(Math.min(1, r.sale_rate)), flag(r.sale_vs, 'Compra entre quem viu a oferta'))) },
  ];
  const moneyCols = [
    { key: 'spend', label: 'Gasto das campanhas', render: (r) => m(r.spend) },
    { key: 'purchases', label: 'Vendas identificadas', render: (r) => (r.purchases === null || r.purchases === undefined ? '—' : int(r.purchases)) },
    { key: 'sale_rate', label: 'Compra / pitch', title: 'De quem chegou à oferta, quantos compraram', render: (r) => (r.sale_rate === null || r.sale_rate === undefined ? '—' : h('span', null, pct(Math.min(1, r.sale_rate)), flag(r.sale_vs, 'Compra entre quem viu a oferta'))) },
  ];
  const name = (label) => ({ key: 'label', label, align: 'l', class: 'name', value: (r) => (r.sort_key !== undefined ? r.sort_key : r.label), render: (r) => h('span', { title: r.label }, r.label, r.matched === false ? h('span', { class: 'sub' }, 'sem gasto com este nome no painel') : null) });
  const NAMES = { creative: byClick ? 'Anúncio' : 'Anúncio (utm_content)', campaign: byClick ? 'Campanha' : 'Campanha (utm_id)', adset: byClick ? 'Conjunto' : 'Conjunto (utm_term)', placement: 'Posicionamento', country: 'País', os: 'Sistema', device: 'Aparelho', hour: 'Hora do clique' };
  const plain = (cols) => cols.map((c) => ({ ...c, render: c.key === 'pitch_rate' ? (r) => pct(r.pitch_rate) : c.key === 'pitch_click_rate' ? (r) => pct(r.pitch_click_rate) : c.render }));
  let table; let foot = null; let curveCard = null;
  if (['creative', 'campaign', 'adset'].includes(view.tab) || (byClick && ['placement', 'country', 'os', 'device', 'hour'].includes(view.tab))) {
    const rows = o[view.tab] || [];
    const withMoney = ['creative', 'campaign', 'adset'].includes(view.tab);
    const cols = vslCols.slice();
    if (byClick && o.stay_at) cols.splice(2, 0, stayCol);
    const hasConv = rows.some((r) => r.conversions > 0);
    table = dataTable({ rows, sort: view.tab === 'hour' ? { key: 'label', dir: 'asc' } : { key: 'visitors', dir: 'desc' }, maxHeight: '70vh',
      emptyText: d.has_origin ? 'Sem visitas neste recorte no período.' : 'O VTurb ainda não devolveu a origem do tráfego deste vídeo.',
      columns: [name(NAMES[view.tab]), ...(byClick ? [arriveCol] : []), ...cols, ...(byClick ? [watchCol] : []), ...(withMoney ? moneyCols : salesCols), ...(hasConv ? [convCol] : [])] });
    // Até onde assistem: os 3 maiores deste recorte contra todo o tráfego do vídeo.
    const top = byClick && view.tab !== 'hour' && o.curve && o.curve[0] > 0 ? rows.filter((r) => r.curve && r.curve[0] > 0).sort((a, b) => b.visitors - a.visitors).slice(0, 3) : [];
    if (top.length >= 2) {
      const colors = ['var(--s1)', 'var(--s2)', 'var(--s3)'];
      const series = [{ name: 'Todo o tráfego', color: 'var(--deemph)', values: o.curve.map((v) => (v / o.curve[0]) * 100) },
        ...top.map((r, i) => ({ name: r.label.length > 34 ? `${r.label.slice(0, 33)}…` : r.label, color: colors[i], values: r.curve.map((v) => (v / r.curve[0]) * 100) }))];
      const box = h('div', { class: 'chart' });
      const secs = o.curve.map((_, i) => ((i * (o.step || 2.5)) / 100) * (o.duration || p.duration || 0));
      curveCard = card(`Até onde assistem — ${NAMES[view.tab].toLowerCase()}`, { sub: 'de quem deu play, quantos ainda estavam no vídeo em cada momento · os 3 maiores contra todo o tráfego', tools: legend(series.map((x) => ({ name: x.name, color: x.color }))) }, box,
        h('p', { class: 'small muted', style: { marginBottom: 0 } }, `Linha acima da cinza: esse público fica mais tempo que a média. Linha que despenca logo no começo: o anúncio promete uma coisa e o início da VSL entrega outra.${p.pitch_time ? ` O pitch está em ${clock(p.pitch_time)}.` : ''}`));
      lineChart(box, { labels: secs, series, height: 220, format: (v) => `${Math.round(v)}%`, xFormat: (sec) => clock(sec) });
    }
    foot = `▲ ▼ marcam linhas cujo público assiste (ou clica) claramente mais ou menos que o restante do tráfego — um sinal que chega antes das vendas.${byClick ? ` Cada visita foi ligada ao clique do RedTrack que a trouxe (${pct(o.coverage || 0, 0)} das ${int(o.sessions)} visitas encontradas).` : ''}${withMoney ? '' : ' O gasto só existe por campanha, conjunto e anúncio.'}`;
  } else if (view.tab === 'days') {
    table = dataTable({ rows: d.days.slice().reverse(), sort: { key: 'date', dir: 'desc' }, maxHeight: '70vh', emptyText: 'Sem dados do VTurb neste período.',
      columns: [{ key: 'date', label: 'Dia', align: 'l', render: (r) => dateShort(r.date) }, ...plain(vslCols),
        { key: 'spend', label: 'Gasto do produto', render: (r) => m(r.spend) }, { key: 'purchases', label: 'Vendas identificadas', render: (r) => int(r.purchases) },
        ...(d.days.some((r) => r.conversions > 0) ? [convCol] : [])] });
  } else if (view.tab === 'videos') {
    table = dataTable({ rows: d.players, sort: { key: 'visitors', dir: 'desc' }, maxHeight: '70vh',
      columns: [{ key: 'name', label: 'Vídeo', align: 'l', class: 'name', render: (r) => h('span', null, r.name || r.id, h('span', { class: 'sub' }, `${clock(r.duration)} de duração · pitch em ${clock(r.pitch_time)}`)) },
        { key: 'product', label: 'Produto', align: 'l', render: (r) => r.product || badge('não ligado', 'warn') }, ...plain(vslCols)] });
    foot = h('span', null, 'Vídeos diferentes do mesmo produto (teste A/B) aparecem lado a lado. Para ver as curvas de retenção juntas, use ',
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); view.mode = 'compare'; view.compare = []; refresh(); } }, 'Comparar VSLs'), '.');
  } else {
    const holder = h('div', null, h('p', { class: 'muted', style: { padding: '14px 16px', margin: 0 } }, 'Consultando o VTurb…'));
    table = holder;
    api.get('/api/vsl/field', rangeParams({ player: p.id, field: view.tab })).then((r) => {
      holder.replaceChildren(dataTable({ rows: r.rows.map((x) => ({ ...x, play_rate: x.visitors ? x.players / x.visitors : null, pitch_rate: x.players ? x.over_pitch / x.players : null, pitch_click_rate: x.over_pitch ? x.clickers / x.over_pitch : null })),
        sort: { key: 'visitors', dir: 'desc' }, maxHeight: '70vh', columns: [name(view.tab === 'country' ? 'País' : 'Aparelho'), ...vslCols] }));
    }).catch((e) => holder.replaceChildren(h('p', { class: 'neg', style: { padding: '14px 16px', margin: 0 } }, e.message)));
  }
  root.append(h('div', null, tabs(items, view.tab, (id) => { view.tab = id; refresh(); }), card(null, { flush: true }, table, foot ? h('p', { class: 'small muted', style: { padding: '0 16px 12px', margin: '8px 0 0' } }, foot) : null)));
  if (curveCard) root.append(curveCard);
  void state; void badge;
}
