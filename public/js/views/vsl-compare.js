// Comparar VSLs: a curva de retenção e as métricas de até 4 vídeos do VTurb lado a lado.
// O primeiro vídeo é a base (A): as diferenças e os ▲ ▼ dos outros são contra ele.
import { api } from '../api.js';
import { h, card, dataTable, empty } from '../ui.js';
import { money, int, pct, roas, dec, dateShort, ago } from '../format.js';
import { lineChart, legend } from '../charts.js';
import { salesPanel, videoLabel } from './vsl-sales.js';

const COLORS = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];
const LETTERS = ['A', 'B', 'C', 'D'];
const clock = (s) => { const t = Math.max(0, Math.round(s)); const h0 = Math.floor(t / 3600); const mm = Math.floor((t % 3600) / 60); const ss = String(t % 60).padStart(2, '0'); return h0 ? `${h0}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`; };
const short = (s, n) => { const x = String(s || ''); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const m = (x) => money(x, 'USD');
const m2 = (x) => money(x, 'USD', 2);
const rate = (x) => pct(x, x < 0.1 ? 1 : 0);
const days = (v) => (v.first_date ? (v.first_date === v.last_date ? dateShort(v.first_date) : `${dateShort(v.first_date)}–${dateShort(v.last_date)}`) : 'sem visitas no período');

export async function renderCompare(root, { rangeParams, refresh }, view, topRow) {
  const d = await api.get('/api/vsl/compare', rangeParams({ ids: (view.compare || []).join(',') }));
  root.append(topRow(d.last_sync ? `VTurb lido ${ago(d.last_sync.at)}` : ''));
  if (!d.configured) { root.append(card('Comparar VSLs', {}, empty('Conecte o VTurb primeiro', 'Abra Configurações, cole a chave da Analytics API do VTurb e teste a conexão.'))); return; }
  if (!d.videos.length) { root.append(card('Comparar VSLs', {}, empty('Nenhum vídeo com visitas no período', 'Escolha um período maior no topo da tela.'))); return; }
  view.compare = d.selected.slice();
  const vids = d.videos;
  const set = (ids) => { view.compare = ids; refresh(); };

  // ---- quais vídeos ----
  const chips = vids.map((v, j) => h('span', { class: 'chip vchip', title: `${v.name}${v.product ? ` · ${v.product}` : ''}` },
    h('span', { class: 'dot', style: { background: COLORS[j] } }),
    h('span', null, `${LETTERS[j]} · ${short(videoLabel(v), 40)}`),
    j === 0 ? h('em', { class: 'base' }, 'base')
      : h('button', { type: 'button', class: 'mk', title: 'Usar este vídeo como base da comparação (vira o A)', 'aria-label': `Usar ${v.name} como base`, onclick: () => set([v.id, ...view.compare.filter((x) => x !== v.id)]) }, 'tornar base'),
    vids.length > 1 ? h('button', { type: 'button', title: 'Tirar da comparação', 'aria-label': `Tirar ${v.name} da comparação`, onclick: () => set(view.compare.filter((x) => x !== v.id)) }, '×') : null));
  const rest = d.candidates.filter((c) => !d.selected.includes(c.id));
  const add = h('select', { disabled: vids.length >= d.max || !rest.length, 'aria-label': 'Adicionar vídeo à comparação', onchange: (e) => { if (e.target.value) set([...view.compare, e.target.value]); } },
    h('option', { value: '' }, vids.length >= d.max ? `Máximo de ${d.max} vídeos` : rest.length ? '+ Adicionar vídeo…' : 'Sem outros vídeos com visitas'),
    rest.map((c) => h('option', { value: c.id }, `${short(c.name, 60)}${c.product ? ` · ${c.product}` : ''} — ${int(c.visitors)} visitantes`)));
  root.append(card('Vídeos comparados', { sub: `até ${d.max} · o primeiro (A) é a base: diferenças e ▲ ▼ são contra ele` },
    h('div', { class: 'row', style: { gap: '8px' } }, ...chips, add),
    d.auto ? h('p', { class: 'small muted', style: { margin: '10px 0 0' } }, d.same_product ? `Escolhi os vídeos de ${vids[0].product} que receberam tráfego no período (teste A/B). Troque à vontade.` : 'Escolhi os vídeos com mais visitantes no período. Troque à vontade.') : null));

  // ---- avisos ----
  const notes = [];
  if (vids.length > 1 && d.same_product) notes.push(h('div', { class: 'note' }, `Mesmo produto (${vids[0].product}). Para avaliar o vídeo, compare também o público, os anúncios e os dias de tráfego. ▲ ▼ indicam diferença estatística nas taxas; não provam que a VSL foi a causa.`));
  if (vids.length > 1 && !d.same_product) notes.push(h('div', { class: 'note' }, 'Vídeos de produtos diferentes: público, anúncio e oferta mudam junto com o vídeo. Compare a retenção à vontade; gasto e vendas, com cautela.'));
  const small = vids.filter((v) => v.players < 100);
  if (small.length) notes.push(h('div', { class: 'note warn' }, `${small.map((v) => `${LETTERS[vids.indexOf(v)]} tem ${int(v.players)} plays`).join(', ')}: amostra pequena — as curvas ainda balançam muito. Espere mais tráfego antes de concluir.`));
  if (vids.length > 1 && new Set(vids.map(days)).size > 1) notes.push(h('div', { class: 'note' }, `Os vídeos tiveram visitas em dias diferentes (${vids.map((v, j) => `${LETTERS[j]}: ${days(v)}`).join(' · ')}). Para um teste justo, compare só os dias em que todos rodaram — ajuste o período no topo.`));
  for (const n of notes) root.append(n);

  root.append(card('Taxa de conversão geral', { sub: `${vids.length} VSL${vids.length > 1 ? 's' : ''} selecionada${vids.length > 1 ? 's' : ''} · período do filtro`, flush: true },
    h('div', { class: 'vsl-coverage' },
      h('div', null, h('span', null, 'Conversão'), h('strong', null, pct(d.conversion.rate, 2))),
      h('div', null, h('span', null, 'Vendas identificadas'), h('strong', null, int(d.conversion.purchases))),
      h('div', null, h('span', null, 'Plays únicos'), h('strong', null, int(d.conversion.unique_plays)))),
    h('p', { class: 'small muted vsl-sales-note' }, 'Vendas das VSLs selecionadas ÷ soma dos plays únicos × 100. Plays únicos somados por dia e por vídeo, sem deduplicação entre dias ou VSLs. Sem plays, a taxa aparece como —.')));

  root.append(h('div', { class: 'vsl-compare-cards' }, ...vids.map((v, j) => {
    const hasPitch = v.pitch_time > 0 && v.pitch_time < v.duration;
    const offset = j && hasPitch && vids[0].pitch_time > 0 ? v.pitch_time - vids[0].pitch_time : 0;
    return h('article', { class: 'vsl-video-card', style: { borderTopColor: COLORS[j] } },
      h('div', { class: 'vsl-video-heading' }, h('span', { class: 'vsl-letter', style: { color: COLORS[j] } }, LETTERS[j]),
        h('div', null, h('h3', { title: v.name }, videoLabel(v)), h('span', { class: 'small muted' }, j === 0 ? 'Base da comparação' : 'Variação'))),
      h('div', { class: 'vsl-video-numbers' },
        h('div', { class: 'vsl-video-conversion', title: 'Vendas identificadas no RedTrack ÷ plays únicos do VTurb × 100, no período selecionado.' },
          h('span', { class: 'small muted' }, 'Taxa de conversão da VSL'), h('strong', null, pct(v.money.conversion_rate, 2)),
          h('span', { class: 'small muted' }, `${int(v.money.purchases)} vendas ÷ ${int(v.players)} plays únicos`)),
        h('div', null, h('span', { class: 'small muted' }, 'Vendas identificadas'), h('strong', null, int(v.money.purchases)), h('span', { class: 'small muted' }, `${m2(v.money.revenue)} · receita RT`)),
        h('div', null, h('span', { class: 'small muted' }, 'Pitch começa em'), h('strong', null, hasPitch ? clock(v.pitch_time) : '—'), h('span', { class: 'small muted' }, offset ? `${clock(Math.abs(offset))} ${offset > 0 ? 'depois' : 'antes'} de A` : hasPitch ? 'Configurado no VTurb' : 'Sem pitch válido no VTurb'))),
      h('div', { class: 'vsl-pitch-track', role: 'img', 'aria-label': hasPitch ? `Pitch em ${clock(v.pitch_time)} de ${clock(v.duration)}` : 'Pitch não configurado' },
        hasPitch ? h('span', { style: { width: `${v.pitch_time / v.duration * 100}%`, background: COLORS[j] } }) : null),
      h('div', { class: 'vsl-video-meta small muted' }, h('span', null, '0:00'), h('span', null, `${clock(v.duration)} de duração`)),
      h('div', { class: 'vsl-video-bottom' }, h('span', null, h('b', null, pct(v.pitch_rate)), ' chegam ao pitch'), h('span', null, h('b', null, int(v.clickers)), ' clicam no botão')));
  })));
  root.append(h('p', { class: 'small muted vsl-method' }, 'Vendas e receita vêm da chave de cada compra no RedTrack. Gasto, CPA e ROAS usam gasto estimado pelas visitas de cada campanha. Datas seguem o fuso do painel; compras e visitas no período podem pertencer a sessões de dias diferentes.'));

  // ---- retenção ----
  const holder = h('div');
  const pressed = (seg) => { for (const b of seg.children) b.setAttribute('aria-pressed', String(b.dataset.id === view.axis)); };
  const axisSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Eixo do gráfico' },
    [['time', 'Tempo do vídeo', 'Mesmo segundo para todos: bom para vídeos de duração parecida e para ver o pitch de cada um'], ['pct', '% do vídeo', 'Cada vídeo do começo (0%) ao fim (100%): bom para vídeos de durações bem diferentes']]
      .map(([id, label, tip]) => h('button', { type: 'button', 'data-id': id, title: tip, onclick: () => { view.axis = id; pressed(axisSeg); draw(); } }, label)));
  pressed(axisSeg);
  const withCurve = vids.map((v, j) => ({ v, j })).filter((x) => x.v.retention.ok);
  function draw() {
    const box = h('div', { class: 'chart' });
    holder.replaceChildren(box);
    if (!withCurve.length) { holder.replaceChildren(h('p', { class: 'small muted' }, 'O VTurb não devolveu a curva de retenção destes vídeos no período.')); return; }
    const byPct = view.axis === 'pct';
    const labels = byPct ? Array.from({ length: 201 }, (_, i) => i / 2) : Array.from({ length: Math.floor(d.grid.max / d.grid.step) + 1 }, (_, i) => i * d.grid.step);
    const series = withCurve.map(({ v, j }) => ({ name: `${LETTERS[j]} · ${short(videoLabel(v), 30)}`, color: COLORS[j], values: byPct ? v.retention.pct : v.retention.time }));
    const vlines = withCurve.filter(({ v }) => v.pitch_time > 0 && v.pitch_time < v.duration)
      .map(({ v, j }) => ({ i: byPct ? Math.round((v.pitch_time / v.duration) * 200) : Math.round(v.pitch_time / d.grid.step), color: COLORS[j] }));
    // rótulos do eixo X em pontos redondos: 0%, 10%, 20%… ou 0:00, 5:00, 10:00…
    const xTicks = (maxN) => {
      if (byPct) { const every = [5, 10, 20, 25, 50].find((p) => 100 / p + 1 <= maxN) || 50; const out = []; for (let p = 0; p <= 100; p += every) out.push(p * 2); return out; }
      const every = [30, 60, 120, 300, 600, 900, 1200, 1800, 3600].find((t) => d.grid.max / t + 1 <= maxN) || 3600;
      const out = []; for (let t = 0; t <= d.grid.max; t += every) out.push(Math.round(t / d.grid.step)); return out;
    };
    lineChart(box, { labels, series, height: 300, gaps: true, vlines, xTicks, format: (x) => `${x < 10 ? dec(x, 1) : Math.round(x)}%`,
      xFormat: (x, tip) => (byPct ? (tip ? `${dec(x, 1)}% do vídeo` : `${Math.round(x)}%`) : clock(x)),
      extra: byPct ? (i) => withCurve.map(({ v, j }) => ({ name: `${LETTERS[j]} nesse ponto`, value: clock((v.duration * labels[i]) / 100) })) : undefined });
  }
  draw();
  const summary = withCurve.map(({ v, j }) => {
    const r = v.retention; const cp = (t) => (r.checkpoints[t] ? `${clock(t)} → ${rate(r.checkpoints[t].rate)}` : null);
    return h('li', null, h('span', { class: 'dot', style: { background: COLORS[j] } }), h('b', null, `${LETTERS[j]}: `),
      [cp(60), cp(300), r.pitch ? `pitch (${clock(r.pitch.t)}) → ${rate(r.pitch.rate)}` : null, r.average_watched ? `média ${clock(r.average_watched)}` : null].filter(Boolean).join(' · '),
      r.drop && r.drop.rate > 0 ? h('span', { class: 'muted' }, ` · maior queda: ${clock(r.drop.from)}–${clock(r.drop.to)} (−${dec(r.drop.rate * 100, 1)} pts)`) : null);
  });
  const failed = vids.filter((v) => !v.retention.ok).map((v) => h('li', { class: 'neg' }, `${LETTERS[vids.indexOf(v)]}: ${v.retention.error}`));
  root.append(card('Retenção comparada', { sub: 'de quem deu play, quantos ainda assistiam · tracejado: o pitch de cada vídeo', tools: axisSeg }, holder,
    h('div', { style: { marginTop: '8px' } }, legend(withCurve.map(({ v, j }) => ({ name: `${LETTERS[j]} · ${short(videoLabel(v), 46)}`, color: COLORS[j] })))),
    h('ul', { class: 'vsum' }, ...summary, ...failed),
    h('p', { class: 'small muted', style: { marginBottom: 0 } }, 'As linhas tracejadas marcam o pitch de cada vídeo. Uma queda sugere um trecho para revisar; diferenças de público e de período também afetam a retenção.')));

  root.append(salesPanel(d.sales, vids));

  // ---- métricas lado a lado ----
  const anyRet = withCurve.length > 0;
  const anyMoney = vids.some((v) => v.money);
  const ROWS = [
    { group: 'Na página' },
    { label: 'Visitantes', get: (v) => v.visitors, fmt: int, hint: 'Pessoas diferentes que abriram a página com o vídeo.' },
    { label: 'Plays únicos', get: (v) => v.players, fmt: int, hint: 'Plays únicos do VTurb somados por dia no período selecionado. É o denominador da taxa de conversão.' },
    { label: 'Deram play', get: (v) => v.play_rate, fmt: rate, better: 'up', diff: 'pts', vs: 'play_rate', hint: 'De quem abriu a página, quantos começaram o vídeo.' },
    { label: 'Chegam ao pitch', get: (v) => v.pitch_rate, fmt: rate, better: 'up', diff: 'pts', vs: 'pitch_rate', hint: 'De quem deu play, quantos assistiram até a oferta (o pitch configurado no VTurb).' },
    { label: 'Clicam no botão', sub: 'de quem viu a oferta', get: (v) => v.pitch_click_rate, fmt: rate, better: 'up', diff: 'pts', vs: 'pitch_click_rate', hint: 'De quem chegou à oferta, quantos clicaram no botão de compra.' },
    { label: 'Clicam no botão', sub: 'de quem abriu a página', get: (v) => v.click_rate, fmt: (x) => pct(x, 2), better: 'up', diff: 'pts', vs: 'click_rate', hint: 'O funil inteiro da página: de quem abriu, quantos clicaram no botão.' },
    { label: 'Tempo médio assistido', get: (v) => (v.retention.ok && v.retention.average_watched ? v.retention.average_watched : null), fmt: (x, v) => `${clock(x)}${fin(v.retention.average_pct) ? ` · ${pct(v.retention.average_pct, 0)}` : ''}`, better: 'up', diff: 'rel', hint: 'Quanto, em média, quem deu play assistiu (e quanto isso é do vídeo).' },
    { label: 'Duração · pitch em', text: (v) => `${clock(v.duration)} · ${v.pitch_time ? clock(v.pitch_time) : 'sem pitch'}` },
    ...(anyRet ? [
      { group: 'Retenção — de quem deu play, quantos ainda assistiam' },
      ...d.checkpoints.filter((t) => vids.some((v) => v.retention.ok && v.retention.checkpoints[t])).map((t) => ({
        label: `Em ${clock(t)}`, get: (v) => (v.retention.ok && v.retention.checkpoints[t] ? v.retention.checkpoints[t].rate : null), fmt: rate, better: 'up', diff: 'pts', vs: `ret_${t}` })),
      { label: 'No pitch', sub: 'cada um no seu', get: (v) => (v.retention.ok && v.retention.pitch ? v.retention.pitch.rate : null), fmt: (x, v) => `${rate(x)} · ${clock(v.retention.pitch.t)}`, better: 'up', diff: 'pts', vs: 'ret_pitch' },
      { label: 'Maior queda num minuto', sub: 'depois do 1º minuto', text: (v) => (v.retention.ok && v.retention.drop && v.retention.drop.rate > 0 ? `${clock(v.retention.drop.from)}–${clock(v.retention.drop.to)} · −${dec(v.retention.drop.rate * 100, 1)} pts` : '—'), hint: 'O minuto em que o vídeo perde mais gente: o trecho do roteiro para rever primeiro.' },
    ] : []),
    ...(anyMoney ? [
      { group: 'Resultado — vendas identificadas e custos estimados' },
      { label: 'Gasto estimado', get: (v) => (v.money ? v.money.spend : null), fmt: m, hint: 'O gasto de cada campanha, dia a dia, vai para o vídeo que recebeu as visitas dela (repartido quando foi para mais de um).' },
      { label: 'Custo por visitante', get: (v) => (v.money ? v.money.cost_per_visitor : null), fmt: m2, better: 'down', diff: 'rel' },
      { label: 'Custo por pessoa no pitch', get: (v) => (v.money ? v.money.cost_per_pitch : null), fmt: m2, better: 'down', diff: 'rel', hint: 'Gasto ÷ pessoas que assistiram até a oferta.' },
      { label: 'Custo por clique no botão', get: (v) => (v.money ? v.money.cost_per_click : null), fmt: m2, better: 'down', diff: 'rel', hint: 'Gasto ÷ pessoas que clicaram no botão de compra. Num teste A/B, é o sinal de custo que chega antes das vendas.' },
      { label: 'Vendas identificadas', get: (v) => v.money.purchases, fmt: int, hint: 'Compras com o ID deste player na chave sub12 do RedTrack. Não inclui vendas sem chave válida nem usa proporção de cliques.' },
      { label: 'Taxa de conversão da VSL', sub: 'vendas ÷ plays únicos', get: (v) => v.money.conversion_rate, fmt: (x) => pct(x, 2), hint: 'Vendas identificadas no RedTrack ÷ plays únicos do VTurb × 100. Ambos no período selecionado; sem plays, não há taxa.' },
      { label: 'Receita identificada', get: (v) => v.money.revenue, fmt: m2, hint: 'Soma do payout das compras identificadas no RedTrack, em USD. Não é o valor bruto do checkout.' },
      { label: 'CPA estimado', get: (v) => v.money.cpa, fmt: m, hint: 'Gasto estimado dividido pelas compras identificadas. Vendas sem VSL podem deixar o CPA incompleto.' },
      { label: 'ROAS estimado', get: (v) => v.money.roas, fmt: roas, hint: 'Receita identificada dividida pelo gasto estimado. Não inclui receita sem VSL identificada.' },
      { label: 'Tráfego só deste vídeo', get: (v) => v.money.exclusive_share, fmt: (x) => pct(x, 0), hint: 'Parte das visitas de campanhas que enviaram tráfego só a este vídeo no dia. Afeta o rateio do gasto; a venda continua identificada pela chave.' },
    ] : []),
    { label: 'Vendas registradas no VTurb', get: (v) => v.conversions, fmt: int, hint: 'Contagem independente do VTurb. Zero aqui não apaga as compras identificadas no RedTrack; as plataformas podem usar datas e critérios diferentes.' },
  ];
  for (const r of ROWS) {
    if (!r.get || !r.better) continue;
    const vals = vids.map((v) => r.get(v));
    const okv = vals.filter(fin);
    if (okv.length < 2 || okv.every((x) => x === okv[0])) continue;
    const best = r.better === 'up' ? Math.max(...okv) : Math.min(...okv);
    r.best = vals.indexOf(best);
  }
  const cell = (r, j) => {
    if (r.group) return '';
    const v = vids[j];
    if (r.text) return r.text(v);
    const x = r.get(v);
    if (!fin(x)) return '—';
    const main = h('span', { class: r.best === j ? 'best' : null }, r.fmt(x, v));
    if (j === 0 || !r.diff) return main;
    const bx = r.get(vids[0]);
    if (!fin(bx) || (r.diff === 'rel' && !bx)) return main;
    const dv = r.diff === 'pts' ? (x - bx) * 100 : ((x - bx) / Math.abs(bx)) * 100;
    const flag = r.vs && v.vs ? v.vs[r.vs] : '';
    const good = r.better === 'down' ? dv < 0 : dv > 0;
    const txt = `${dv > 0 ? '+' : dv < 0 ? '−' : '±'}${dec(Math.abs(dv), Math.abs(dv) < 10 ? 1 : 0)}${r.diff === 'pts' ? ' pts' : '%'}${flag === 'acima' ? ' ▲' : flag === 'abaixo' ? ' ▼' : ''}`;
    return h('span', null, main, h('span', { class: `delta ${flag ? (good ? 'pos' : 'neg') : 'muted'}`, title: flag ? 'Diferença contra a base (A) que dificilmente é acaso' : 'Diferença contra a base (A) — ainda pode ser acaso' }, txt));
  };
  const columns = [
    { key: 'label', label: 'Métrica', align: 'l', class: 'name', pin: true, sortable: false,
      render: (r) => (r.group ? h('span', null, r.group) : h('span', { title: r.hint || null }, r.label, r.sub ? h('span', { class: 'sub' }, r.sub) : null)) },
    ...vids.map((v, j) => ({ key: `v${j}`, sortable: false, title: `${v.name}${v.product ? ` · ${v.product}` : ''}`,
      label: h('span', { class: 'vhead' }, h('span', { class: 'vt' }, h('span', { class: 'dot', style: { background: COLORS[j] } }), `${LETTERS[j]} · ${short(videoLabel(v), 30)}`), h('span', { class: 'sub' }, `${v.product || 'sem produto'} · ${days(v)}`)),
      render: (r) => cell(r, j) })),
  ];
  const foot = [
    '▲ ▼: diferença contra a base (A) que dificilmente é acaso (teste de proporções, 95%). Sem a seta, a diferença ainda pode ser sorte.',
    anyMoney ? ' Vendas: chave de cada compra no RedTrack. Gasto: estimado pelas visitas das campanhas. Volume de vendas sozinho não define o melhor vídeo.' : '',
  ].join('');
  root.append(card('Métricas lado a lado', { sub: 'em negrito, o melhor de cada linha', flush: true },
    dataTable({ rows: ROWS, columns, rowClass: (r) => (r.group ? 'group' : '') }),
    h('p', { class: 'small muted', style: { padding: '0 16px 12px', margin: '8px 0 0' } }, foot)));
}
