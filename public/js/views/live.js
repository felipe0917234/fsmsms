// Ao vivo: os checkouts e as vendas de hoje, sessão por sessão (como "Eventos em tempo real" do H&W, com o seu tracking).
import { api } from '../api.js';
import { originCell, originText } from '../checkout-origin.js';
import { h, clear, card, badge, toast, modal, icon, empty, dataTable } from '../ui.js';
import { money, int, pct, ago, dateBr, addDays, timeOf, duration } from '../format.js';
import { videoLabel, videoClock } from './vsl-sales.js';
import { countryLabel } from '../countries.js';

const POLL_MS = 60000;
// estado da tela (fica entre recargas)
const view = { date: null, q: '', stage: 'all', campaign: '', limit: 30, sort: { key: 'last_at', dir: 'desc' }, seen: null, seenDate: null };

const STAGE = { venda: ['Venda', 'good'], recusado: ['Pagamento recusado', 'bad'], pagamento: ['Adicionou Pagamento', 'warn'], checkout: ['Checkout', ''] };
const QUALITY = { robo: ['Robô', 'bad'], teste: ['Teste', 'info'] };
const COLORS = { dropoff: 'var(--deemph)', nao: 'var(--serious)', qual: 'var(--warn)', venda: 'var(--good)' };
const PLATFORM = { INTERNAL_PAYMENTS: 'checkout próprio do H&W', BUY_GOODS: 'BuyGoods' };
const EVENT = {
  ic: ['Entrou no checkout', 'var(--deemph)'], pay: ['Adicionou Pagamento', 'var(--warn)'],
  purchase: ['Compra registrada no RedTrack', 'var(--good)'], order: ['Venda na H&W', 'var(--good)'],
  failed: ['Pagamento recusado (aviso da H&W)', 'var(--bad)'],
};

