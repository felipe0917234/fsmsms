// Biblioteca de criativos e cruzamentos.
//   Biblioteca   uma linha por criativo (código-base, somando versões e ganchos): a ficha que você preenche
//                (ângulo, gancho, formato, editor, origem, situação) e o desempenho do período escolhido.
//   Cruzamento   duas dimensões do relatório lado a lado (criativo × estrutura, estrutura × lance, página × fase…).
// Os números são os mesmos de Campanhas. Nada aqui altera anúncio.
import { api } from '../api.js';
import { h, card, dataTable, badge, toast, tabs, modal, confirmDialog, icon, field } from '../ui.js';
import { money, int, roas, pct, dateBr } from '../format.js';
import { cell, choice, datalist } from '../sheet.js';

let tab = 'library';
let query = '';
let statusView = 'all';
const sort = { key: 'spend', dir: 'desc' };
const cross = { rows: 'creative', cols: 'structure', metric: 'roas', min: 50, creative: '' };

const DIMS = { creative: 'Criativo', structure: 'Estrutura', bid_tag: 'Lance (do nome)', strategy: 'Estratégia', phase: 'Fase', page: 'Página', account: 'Conta', product: 'Produto', geo: 'País',
  angle: 'Ângulo', creative_type: 'Tipo de criativo', targeting: 'Segmentação do conjunto', creative_version: 'Versão do criativo', launched: 'Dia do lançamento', offer: 'Oferta' };
const METRICS = { roas: 'ROAS', profit: 'Resultado', spend: 'Gasto', purchases: 'Compras', cpa: 'CPA' };
const derive = (g) => ({ ...g, profit: g.revenue - g.spend, roas: g.spend > 0 ? g.revenue / g.spend : null, cpa: g.purchases > 0 ? g.spend / g.purchases : null });

