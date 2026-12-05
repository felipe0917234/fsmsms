// Campanhas e criativos: a tabela de desempenho agrupada como você quiser (cabeçalho e nome sempre à vista),
// detalhamento campanha → conjunto → anúncio, pausar/ativar pelo DirectAds e o raio-x de campanhas selecionadas.
import { api, qs } from '../api.js';
import { h, card, dataTable, tabs, badge, toast, confirmDialog, downloadLink, tile, icon, empty, modal } from '../ui.js';
import { money, moneyCompact, int, pct, roas, dateShort, dateLong, dateBr } from '../format.js';
import { lineChart, columnChart, funnel, legend, barList, shareBar, heatStrip } from '../charts.js';
import { illoSelect } from '../illustrations.js';
import { store, isPhone, toTop, comparisonRange } from '../app.js';
import { tableTopScroll } from '../table-scroll.js';
import { openMetaHistory } from '../meta-controls.js';
import { metaEditableCell, hasMetaBatch, openLastMetaBatch } from '../meta-inline.js';
import { pauseSelected, hasCampaignPause, openLastCampaignPause } from '../campaign-pause.js';
import { duplicateCampaigns } from '../campaign-duplicate.js';
import { openRules } from '../campaign-rules.js';
import { bidSelected } from '../bid-many.js';

const DIMS = [
  { id: 'meta_campaign', label: 'Campanhas' }, { id: 'adset', label: 'Conjuntos' }, { id: 'ad', label: 'Anúncios' }, { id: 'creative', label: 'Criativos' }, { id: 'creative_version', label: 'Versões' },
  { id: 'product', label: 'Produtos' }, { id: 'offer', label: 'Ofertas' }, { id: 'account', label: 'Contas' }, { id: 'strategy', label: 'Estratégias' },
  { id: 'structure', label: 'Estruturas' }, { id: 'geo', label: 'Países' }, { id: 'creative_type', label: 'Tipos de criativo' }, { id: 'launched', label: 'Lançamentos' },
  { id: 'phase', label: 'Fases' }, { id: 'page', label: 'Páginas' }, { id: 'bid_tag', label: 'Lances' }, { id: 'targeting', label: 'Segmentações' }, { id: 'angle', label: 'Ângulos' },
  { id: 'rt_campaign', label: 'Campanhas RedTrack' }, { id: 'source', label: 'Fontes' }, { id: 'date', label: 'Dias' },
];
const HELP = {
  creative: 'Soma o mesmo criativo (nome do anúncio) em todas as campanhas — mostra quais criativos realmente pagam. Nomes no padrão novo (PH-IMG05-V2) somam as versões no código do criativo (PH-IMG05).',
  creative_version: 'Cada nome de anúncio separado: compara as versões (V1, V2…) de um mesmo criativo.',
  geo: 'País escrito no nome da campanha, como USA ou USA+CA.',
  phase: 'Fase escrita no nome da campanha: Teste, Validação ou Escala. Campanhas antigas ficam em "(não identificada)".',
  page: 'Código da página ou VSL escrito no nome da campanha, como ML02.',
  bid_tag: 'Estratégia com o lance inicial escrito no nome da campanha, como BIDCAP180. É o lance de lançamento: o lance atual de cada conjunto continua na coluna Limite de lance.',
  targeting: 'Segmentação escrita no nome do conjunto (CJ03-BROAD-T-45+-AUTO vira BROAD-T-45+-AUTO): soma conjuntos iguais de todas as campanhas.',
  angle: 'Ângulo de cada criativo, cadastrado na biblioteca de criativos. Criativo sem ficha fica em "(sem ângulo)".',
  creative_type: 'Imagem ou vídeo, lido da etiqueta de criativos do nome da campanha.',
  launched: 'Dia em que a campanha foi criada na Meta, no fuso do painel. Clique num dia para ver as campanhas daquele lançamento.',
  account: 'Conta de anúncio lida do DirectAds; quando não há, usa o trecho final do nome da campanha.',
  strategy: 'Lida das tags do nome da campanha: [Produto][Estratégia][Estrutura][Criativo]Conta.',
  structure: 'Lida das tags do nome da campanha, ex.: 1-50-1.',
  product: 'Primeira tag do nome da campanha; sem tag, usa o nome da oferta.',
};
export const createCampaignView = () => ({ dim: 'meta_campaign', filters: {}, crumbs: [], q: '', status: 'all', cols: 'tudo', mode: 'auto', loaded: false, selected: new Set(), selSets: new Set(), selAds: new Set(), names: new Map(), sort: { key: 'spend', dir: 'desc' }, analyze: null });
const regularView=createCampaignView();
const STATUS = { ACTIVE: ['Ativa', 'good'], PAUSED: ['Pausada', ''], ARCHIVED: ['Arquivada', ''], DELETED: ['Excluída', 'bad'], WITH_ISSUES: ['Com problema', 'bad'], UNKNOWN: ['Sem confirmação', 'warn'], ACCOUNT_BLOCKED: ['Pausada pela conta', 'warn'], ADS_REJECTED: ['Anúncios rejeitados', 'bad'], IN_PROCESS: ['Em processamento', 'info'] };
// Conjuntos e anúncios: o que a Meta diz que está acontecendo com cada um.
const SUB = { ACTIVE: ['Ativo', 'good'], PAUSED: ['Pausado', ''], CAMPAIGN_PAUSED: ['Campanha pausada', ''], ADSET_PAUSED: ['Conjunto pausado', ''], DISAPPROVED: ['Rejeitado', 'bad'], WITH_ISSUES: ['Com problema', 'bad'], PENDING_REVIEW: ['Em análise', 'info'],
  IN_PROCESS: ['Em processamento', 'info'], PENDING_BILLING_INFO: ['Pagamento pendente', 'warn'], ARCHIVED: ['Arquivado', ''], DELETED: ['Excluído', 'bad'], PREAPPROVED: ['Pré-aprovado', 'info'] };