// Quantas vezes a pessoa tentou pagar e foi recusada (cada aviso de falha do H&W é uma tentativa).
const triesText = (r) => (r && r.tries > 1 ? `${r.tries} tentativas recusadas` : '1 tentativa recusada');
const triesTitle = (r) => (r && r.tries > 1 ? `A pessoa tentou pagar ${r.tries} vezes e foi recusada em todas` : 'Pagamento recusado uma vez');
function stageBadge(s) {
  if (s.stage === 'recusado' && (s.no_click || s.quality === 'ok')) return h('span', { title: triesTitle(s.refusal) }, badge(...STAGE.recusado), s.refusal && s.refusal.tries > 1 ? h('span', { class: 'small neg nowrap', style: { marginLeft: '6px', fontWeight: '600' } }, `${s.refusal.tries}×`) : null);
  if (s.no_click) return badge('Venda sem clique', 'warn');
  if (s.stage !== 'venda' && QUALITY[s.quality]) return badge(...QUALITY[s.quality]);
  return badge(...STAGE[s.stage]);
}
const shortOffer = (s) => (s.offer || s.product || '—').replace(/\s*-\s*VSL.*$/i, '');
const shortOrder = (n) => String(n || '').split(':')[0];
const campaignLabel = (s) => s.campaign_status === 'missing' || !s.campaign ? 'Campanha não identificada' : s.campaign;
const place = (s) => [s.country, s.region].filter(Boolean).join(' · ') || '—';
const hms = (sec) => { if (sec === null || sec === undefined) return '—'; const s = Math.max(0, Math.round(sec)); return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m ${String(s % 60).padStart(2, '0')}s`; };

function matches(s) {
  if (view.stage === 'venda' && s.stage !== 'venda') return false;
  if (view.stage === 'pagamento' && !(s.stage === 'pagamento' && s.quality === 'ok')) return false;
  if (view.stage === 'recusado' && !s.refusal) return false;
  if (view.stage === 'checkout' && !(s.stage === 'checkout' && s.quality === 'ok')) return false;
  if (view.stage === 'nao' && !(s.stage !== 'venda' && s.quality !== 'ok')) return false;
  if (view.stage === 'semclique' && !(s.no_click && s.stage === 'venda')) return false;
  if (view.campaign && s.campaign !== view.campaign) return false;
  if (view.q) {
    const hay = [s.id, s.source, s.account_name, s.campaign, s.adset, s.ad, s.offer, s.product, s.city, s.region, s.country, s.order && s.order.number, s.refusal && s.refusal.number, s.isp, s.vsl_name].join(' ').toLowerCase();
    if (!hay.includes(view.q.toLowerCase())) return false;
  }
  return true;
}

// ---- detalhe de uma sessão ----
function kv(rows) {
  const dl = h('dl', { class: 'kv' });
  for (const [k, v] of rows) { if (v === null || v === undefined || v === '') continue; dl.append(h('dt', null, k), h('dd', null, v)); }
  return dl;
}
function openSession(s) {
  const copy = h('button', { class: 'btn sm ghost', title: 'Copiar o clique', onclick: async () => { try { await navigator.clipboard.writeText(s.id); toast('Clique copiado.'); } catch { toast('Não consegui copiar.', { error: true }); } } }, 'Copiar');
  const timeline = h('ol', { class: 'timeline' });
  let prev = null;
  for (const e of s.events) {
    const [label, color] = EVENT[e.kind] || [e.kind, 'var(--muted)'];
    const gap = prev ? (Date.parse(e.at) - Date.parse(prev)) / 1000 : null;
    const extra = e.kind === 'order' ? `pedido ${shortOrder(e.order)} · ${money(e.amount, 'USD')}${e.how ? ` · ${e.how}` : ''}`
      : e.kind === 'failed' ? `pedido ${e.order}${e.tries > 1 ? ` · ${e.tries} tentativas` : ''}`
      : e.kind === 'purchase' ? money(e.amount, 'USD') : '';
    timeline.append(h('li', null, h('i', { class: 'dot', style: { background: color } }),
      h('div', null, h('strong', null, label), h('div', { class: 'small muted' }, `${timeOf(e.at, true)}${gap !== null && gap >= 1 ? ` · +${duration(gap)}` : ''}${extra ? ` · ${extra}` : ''}`),
        e.kind !== 'order' && e.kind !== 'failed' ? h('div', { class: 'small' }, `Origem do checkout: ${originText(e)}`) : null,
        e.kind === 'purchase' ? h('div', { class: 'small' }, e.vsl_name ? `VSL: ${e.vsl_name} · pitch ${videoClock(e.vsl_pitch_time)}` : 'VSL ainda não identificada nesta compra') : null)));
    prev = e.at;
  }
  const body = h('div', { class: 'live-detail' },
    s.quality !== 'ok' && s.stage !== 'venda' ? h('div', { class: 'note warn' }, icon('info', 16), h('span', null, `Fora das taxas: ${s.reason}.`)) : null,
    s.campaign_status === 'missing' ? h('div', { class: 'note' }, icon('info', 16), h('span', null, 'O evento foi recebido, mas o nome da campanha do anúncio não veio preenchido no rastreamento.')) : null,
    h('section', null, h('h3', null, 'Sessão'), kv([
      ['Clique', s.no_click ? 'sem clique' : h('span', { class: 'row', style: { gap: '6px', justifyContent: 'flex-end' } }, h('span', { class: 'mono' }, s.id), copy)],
      ['Situação', stageBadge(s)],
      ['VSL da compra', s.vsl_name || (s.stage === 'venda' ? s.vsl_status === 'multiple' ? 'Vínculos diferentes nesta sessão; consulte cada compra no histórico.' : 'Ainda não identificada' : null)],
      ['Pitch no VTurb', s.vsl_name ? videoClock(s.vsl_pitch_time) : null],
      ['Origem do checkout', originText(s)], ['Página da saída', s.checkout_page || null], ['Página anterior', s.checkout_from || null],
      ['Primeiro evento', `${timeOf(s.first_at, true)} (${ago(s.first_at)})`],
      ['Último evento', `${timeOf(s.last_at, true)} (${ago(s.last_at)})`],
      ['Checkouts disparados', s.ic_raw > 1 ? `${s.ic_raw} (${s.ic_raw - 1} duplicado${s.ic_raw > 2 ? 's' : ''})` : s.ic_raw ? '1' : null],
    ])),
    h('section', null, h('h3', null, 'Histórico'), timeline),
    h('section', null, h('h3', null, 'Anúncio'), kv([['Fonte', s.source], ['Conta de anúncios', s.account_name || 'Não identificada'], ['Campanha', campaignLabel(s)], ['Conjunto', s.adset], ['Anúncio', s.ad], ['Posicionamento', s.placement], ['Oferta', s.offer || s.product]])),
    h('section', null, h('h3', null, 'Local e aparelho'), kv([['País', countryLabel(s.country)], ['Estado', s.region], ['Cidade', s.city], ['Aparelho', s.device], ['Sistema', s.os], ['Navegador', s.browser], ['Provedor de internet', s.isp]])),
    s.order ? h('section', null, h('h3', null, 'Pedido na H&W'), kv([['Número', s.order.number], ['Comissão', money(s.order.net, 'USD')], ['Status', s.order.status === 'PAID' ? 'Pago' : s.order.status], ['RedTrack', s.order.how]])) : null,
    s.refusal ? h('section', null, h('h3', null, 'Pagamento recusado'), kv([['Pedido', s.refusal.number], ['Quando', `${timeOf(s.refusal.at, true)} (${ago(s.refusal.at)})`], ['Tentativas recusadas', String(s.refusal.tries || 1)], ['Pedidos recusados no clique', s.refusal.count > 1 ? String(s.refusal.count) : null], ['Checkout', PLATFORM[s.refusal.platform] || s.refusal.platform || null], ['Depois disso', s.refusal.recovered ? 'comprou' : 'não comprou até agora']]),
      h('p', { class: 'small muted', style: { margin: '8px 0 0' } }, 'O H&W avisa que o pagamento não foi aprovado, mas não informa o motivo nem o valor.')) : null);
  modal({ title: s.stage === 'recusado' ? 'Pagamento recusado' : s.no_click ? 'Venda sem clique' : 'Sessão do checkout', body, actions: [{ label: 'Fechar', value: null, class: 'primary' }] });
  requestAnimationFrame(() => { const m = document.querySelectorAll('.modal'); if (m.length) m[m.length - 1].classList.add('wide'); });
}

function openWarnings(list) {
  const body = list.length ? h('div', { class: 'warn-list' }, ...list.map((w) => h('div', { class: 'warn-item' },
    h('div', { class: 'row', style: { gap: '8px' } }, badge(w.level === 'bad' ? 'Erro' : w.level === 'info' ? (w.order ? 'Aguardando' : 'Conferir') : 'Atenção', w.level === 'info' ? 'info' : w.level),
      h('strong', null, w.order ? `Pedido ${shortOrder(w.order)}` : 'Compra no RedTrack'), h('span', { class: 'muted small' }, `${timeOf(w.at)} · ${money(w.net, 'USD')}`)),
    h('div', { class: 'small' }, w.text),
    w.clickid ? h('div', { class: 'mono small muted' }, w.clickid) : null)))
    : h('p', { style: { margin: 0 } }, 'Nenhum aviso: todas as vendas do dia estão no RedTrack com o clique certo.');
  modal({ title: 'Avisos de rastreamento', body: h('div', null, body, h('p', { class: 'small muted', style: { marginBottom: 0 } }, 'Detalhes e o lançamento manual ficam em H&W Hub › Pedidos.')), actions: [{ label: 'Abrir H&W Hub', value: 'hub', class: 'ghost' }, { label: 'Fechar', value: null, class: 'primary' }] })
    .then((v) => { if (v === 'hub') location.hash = '#/hwhub'; });
}

const COLUMNS = [
  { key: 'last_at', label: 'Quando', align: 'l', render: (s) => h('div', null, h('div', { class: 'nowrap' }, timeOf(s.last_at)), h('div', { class: 'small muted nowrap' }, ago(s.last_at))) },
  { key: 'stage', label: 'Evento', align: 'l', value: (s) => ({ venda: 3, recusado: 2.5, pagamento: 2, checkout: 1 })[s.stage] - (s.quality === 'ok' ? 0 : 0.5), render: stageBadge },
  { key: 'id', label: 'Clique', align: 'l', render: (s) => (s.no_click ? h('span', { class: 'muted small' }, '—') : h('span', { class: 'mono small', title: s.id }, `${s.id.slice(0, 10)}…`)) },
  { key: 'offer', label: 'Oferta', align: 'l', value: shortOffer, render: (s) => h('span', { class: 'nowrap' }, shortOffer(s)) },
  { key: 'campaign', label: 'Conta · campanha · anúncio', align: 'l', render: (s) => h('div', { class: 'live-camp' },
    h('div', { class: s.account_name ? 'small live-account' : 'small muted', title: s.account_name ? `Conta de anúncios: ${s.account_name}` : 'Sem vínculo confirmado com uma conta de anúncios' }, s.account_name ? `Conta: ${s.account_name}` : s.source || 'Conta não identificada'),
    h('div', { title: s.campaign || campaignLabel(s) }, campaignLabel(s)), s.ad ? h('div', { class: 'small muted', title: `${s.adset} › ${s.ad}` }, s.ad) : null) },
  { key: 'order', label: 'Pedido', align: 'l', value: (s) => (s.order ? s.order.net : 0), render: (s) => (s.order ? h('div', null, h('div', { class: 'nowrap' }, shortOrder(s.order.number)), h('div', { class: 'small muted' }, money(s.order.net, 'USD')), s.refusal ? h('div', { class: 'small muted', title: `Antes da compra o pagamento foi recusado (pedido ${s.refusal.number}).` }, 'após recusa') : null)
    : s.refusal ? h('div', null, h('div', { class: 'nowrap small', title: s.refusal.number }, s.refusal.number), h('div', { class: s.refusal.recovered ? 'small muted' : 'small neg' }, s.refusal.recovered ? `recusado antes da compra${s.refusal.tries > 1 ? ` · ${s.refusal.tries} tentativas` : ''}` : s.refusal.tries > 1 ? triesText(s.refusal) : 'recusado')) : h('span', { class: 'muted' }, '—')) },
  { key: 'vsl_name', label: 'VSL da compra', align: 'l', render: (s) => s.vsl_name ? h('div', { class: 'vsl-sale-video', title: s.vsl_name }, videoLabel({ name: s.vsl_name, product: s.product }), h('span', { class: 'sub' }, `Pitch ${videoClock(s.vsl_pitch_time)}`)) : h('span', { class: 'small muted' }, s.stage === 'venda' ? s.vsl_status === 'multiple' ? 'Ver por compra' : 'Não identificada' : '—') },
  { key: 'checkout_origin', label: 'Origem do checkout', align: 'l', render: originCell },
  { key: 'country', label: 'Local', align: 'l', value: place, render: (s) => h('div', null, countryLabel(s.country, s.region), s.city ? h('div', { class: 'small muted' }, s.city) : null) },
  { key: 'os', label: 'Aparelho', align: 'l', render: (s) => h('div', { class: 'small' }, s.os || '—', s.device ? h('div', { class: 'muted' }, s.device) : null) },
  { key: 'act', label: '', sortable: false, render: (s) => h('button', { class: 'btn sm ghost', onclick: (e) => { e.stopPropagation(); openSession(s); } }, icon('eye', 15), 'Ver') },
];

// ---- tela ----
export async function render(root, { state: app }) {
  const today = app.today;
  if (!view.date || (view.date !== today && view.date !== addDays(today, -1))) view.date = today;
  let data = null; let poll = null; let tick = null; let loading = false;

  // partes que se atualizam sem recriar a barra de busca (não perde o foco de quem está digitando)
  const statusEl = h('div', { class: 'row live-status' });
  const funnelEl = h('div');
  const kpisEl = h('div', { class: 'kpis live-kpis' });
  const tableEl = h('div');
  const warnBtn = h('button', { class: 'btn sm', onclick: () => data && openWarnings(data.warnings) });
  const campSel = h('select', { 'aria-label': 'Campanha', onchange: (e) => { view.campaign = e.target.value; view.limit = 30; drawTable(); } });

  const daySeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Dia' },
    ...[['Hoje', today], ['Ontem', addDays(today, -1)]].map(([label, d]) => h('button', { 'aria-pressed': String(view.date === d), onclick: () => { if (view.date === d) return; view.date = d; view.limit = 30; for (const b of daySeg.children) b.setAttribute('aria-pressed', String(b.textContent === label)); load(); } }, label)));

  const search = h('input', { type: 'search', class: 'camp-search', placeholder: 'Buscar conta, campanha, anúncio…', value: view.q, 'aria-label': 'Buscar', enterKeyHint: 'search',
    oninput: (e) => { view.q = e.target.value; view.limit = 30; drawTable(); } });
  const stageSel = h('select', { 'aria-label': 'Evento', onchange: (e) => { view.stage = e.target.value; view.limit = 30; drawTable(); } },
    ...[['all', 'Todos os eventos'], ['venda', 'Vendas'], ['pagamento', 'Adicionou Pagamento'], ['recusado', 'Pagamento recusado'], ['checkout', 'Só entraram no checkout'], ['nao', 'Robôs e testes'], ['semclique', 'Vendas sem clique']]
      .map(([v, l]) => h('option', { value: v, selected: view.stage === v }, l)));

  root.append(
    h('div', { class: 'row live-top' }, daySeg, statusEl),
    card('Funil do checkout', { sub: 'cada clique que chegou ao checkout conta uma vez' }, funnelEl),
    kpisEl,
    card('Eventos', { flush: true, tools: h('div', { class: 'row', style: { gap: '8px' } }, warnBtn) },
      h('div', { class: 'row live-tools' }, search, stageSel, campSel), tableEl));

  function drawStatus() {
    clear(statusEl);
    if (!data) return;
    const p = data.pull || {};
    if (!data.is_today) { statusEl.append(badge(`Dia ${dateBr(data.date)}`, 'plain')); return; }
    statusEl.append(h('span', { class: 'livedot', 'aria-hidden': 'true' }),
      h('span', { class: 'small' }, h('strong', null, 'Ao vivo'), h('span', { class: 'muted', 'data-ago': p.at || data.generated_at }, ` · RedTrack ${p.at ? ago(p.at) : 'pela sincronização'}`)));
    if (p.error) statusEl.append(badge('RedTrack não respondeu', 'warn'), h('span', { class: 'small muted', title: p.error }, 'mostrando o último dado'));
  }

  function drawFunnel() {
    clear(funnelEl);
    const f = data.funnel;
    if (!f.total) { funnelEl.append(empty('Nenhum checkout neste dia ainda', 'Quando alguém clicar no botão da VSL e abrir o checkout, aparece aqui.')); return; }
    const parts = [['Drop-off', 'só entraram no checkout', f.dropoff, COLORS.dropoff], ['Não qualificados', 'robôs e testes', f.nao_qualificados, COLORS.nao],
      ['Qualificados', f.recusados ? `adicionaram pagamento · ${int(f.recusados)} recusado${f.recusados > 1 ? 's' : ''}` : 'adicionaram pagamento', f.qualificados, COLORS.qual], ['Vendas', 'compraram', f.vendas, COLORS.venda]];
    const bar = h('div', { class: 'sharebar live-bar', role: 'img', 'aria-label': parts.map(([l, , v]) => `${l}: ${v}`).join(', ') });
    for (const [l, , v, c] of parts) if (v > 0) bar.append(h('i', { style: { width: `${(v / f.total) * 100}%`, background: c }, title: `${l}: ${v} (${pct(v / f.total)})` }));
    funnelEl.append(bar, h('div', { class: 'flegend' }, ...parts.map(([l, sub, v, c]) => h('div', null,
      h('div', { class: 'fl-label' }, h('i', { style: { background: c } }), l),
      h('div', { class: 'fl-value' }, h('strong', null, pct(v / f.total)), h('span', { class: 'muted' }, ` · ${int(v)}`)),
      h('div', { class: 'small muted' }, sub)))),
    h('p', { class: 'small muted', style: { margin: '10px 0 0' } }, `${int(f.total)} checkouts no dia (1 por clique).`));
  }

  function drawKpis() {
    clear(kpisEl);
    const k = data.kpis;
    const tile = (label, value, foot, opts = {}) => h('div', { class: `tile${opts.live ? ' live' : ''}`, title: opts.hint || null },
      h('div', { class: 'label' }, h('span', { class: 'lt' }, label)), h('div', { class: 'value', ...(opts.attrs || {}) }, value), h('div', { class: 'foot' }, foot || h('span')));
    const f = k.filtered;
    const out = [f.robo && `${f.robo} robô${f.robo > 1 ? 's' : ''}`, f.teste && `${f.teste} teste${f.teste > 1 ? 's' : ''}`, f.duplicados && `${f.duplicados} duplicado${f.duplicados > 1 ? 's' : ''}`].filter(Boolean);
    kpisEl.append(
      tile('Última venda', k.last_sale_at ? timeOf(k.last_sale_at) : '—', k.last_sale_at ? ago(k.last_sale_at) : 'nenhuma venda no dia'),
      tile('Tempo sem vendas', data.is_today && k.last_sale_at ? hms(k.since_last_sale_s) : '—', data.is_today ? 'desde a última venda' : 'só para hoje',
        { live: data.is_today && !!k.last_sale_at, attrs: data.is_today && k.last_sale_at ? { 'data-since': k.last_sale_at } : {} }),
      tile('Frequência de vendas', k.sale_every_s ? `1 a cada ${duration(k.sale_every_s)}` : '—', `${int(k.sales)} venda${k.sales === 1 ? '' : 's'} no dia`),
      tile('Checkouts', int(k.ic), out.length ? `fora: ${out.join(', ')}` : 'sessões, 1 por clique', { hint: 'Cliques que abriram o checkout (InitiateCheckout), um por clique. Robôs, testes e disparos duplicados ficam de fora.' }),
      tile('Checkouts qualificados', int(k.ic_qualified), 'adicionaram pagamento', { hint: 'Adicionaram os dados de pagamento (AddPaymentInfo) ou compraram.' }),
      tile('Pagamentos recusados', int(k.refused || 0), k.refused || k.refused_recovered ? `${k.refusal_rate !== null && k.refusal_rate !== undefined ? `${pct(k.refusal_rate)} das tentativas` : 'sem venda para comparar'}${k.refused_recovered ? ` · ${int(k.refused_recovered)} comprou depois` : ''}` : 'nenhum aviso de falha no dia',
        { hint: 'Pedidos criados no checkout cujo pagamento não foi aprovado, segundo o aviso do H&W. Quem comprou depois no mesmo clique não entra na conta. Taxa = recusados ÷ (recusados + vendas).' }),
      tile('Vendas', int(k.sales), k.sales_direct ? `${int(k.sales - k.sales_direct)} na H&W · ${int(k.sales_direct)} na Everflow` : 'pedidos pagos na H&W'),
      tile('Faturamento', money(k.revenue, 'USD'), 'comissões do dia'),
      tile('CR', k.cr !== null ? pct(k.cr) : '—', 'vendas ÷ checkouts'),
      tile('CR qualificado', k.cr_qualified !== null ? pct(k.cr_qualified) : '—', 'vendas ÷ qualificados'));
  }

  function drawWarn() {
    clear(warnBtn);
    const n = data.warnings.filter((w) => w.level !== 'info').length;
    warnBtn.append(icon('alert', 15), 'Avisos de rastreamento', h('span', { class: `count-pill${n ? ' on' : ''}` }, String(data.warnings.length)));
    warnBtn.title = data.warnings.length ? `${data.warnings.length} aviso(s) — clique para ver` : 'Nenhum aviso';
  }

  function drawCampaigns() {
    const camps = [...new Set(data.sessions.map((s) => s.campaign).filter(Boolean))].sort();
    if (view.campaign && !camps.includes(view.campaign)) camps.unshift(view.campaign);
    clear(campSel).append(h('option', { value: '' }, 'Todas as campanhas'), ...camps.map((c) => h('option', { value: c, selected: view.campaign === c }, c.length > 60 ? `${c.slice(0, 58)}…` : c)));
  }

  let fresh = new Set();
  function drawTable() {
    if (!data) return;
    clear(tableEl);
    const rows = data.sessions.filter(matches);
    const col = COLUMNS.find((c) => c.key === view.sort.key);
    const val = (r) => (col && col.value ? col.value(r) : r[view.sort.key]);
    if (col) rows.sort((a, b) => { const x = val(a); const y = val(b); const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? '')); return view.sort.dir === 'asc' ? c : -c; });
    const shown = rows.slice(0, view.limit);
    tableEl.append(dataTable({
      rows: shown, sort: view.sort, tight: true, onRowClick: openSession, columns: COLUMNS,
      emptyText: data.sessions.length ? 'Nenhum evento com esses filtros.' : 'Nenhum checkout neste dia ainda.',
      rowClass: (s) => [fresh.has(s.id) ? 'flash' : '', s.stage !== 'venda' && s.quality !== 'ok' ? 'dim' : ''].filter(Boolean).join(' '),
    }));
    if (rows.length > shown.length) tableEl.append(h('div', { class: 'row', style: { justifyContent: 'center', padding: '12px' } },
      h('button', { class: 'btn sm', onclick: () => { view.limit += 30; drawTable(); } }, `Mostrar mais (${int(rows.length - shown.length)} restantes)`)));
    else if (rows.length) tableEl.append(h('div', { class: 'small muted', style: { padding: '10px 14px' } }, `${int(rows.length)} ${rows.length === 1 ? 'sessão' : 'sessões'}${rows.length !== data.sessions.length ? ` de ${int(data.sessions.length)}` : ''}.`));
  }

  function noticeSales() {
    const paid = data.sessions.filter((s) => s.order && s.order.status === 'PAID');
    const ids = new Set(paid.map((s) => s.order.id));
    fresh = new Set();
    if (view.seen && view.seenDate === data.date && data.is_today) {
      const novas = paid.filter((s) => !view.seen.has(s.order.id));
      for (const s of novas) fresh.add(s.id);
      if (novas.length === 1) { const s = novas[0]; toast(`Nova venda: ${money(s.order.net, 'USD')} · ${shortOffer(s)}${s.campaign ? ` · ${s.campaign.slice(0, 40)}` : ''}`, { ms: 9000 }); }
      else if (novas.length > 1) toast(`${novas.length} vendas novas: ${money(novas.reduce((t, s) => t + s.order.net, 0), 'USD')}`, { ms: 9000 });
    }
    view.seen = ids; view.seenDate = data.date;
  }

  async function load() {
    if (loading) return; loading = true;
    try {
      data = await api.get('/api/aovivo', { date: view.date });
      noticeSales(); drawStatus(); drawFunnel(); drawKpis(); drawWarn(); drawCampaigns(); drawTable();
    } catch (e) {
      if (!data) throw e;
      toast(`Não consegui atualizar: ${e.message}`, { error: true });
    } finally { loading = false; }
  }

  await load();
  // atualiza sozinho a cada minuto (só hoje e com a aba visível) e o relógio de "tempo sem vendas" a cada segundo
  poll = setInterval(() => { if (data && data.is_today && document.visibilityState === 'visible') load(); }, POLL_MS);
  tick = setInterval(() => {
    for (const el of document.querySelectorAll('[data-since]')) el.textContent = hms((Date.now() - Date.parse(el.dataset.since)) / 1000);
    for (const el of document.querySelectorAll('[data-ago]')) el.textContent = ` · RedTrack ${ago(el.dataset.ago)}`;
  }, 1000);
  const onVis = () => { if (document.visibilityState === 'visible' && data && data.is_today) load(); };
  document.addEventListener('visibilitychange', onVis);
  return () => { clearInterval(poll); clearInterval(tick); document.removeEventListener('visibilitychange', onVis); };
}