export async function render(root, { rangeParams, refresh }) {
  root.append(tabs([{ id: 'library', label: 'Biblioteca' }, { id: 'cross', label: 'Cruzamento' }], tab, (id) => { if (tab !== id) { tab = id; refresh(); } }));
  if (tab === 'cross') return renderCross(root, { rangeParams, refresh });

  const d = await api.get('/api/creatives', rangeParams());
  const cur = d.currency; const m = (v, dg) => money(v, cur, dg);
  const tile = (label, value, foot) => h('div', { class: 'tile' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'foot' }, foot));
  root.append(h('div', { class: 'kpis' },
    tile('Criativos no período', int(d.counts.with_traffic), `com tráfego de ${dateBr(d.from)} a ${dateBr(d.to)}`),
    tile('Com ficha', `${int(d.counts.registered)} de ${int(d.counts.total)}`, `${int(d.counts.with_angle)} com ângulo informado`),
    tile('Nome no padrão', `${int(d.counts.standard)} de ${int(d.counts.total)}`, 'código como PH-IMG05: versões e ganchos somam nele'),
    tile('Resultado dos criativos', h('span', { class: d.total.profit >= 0 ? 'pos' : 'neg' }, m(d.total.profit, 0)), `gasto ${m(d.total.spend, 0)} · ROAS ${roas(d.total.roas)}`)));

  if (d.angles.length > 1 || (d.angles[0] && d.angles[0].angle !== '(sem ângulo)')) root.append(card('Por ângulo', { flush: true, sub: 'soma dos criativos de cada ângulo no período' }, dataTable({
    rows: d.angles, sort: { key: 'spend', dir: 'desc' }, tight: true, columns: [
      { key: 'angle', label: 'Ângulo', align: 'l', class: 'name' }, { key: 'creatives', label: 'Criativos', render: (r) => int(r.creatives) },
      { key: 'spend', label: 'Gasto', render: (r) => m(r.spend) }, { key: 'revenue', label: 'Comissão', render: (r) => m(r.revenue) },
      { key: 'profit', label: 'Resultado', render: (r) => h('span', { class: r.profit >= 0 ? 'pos' : 'neg' }, m(r.profit)) },
      { key: 'roas', label: 'ROAS', render: (r) => roas(r.roas) }, { key: 'purchases', label: 'Compras', render: (r) => int(r.purchases) }, { key: 'cpa', label: 'CPA', render: (r) => m(r.cpa) }] })));

  const search = h('input', { type: 'search', placeholder: 'Buscar criativo, ângulo, editor…', value: query, 'aria-label': 'Buscar na biblioteca', style: { flex: '1 1 220px', maxWidth: '340px' },
    onkeydown: (e) => { if (e.key === 'Enter') { query = search.value.trim().toLowerCase(); refresh(); } }, onsearch: () => { query = search.value.trim().toLowerCase(); refresh(); } });
  const add = h('button', { class: 'btn sm primary', onclick: async () => {
    const f = { code: '', angle: '' };
    const ok = await modal({ title: 'Adicionar criativo', body: h('div', { class: 'grid cols-2' },
      field('Código do criativo', h('input', { type: 'text', placeholder: 'PH-IMG12', oninput: (e) => { f.code = e.target.value; } }), 'produto, tipo e número; a versão não entra'),
      field('Ângulo', h('input', { type: 'text', placeholder: 'ex.: mecanismo, prova social', list: 'lib-angles', oninput: (e) => { f.angle = e.target.value; } }))),
    actions: [{ label: 'Cancelar', value: false, class: 'ghost' }, { label: 'Adicionar', class: 'primary', onclick: async () => {
      try { await api.post('/api/creatives', { code: f.code, patch: { angle: f.angle, status: 'Testando' } }); return true; } catch (e) { toast(e.message, { error: true }); return false; } } }] });
    if (ok) { toast('Criativo adicionado à biblioteca.'); refresh(); }
  } }, icon('plus', 14), 'Adicionar criativo');
  root.append(datalist('lib-angles', d.vocabulary.angles), datalist('lib-formats', [...new Set(['1:1', '4:5', '9:16', '16:9', ...d.vocabulary.formats])]), datalist('lib-editors', d.vocabulary.editors),
    datalist('lib-codes', d.creatives.map((c) => c.code)));
  root.append(h('div', { class: 'toolbar sheet-tools' }, search,
    h('select', { 'aria-label': 'Situação', onchange: (e) => { statusView = e.target.value; refresh(); } }, [['all', 'Todas as situações'], ['none', 'Sem ficha'], ...d.statuses.map((s) => [s, s])].map(([v, l]) => h('option', { value: v, selected: v === statusView }, l))),
    h('span', { class: 'spacer' }), add));

  const save = (c, patch) => api.post('/api/creatives', { code: c.code, patch }).then((r) => { Object.assign(c, r.creative, { registered: true }); return r.creative; });
  const txt = (key, label, opts = {}) => ({ key, label, align: 'l', class: opts.wrap ? 'wrap' : '', sortable: !opts.wrap, render: (c) => cell(c[key], { save: (v) => save(c, { [key]: v }).then((r) => r[key]), label: `${label.toLowerCase()} de ${c.code}`, width: opts.width || '120px', list: opts.list, display: opts.display }) });
  const p = (c, k) => (c.perf ? c.perf[k] : null);
  const rows = d.creatives.filter((c) => (statusView === 'all' || (statusView === 'none' ? !c.registered : c.status === statusView))
    && (!query || [c.code, c.angle, c.hook, c.editor, c.format, c.origin, c.note, c.status].some((v) => String(v || '').toLowerCase().includes(query))));
  root.append(card('Planilha de criativos', { flush: true, sub: 'clique numa célula para preencher a ficha · desempenho do período escolhido no topo' }, dataTable({
    rows, sort, sticky: true, maxHeight: '72vh', emptyText: query ? 'Nada encontrado nesta busca.' : 'Nenhum criativo neste filtro.',
    columns: [
      { key: 'code', label: 'Criativo', align: 'l', class: 'name', pin: true, render: (c) => h('span', null, c.code, h('span', { class: 'sub' }, [c.type ? { IMG: 'imagem', VID: 'vídeo', CAR: 'carrossel' }[c.type] : 'nome antigo', c.registered ? null : 'sem ficha'].filter(Boolean).join(' · '))) },
      txt('angle', 'Ângulo', { list: 'lib-angles', width: '130px' }), txt('hook', 'Gancho', { width: '170px' }),
      { key: 'status', label: 'Situação', align: 'l', render: (c) => choice(c.status, d.statuses, (v) => save(c, { status: v }), { label: `situação de ${c.code}` }) },
      { key: 'spend', label: 'Gasto', value: (c) => p(c, 'spend'), render: (c) => (c.perf ? m(c.perf.spend) : '—') },
      { key: 'revenue', label: 'Comissão', value: (c) => p(c, 'revenue'), render: (c) => (c.perf ? m(c.perf.revenue) : '—') },
      { key: 'profit', label: 'Resultado', value: (c) => p(c, 'profit'), render: (c) => (c.perf ? h('span', { class: c.perf.profit >= 0 ? 'pos' : 'neg' }, m(c.perf.profit)) : '—') },
      { key: 'roas', label: 'ROAS', value: (c) => p(c, 'roas'), render: (c) => (c.perf ? roas(c.perf.roas) : '—') },
      { key: 'purchases', label: 'Compras', value: (c) => p(c, 'purchases'), render: (c) => (c.perf ? int(c.perf.purchases) : '—') },
      { key: 'cpa', label: 'CPA', value: (c) => p(c, 'cpa'), render: (c) => (c.perf ? m(c.perf.cpa) : '—') },
      { key: 'ctr', label: 'CTR (link)', value: (c) => (c.fb ? c.fb.ctr : null), render: (c) => (c.fb && c.fb.ctr != null ? pct(c.fb.ctr, 2) : '—'), title: 'Cliques no link ÷ impressões, lido da Meta.' },
      { key: 'cpm', label: 'CPM', value: (c) => (c.fb ? c.fb.cpm : null), render: (c) => (c.fb && c.fb.cpm != null ? money(c.fb.cpm, 'USD') : '—'), title: 'Custo por mil impressões, lido da Meta.' },
      { key: 'rejected', label: 'Rejeitados', value: (c) => c.rejected, render: (c) => (c.ads ? h('span', { class: c.rejected ? 'neg' : '' }, `${int(c.rejected)} de ${int(c.ads)}`) : '—'), title: 'Anúncios deste criativo que a Meta rejeitou, do total de anúncios lidos (tela Rejeições).' },
      { key: 'where', label: 'Onde rodou', align: 'l', sortable: false, render: (c) => (c.perf ? h('button', { class: 'btn sm ghost', title: 'Abre o cruzamento deste criativo por estrutura e conta', onclick: () => { Object.assign(cross, { creative: c.code, rows: 'structure', cols: 'account', min: 0 }); tab = 'cross'; refresh(); } }, 'Por estrutura') : '—') },
      txt('format', 'Formato', { list: 'lib-formats', width: '80px' }), txt('editor', 'Editor', { list: 'lib-editors' }), txt('origin', 'Nasceu de', { list: 'lib-codes' }),
      txt('created_on', 'Criado em', { width: '110px', display: dateBr }),
      { key: 'link', label: 'Arquivo', align: 'l', sortable: false, render: (c) => h('div', { class: 'row', style: { gap: '6px', flexWrap: 'nowrap' } }, cell(c.link, { save: (v) => save(c, { link: v }).then((r) => r.link), label: `link de ${c.code}`, placeholder: 'colar link', width: '120px', display: () => 'link salvo' }),
        c.link ? h('a', { class: 'btn sm ghost', href: c.link, target: '_blank', rel: 'noopener noreferrer' }, 'Abrir') : null) },
      txt('note', 'Observações', { wrap: true, width: '220px' }),
      { key: 'del', label: '', sortable: false, render: (c) => (c.registered ? h('button', { class: 'btn sm ghost icon-only', title: 'Apagar a ficha (o desempenho continua aparecendo)', 'aria-label': `Apagar a ficha de ${c.code}`, onclick: async () => {
        if (!(await confirmDialog('Apagar ficha', `A ficha de ${c.code} (ângulo, gancho, situação…) é apagada. O desempenho continua nos relatórios.`, 'Apagar', true))) return;
        try { await api.post('/api/creatives/delete', { code: c.code }); toast('Ficha apagada.'); refresh(); } catch (e) { toast(e.message, { error: true }); } } }, icon('trash', 14)) : null) },
    ],
  })));
  root.append(h('div', { class: 'small muted' }, 'Gasto, comissão e compras de cada criativo são os mesmos da aba Criativos em Campanhas (o gasto é a divisão do total oficial da campanha entre os anúncios). Ângulo, gancho, formato, editor e situação são informados aqui e ficam só no painel. O ângulo vira uma aba em Campanhas e uma opção no Cruzamento.'));
}