const NOUN = { campaign: ['campanha', 'campanhas'], adset: ['conjunto', 'conjuntos'], ad: ['anúncio', 'anúncios'] };
/** Abas de dentro: mostram só o que pertence às campanhas (e aos conjuntos) marcados, como no Gerenciador da Meta. */
const INNER = ['adset', 'ad', 'creative', 'creative_version'];
const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];
// Entrega dentro da Meta (linha.fb): soma das linhas visíveis e taxas calculadas só com números da Meta.
const FB_KEYS = ['spend', 'impressions', 'clicks', 'link_clicks', 'lpv'];
function fbSum(list) {
  const s = Object.fromEntries(FB_KEYS.map((k) => [k, 0])); let any = false;
  for (const r of list) if (r.fb) { any = true; for (const k of FB_KEYS) s[k] += r.fb[k] || 0; }
  if (!any) return null;
  const div = (a, b) => (b > 0 ? a / b : null);
  return { ...s, cpm: div(s.spend * 1000, s.impressions), ctr: div(s.link_clicks, s.impressions), ctr_all: div(s.clicks, s.impressions), cpc: div(s.spend, s.link_clicks), cpc_all: div(s.spend, s.clicks), cost_per_lpv: div(s.spend, s.lpv), connect: div(s.lpv, s.link_clicks) };
}
const VERDICT = { escalar: 'good', lucrativo: 'good', promissor: 'info', empate: '', observar: '', atencao: 'warn', cortar: 'bad', novo: '' };
/** ROAS em pílula: verde a partir da meta, amarelo no zero a zero, vermelho no prejuízo. */
const roasPill = (v) => (v === null || v === undefined ? h('span', { class: 'muted' }, '—') : h('span', { class: `pillnum ${v >= 1.3 ? 'good' : v >= 1 ? 'warn' : 'bad'}` }, roas(v)));
const selectable = (r) => (r.platform === 'meta' && r.rt_campaign_id && !String(r.rt_campaign_id).startsWith('none:') ? String(r.rt_campaign_id) : null);
/** Linha no lucro, no prejuízo ou parada: é o que pinta a faixa lateral da linha (tabela) e do cartão. */
const weekday = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', timeZone: 'UTC' });
/** Na lista por dias a linha é uma data: mostra no formato do painel, com o dia da semana. */
const dayText = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${dateBr(iso)} · ${weekday.format(new Date(`${iso}T12:00:00Z`)).replace('.', '')}` : iso);
/** Etiquetas do nome da campanha que viram filtro ao clicar numa linha. */
const TAG_KIND = { product: 'Produto', account: 'Conta', strategy: 'Estratégia', structure: 'Estrutura', geo: 'País', creative_type: 'Tipo de criativo', launched: 'Lançamento', phase: 'Fase', page: 'Página', bid_tag: 'Lance' };
const tone = (r) => (!(r.spend > 0.005) && !(r.revenue > 0.005) ? 'idle' : r.profit >= 0 ? 'win' : 'loss');
/** Mesma ordenação da tabela, para a lista em cartões (vazios sempre no fim). */
function sortRows(list, col, dir) {
  const val = (r) => (col.value ? col.value(r) : r[col.key]); const d = dir === 'asc' ? 1 : -1;
  return list.slice().sort((a, b) => {
    const x = val(a); const y = val(b);
    const nx = x === null || x === undefined || x === ''; const ny = y === null || y === undefined || y === '';
    if (nx && ny) return 0; if (nx) return 1; if (ny) return -1;
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * d;
    return String(x).localeCompare(String(y), 'pt-BR', { numeric: true }) * d;
  });
}

export async function render(root, ctx, view=regularView) {
  if (view.analyze && view.analyze.length) return renderAnalysis(root, ctx,view);
  const key='camp';
  const { rangeParams, refresh } = ctx;
  if (!view.loaded) { // preferências deste aparelho: colunas e formato da lista
    const c = store.get(key+'.cols', isPhone() ? 'resumo' : 'tudo'); const md = store.get(key+'.mode', 'auto');
    view.cols = ['tudo', 'resumo', 'funil', 'meta', 'criativo'].includes(c) ? c : 'tudo'; view.mode = ['auto', 'table', 'cards'].includes(md) ? md : 'auto'; view.loaded = true;
  }
  const phone = isPhone();
  const mode = view.mode === 'auto' ? (phone ? 'cards' : 'table') : view.mode;
  if (view.dim === 'date' && view.sort.key === 'spend') view.sort = { key: 'label', dir: 'desc' };
  if (!view.selSets) { view.selSets = new Set(); view.selAds = new Set(); }
  const scope = {};
  if (INNER.includes(view.dim) && !view.filters.rt_campaign_id && view.selected.size) scope.rt_campaign_ids = [...view.selected].slice(0, 300).join(',');
  if (INNER.includes(view.dim) && view.dim !== 'adset' && !view.filters.rt_adgroup_id && view.selSets.size) scope.rt_adgroup_ids = [...view.selSets].slice(0, 300).join(',');
  const p = rangeParams({ dim: view.dim, ...view.filters, ...scope, q: view.q });
  // Comparação com outro período (como no Gerenciador): uma segunda consulta, com os mesmos filtros e outras datas.
  const cmpRange = view.dim !== 'date' ? comparisonRange() : null;
  // As três leituras saem juntas (antes a lista de fontes só era pedida depois da tabela).
  const [data, prevData, sources, live] = await Promise.all([api.get('/api/breakdown', p),
    cmpRange ? api.get('/api/breakdown', { ...p, from: cmpRange.from, to: cmpRange.to }).catch(() => null) : null,
    api.get('/api/filters'), api.get('/api/campaigns/active-accounts').catch(() => null)]);
  const cur = data.currency; const m = (v) => money(v, cur);
  const prevBy = new Map(((prevData && prevData.rows) || []).map((r) => [String(r.key), r]));
  const prevOf = (r) => prevBy.get(String(r.key)) || null;
  const cmpLabel = cmpRange ? `${dateBr(cmpRange.from)} a ${dateBr(cmpRange.to)}` : '';
  // [tipo, lado bom, formato] — 'pct': variação em %; 'abs': diferença em dinheiro. Lado bom: true = subir é bom, false = subir é ruim, null = neutro.
  const CMP = { spend: ['pct', null, m], revenue: ['pct', true, m], profit: ['abs', true, m], roas: ['pct', true, roas], purchases: ['pct', true, int], cpa: ['pct', false, m],
    clicks: ['pct', null, int], cpc: ['pct', false, m], ic: ['pct', true, int], cpic: ['pct', false, m], payinfo: ['pct', true, int] };
  /** Variação de um número em relação ao período de comparação; null quando não há o que mostrar. */
  const deltaEl = (key, now, before) => {
    if (!prevData || !CMP[key]) return null;
    const [kind, good, fmt] = CMP[key];
    const a = typeof now === 'number' && Number.isFinite(now) ? now : null; const b = typeof before === 'number' && Number.isFinite(before) ? before : null;
    const title = `Em ${cmpLabel}: ${b === null ? 'sem dados' : fmt(b)}`;
    const tiny = (v) => v === null || Math.abs(v) < 0.005;
    if (tiny(a) && tiny(b)) return null;
    if (b === null || (kind === 'pct' && tiny(b))) return h('small', { class: 'cmpd', title }, 'novo');
    if (a === null) return h('small', { class: 'cmpd', title }, '—');
    const diff = a - b;
    if (Math.abs(diff) < 0.005) return h('small', { class: 'cmpd', title }, '= igual');
    const up = diff > 0; const ratio = Math.abs(diff / b);
    const txt = kind === 'abs' ? fmt(Math.abs(diff)) : pct(ratio, ratio < 0.1 ? 1 : 0);
    return h('small', { class: `cmpd${good === null ? '' : up === good ? ' up' : ' down'}`, title }, `${up ? '▲ +' : '▼ −'}${txt}`);
  };
  const withDelta = (node, key, now, before) => { const d = deltaEl(key, now, before); return d ? h('span', { class: 'cmpcell' }, node, d) : node; };
  root.append(h('div', { class: 'row' }, h('label', { class: 'ctl' }, 'Fonte de tráfego', h('select', { 'aria-label': 'Fonte de tráfego', onchange: e => { view.filters.source_id = e.target.value; view.selected.clear(); view.status = 'all'; refresh(); } },
    h('option', { value: '', selected: !view.filters.source_id }, 'Todas as fontes'), sources.sources.map(s => h('option', { value: s.id, selected: view.filters.source_id === s.id }, s.title)))),
    h('a', { class: 'btn sm', href: '#/newsbreak' }, 'NewsBreak · links e resultados')));
  // Campanhas ligadas agora por conta, com filtro por conta (várias) e por tipo de lance. Os filtros valem em todas as abas.
  {
    const picked = new Set(String(view.filters.accounts || '').split('|').filter(Boolean)); const kind = view.filters.bid_kind || '';
    const setAccounts = () => { if (picked.size) view.filters.accounts = [...picked].join('|'); else delete view.filters.accounts; view.selected.clear(); refresh(); };
    const setKind = (k) => { if (k) view.filters.bid_kind = k; else delete view.filters.bid_kind; view.selected.clear(); refresh(); };
    const list = live ? live.accounts.slice() : [];
    for (const name of picked) if (!list.some((a) => a.account === name)) list.push({ account: name, active: 0, bidcap: 0, costcap: 0, other: 0 });
    const n = (a) => (kind ? a[kind] || 0 : a.active);
    const shown = list.filter((a) => n(a) > 0 || picked.has(a.account));
    const tot = live ? (kind ? live.total[kind] || 0 : live.total.active) : 0;
    const kindBtn = (id, label, title) => h('button', { 'aria-pressed': String(kind === id), title, onclick: () => setKind(id) }, label, live ? h('small', null, id ? live.total[id] || 0 : live.total.active) : null);
    root.append(h('div', { class: 'card acc-live' },
      h('div', { class: 'row acc-live-head' },
        h('strong', null, live ? `${tot} ${tot === 1 ? 'campanha ativa' : 'campanhas ativas'} em ${shown.filter((a) => n(a) > 0).length} ${shown.filter((a) => n(a) > 0).length === 1 ? 'conta' : 'contas'}` : 'Campanhas ativas por conta'),
        h('span', { class: 'muted small' }, 'ligadas agora na Meta, mesmo sem gasto no período · clique numa conta para filtrar a lista'),
        h('span', { class: 'spacer' }),
        h('span', { class: 'muted small' }, 'Lance'),
        h('div', { class: 'pills', role: 'group', 'aria-label': 'Tipo de lance' }, kindBtn('', 'Todos', 'Todas as campanhas, qualquer estratégia de lance'), kindBtn('bidcap', 'Bid cap', 'Só campanhas com limite de lance (bid cap), pela estratégia lida da Meta'), kindBtn('costcap', 'Cost cap', 'Só campanhas com meta de custo por resultado (cost cap), pela estratégia lida da Meta')),
        picked.size ? h('button', { class: 'btn sm', onclick: () => { picked.clear(); setAccounts(); } }, `Limpar contas (${picked.size})`) : null),
      shown.length ? h('div', { class: 'pills acc-pills', role: 'group', 'aria-label': 'Contas de anúncio' }, shown.map((a) => h('button', { 'aria-pressed': String(picked.has(a.account)), title: `${a.account}: ${a.active} ativa(s) agora · ${a.bidcap} bid cap · ${a.costcap} cost cap${a.other ? ` · ${a.other} outras` : ''}${a.campaigns && a.campaigns.length ? ' · ' + a.campaigns.join(' · ') : ''}`,
        onclick: () => { if (picked.has(a.account)) picked.delete(a.account); else picked.add(a.account); setAccounts(); } }, a.account, h('small', null, n(a)))))
        : h('div', { class: 'muted small' }, live ? 'Nenhuma campanha ativa agora' + (kind ? ' com esse tipo de lance.' : '.') : 'Não foi possível ler as campanhas ativas agora.')));
  }
  const isCamp = view.dim === 'meta_campaign';
  // Nível da lista: campanhas, conjuntos e anúncios podem ser marcados, pausados e ativados; as outras abas só mostram.
  const level = isCamp ? 'campaign' : view.dim === 'adset' ? 'adset' : view.dim === 'ad' ? 'ad' : null;
  const sub = level === 'adset' || level === 'ad';
  const numeric = (v) => /^\d+$/.test(String(v || ''));
  const pickId = (r) => (isCamp ? selectable(r) : !sub || r.platform !== 'meta' ? null : level === 'adset' ? (numeric(r.rt_adgroup_id) ? String(r.rt_adgroup_id) : null) : numeric(r.rt_ad_id) ? String(r.rt_ad_id) : null);
  const selSet = level === 'adset' ? view.selSets : level === 'ad' ? view.selAds : view.selected;
  // status do conjunto ou do anúncio: o próprio (ligado/pausado, é o que o botão muda) e o que mostrar na coluna
  const ownOf = (r) => (level === 'adset' ? r.adset_status : level === 'ad' ? r.ad_status : null) || '';
  const shownOf = (r) => { const own = ownOf(r); const eff = (level === 'adset' ? r.adset_effective : level === 'ad' ? r.ad_effective : null) || ''; return own === 'PAUSED' ? 'PAUSED' : eff || own; };
  const STMAP = isCamp ? STATUS : SUB;
  for (const r of data.rows) { const id = selectable(r); if (id) view.names.set(id, r.label); }

  const setDim = (id) => { view.dim = id; view.sort = { key: id === 'date' || id === 'launched' ? 'label' : 'spend', dir: 'desc' }; if (!['adset', 'ad', 'creative'].includes(id)) { for (const k of ['rt_adgroup_id']) delete view.filters[k]; view.crumbs = view.crumbs.filter((c) => c.key !== 'rt_adgroup_id'); } refresh(); };
  const search = h('input', { type: 'search', class: 'camp-search', placeholder: 'Buscar por nome…', value: view.q, 'aria-label': 'Buscar', enterKeyHint: 'search', hidden: phone && !view.q,
    onkeydown: (e) => { if (e.key === 'Enter') { view.q = e.target.value.trim(); e.target.blur(); refresh(); } }, onsearch: (e) => { if (e.target.value === '' && view.q) { view.q = ''; refresh(); } } });
  const chips = view.crumbs.map((c) => h('span', { class: 'chip', title: c.label }, h('span', null, `${c.kind}: ${c.label}`),
    h('button', { 'aria-label': `Remover filtro ${c.label}`, onclick: () => { delete view.filters[c.key]; view.crumbs = view.crumbs.filter((x) => x !== c); if (c.key === 'rt_campaign_id' && view.dim !== 'meta_campaign') view.dim = 'meta_campaign'; refresh(); } }, '×')));

  const marked = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  if (scope.rt_campaign_ids) chips.unshift(h('span', { class: 'chip', title: [...view.selected].map((id) => view.names.get(id) || id).join(' · ') }, h('span', null, `Só de ${marked(view.selected.size, 'campanha marcada', 'campanhas marcadas')}`),
    h('button', { 'aria-label': 'Tirar a seleção de campanhas e mostrar tudo', title: 'Tirar a seleção de campanhas e mostrar tudo', onclick: () => { view.selected.clear(); view.selSets.clear(); view.selAds.clear(); refresh(); } }, '×')));
  if (scope.rt_adgroup_ids) chips.push(h('span', { class: 'chip' }, h('span', null, `Só de ${marked(view.selSets.size, 'conjunto marcado', 'conjuntos marcados')}`),
    h('button', { 'aria-label': 'Tirar a seleção de conjuntos', title: 'Tirar a seleção de conjuntos', onclick: () => { view.selSets.clear(); view.selAds.clear(); refresh(); } }, '×')));

  // filtro por status (só nas campanhas do Meta) — é feito aqui na tela, sem nova consulta
  const st = (r) => (r.meta && r.meta.status) || '';
  // Campanha ativa em conta bloqueada na Meta não veicula: conta junto com as pausadas.
  // O mesmo vale para campanha com todos os anúncios rejeitados.
  const isPaused = (s) => s === 'PAUSED' || s === 'ACCOUNT_BLOCKED' || s === 'ADS_REJECTED';
  const counts = { all: data.rows.length, active: data.rows.filter((r) => st(r) === 'ACTIVE').length, paused: data.rows.filter((r) => isPaused(st(r))).length };
  if (!isCamp) view.status = 'all';
  // "Só selecionadas": sem nenhuma marcada (ou com as marcadas fora do período), volta para todas.
  if (view.status === 'selected' && !data.rows.some((r) => view.selected.has(selectable(r)))) view.status = 'all';
  const rows = view.status === 'active' ? data.rows.filter((r) => st(r) === 'ACTIVE') : view.status === 'paused' ? data.rows.filter((r) => isPaused(st(r))) : view.status === 'selected' ? data.rows.filter((r) => view.selected.has(selectable(r))) : data.rows;
  // Uma ação em massa só alcança linhas da lista atual, nunca seleções escondidas por filtros/período.
  if (level) { const visible = new Set(rows.map(pickId).filter(Boolean)); for (const id of selSet) if (!visible.has(id)) selSet.delete(id); }
  const onPauseResult = j => { for (const r of j.rows) if (['ok', 'unchanged'].includes(r.result)) view.selected.delete(r.id); };
  const sumOf = (list) => {
    const t = list.reduce((a, r) => { for (const k of ['spend', 'revenue', 'clicks', 'ic', 'payinfo', 'purchases', 'rt_cost']) a[k] += r[k] || 0; return a; }, { spend: 0, revenue: 0, clicks: 0, ic: 0, payinfo: 0, purchases: 0, rt_cost: 0 });
    return { ...t, fb: fbSum(list), pay_to_purchase: t.payinfo ? t.purchases / t.payinfo : null, profit: t.revenue - t.spend, roas: t.spend ? t.revenue / t.spend : null, cpa: t.purchases ? t.spend / t.purchases : null, cpc: t.clicks ? t.spend / t.clicks : null, cpic: t.ic ? t.spend / t.ic : null, cr: t.clicks ? t.purchases / t.clicks : null, ic_to_purchase: t.ic ? t.purchases / t.ic : null };
  };
  const total = view.status === 'all' ? data.total : sumOf(rows);
  const prevTotal = !prevData ? {} : view.status === 'all' ? prevData.total || {} : sumOf(rows.map(prevOf).filter(Boolean));

  const pill = (id, label, n) => h('button', { 'aria-pressed': String(view.status === id), onclick: () => { view.status = id; refresh(); } }, label, h('small', null, n));
  const preset = (id, label, title) => h('button', { 'aria-pressed': String(view.cols === id), title, onclick: () => { view.cols = id; store.set(key+'.cols', id); refresh(); } }, label);
  const modeBtn = (id, ico, title) => h('button', { 'aria-pressed': String(mode === id), title, 'aria-label': title, onclick: () => { view.mode = id; store.set(key+'.mode', id); refresh(); } }, icon(ico, 17));
  const pillsEl = isCamp ? h('div', { class: 'pills', role: 'group', 'aria-label': 'Status' }, pill('all', 'Todas', counts.all), pill('active', 'Ativas', counts.active), pill('paused', 'Pausadas', counts.paused), view.status === 'selected' ? pill('selected', 'Selecionadas', rows.length) : null) : null;
  const modeCtl = h('div', { class: 'seg', role: 'group', 'aria-label': 'Formato da lista' }, modeBtn('table', 'table', 'Tabela: todas as colunas lado a lado'), modeBtn('cards', 'cards', 'Cartões: um bloco por linha, bom no celular'));
  const COLS = [['tudo', 'Tudo', 'Todas as colunas, como na tabela completa'], ['resumo', 'Resumo', 'Só o essencial: gasto, receita, lucro, ROAS, checkout qualificado, compras e CPA'], ['funil', 'Funil', 'Cliques, checkouts e conversões'],
    ['meta', 'Meta', 'O que acontece dentro do Facebook, antes da página: impressões, CPM, cliques no link, CTR, CPC e chegada à página. Números lidos da Meta.'],
    ['criativo', 'Criativo', 'Para comparar criativos: CTR, CPC e CPM da Meta ao lado de checkout, conversão, CPA e ROAS.']];
  const ctl = (label, el) => h('label', { class: 'ctl' }, h('span', null, label), el);
  if (phone) {
    // celular: status e lupa em cima; ordem, colunas e formato ficam logo acima da lista (ver drawList)
    root.append(h('div', { class: 'row camp-tools' }, pillsEl, ...chips, h('span', { class: 'spacer' }),
      h('button', { class: 'icon-btn', 'aria-label': 'Buscar por nome', title: 'Buscar por nome', onclick: () => { search.hidden = !search.hidden && !view.q ? true : false; if (!search.hidden) search.focus(); } }, icon('search', 18))));
    root.append(search);
  } else {
    root.append(h('div', { class: 'row camp-tools' }, search, pillsEl, ...chips, h('span', { class: 'spacer' }), modeCtl,
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Colunas' }, COLS.map(([id, label, title]) => preset(id, label, title))),
      downloadLink(`/api/export?${qs({ ...p, what: 'breakdown' })}`)));
  }
  const tabsBox = h('div', { style: { minWidth: 0 } });
  const drawTabs = () => { const tag = (d, n) => (n ? { ...d, label: `${d.label} · ${n} marcad${d.id === 'meta_campaign' ? 'a' : 'o'}${n > 1 ? 's' : ''}` } : d);
    tabsBox.replaceChildren(tabs(DIMS.map((d) => (d.id === 'meta_campaign' ? tag(d, view.selected.size) : d.id === 'adset' ? tag(d, view.selSets.size) : d.id === 'ad' ? tag(d, view.selAds.size) : d)), view.dim, setDim)); };
  drawTabs(); root.append(tabsBox);
  if (isCamp || view.dim === 'adset') root.append(h('div', { class: 'row' },
    h('span', { class: 'small muted' }, 'Clique no lápis em Orçamento/dia ou Limite de lance. Na campanha, o limite é aplicado em massa aos conjuntos.'), h('span', { class: 'spacer' }),
    hasMetaBatch() && h('button', { class: 'btn sm', onclick: () => openLastMetaBatch(refresh) }, 'Último lote de lances'),
    isCamp && hasCampaignPause() && h('button', { class: 'btn sm', onclick: () => openLastCampaignPause(refresh, onPauseResult) }, 'Última pausa em massa'),
    isCamp && h('button', { class: 'btn sm', title: 'Ativar ou pausar campanhas sozinho, por horário ou por resultado', onclick: () => openRules([], refresh) }, icon('clock', 14), 'Regras'),
    h('button', { class: 'btn sm', onclick: () => openMetaHistory(refresh) }, 'Histórico de alterações')));
  if (HELP[view.dim]) root.append(h('div', { class: 'small muted' }, HELP[view.dim]));

  // ---- total do que está na lista: uma faixa fina, para a lista aparecer logo ----
  if (rows.length) {
    const stat = (label, value, key) => h('div', null, h('span', null, label), h('b', null, value), key ? deltaEl(key, total[key], prevTotal[key]) : null);
    const ms = (v) => (phone ? money(v, cur, 0) : m(v)); // no celular, sem centavos: cabe inteiro na faixa
    const profitStat = stat('Lucro', h('span', { class: total.profit >= 0 ? 'pos' : 'neg' }, ms(total.profit)), 'profit');
    root.append(h('div', { class: 'sumstrip' },
      phone ? profitStat : null, stat('Gasto', ms(total.spend), 'spend'), stat('Receita', ms(total.revenue), 'revenue'), phone ? null : profitStat,
      stat('ROAS', roas(total.roas), 'roas'), stat('Compras', int(total.purchases), 'purchases'), stat('CPA', m(total.cpa), 'cpa')));
    if (cmpRange) root.append(h('div', { class: 'small muted cmp-note' }, prevData
      ? `Comparando ${dateBr(p.from)} a ${dateBr(p.to)} com ${cmpLabel}. Embaixo de cada número aparece quanto mudou; deixe o ponteiro em cima para ver o valor do outro período. Para parar, abra o período e desmarque Comparar.`
      : 'Não foi possível carregar o período de comparação agora. Os números do período escolhido estão completos.'));
  }

  const drill = (r) => {
    if (view.dim === 'meta_campaign' && r.rt_campaign_id) { view.filters.rt_campaign_id = r.rt_campaign_id; view.crumbs.push({ key: 'rt_campaign_id', kind: 'Campanha', label: r.label }); view.dim = 'adset'; view.sort = { key: 'spend', dir: 'desc' }; refresh(); }
    else if (view.dim === 'adset' && r.key) { view.filters.rt_adgroup_id = r.key; view.crumbs = view.crumbs.filter((c) => c.key !== 'rt_adgroup_id'); view.crumbs.push({ key: 'rt_adgroup_id', kind: 'Conjunto', label: r.label }); view.dim = 'ad'; refresh(); }
    else if (TAG_KIND[view.dim]) { view.filters[view.dim] = r.label; view.crumbs = view.crumbs.filter((c) => c.key !== view.dim); view.crumbs.push({ key: view.dim, kind: TAG_KIND[view.dim], label: view.dim === 'launched' ? dayText(r.label) : r.label }); view.dim = 'meta_campaign'; refresh(); }
    else if (view.dim === 'offer' && r.key) { view.filters.offer_id = r.key; view.crumbs = view.crumbs.filter((c) => c.key !== 'offer_id'); view.crumbs.push({ key: 'offer_id', kind: 'Oferta', label: r.label }); view.dim = 'meta_campaign'; refresh(); }
    else if (view.dim === 'rt_campaign' && r.campaign_id) { view.filters.campaign_id = r.campaign_id; view.crumbs = view.crumbs.filter((c) => c.key !== 'campaign_id'); view.crumbs.push({ key: 'campaign_id', kind: 'Campanha RedTrack', label: r.label }); view.dim = 'meta_campaign'; refresh(); }
  };
  const canDrill = ['meta_campaign', 'adset', 'offer', 'rt_campaign'].includes(view.dim) || !!TAG_KIND[view.dim];
  const canDrillRow = (r) => (view.dim === 'meta_campaign' ? !!r.rt_campaign_id : view.dim === 'adset' || view.dim === 'offer' ? !!r.key : view.dim === 'rt_campaign' ? !!r.campaign_id : canDrill);
  const openXray = (r) => { view.analyze = [selectable(r)]; toTop(); refresh(); };
  /** Uma campanha, dia a dia, dentro do período escolhido (o filtro aparece como etiqueta e sai com um clique). */
  const byDay = (r) => { view.filters.rt_campaign_id = r.rt_campaign_id; view.crumbs = view.crumbs.filter((c) => c.key !== 'rt_campaign_id' && c.key !== 'rt_adgroup_id'); delete view.filters.rt_adgroup_id; view.crumbs.push({ key: 'rt_campaign_id', kind: 'Campanha', label: r.label }); view.dim = 'date'; view.sort = { key: 'label', dir: 'desc' }; toTop(); refresh(); };
  const canByDay = (r) => isCamp && !!r.rt_campaign_id && !String(r.key).startsWith('none:');
  const canToggle = (r) => r.meta && r.meta.account_id && ['ACTIVE', 'PAUSED', 'ADS_REJECTED'].includes(r.meta.status);
  // Com todos os anúncios rejeitados a campanha continua ligada na Meta: o botão é Pausar.
  const isOn = (r) => r.meta.status === 'ACTIVE' || r.meta.status === 'ADS_REJECTED';
  // Conta bloqueada: a Meta não aceita a pausa agora; o painel pode guardar o pedido e pausar quando a conta for liberada.
  const canDuplicate = (r) => isCamp && r.platform === 'meta' && r.meta && r.meta.account_id && ['ACTIVE', 'PAUSED'].includes(r.meta.status) && /^\d+$/.test(String(r.rt_campaign_id || ''));
  const dupOf = (r) => ({ id: String(r.rt_campaign_id), label: r.label, account: r.account });
  // Anúncios rejeitados ou com problema na Meta, ao lado do status (detalhes na tela Rejeições).
  const adsNote = (r) => { const a = (r.meta && r.meta.ads) || (level === 'adset' ? r.ads : null); if (!a || !(a.rejected > 0 || a.issues > 0)) return null;
    const parts = [a.rejected ? `${a.rejected} de ${a.total} rejeitados` : null, a.issues ? `${a.issues} com problema` : null].filter(Boolean).join(' · ');
    if (level === 'adset') return h('span', { style: { display: 'block' } }, h('a', { class: 'small neg', href: '#/rejeicoes', style: { display: 'block' }, title: [a.text || null, a.issue ? `Problema: ${a.issue}` : null, 'Abrir Rejeições e restrições'].filter(Boolean).join(' · ') }, parts),
      a.reason ? h('small', { class: 'muted', style: { display: 'block' }, title: a.text || '' }, `Motivo: ${a.reason}`) : null);
    return h('a', { class: 'small neg', href: '#/rejeicoes', style: { display: 'block' }, title: [a.reason ? `Motivo mais comum: ${a.reason}` : null, a.text || null, a.issue ? `Problema: ${a.issue}` : null, a.domain ? `Domínio: ${a.domain}` : null, 'Abrir Rejeições e restrições'].filter(Boolean).join(' · ') }, parts); };
  const canQueue = (r) => isCamp && r.meta && r.meta.status === 'ACCOUNT_BLOCKED' && /^\d+$/.test(String(r.rt_campaign_id || ''));
  const queueButton = (r) => (!canQueue(r) ? null : r.meta.pause_pending
    ? h('button', { class: 'btn sm', title: 'Pausa agendada: o painel pausa esta campanha na Meta assim que a conta for liberada. Clique para cancelar o agendamento.', onclick: () => queuePause(r, true, refresh) }, 'Pausa agendada')
    : h('button', { class: 'btn sm danger', title: 'A Meta não aceita alterações nesta conta agora. O painel guarda o pedido e pausa a campanha assim que a conta for liberada.', onclick: () => queuePause(r, false, refresh) }, 'Pausar ao liberar'));
  const canToggleSub = (r) => sub && !!pickId(r) && ['ACTIVE', 'PAUSED'].includes(ownOf(r));
  const subItem = (r) => ({ id: pickId(r), label: r.label, own: ownOf(r) });
  const effOf = (r) => (level === 'adset' ? r.adset_effective : level === 'ad' ? r.ad_effective : null) || '';
  // Linha ligada dentro de campanha (ou conjunto) pausada: ela já está pausada na prática, então o botão ativa quem está segurando.
  const heldBy = (r) => { if (!sub || ownOf(r) !== 'ACTIVE') return null; const eff = effOf(r); const num = (v) => /^\d+$/.test(String(v || ''));
    if (eff === 'CAMPAIGN_PAUSED' && num(r.rt_campaign_id)) return { level: 'campaign', id: String(r.rt_campaign_id), label: r.meta_campaign || 'campanha', word: 'campanha' };
    if (eff === 'ADSET_PAUSED' && level === 'ad' && num(r.rt_adgroup_id)) return { level: 'adset', id: String(r.rt_adgroup_id), label: r.adset || 'conjunto', word: 'conjunto' };
    return null; };
  const heldToggle = (r) => { const p = heldBy(r); if (!p) return null; const me = NOUN[level][0];
    return h('button', { class: 'btn sm', title: `Este ${me} está ligado; quem está pausado é ${p.word === 'campanha' ? 'a campanha' : 'o conjunto'}. Clique para ativar ${p.word === 'campanha' ? 'a campanha' : 'o conjunto'}.`,
      onclick: (e) => changeStatus(p.level, [{ id: p.id, label: p.label, own: 'PAUSED' }], 'activate', refresh, null, e.currentTarget,
        `Este ${me} já está ligado; quem está pausado é ${p.word === 'campanha' ? 'a campanha' : 'o conjunto'}. Ao ativar, volta a rodar tudo o que está ligado dentro ${p.word === 'campanha' ? 'dela' : 'dele'}.`) }, `Ativar ${p.word}`); };
  const subToggle = (r) => heldToggle(r) || (canToggleSub(r) ? h('button', { class: `btn sm ${ownOf(r) === 'ACTIVE' ? 'danger' : ''}`, title: `${ownOf(r) === 'ACTIVE' ? 'Pausar' : 'Ativar'} este ${NOUN[level][0]} no Meta`,
    onclick: (e) => changeStatus(level, [subItem(r)], ownOf(r) === 'ACTIVE' ? 'pause' : 'activate', refresh, selSet, e.currentTarget) }, ownOf(r) === 'ACTIVE' ? 'Pausar' : 'Ativar') : null);
  // motivo da rejeição do anúncio (ou do problema de veiculação), como a Meta informou
  const rejectNote = (r) => { const n = level === 'ad' ? r.reject : null; if (!n || !(n.reason || n.text)) return null;
    return h('small', { class: n.kind === 'rejected' ? 'neg' : 'muted', style: { display: 'block', maxWidth: '240px', whiteSpace: 'normal' }, title: [n.text || null, n.rejected_at ? `Visto como rejeitado em ${dateLong(n.rejected_at.slice(0, 10))}` : null].filter(Boolean).join(' · ') }, `${n.kind === 'rejected' ? 'Motivo' : 'Problema'}: ${n.reason || n.text}`); };
  const subStatus = (r) => { const v = shownOf(r); return v ? h('span', { title: 'Status lido da Meta a cada 15 minutos. O que você muda aqui aparece na hora.' }, badge(...(SUB[v] || [v, ''])), level === 'adset' ? adsNote(r) : null, rejectNote(r))
    : h('span', { class: 'muted', title: 'A Meta não informou o status desta linha (conta sem acesso do painel, ou item apagado).' }, '—'); };
  const canEdit = (r) => r.platform === 'meta' && (isCamp ? !!r.meta?.account_id : view.dim === 'adset' && /^\d+$/.test(String(r.rt_adgroup_id || ''))) && /^\d+$/.test(String(r.rt_campaign_id || ''));
  const editCell = (r, kind, value) => canEdit(r) ? metaEditableCell({ campaignId: String(r.rt_campaign_id), adsetId: isCamp ? null : String(r.rt_adgroup_id), kind, value, name: r.label, refresh, onAdsets: () => drill(r) }) : value === 'Consultar' ? '—' : value;

  const maxSpend = Math.max(1, ...rows.map((r) => r.spend));
  const official = data.spend_source === 'meta';
  const mixed = official || data.spend_source === 'directads';
  const statusOf = (r) => (isCamp ? (r.meta ? r.meta.status : null) : sub ? shownOf(r) || null : null);
  const dotOf = (r) => { const stt = statusOf(r); return stt ? h('i', { class: `stdot ${stt === 'ACTIVE' ? 'on' : ['DELETED', 'WITH_ISSUES'].includes(stt) ? 'err' : ''}`, title: (STMAP[stt] || [stt])[0] }) : null; };
  const subOf = (r) => {
    const line = isCamp ? [r.source, r.account, r.strategy !== '(não identificada)' ? r.strategy : null, r.structure !== '(não identificada)' ? r.structure : null].filter(Boolean).join(' · ')
      // conjunto ou anúncio que a Meta lista e que ainda não recebeu clique: aparece mesmo assim, com o gasto real dele
      : view.dim === 'adset' || view.dim === 'ad' ? [r.platform === 'meta' && !r.clicks && !r.untracked ? 'sem clique ainda' : null, view.dim === 'ad' ? r.adset : null, r.meta_campaign].filter(Boolean).join(' · ') : view.dim === 'rt_campaign' ? r.source : '';
    const stt = statusOf(r);
    return [stt && stt !== 'ACTIVE' ? (STMAP[stt] || [stt])[0] : null, line].filter(Boolean).join(' · ');
  };
  // miniatura do criativo (abas Anúncios, Criativos e Versões): imagem do criativo ou capa do vídeo; clicar abre grande
  const withThumb = ['ad', 'creative', 'creative_version'].includes(view.dim) && rows.some((r) => r.thumb);
  const openThumb = (r) => { const t = r.thumb; const big = { maxWidth: 'min(86vw, 760px)', maxHeight: '72vh', display: 'block', margin: '0 auto', borderRadius: '8px', background: '#000' };
    const el = t.kind === 'video' && t.video ? h('video', { src: t.video, controls: true, playsinline: true, preload: 'metadata', poster: t.url, style: big }) : h('img', { src: t.url, alt: t.name || r.label, style: big });
    return modal({ title: t.name && t.name !== r.label ? `${r.label} · ${t.name}` : r.label, wide: true, body: el, actions: [{ label: 'Fechar', value: false, class: 'ghost' }] }).then(() => { if (el.tagName === 'VIDEO') { try { el.pause(); el.removeAttribute('src'); el.load(); } catch { /* já saiu da tela */ } } }); };
  const thumbOf = (r) => (!withThumb ? null : r.thumb
    ? h('button', { type: 'button', class: `adthumb${r.thumb.kind === 'video' ? ' vid' : ''}`, title: r.thumb.kind === 'video' ? 'Ver o vídeo' : 'Ver a imagem', 'aria-label': `Ver o criativo de ${r.label}`, onclick: (e) => { e.stopPropagation(); openThumb(r); } },
      h('img', { src: r.thumb.url, alt: '', loading: 'lazy' }), r.thumb.kind === 'video' ? h('i', null, icon('play', 12)) : null)
    : h('span', { class: 'adthumb none', title: 'Sem miniatura: o painel ainda não tem a imagem deste anúncio nem um criativo ligado a ele.' }));
  const C = {
    label: { key: 'label', label: DIMS.find((d) => d.id === view.dim).label.replace(/s( \(|$)/, '$1'), align: 'l', class: 'name', pin: true, resize: 'campanhas.nome',
      render: (r) => { const sub = subOf(r); const pic = thumbOf(r); const tx = (...kids) => (pic ? h('span', { class: 'thumbrow' }, pic, h('span', { class: 'tx', title: r.label }, ...kids)) : h('span', { title: r.label }, ...kids)); return tx(dotOf(r), view.dim === 'date' || view.dim === 'launched' ? dayText(r.label) : r.label, isCamp && r.untracked && h('span', { class: 'sub' }, badge('Sem tracking no RedTrack', 'bad')), sub && h('span', { class: 'sub' }, sub)); } },
    status: { key: 'status', label: 'Status', align: 'l', value: (r) => (sub ? shownOf(r) : r.meta ? r.meta.status : ''), render: (r) => (sub ? subStatus(r) : r.meta && r.meta.status ? h('span',{title:[r.meta.source === 'newsbreak' ? 'Status lido do NewsBreak' : '', r.meta.status_reason || ''].filter(Boolean).join(' · ')},badge(...(STATUS[r.meta.status] || [r.meta.status, ''])), r.meta.pause_pending ? h('div', { class: 'small muted' }, 'pausa agendada') : null, adsNote(r)) : h('span', { class: 'muted' }, '—')) },
    budget: { key: 'budget', label: 'Orçamento/dia', value: r => isCamp ? r.meta?.daily_budget : r.daily_budget, render: r => {
      const daily = isCamp ? r.meta?.daily_budget : r.daily_budget;
      let label = 'Consultar';
      if (daily > 0) label = money(daily, r.account_currency || 'USD');
      else if (isCamp && r.meta?.lifetime_budget > 0) label = 'Vitalício';
      else if (isCamp && r.meta?.adset_budget) label = 'Nos conjuntos (ABO)';
      return editCell(r, 'budget', label);
    }, title: 'Clique para editar o orçamento diário. O valor atual e o nível CBO/ABO são conferidos na Meta antes de alterar.' },
    bid: { key: 'bid', label: 'Limite de lance', value: (r) => (isCamp ? (r.meta ? r.meta.bid_max || null : null) : r.bid || null), title: 'Clique para editar. Na campanha, define o mesmo limite em todos os conjuntos compatíveis, inclusive pausados. No conjunto, altera apenas aquela linha. A faixa resume os conjuntos ativos quando há ativos; a prévia consulta todos.',
      render: (r) => editCell(r, 'bid', isCamp ? (r.meta && r.meta.bid_max ? (r.meta.bid_min !== r.meta.bid_max ? `${money(r.meta.bid_min, 'USD')}–${money(r.meta.bid_max, 'USD')}` : money(r.meta.bid_max, 'USD')) : r.meta?.bid_label ? r.meta.bid_label : r.meta?.bid_strategy === 'LOWEST_COST_WITHOUT_CAP' ? 'Sem limite' : 'Consultar') : (r.bid ? money(r.bid, r.account_currency || 'USD') : r.bid_label || 'Consultar')) },
    spend: { key: 'spend', label: 'Gasto', title: official ? 'Meta: API oficial, com fonte alternativa nos dias/contas sem acesso. Cobertura na Visão geral. Ofertas/conjuntos/anúncios são rateios do total da campanha.' : mixed ? 'Campanhas do Meta: valor cobrado, lido pelo DirectAds. Outras fontes e dias anteriores à captura: custo do RedTrack.' : 'Custo sincronizado pelo RedTrack',
      render: (r) => h('span', null, h('span', { class: 'barcell', style: { width: `${Math.round((r.spend / maxSpend) * 34)}px` } }), m(r.spend)), plain: (r) => m(r.spend), total: (t) => m(t.spend) },
    rt_cost: { key: 'rt_cost', label: 'Custo RedTrack', title: 'O que o RedTrack tem de custo no mesmo período — só para comparar. A diferença é o atraso dele em relação ao Meta.',
      render: (r) => h('span', { class: Math.abs(r.spend - r.rt_cost) >= 0.5 ? '' : 'muted' }, m(r.rt_cost)), total: (t) => m(t.rt_cost) },
    revenue: { key: 'revenue', label: 'Receita', render: (r) => m(r.revenue), total: (t) => m(t.revenue) },
    profit: { key: 'profit', label: 'Lucro', title: 'Receita − gasto em anúncios. Verde: no lucro · vermelho: no prejuízo', render: (r) => h('b', { class: tone(r) === 'idle' ? 'muted' : r.profit >= 0 ? 'pos' : 'neg' }, m(r.profit)), total: (t) => h('span', { class: t.profit >= 0 ? 'pos' : 'neg' }, m(t.profit)) },
    roas: { key: 'roas', label: 'ROAS', title: 'Receita ÷ gasto. Verde: a partir de 1,3x · amarelo: entre 1x e 1,3x · vermelho: abaixo de 1x (prejuízo)', render: (r) => roasPill(r.roas), total: (t) => roas(t.roas) },
    clicks: { key: 'clicks', label: 'Cliques', render: (r) => int(r.clicks), total: (t) => int(t.clicks) },
    cpc: { key: 'cpc', label: 'CPC', render: (r) => m(r.cpc), total: (t) => m(t.cpc) },
    ic: { key: 'ic', label: 'Checkouts', render: (r) => int(r.ic), total: (t) => int(t.ic) },
    cpic: { key: 'cpic', label: 'Custo/checkout', render: (r) => m(r.cpic), total: (t) => m(t.cpic) },
    payinfo: { key: 'payinfo', label: 'Checkout qualif.', short: 'Chk. qualif.', title: 'Checkout qualificado: quem preencheu os dados de pagamento (AddPaymentInfo no RedTrack) — o "Initiate checkout qualificado" do H&W', render: (r) => int(r.payinfo), total: (t) => int(t.payinfo) },
    pay_to_purchase: { key: 'pay_to_purchase', label: 'Qualif.→compra', title: 'Compras ÷ checkouts qualificados: de quem preencheu o pagamento, quantos compraram', render: (r) => pct(r.pay_to_purchase, 0), total: (t) => pct(t.pay_to_purchase, 0) },
    purchases: { key: 'purchases', label: 'Compras', render: (r) => int(r.purchases), total: (t) => int(t.purchases) },
    cpa: { key: 'cpa', label: 'CPA', render: (r) => m(r.cpa), total: (t) => m(t.cpa) },
    cr: { key: 'cr', label: 'Conv.', title: 'Compras ÷ cliques', render: (r) => pct(r.cr, 2), total: (t) => pct(t.cr, 2) },
    ic_to_purchase: { key: 'ic_to_purchase', label: 'Checkout→compra', render: (r) => pct(r.ic_to_purchase, 0), total: (t) => pct(t.ic_to_purchase, 0) },
    cpm: { key: 'cpm', label: 'CPM', value: (r) => (r.fb && r.fb.cpm) || (r.meta ? r.meta.cpm : null), render: (r) => { const v = (r.fb && r.fb.cpm) || (r.meta && r.meta.cpm); return v ? money(v, 'USD') : '—'; }, total: (t) => (t.fb && t.fb.cpm ? money(t.fb.cpm, 'USD') : ''), title: 'Custo por mil impressões, lido da Meta' },
    act: { key: 'act', label: '', sortable: false, pinRight: !phone, render: (r) => h('span', { class: 'row', style: { gap: '6px', flexWrap: 'nowrap', justifyContent: 'flex-end' } },
      canByDay(r) ? h('button', { class: 'btn sm icon-only', title: 'Por dia: ver esta campanha dia a dia, dentro do período escolhido', 'aria-label': `Ver ${r.label} dia a dia`, onclick: () => byDay(r) }, icon('calendar', 14)) : null,
      isCamp && selectable(r) ? h('button', { class: 'btn sm', title: 'Raio-x desta campanha: dia a dia, funil, público, horários, conjuntos e anúncios', onclick: () => openXray(r) }, icon('search', 14), 'Raio-x') : null,
      canDuplicate(r) ? h('button', { class: 'btn sm icon-only', title: 'Duplicar: copia a campanha com conjuntos e anúncios, na mesma conta. A cópia nasce pausada.', 'aria-label': `Duplicar ${r.label}`, onclick: () => duplicateCampaigns([dupOf(r)], refresh) }, icon('copy', 14)) : null,
      canToggle(r) ? h('button', { class: `btn sm ${isOn(r) ? 'danger' : ''}`, title: isOn(r) ? 'Pausar esta campanha no Meta' : 'Ativar esta campanha no Meta', onclick: (e) => setStatus(r, isOn(r) ? 'pause' : 'activate', refresh, e.currentTarget) }, isOn(r) ? 'Pausar' : 'Ativar') : null, queueButton(r), subToggle(r)) },
  };
  // ---- entrega dentro da Meta (antes da página): tudo lido da Meta, inclusive o gasto usado nas taxas ----
  const usd = (v) => money(v, 'USD'); const dash = () => h('span', { class: 'muted' }, '—');
  const fbCol = (k, label, title, get, fmt) => ({ key: k, label, title, value: (r) => (r.fb ? get(r.fb) : null),
    render: (r) => { const v = r.fb ? get(r.fb) : null; return v === null || v === undefined ? dash() : fmt(v); }, total: (t) => { const v = t.fb ? get(t.fb) : null; return v === null || v === undefined ? '' : fmt(v); } });
  Object.assign(C, {
    fb_spend: fbCol('fb_spend', 'Gasto na Meta', 'Gasto que a Meta informa para esta linha, nos dias da conta. Em conjuntos, anúncios e criativos é o gasto real de cada um (a coluna Gasto ali é uma divisão do total da campanha).', (f) => f.spend, usd),
    fb_impr: fbCol('fb_impr', 'Impressões', 'Vezes em que o anúncio foi exibido (Meta).', (f) => f.impressions, int),
    fb_cpm: fbCol('fb_cpm', 'CPM', 'Custo por mil impressões (Meta): gasto ÷ impressões × 1.000.', (f) => f.cpm, usd),
    fb_link: fbCol('fb_link', 'Cliques no link', 'Cliques que levam para fora do Facebook (Meta). É diferente da coluna Cliques, que conta quem chegou ao RedTrack.', (f) => f.link_clicks, int),
    fb_ctr: fbCol('fb_ctr', 'CTR (link)', 'Cliques no link ÷ impressões (Meta).', (f) => f.ctr, (v) => pct(v, 2)),
    fb_ctr_all: fbCol('fb_ctr_all', 'CTR (todos)', 'Todos os cliques no anúncio (link, curtir, ver mais…) ÷ impressões (Meta).', (f) => f.ctr_all, (v) => pct(v, 2)),
    fb_cpc: fbCol('fb_cpc', 'CPC (link)', 'Gasto ÷ cliques no link (Meta).', (f) => f.cpc, usd),
    fb_lpv: fbCol('fb_lpv', 'Vis. da página', 'Visualizações da página de destino contadas pelo pixel da Meta.', (f) => f.lpv, int),
    fb_connect: fbCol('fb_connect', 'Chegada à página', 'Visualizações da página ÷ cliques no link (Meta): de cada 100 que clicam, quantos esperam a página abrir.', (f) => f.connect, (v) => pct(v, 0)),
    fb_cost_lpv: fbCol('fb_cost_lpv', 'Custo por vis.', 'Gasto ÷ visualizações da página (Meta).', (f) => f.cost_per_lpv, usd),
  });
  // Com a comparação ligada, cada número ganha uma segunda linha com a variação (na linha e no total).
  if (prevData) for (const k of Object.keys(CMP)) {
    const col = C[k]; const base = col.render; const baseTotal = col.total;
    col.render = (r) => { const pr = prevOf(r); return withDelta(base(r), k, r[k], pr ? pr[k] : null); };
    if (baseTotal) col.total = (t) => withDelta(baseTotal(t), k, t[k], prevTotal[k]);
  }
  const hasBid = isCamp || view.dim === 'adset';
  const adLevel = ['adset', 'ad', 'creative', 'creative_version', 'targeting', 'angle'].includes(view.dim);
  const sets = {
    // dinheiro primeiro (gasto, receita, lucro, ROAS ficam à vista sem rolar); o resto da ficha vem depois
    tudo: ['label', (isCamp || sub) && 'status', hasBid && 'budget', hasBid && 'bid', 'spend', 'revenue', 'profit', 'roas', 'purchases', 'cpa', 'clicks', 'cpc', 'ic', 'cpic', 'payinfo', 'cr', 'ic_to_purchase', 'pay_to_purchase', isCamp && 'cpm', mixed && 'rt_cost', (isCamp || sub) && 'act'],
    resumo: ['label', hasBid && 'budget', hasBid && 'bid', 'spend', 'revenue', 'profit', 'roas', 'payinfo', 'purchases', 'cpa', (isCamp || sub) && 'act'],
    funil: ['label', hasBid && 'budget', hasBid && 'bid', 'spend', 'profit', 'clicks', 'cpc', 'ic', 'cpic', 'payinfo', 'purchases', 'cpa', 'cr', 'ic_to_purchase', 'pay_to_purchase', (isCamp || sub) && 'act'],
    // dentro do Facebook, antes da página
    meta: ['label', (isCamp || sub) && 'status', 'spend', adLevel && 'fb_spend', 'fb_impr', 'fb_cpm', 'fb_link', 'fb_ctr', 'fb_cpc', 'fb_lpv', 'fb_connect', 'fb_cost_lpv', 'purchases', 'cpa', 'roas', (isCamp || sub) && 'act'],
    // comparar criativos: atração (CTR, CPC, CPM) ao lado do resultado
    criativo: ['label', 'spend', adLevel && 'fb_spend', 'fb_impr', 'fb_ctr', 'fb_ctr_all', 'fb_cpc', 'fb_cpm', 'fb_connect', 'ic', 'cpic', 'cr', 'purchases', 'cpa', 'profit', 'roas', (isCamp || sub) && 'act'],
  };
  let keys = sets[view.cols].filter(Boolean);
  if (phone) { const lead = ['label', 'profit', 'roas'].filter((k) => keys.includes(k) || k !== 'label'); keys = [...lead, ...keys.filter((k) => !lead.includes(k))]; }
  const cols = keys.map((k) => C[k]);
  // nos cartões dá para ordenar também pelo que está no cabeçalho do cartão (lucro, ROAS…), mesmo fora do conjunto de colunas
  const sortKeys = mode === 'cards' ? [...new Set(['spend', 'profit', 'roas', 'revenue', 'purchases', 'cpa', ...keys])].filter((k) => !['act', 'status'].includes(k)) : keys;
  if (!sortKeys.includes(view.sort.key)) view.sort = { key: view.dim === 'date' ? 'label' : 'spend', dir: 'desc' };

  // ---- barra de seleção ----
  const selbar = h('div', { class: 'selbar', hidden: true });
  // Marcar campanhas muda o que as abas de dentro mostram: o que estava marcado lá deixa de valer.
  const picked = () => { if (isCamp) { view.selSets.clear(); view.selAds.clear(); } else if (level === 'adset') view.selAds.clear(); drawSel(); };
  const drawSel = () => {
    drawTabs();
    if (sub) {
      const k = selSet.size; const [one, many] = NOUN[level]; selbar.hidden = k === 0;
      const chosen = () => rows.filter((r) => selSet.has(pickId(r))).map(subItem);
      selbar.replaceChildren(...[h('b', null, `${k} ${k === 1 ? `${one} selecionado` : `${many} selecionados`}`),
        h('button', { class: 'btn danger sm', onclick: (e) => changeStatus(level, chosen(), 'pause', refresh, selSet, e.currentTarget) }, 'Pausar selecionados'),
        h('button', { class: 'btn sm', onclick: (e) => changeStatus(level, chosen(), 'activate', refresh, selSet, e.currentTarget) }, 'Ativar selecionados'),
        level === 'adset' ? h('button', { class: 'btn sm', title: 'Abre a aba Anúncios só com os anúncios dos conjuntos marcados', onclick: () => setDim('ad') }, 'Ver anúncios', icon('chevron', 14)) : null,
        h('button', { class: 'btn sm ghost', onclick: () => { selSet.clear(); if (level === 'adset') view.selAds.clear(); refresh(); } }, 'Limpar')].filter(Boolean));
      return;
    }
    const n = view.selected.size;
    selbar.hidden = n === 0;
    // Pausar só aparece se alguma marcada está ligada; Ativar, se alguma está pausada (status lido da Meta).
    const marked = isCamp ? data.rows.filter((r) => view.selected.has(selectable(r)) && r.meta && r.meta.account_id) : [];
    const onCount = marked.filter((r) => isOn(r)).length;
    const offItems = marked.filter((r) => r.meta.status === 'PAUSED').map((r) => ({ id: String(r.rt_campaign_id), label: r.label, own: 'PAUSED' }));
    const pauseBtn = isCamp && (onCount || !marked.length);
    selbar.replaceChildren(h('b', null, phone ? `${n} selecionada${n > 1 ? 's' : ''}` : `${n} campanha${n > 1 ? 's' : ''} selecionada${n > 1 ? 's' : ''}`),
      ...(isCamp ? [h('button', { class: 'btn sm', 'aria-pressed': String(view.status === 'selected'), title: view.status === 'selected' ? 'Voltar a mostrar todas as campanhas' : 'Mostrar na lista só as campanhas marcadas; os totais passam a somar só elas', onclick: () => { view.status = view.status === 'selected' ? 'all' : 'selected'; refresh(); } }, view.status === 'selected' ? 'Mostrar todas' : 'Ver só selecionadas')] : []),
      ...(isCamp ? [h('button', { class: 'btn sm', title: 'Abre a aba Conjuntos só com os conjuntos das campanhas marcadas. A seleção continua valendo quando você volta.', onclick: () => setDim('adset') }, 'Ver conjuntos', icon('chevron', 14))] : []),
      ...(pauseBtn ? [h('button', { class: 'btn danger sm', onclick: () => pauseSelected([...view.selected], refresh, onPauseResult) }, 'Pausar selecionadas')] : []),
      ...(isCamp && offItems.length ? [h('button', { class: 'btn sm', title: `Liga na Meta as ${offItems.length} campanha(s) marcadas que estão pausadas. As que já estão ligadas ficam como estão.`, onclick: (e) => changeStatus('campaign', offItems, 'activate', refresh, view.selected, e.currentTarget) }, 'Ativar selecionadas')] : []),
      ...(isCamp ? [h('button', { class: 'btn sm', disabled: n > 40, title: n > 40 ? 'Até 40 campanhas por vez' : 'Define o mesmo limite de lance em todos os conjuntos das campanhas marcadas. Você vê a prévia antes de enviar.', onclick: () => bidSelected([...view.selected], refresh) }, icon('edit', 14), 'Alterar lance')] : []),
      ...(isCamp ? [h('button', { class: 'btn sm', disabled: n > 40, title: n > 40 ? 'Até 40 campanhas por vez' : 'Define o mesmo orçamento diário em cada campanha marcada. Você vê a prévia antes de enviar.', onclick: () => bidSelected([...view.selected], refresh, 'budget') }, icon('edit', 14), 'Alterar orçamento')] : []),
      ...(isCamp ? [h('button', { class: 'btn sm', disabled: n > 10, title: n > 10 ? 'Até 10 campanhas por vez' : 'Copia cada campanha marcada, com conjuntos e anúncios, na mesma conta. As cópias nascem pausadas.', onclick: () => duplicateCampaigns(rows.filter((r) => view.selected.has(selectable(r))).map(dupOf), refresh) }, icon('copy', 14), 'Duplicar')] : []),
      ...(isCamp ? [h('button', { class: 'btn sm', title: 'Criar uma regra para ativar ou pausar as campanhas marcadas, por horário ou por resultado', onclick: () => openRules(rows.filter((r) => view.selected.has(selectable(r)) && /^\d+$/.test(String(r.rt_campaign_id || ''))).map(dupOf), refresh) }, icon('clock', 14), 'Criar regra')] : []),
      h('button', { class: 'btn primary sm', onclick: () => { view.analyze = [...view.selected].slice(0, 12); toTop(); refresh(); } }, icon('search', 14), n > 1 ? 'Comparar e analisar' : 'Abrir raio-x'),
      h('button', { class: 'btn sm ghost', onclick: () => { view.selected.clear(); view.selSets.clear(); view.selAds.clear(); refresh(); } }, 'Limpar'));
    // No modo "só selecionadas", desmarcar tira a linha da lista.
    if (view.status === 'selected' && n < rows.length) refresh();
  };
  const emptyText = view.q || Object.keys(view.filters).length || view.status !== 'all' ? 'Nada encontrado com esses filtros.' : 'Sem dados neste período. Clique em "Atualizar" ou escolha outro período.';

  // ---- tabela: todas as colunas lado a lado; a faixa na borda mostra de relance quem está no lucro (verde) ou no prejuízo (vermelho) ----
  let destroyScroll = () => {};
  const tableView = () => {
    const scrolling = tableTopScroll(dataTable({
      columns: cols, rows, total, sort: view.sort, onRowClick: canDrill ? drill : null, sticky: true, rowClass: tone,
      select: level ? { id: pickId, selected: selSet, onChange: picked } : null, emptyText,
    }));
    destroyScroll = scrolling.destroy;
    return card(null, { flush: true }, scrolling.element);
  };

  // ---- cartões: um bloco por linha, com o lucro em destaque (o formato que cabe no celular) ----
  const listBox = h('div', { class: 'grid', style: { gap: '12px' } });
  const HEAD = new Set(['label', 'act', 'profit', 'spend', 'revenue', 'roas', 'status']);
  const cardOf = (r) => {
    const id = pickId(r); const line = subOf(r); const t = tone(r); const pv = prevData ? prevOf(r) : null;
    const cell = (label, value, cls) => h('div', { class: cls || null }, h('span', null, label), h('b', null, value ?? '—'));
    const extra = keys.filter((k) => !HEAD.has(k)).map((k) => cell(C[k].short || C[k].label, C[k].render(r)));
    const el = h('article', { class: `ccard ${t}${id && selSet.has(id) ? ' selected' : ''}` },
      h('header', null,
        id ? h('input', { type: 'checkbox', class: 'pick', checked: selSet.has(id), title: isCamp ? 'Selecionar para pausar ou comparar campanhas' : 'Selecionar para pausar ou ativar', 'aria-label': `Selecionar ${r.label}`,
          onchange: (e) => { if (e.target.checked) selSet.add(id); else selSet.delete(id); el.classList.toggle('selected', e.target.checked); picked(); } }) : null,
        thumbOf(r), h('div', { class: 'cname' }, h('strong', { title: r.label }, dotOf(r), view.dim === 'date' || view.dim === 'launched' ? dayText(r.label) : r.label), line ? h('span', null, line) : null,
          isCamp && r.untracked ? badge('Sem tracking no RedTrack', 'bad') : null),
        h('div', { class: 'croas' }, h('small', null, 'ROAS'), roasPill(r.roas))),
      h('div', { class: 'cmain' },
        cell('Lucro', withDelta(h('span', { class: t === 'idle' ? 'muted' : r.profit >= 0 ? 'pos' : 'neg' }, m(r.profit)), 'profit', r.profit, pv ? pv.profit : null), 'lead'),
        cell('Gasto', withDelta(h('span', null, m(r.spend)), 'spend', r.spend, pv ? pv.spend : null)), cell('Receita', withDelta(h('span', null, m(r.revenue)), 'revenue', r.revenue, pv ? pv.revenue : null))),
      extra.length ? h('div', { class: 'cgrid' }, extra) : null,
      (id || canDrillRow(r)) ? h('footer', null,
        canToggle(r) ? h('button', { class: `btn sm ${isOn(r) ? 'danger' : ''}`, onclick: (e) => setStatus(r, isOn(r) ? 'pause' : 'activate', refresh, e.currentTarget) }, isOn(r) ? 'Pausar' : 'Ativar') : null, queueButton(r), subToggle(r),
        canDuplicate(r) ? h('button', { class: 'btn sm', title: 'Copia a campanha com conjuntos e anúncios, na mesma conta. A cópia nasce pausada.', onclick: () => duplicateCampaigns([dupOf(r)], refresh) }, icon('copy', 14), 'Duplicar') : null,
        h('span', { class: 'spacer' }),
        canByDay(r) ? h('button', { class: 'btn sm', title: 'Ver esta campanha dia a dia, dentro do período escolhido', onclick: () => byDay(r) }, icon('calendar', 14), 'Por dia') : null,
        canDrillRow(r) ? h('button', { class: 'btn sm', title: 'Abrir o que está dentro desta linha', onclick: () => drill(r) }, isCamp ? 'Conjuntos' : 'Detalhar', icon('chevron', 14)) : null,
        isCamp && id ? h('button', { class: 'btn sm primary', onclick: () => openXray(r) }, icon('search', 14), 'Raio-x') : null) : null);
    return el;
  };
  const colsSel = phone ? h('select', { 'aria-label': 'Colunas', onchange: (e) => { view.cols = e.target.value; store.set(key+'.cols', view.cols); refresh(); } }, COLS.map(([id, label]) => h('option', { value: id, selected: id === view.cols }, label))) : null;
  const sortCtl = () => [
    ctl(phone ? 'Ordem' : 'Ordenar por', h('select', { onchange: (e) => { view.sort.key = e.target.value; view.sort.dir = e.target.value === 'label' ? 'asc' : 'desc'; drawList(); } },
      sortKeys.map((k) => h('option', { value: k, selected: k === view.sort.key }, k === 'label' ? 'Nome' : C[k].label)))),
    h('button', { class: 'btn icon-only', title: 'Inverter a ordem', 'aria-label': 'Inverter a ordem', onclick: () => { view.sort.dir = view.sort.dir === 'asc' ? 'desc' : 'asc'; drawList(); } }, view.sort.dir === 'asc' ? '↑' : '↓')];
  /** Controles logo acima da lista: no celular, ordem + colunas + formato; no computador, só a ordem dos cartões. */
  const listBar = () => {
    if (phone) return h('div', { class: 'row sortbar' }, mode === 'cards' ? sortCtl() : null, ctl('Colunas', colsSel), h('span', { class: 'spacer' }), ctl('Formato', modeCtl));
    return mode === 'cards' ? h('div', { class: 'row sortbar' }, sortCtl(), h('span', { class: 'spacer' }), h('span', { class: 'small muted' }, `${int(rows.length)} linha(s)`)) : null;
  };
  const cardsView = () => {
    const list = sortRows(rows, C[view.sort.key] || C.spend, view.sort.dir);
    return list.length ? h('div', { class: 'ccards' }, list.map(cardOf)) : card(null, {}, empty('Nada por aqui', emptyText));
  };
  function drawList() { destroyScroll(); listBox.replaceChildren(...[listBar(), mode === 'cards' ? cardsView() : tableView()].filter(Boolean)); }
  drawList();
  root.append(listBox);

  const notes = [];
  if (rows.length) notes.push('Faixa verde na borda: no lucro · vermelha: no prejuízo.');
  if (view.dim === 'date' && comparisonRange()) notes.push('A comparação entre períodos não se aplica à lista por dias.');
  if (isCamp && rows.length) notes.push('Marque as caixas para pausar as campanhas selecionadas ou compará-las. Use "Raio-x" para ver uma por dentro.');
  if (sub && rows.length) notes.push(`Marque as caixas para pausar ou ativar vários ${NOUN[level][1]} de uma vez. O status vem da Meta e atualiza a cada 15 minutos.`);
  if (canDrill && rows.length && mode === 'table') notes.push('Clique numa linha para detalhar.');
  if (mixed && ['adset', 'ad', 'creative'].includes(view.dim)) notes.push(`O gasto de cada campanha vem ${official ? 'da Meta oficial onde há cobertura' : 'do DirectAds'}; a divisão entre conjuntos e anúncios segue a proporção registrada no RedTrack.`);
  if (notes.length) root.append(h('div', { class: 'small muted' }, notes.join(' ')));
  root.append(selbar);
  drawSel();
  return () => { destroyScroll(); };
}

/**
 * Botão em andamento: trava o clique, troca o texto por um giro com "Pausando…" e segura a recarga automática da tela
 * até a resposta chegar. Devolve a função que devolve o botão ao normal (em erro, ou se a lista não for redesenhada).
 */
function working(btn, text) {
  if (!btn || !btn.isConnected) return () => {};
  const kids = [...btn.childNodes]; const w = btn.offsetWidth;
  btn.disabled = true; btn.dataset.editing = '1'; btn.classList.add('working'); btn.setAttribute('aria-busy', 'true'); btn.style.minWidth = `${w}px`;
  btn.replaceChildren(h('i', { class: 'spin' }), text);
  return () => { btn.disabled = false; delete btn.dataset.editing; btn.classList.remove('working'); btn.removeAttribute('aria-busy'); btn.style.minWidth = ''; btn.replaceChildren(...kids); };
}

async function setStatus(r, action, refresh, btn) {
  const verb = action === 'pause' ? 'Pausar' : 'Ativar';
  const ok = await confirmDialog(`${verb} campanha no Meta?`, `${verb} "${r.label}" agora, pelo MCP do DirectAds. Isso muda a campanha de verdade no Gerenciador de Anúncios.`, verb, action === 'pause');
  if (!ok) return;
  const end = working(btn, action === 'pause' ? 'Pausando…' : 'Ativando…');
  try {
    const done = await api.post('/api/actions/campaign-status', { account_id: r.account_id || r.meta.account_id, ids: [r.id || r.rt_campaign_id], action });
    // O DirectAds não pôde atender (limite de chamadas ou fora do ar) e o painel fez direto na Meta.
    const direct = done && done.data && done.data.via === 'meta';
    toast(`Campanha ${action === 'pause' ? 'pausada' : 'ativada'}${direct ? ' direto na Meta (o DirectAds estava indisponível)' : ''}.`, direct ? { ms: 9000 } : undefined); await refresh();
  }
  catch (e) { toast(e.message, { error: true, ms: 12000 }); }
  finally { end(); }
}

/** Pausa ou ativa conjuntos ou anúncios na Meta. Só entra quem muda de fato: pausar o que está ligado, ativar o que está pausado. */
async function changeStatus(level, items, action, refresh, selSet, btn, note) {
  const [one, many] = NOUN[level]; const verb = action === 'pause' ? 'Pausar' : 'Ativar'; const want = action === 'pause' ? 'ACTIVE' : 'PAUSED'; const g = level === 'campaign' ? 'a' : 'o';
  const list = items.filter((x) => x.id && x.own === want); const skipped = items.length - list.length;
  if (!list.length) { toast(`Nenhum dos ${many} marcados está ${action === 'pause' ? 'ligado' : 'pausado'}.`); return; }
  if (list.length > 100) { toast(`Até 100 ${many} por vez (marcados: ${list.length}).`, { error: true }); return; }
  const names = list.slice(0, 5).map((x) => `"${x.label}"`).join(', ') + (list.length > 5 ? ` e mais ${list.length - 5}` : '');
  const ok = await confirmDialog(`${verb} ${list.length === 1 ? one : `${list.length} ${many}`} no Meta?`,
    `${verb} ${names} agora. Isso muda ${list.length === 1 ? `${g} ${one}` : `${g}s ${many}`} de verdade no Gerenciador de Anúncios.${skipped ? ` ${skipped} marcado(s) ficam de fora: já estão ${action === 'pause' ? 'pausados' : 'ligados'} ou a Meta não informou o status.` : ''}${note ? ` ${note}` : ''}`, verb, action === 'pause');
  if (!ok) return;
  const end = working(btn, action === 'pause' ? 'Pausando…' : 'Ativando…');
  try {
    const r = await api.post('/api/actions/status', { level, ids: list.map((x) => x.id), action });
    if (selSet) for (const x of r.results) if (x.ok) selSet.delete(String(x.id));
    const done = `${r.done} ${r.done === 1 ? one : many} ${action === 'pause' ? 'pausad' : 'ativad'}${g}${r.done === 1 ? '' : 's'}`;
    if (r.failed) { const first = r.results.find((x) => !x.ok); toast(`${r.done ? `${done}. ` : ''}${r.failed} não ${r.failed === 1 ? 'mudou' : 'mudaram'}: ${(first && first.error) || 'a Meta recusou.'}`, { error: true, ms: 14000 }); }
    else toast(`${done}${r.direct ? ' direto na Meta (o DirectAds estava indisponível)' : ''}.`, r.direct ? { ms: 9000 } : undefined);
    await refresh();
  } catch (e) { toast(e.message, { error: true, ms: 12000 }); }
  finally { end(); }
}

/** Agenda (ou cancela) a pausa de uma campanha cuja conta está bloqueada na Meta. */
async function queuePause(r, cancel, refresh) {
  const ok = cancel
    ? await confirmDialog('Cancelar a pausa agendada?', `"${r.label}" deixa de ser pausada automaticamente. Se a conta for liberada pela Meta, a campanha volta a veicular.`, 'Cancelar agendamento', true)
    : await confirmDialog('Pausar quando a conta for liberada?', `A Meta não aceita alterações na conta de "${r.label}" agora. O painel guarda o pedido e pausa a campanha direto na Meta assim que a conta voltar a aceitar alterações (confere a cada 5 minutos). Até lá ela aparece como pausada pela conta.`, 'Agendar pausa', true);
  if (!ok) return;
  try { await api.post('/api/actions/pause-when-open', { id: String(r.rt_campaign_id), cancel: !!cancel }); toast(cancel ? 'Agendamento cancelado.' : 'Pausa agendada.'); refresh(); }
  catch (e) { toast(e.message, { error: true, ms: 12000 }); }
}

// ================= raio-x: uma campanha por dentro, ou várias lado a lado =================
async function renderAnalysis(root, ctx,view) {
  const { rangeParams, refresh } = ctx;
  const d = await api.get('/api/campaigns/analysis', rangeParams({ ids: view.analyze.join(',') }));
  const cur = d.currency; const m = (v) => money(v, cur);
  const xf = (x, long) => (long ? dateLong(x) : dateShort(x));
  const axisMoney = (v, axis) => (axis ? (Math.abs(v) < 10000 ? money(v, cur, 0) : moneyCompact(v, cur)) : m(v));
  const charts = [];
  const list = d.campaigns;
  const back = () => { view.analyze = null; toTop(); refresh(); };
  const colorOf = (i) => SERIES[i % SERIES.length];
  const multi = list.length > 1;

  root.append(h('div', { class: 'row' },
    h('button', { class: 'btn', onclick: back }, icon('left', 16), 'Campanhas'),
    h('h2', { style: { fontSize: '17px' } }, multi ? `Comparando ${list.length} campanhas` : 'Raio-x da campanha'),
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn sm ghost', onclick: () => { view.selected = new Set(view.analyze); back(); } }, '+ Escolher outras')));
  if (multi) {
    root.append(h('div', { class: 'row', style: { gap: '8px' } }, list.map((c, i) => h('span', { class: 'chip', title: c.label },
      list.length <= 4 ? h('i', { class: 'dot', style: { background: colorOf(i) } }) : null, h('span', null, c.label),
      h('button', { 'aria-label': `Tirar ${c.label} da comparação`, onclick: () => { view.analyze = view.analyze.filter((id) => id !== c.id); view.selected.delete(c.id); refresh(); } }, '×')))));
  }
  if (!list.length) {
    root.append(card(null, {}, empty('Essas campanhas não têm dados neste período', 'Escolha outro período no topo ou volte para a lista.', h('button', { class: 'btn primary', onclick: back }, 'Voltar para a lista'), illoSelect())));
    return undefined;
  }

  const bench = d.benchmark;
  const vs = (value, ref, { lowerIsBetter = false, fmt } = {}) => {
    if (value === null || value === undefined || ref === null || ref === undefined || !Number.isFinite(value) || !Number.isFinite(ref) || ref === 0) return h('span', null, fmt ? `geral: ${fmt(ref)}` : '');
    const better = lowerIsBetter ? value < ref : value > ref;
    return h('span', null, h('span', { class: `delta ${Math.abs(value - ref) / Math.abs(ref) < 0.03 ? 'flat' : better ? 'good' : 'bad'}` }, better ? '▲ melhor' : '▼ pior'), ` geral: ${fmt(ref)}`);
  };
  const kpis = (t, label) => h('div', { class: 'kpis' },
    tile({ icon: 'megaphone', label: 'Gasto', value: m(t.spend), d: h('span', null, bench.spend ? `${pct(t.spend / bench.spend, 0)} do gasto total do período` : '') }),
    tile({ icon: 'coin', label: 'Receita', value: m(t.revenue), d: h('span', null, label || '') }),
    tile({ icon: t.profit >= 0 ? 'trend' : 'down', label: 'Lucro', value: h('span', { class: t.profit >= 0 ? 'pos' : 'neg' }, m(t.profit)), d: h('span', null, 'receita − gasto em anúncios') }),
    tile({ icon: 'scale', label: 'ROAS', value: roas(t.roas), d: vs(t.roas, bench.roas, { fmt: roas }) }),
    tile({ icon: 'bag', label: 'Compras', value: int(t.purchases), d: h('span', null, `${int(t.ic)} checkout(s) iniciados`) }),
    tile({ icon: 'target', label: 'CPA', value: m(t.cpa), d: vs(t.cpa, bench.cpa, { lowerIsBetter: true, fmt: m }) }),
    tile({ icon: 'click', label: 'Custo por clique', value: m(t.cpc), d: vs(t.cpc, bench.cpc, { lowerIsBetter: true, fmt: m }) }),
    tile({ icon: 'percent', label: 'Checkout → compra', value: pct(t.ic_to_purchase, 0), d: vs(t.ic_to_purchase, bench.ic_to_purchase, { fmt: (v) => pct(v, 0) }) }));
  const verdictBox = (c) => (c.verdict ? h('div', { class: 'verdict' }, badge(c.verdict.label, VERDICT[c.verdict.verdict] || ''),
    h('div', null, h('div', { class: 'd' }, c.verdict.why), h('div', { class: 'small muted' }, `Uma venda se paga até ${m(c.verdict.breakeven_cpa)} de custo; para a meta de ROAS, o CPA alvo é ${m(c.verdict.target_cpa)}.`)))
    : h('div', { class: 'verdict' }, badge('Sem veredito', ''), h('div', { class: 'd' }, 'O produto desta campanha ainda não tem venda registrada: sem o valor da comissão não há ponto de empate.')));
  const bidTxt = (c) => (c.bid_max ? (c.bid_min !== c.bid_max ? `${money(c.bid_min, 'USD', 0)}–${money(c.bid_max, 'USD', 0)}` : money(c.bid_max, 'USD', c.bid_max % 1 ? 2 : 0)) : '—');

  if (!multi) {
    // ---------- uma campanha ----------
    const c = list[0]; const t = c.totals;
    const used = c.daily_budget && c.budget_remaining !== null ? Math.max(0, Math.min(1, 1 - c.budget_remaining / c.daily_budget)) : null;
    const stat = (label, value, sub) => h('div', null, h('span', null, label), h('b', null, value), sub ? h('em', null, sub) : null);
    root.append(card(null, {},
      h('div', { class: 'row', style: { alignItems: 'flex-start' } },
        h('div', { style: { minWidth: 0, flex: '1 1 260px' } }, h('h2', { style: { fontSize: '18px', overflowWrap: 'anywhere' } }, c.label),
          h('div', { class: 'row small muted', style: { marginTop: '6px', gap: '8px' } }, c.status ? badge(...(STATUS[c.status] || [c.status, ''])) : null, [c.account, c.product, c.strategy !== '(não identificada)' ? c.strategy : null, c.structure !== '(não identificada)' ? c.structure : null].filter(Boolean).join(' · '))),
        c.account_id && ['ACTIVE', 'PAUSED'].includes(c.status) ? h('button', { class: `btn ${c.status === 'ACTIVE' ? 'danger' : 'primary'}`, onclick: (e) => setStatus(c, c.status === 'ACTIVE' ? 'pause' : 'activate', refresh, e.currentTarget) }, c.status === 'ACTIVE' ? 'Pausar campanha' : 'Ativar campanha') : null),
      h('div', { class: 'statline', style: { marginTop: '16px' } },
        stat('Orçamento/dia', c.daily_budget ? money(c.daily_budget, 'USD', 0) : '—', used !== null ? `${pct(used, 0)} usado hoje` : null),
        stat('Lance (bid cap)', bidTxt(c)), stat('CPM', c.cpm ? money(c.cpm, 'USD') : '—'),
        stat('Cliques', int(t.clicks)), stat('Receita por clique', m(t.epc)), stat('Conversão', pct(t.cr, 2), 'compras ÷ cliques')),
      h('div', { style: { marginTop: '14px' } }, verdictBox(c))));
    root.append(kpis(t));

    if (c.daily.length > 1) {
      const c1 = h('div'); const c2 = h('div');
      root.append(h('div', { class: 'grid cols-2' },
        card('Receita e gasto por dia', { tools: legend([{ name: 'Receita', color: 'var(--s1)' }, { name: 'Gasto', color: 'var(--s2)' }]) }, c1),
        card('Lucro por dia', { sub: 'acima da linha = lucro, abaixo = prejuízo' }, c2)));
      charts.push(lineChart(c1, { labels: c.daily.map((x) => x.date), xFormat: xf, format: axisMoney,
        series: [{ name: 'Receita', color: 'var(--s1)', values: c.daily.map((x) => x.revenue) }, { name: 'Gasto', color: 'var(--s2)', values: c.daily.map((x) => x.spend) }],
        extra: (i) => [{ name: 'Compras', value: int(c.daily[i].purchases) }, { name: 'ROAS', value: roas(c.daily[i].roas) }] }));
      charts.push(columnChart(c2, { labels: c.daily.map((x) => x.date), values: c.daily.map((x) => x.profit), xFormat: xf, format: axisMoney, name: 'Lucro',
        color: (v) => (v >= 0 ? 'var(--good)' : 'var(--bad)'), extra: (i) => [{ name: 'Receita', value: m(c.daily[i].revenue) }, { name: 'Gasto', value: m(c.daily[i].spend) }] }));
    }

    const v = c.vsl;
    root.append(h('div', { class: 'grid cols-2' },
      card('Do clique à compra', { sub: v ? 'cliques e vendas: RedTrack · dentro da página: VTurb' : 'eventos registrados no RedTrack' }, funnel(c.funnel, int)),
      card('Dentro da VSL', { sub: v ? `${int(v.visitors)} visitas ligadas aos cliques desta campanha` : null },
        v ? h('div', { class: 'statline' },
          stat('Chegam à página', pct(Math.min(1, v.arrive_rate || 0), 0), 'dos cliques no anúncio'), stat('Dão play', pct(v.play_rate, 0), 'de quem abre a página'),
          stat('Chegam ao pitch', pct(v.pitch_rate), 'de quem dá play'), stat('Clicam no botão', pct(v.click_rate, 0), 'de quem vê a oferta'),
          stat('Assistem em média', v.watch_avg !== null ? pct(v.watch_avg, 0) : '—', 'do vídeo'), stat('Compram', v.over_pitch ? pct(Math.min(1, t.purchases / v.over_pitch), 0) : '—', 'de quem vê a oferta'))
          : h('p', { class: 'muted', style: { margin: 0 } }, 'Sem visitas do VTurb ligadas a esta campanha no período (ou o VTurb não está conectado).'))));

    if (c.audience) {
      const a = c.audience;
      const rank = (rowsA) => barList(rowsA.slice(0, 7).map((x) => ({ label: x.label, value: x.clicks, sub: `${int(x.purchases)} venda(s)`, tip: [{ name: 'Cliques', value: int(x.clicks) }, { name: 'Checkouts', value: int(x.ic) }, { name: 'Vendas', value: int(x.purchases) }, { name: 'Vendas por mil cliques', value: x.clicks ? (x.purchases / x.clicks * 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) : '—' }] })), { format: int });
      root.append(h('div', { class: 'section-title' }, h('h2', null, 'Quem clica e quem compra'), h('span', { class: 'sub' }, 'pelo registro de cliques do RedTrack')));
      root.append(h('div', { class: 'grid cols-3' },
        card('País', { sub: 'cliques' }, a.country.length ? rank(a.country) : h('p', { class: 'muted', style: { margin: 0 } }, 'Sem cliques registrados.')),
        card('Sistema', { sub: 'parte dos cliques' }, a.os.length ? h('div', { style: { display: 'grid', gap: '14px' } }, shareBar(a.os.slice(0, 4).map((x, i) => ({ label: x.label, value: x.clicks, color: SERIES[i] })), { format: int }), rank(a.os)) : h('p', { class: 'muted', style: { margin: 0 } }, 'Sem cliques registrados.')),
        card('Posicionamento', { sub: 'cliques' }, a.placement.length ? rank(a.placement) : h('p', { class: 'muted', style: { margin: 0 } }, 'Sem cliques registrados.'))));
    }
    if (c.hours && c.hours.clicks.some((x) => x > 0)) {
      const hr = c.hours;
      const tips = (hour) => [{ name: 'Cliques', value: int(hr.clicks[hour]) }, { name: 'Vendas (pela hora do clique)', value: int(hr.purchases[hour]) }];
      root.append(card('Hora do clique', { sub: 'fuso do painel · quanto mais forte a cor, maior o número' },
        h('div', { style: { display: 'grid', gap: '14px' } },
          h('div', null, h('div', { class: 'small muted', style: { marginBottom: '6px' } }, 'Cliques'), heatStrip(hr.clicks, { tips })),
          h('div', null, h('div', { class: 'small muted', style: { marginBottom: '6px' } }, 'Vendas, pela hora em que a pessoa clicou no anúncio'), heatStrip(hr.purchases, { tips, color: 'var(--s3)' })))));
    }

    const perf = (first, extra = []) => [first, ...extra,
      { key: 'spend', label: 'Gasto', render: (r) => m(r.spend) }, { key: 'revenue', label: 'Receita', render: (r) => m(r.revenue) },
      { key: 'profit', label: 'Lucro', render: (r) => h('span', { class: r.profit >= 0 ? 'pos' : 'neg' }, m(r.profit)) }, { key: 'roas', label: 'ROAS', render: (r) => roasPill(r.roas) },
      { key: 'purchases', label: 'Compras', render: (r) => int(r.purchases) }, { key: 'cpa', label: 'CPA', render: (r) => m(r.cpa) }, { key: 'clicks', label: 'Cliques', render: (r) => int(r.clicks) }, { key: 'ic', label: 'Checkouts', render: (r) => int(r.ic) }];
    root.append(h('div', { class: 'grid cols-2' },
      card('Conjuntos', { sub: `${c.adsets.length} com gasto`, flush: true }, dataTable({ rows: c.adsets, sort: { key: 'spend', dir: 'desc' }, maxHeight: '420px', tight: true, emptyText: 'Sem conjuntos com gasto no período.',
        columns: perf({ key: 'label', label: 'Conjunto', align: 'l', class: 'name', pin: true }, c.adsets.some((x) => x.bid) ? [{ key: 'bid', label: 'Lance', render: (r) => (r.bid ? money(r.bid, 'USD', r.bid % 1 ? 2 : 0) : '—') }] : []) })),
      card('Criativos', { sub: `${c.ads.length} com gasto`, flush: true }, dataTable({ rows: c.ads, sort: { key: 'spend', dir: 'desc' }, maxHeight: '420px', tight: true, emptyText: 'Sem anúncios com gasto no período.',
        columns: perf({ key: 'label', label: 'Criativo', align: 'l', class: 'name', pin: true }) }))));
    return () => charts.forEach((x) => x.destroy());
  }

  // ---------- várias campanhas, lado a lado ----------
  root.append(h('div', { class: 'section-title' }, h('h2', null, 'A seleção somada')));
  root.append(kpis(d.combined.totals, `${list.length} campanhas`));
  const rowsC = list.map((c, i) => ({ ...c, ...c.totals, i }));
  root.append(card('Lado a lado', { flush: true }, dataTable({ rows: rowsC, sort: { key: 'spend', dir: 'desc' }, sticky: true, onRowClick: (r) => { view.analyze = [r.id]; toTop(); refresh(); },
    columns: [
      { key: 'label', label: 'Campanha', align: 'l', class: 'name', pin: true, render: (r) => h('span', { title: r.label }, list.length <= 4 ? h('i', { style: { display: 'inline-block', width: '9px', height: '9px', borderRadius: '50%', background: colorOf(r.i), marginRight: '8px' } }) : null, r.label, h('span', { class: 'sub' }, r.account)) },
      { key: 'verdict', label: 'Veredito', align: 'l', value: (r) => (r.verdict ? r.verdict.label : ''), render: (r) => (r.verdict ? h('span', { title: r.verdict.why }, badge(r.verdict.label, VERDICT[r.verdict.verdict] || '')) : '—') },
      { key: 'status', label: 'Status', align: 'l', render: (r) => (r.status ? badge(...(STATUS[r.status] || [r.status, ''])) : '—') },
      { key: 'bid', label: 'Lance', value: (r) => r.bid_max, render: (r) => bidTxt(r) },
      { key: 'spend', label: 'Gasto', render: (r) => m(r.spend) }, { key: 'revenue', label: 'Receita', render: (r) => m(r.revenue) },
      { key: 'profit', label: 'Lucro', render: (r) => h('span', { class: r.profit >= 0 ? 'pos' : 'neg' }, m(r.profit)) }, { key: 'roas', label: 'ROAS', render: (r) => roasPill(r.roas) },
      { key: 'purchases', label: 'Compras', render: (r) => int(r.purchases) }, { key: 'cpa', label: 'CPA', render: (r) => m(r.cpa) }, { key: 'cpc', label: 'CPC', render: (r) => m(r.cpc) },
      { key: 'cr', label: 'Conv.', render: (r) => pct(r.cr, 2) }, { key: 'ic_to_purchase', label: 'Checkout→compra', render: (r) => pct(r.ic_to_purchase, 0) },
      { key: 'pitch', label: 'Chegam ao pitch', title: 'De quem dá play na VSL, quantos chegam à oferta (VTurb)', value: (r) => (r.vsl ? r.vsl.pitch_rate : null), render: (r) => (r.vsl ? pct(r.vsl.pitch_rate) : '—') },
    ] }), h('p', { class: 'small muted', style: { padding: '0 18px 12px', margin: '8px 0 0' } }, 'Clique numa campanha para abrir o raio-x só dela.')));

  // uma medida por quadro, cada campanha uma barra: comparar fica direto
  const names = (c) => c.label.replace(/^\[[^\]]+\]/, '').slice(0, 60);
  const board = (title, sub, key, fmt, asc = false) => card(title, { sub }, barList(list.map((c) => ({ label: names(c), value: c.totals[key] || 0, tip: [{ name: title, value: fmt(c.totals[key]) }, { name: 'Gasto', value: m(c.totals.spend) }, { name: 'Compras', value: int(c.totals.purchases) }] }))
    .sort((a, b) => (asc ? (a.value || Infinity) - (b.value || Infinity) : b.value - a.value)), { format: fmt }));
  root.append(h('div', { class: 'grid cols-2' },
    board('ROAS', 'receita ÷ gasto · maior é melhor', 'roas', roas), board('CPA', 'custo por compra · menor é melhor', 'cpa', m, true),
    board('Gasto', 'no período', 'spend', m), board('Compras', 'no período', 'purchases', int)));

  const dates = d.combined.daily.map((x) => x.date);
  if (dates.length > 1) {
    const box = h('div');
    if (list.length <= 4) {
      root.append(card('Lucro por dia, por campanha', { tools: legend(list.map((c, i) => ({ name: names(c).slice(0, 34), color: colorOf(i) }))) }, box));
      charts.push(lineChart(box, { labels: dates, xFormat: xf, format: axisMoney, area: false,
        series: list.map((c, i) => ({ name: names(c).slice(0, 34), color: colorOf(i), values: dates.map((dt) => { const x = c.daily.find((y) => y.date === dt); return x ? x.profit : 0; }) })) }));
    } else {
      root.append(card('Receita e gasto por dia — seleção somada', { sub: 'com mais de 4 campanhas, uma linha por campanha vira um emaranhado', tools: legend([{ name: 'Receita', color: 'var(--s1)' }, { name: 'Gasto', color: 'var(--s2)' }]) }, box));
      charts.push(lineChart(box, { labels: dates, xFormat: xf, format: axisMoney,
        series: [{ name: 'Receita', color: 'var(--s1)', values: d.combined.daily.map((x) => x.revenue) }, { name: 'Gasto', color: 'var(--s2)', values: d.combined.daily.map((x) => x.spend) }] }));
    }
  }
  root.append(h('div', { class: 'section-title' }, h('h2', null, 'Cada campanha em uma frase')));
  root.append(h('div', { class: 'grid cols-2' }, list.map((c) => card(null, {},
    h('div', { class: 'vcard' }, h('div', { class: 'row' }, h('b', { style: { overflowWrap: 'anywhere', flex: 1, minWidth: 0 } }, c.label), h('button', { class: 'btn sm', onclick: () => { view.analyze = [c.id]; toTop(); refresh(); } }, 'Raio-x')), verdictBox(c))))));
  return () => charts.forEach((x) => x.destroy());
}