async function renderCross(root, { rangeParams, refresh }) {
  const sel = (key, options, label) => h('label', { class: 'field', style: { minWidth: '170px' } }, label, h('select', { onchange: (e) => { cross[key] = e.target.value; if (cross.rows === cross.cols) cross[key === 'rows' ? 'cols' : 'rows'] = Object.keys(DIMS).find((k) => k !== cross[key]); refresh(); } },
    Object.entries(options).map(([v, l]) => h('option', { value: v, selected: v === cross[key] }, l))));
  const min = h('input', { type: 'number', min: '0', step: '10', value: String(cross.min), style: { width: '110px' }, onchange: () => { cross.min = Math.max(0, Number(min.value) || 0); refresh(); } });
  root.append(h('div', { class: 'toolbar sheet-tools', style: { alignItems: 'flex-end' } }, sel('rows', DIMS, 'Linhas'), sel('cols', DIMS, 'Colunas'), sel('metric', METRICS, 'Número mostrado'),
    h('label', { class: 'field' }, 'Gasto mínimo da célula', min),
    cross.creative ? h('button', { class: 'btn sm', title: 'Tirar o filtro de criativo', onclick: () => { cross.creative = ''; refresh(); } }, `Criativo: ${cross.creative}`, icon('x', 13)) : null));
  let d;
  try { d = await api.get('/api/cross', rangeParams({ rows: cross.rows, cols: cross.cols, ...(cross.creative ? { creative: cross.creative } : {}) })); }
  catch (e) { root.append(h('div', { class: 'note warn' }, e.message)); return; }
  const cur = d.currency; const fmt = { roas: (c) => roas(c.roas), profit: (c) => money(c.profit, cur, 0), spend: (c) => money(c.spend, cur, 0), purchases: (c) => int(c.purchases), cpa: (c) => (c.cpa == null ? '—' : money(c.cpa, cur, 0)) }[cross.metric];
  const sumInto = (map, key, c) => { const g = map.get(key) || { label: key, spend: 0, revenue: 0, purchases: 0 }; g.spend += c.spend; g.revenue += c.revenue; g.purchases += c.purchases; map.set(key, g); };
  const rowsMap = new Map(); const colsMap = new Map(); const grid = new Map();
  for (const c of d.cells) { sumInto(rowsMap, c.row, c); sumInto(colsMap, c.col, c); grid.set(`${c.row}\u0001${c.col}`, c); }
  const MAXC = 14; const MAXR = 80;
  const live = (g) => g.spend > 0.005 || g.purchases > 0;
  const allCols = [...colsMap.values()].filter(live).map(derive).sort((a, b) => b.spend - a.spend); const allRows = [...rowsMap.values()].filter(live).map(derive).sort((a, b) => b.spend - a.spend);
  const cols = allCols.slice(0, MAXC); const rows = allRows.slice(0, MAXR);
  if (!rows.length) { root.append(card(`${DIMS[cross.rows]} × ${DIMS[cross.cols]}`, {}, h('div', { class: 'empty' }, 'Nada para cruzar neste período.'))); return; }
  const tone = (c) => (c.spend < cross.min || c.roas == null ? '' : c.roas >= 1.3 ? ' x-good' : c.roas >= 1 ? ' x-ok' : ' x-bad');
  const td = (c, strong) => (c && (c.spend > 0 || c.purchases > 0)
    ? h('td', { class: `num xcell${tone(c)}${c.spend < cross.min ? ' x-thin' : ''}`, title: `Gasto ${money(c.spend, cur)} · comissão ${money(c.revenue, cur)} · resultado ${money(c.profit, cur)} · ROAS ${roas(c.roas)} · ${int(c.purchases)} compra(s)` },
      h(strong ? 'b' : 'span', null, fmt(c)), h('span', { class: 'sub' }, cross.metric === 'spend' ? `${int(c.purchases)} compra(s)` : `${money(c.spend, cur, 0)} · ${int(c.purchases)} c.`))
    : h('td', { class: 'num muted' }, '·'));
  const table = h('table', { class: 'data tight xtab' },
    h('thead', null, h('tr', null, h('th', { class: 'l pin pin-last', scope: 'col' }, `${DIMS[cross.rows]} \\ ${DIMS[cross.cols]}`), cols.map((c) => h('th', { scope: 'col', title: c.label }, c.label)), h('th', { scope: 'col' }, 'Total'))),
    h('tbody', null, rows.map((r) => h('tr', null, h('td', { class: 'l name pin pin-last', title: r.label }, r.label), cols.map((c) => td(grid.get(`${r.label}\u0001${c.label}`))), td(r, true)))),
    h('tfoot', null, h('tr', null, h('td', { class: 'l pin pin-last' }, 'Total'), cols.map((c) => td(c, true)), td(derive({ spend: d.total.spend, revenue: d.total.revenue, purchases: d.total.purchases }), true))));
  root.append(card(`${DIMS[cross.rows]} × ${DIMS[cross.cols]}`, { flush: true, sub: `${METRICS[cross.metric]} em cada célula, com gasto e compras embaixo · ${dateBr(d.from)} a ${dateBr(d.to)}` }, h('div', { class: 'table-wrap sticky', style: { maxHeight: '72vh' } }, table)));
  const notes = ['Verde: ROAS de 1,30 para cima. Amarelo: entre 1,00 e 1,30. Vermelho: abaixo de 1,00. Células com gasto abaixo do mínimo ficam sem cor e apagadas: pouca amostra não prova nada.'];
  if (allCols.length > MAXC) notes.push(`Mostrando as ${MAXC} colunas de maior gasto, de ${allCols.length}; o total da linha soma todas.`);
  if (allRows.length > MAXR) notes.push(`Mostrando as ${MAXR} linhas de maior gasto, de ${allRows.length}.`);
  notes.push('Os números são os mesmos de Campanhas, só agrupados por duas dimensões. Quando uma delas é de anúncio (criativo, ângulo, segmentação), o gasto é a divisão do total da campanha entre os anúncios.');
  root.append(h('div', { class: 'small muted' }, notes.join(' ')));
}
