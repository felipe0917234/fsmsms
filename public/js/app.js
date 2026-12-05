// Casca do painel: menu, período, moeda, sincronização e troca de telas.
import { api } from './api.js';
import { h, clear, toast, icon } from './ui.js';
import { illoGrowth } from './illustrations.js';
import { dateRangePicker } from './date-range.js';
import { PRESETS, presetRanges, comparisonOf } from './period.js';
import { addDays, ago, dateBr, setTimeZone, tzName, nowInPanelTz } from './format.js';
import { isBusy, syncProgress, dataStamp } from './calm.js';

const ROUTES = [
  { group: 'Operação' },
  { path: '/', title: 'Visão geral', icon: 'home', load: () => import('./views/overview.js'), range: true },
  { path: '/ao-vivo', title: 'Ao vivo', icon: 'pulse', load: () => import('./views/live-hub.js') },
  { path: '/paginas', title: 'Saúde das páginas', short: 'Páginas', icon: 'eye', load: () => import('./views/page-health.js') },
  { path: '/decisoes', title: 'Decisões', icon: 'bulb', load: () => import('./views/decisions.js') },
  { path: '/alertas', title: 'Alertas', icon: 'alert', load: () => import('./views/alerts.js'), count: () => (state.status ? state.status.alerts_active : 0) },
  { path: '/gatilhos', title: 'Gatilhos', icon: 'shield', load: () => import('./views/guard.js') },
  { group: 'Tráfego' },
  { path: '/campanhas', title: 'Gerenciador de campanhas', nav: 'Gerenciador de campanhas', short: 'Campanhas', icon: 'target', load: () => import('./views/campaigns.js'), range: true, compare: true },
  { path: '/resultado-criativos', title: 'Resultado por criativo', nav: 'Resultado por criativo', short: 'Criativos', icon: 'palette', load: () => import('./views/creative-results.js') },
  { path: '/newsbreak', title: 'NewsBreak', icon: 'compass', load: () => import('./views/newsbreak.js'), range: true },
  { path: '/vsl', title: 'VSL (VTurb)', icon: 'play', load: () => import('./views/vsl.js'), range: true },
  { path: '/explorador', title: 'Explorador de tracking', short: 'Explorador', icon: 'compass', load: () => import('./views/explore.js'), range: true },
  { path: '/contas', title: 'Contas de anúncio', icon: 'card', load: () => import('./views/accounts.js'), range: true },
  { path: '/organizacao', title: 'Organização', icon: 'table', load: () => import('./views/org.js') },
  { path: '/rejeicoes', title: 'Rejeições e restrições', short: 'Rejeições', icon: 'shield', load: () => import('./views/rejections.js') },
  { path: '/estudio', title: 'Estúdio de criativos', short: 'Estúdio', icon: 'spark', load: () => import('./views/studio.js') },
  { path: '/criativos', title: 'Biblioteca de criativos', short: 'Biblioteca', icon: 'table', load: () => import('./views/creatives.js'), range: true },
  { path: '/nomes', title: 'Padrão de nomes', short: 'Nomes', icon: 'edit', load: () => import('./views/naming.js') },
  { group: 'Dinheiro' },
  { path: '/vendas', title: 'Vendas e conversões', short: 'Vendas', icon: 'cart', load: () => import('./views/sales.js'), range: true },
  { path: '/financeiro', title: 'Financeiro', icon: 'wallet', load: () => import('./views/finance.js'), range: true },
  { group: 'H&W' },
  { path: '/hwhub', title: 'H&W Hub', icon: 'hub', load: () => import('./views/hwhub.js'), range: true },
  { group: 'Everflow' },
  { path: '/sip', title: 'Everflow', nav: 'Vendas Everflow', short: 'Everflow', icon: 'globe', load: () => import('./views/sip.js'), range: true },
  { group: 'Sistema' },
  { path: '/notificacoes', title: 'Notificações', icon: 'bell', load: () => import('./views/notify.js') },
  { path: '/mcp', title: 'MCP', icon: 'plug', load: () => import('./views/mcp.js') },
  { path: '/sync', title: 'Sincronização', icon: 'sync', load: () => import('./views/synclog.js') },
  { path: '/config', title: 'Configurações', icon: 'gear', load: () => import('./views/settings.js') },
];
const PAGES = ROUTES.filter((r) => r.path);
const TABBAR = ['/', '/decisoes', '/campanhas', '/vsl'];


export const store = {
  get(k, d) { try { const v = localStorage.getItem(`controle.${k}`); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`controle.${k}`, JSON.stringify(v)); } catch { /* sem armazenamento: segue em memória */ } },
};

export const state = { status: null, today: null, preset: store.get('preset', '7d'), from: null, to: null, currency: null, compare: store.get('compare', null) };
let current = { cleanup: null, route: null, seq: 0 };

function applyPreset() {
  if (state.preset === 'custom') {
    const c = store.get('custom', null);
    if (c && c.from && c.to) { state.from = c.from; state.to = c.to; return; }
    state.preset = '7d';
  }
  const p = PRESETS.find((x) => x.id === state.preset) || PRESETS.find((x) => x.id === '7d');
  if (p.id !== state.preset) state.preset = p.id;
  [state.from, state.to] = p.range(state.today, state.status && state.status.data_since);
}
export const rangeParams = (extra = {}) => ({ from: state.from, to: state.to, currency: state.currency, ...extra });
/** Período de comparação escolhido no seletor (só as telas que comparam usam); null quando desligado. */
export const comparisonRange = () => comparisonOf(state.compare, state.from, state.to);
export const rangeLabel = () => (state.preset !== 'custom' ? PRESETS.find((p) => p.id === state.preset).label : `${dateBr(state.from)} – ${dateBr(state.to)}`);

// ---- visual (skin) ----
export const SKINS = [
  { id: 'aurora', name: 'Aurora', desc: 'Escuro, com vidro e brilho. Moderno, para olhar por horas.', theme: '#080c18',
    prev: { side: '#141a2e', page: '#080c18', card: '#1a2138', a: '#9085e9', b: '#3987e5' } },
  { id: 'studio', name: 'Studio', desc: 'Claro e limpo, estilo relatório. Ótimo de dia e para imprimir.', theme: '#f3f4f7',
    prev: { side: '#ffffff', page: '#f3f4f7', card: '#ffffff', a: '#2a78d6', b: '#eb6834' } },
  { id: 'carbono', name: 'Carbono', desc: 'Preto, denso e direto, como mesa de operações.', theme: '#090909',
    prev: { side: '#0c0c0c', page: '#090909', card: '#1c1c1c', a: '#c8f04a', b: '#199e70' } },
  { id: 'brasa', name: 'Brasa', desc: 'Preto e laranja, no estilo da H&W. Forte e direto.', theme: '#121213',
    prev: { side: '#0b0b0c', page: '#121213', card: '#242427', a: '#ff5a1f', b: '#7a3418' } },
  { id: 'ciano', name: 'Ciano', desc: 'Preto com azul ciano, peças arredondadas e brilho fino. O mais moderno.', theme: '#04070a',
    prev: { side: '#070b0e', page: '#04070a', card: '#101920', a: '#22d3ee', b: '#0ea5e9' } },
];
export function applySkin(id, persist = true) {
  const skin = SKINS.find((x) => x.id === id) || SKINS[0];
  document.documentElement.dataset.skin = skin.id;
  const meta = document.getElementById('theme-color'); if (meta) meta.setAttribute('content', skin.theme);
  if (persist) store.set('skin', skin.id);
  return skin.id;
}
const currentSkin = () => document.documentElement.dataset.skin || 'aurora';
function skinPreview(p) {
  return h('span', { class: 'skin-prev', style: { background: p.page } }, h('i', { style: { background: p.side } }),
    h('span', { class: 'p-main' }, h('i', { class: 'p-card', style: { background: p.card } }),
      h('span', { class: 'p-bars' }, [9, 14, 11, 18, 22].map((x, i) => h('i', { style: { height: `${x}px`, background: i === 4 ? p.a : i === 3 ? p.b : p.card } })))));
}
function skinControl() {
  const wrap = h('div', { class: 'pop-wrap' });
  const btn = h('button', { class: 'icon-btn', title: 'Trocar o visual do painel', 'aria-label': 'Trocar o visual', 'aria-haspopup': 'true' }, icon('palette'));
  let pop = null;
  const close = () => { if (pop) { pop.remove(); pop = null; document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', esc); } };
  const outside = (e) => { if (!wrap.contains(e.target)) close(); };
  const esc = (e) => { if (e.key === 'Escape') { close(); btn.focus(); } };
  btn.addEventListener('click', () => {
    if (pop) return close();
    pop = h('div', { class: 'pop skins', role: 'radiogroup', 'aria-label': 'Visual do painel' }, h('h3', null, 'Visual do painel'),
      SKINS.map((sk) => h('button', { class: 'skin-opt', role: 'radio', 'aria-checked': String(currentSkin() === sk.id), onclick: () => {
        applySkin(sk.id); close(); renderTools(); refresh();
        api.put('/api/settings', { settings: { 'ui.skin': sk.id } }).catch(() => { /* fica só neste aparelho */ });
      } }, skinPreview(sk.prev), h('span', null, h('b', null, sk.name), h('small', null, sk.desc)))),
      h('div', { class: 'small muted' }, 'A escolha vale para este aparelho e fica como padrão nos outros.'));
    wrap.append(pop);
    document.addEventListener('mousedown', outside); document.addEventListener('keydown', esc);
  });
  wrap.append(btn);
  return wrap;
}

// ---- barra superior ----
let closeRange = null;
function rangeControl() {
  const wrap = h('div', { class: 'pop-wrap' });
  const canCompare = !!(current.route && current.route.compare);
  const cmpNow = canCompare ? comparisonRange() : null;
  const short = (d) => dateBr(d).slice(0, 5);
  const btn = h('button', { class: 'btn range-trigger', 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
    title: cmpNow ? `Período: ${dateBr(state.from)} a ${dateBr(state.to)} · comparando com ${dateBr(cmpNow.from)} a ${dateBr(cmpNow.to)}` : 'Selecionar período no calendário' },
  icon('calendar', 16), rangeLabel(), !cmpNow && state.preset !== 'custom' && state.from !== state.to ? h('span', { class: 'muted small' }, ` ${short(state.from)}–${short(state.to)}`) : null,
  cmpNow ? h('span', { class: 'cmp-tag' }, `vs. ${short(cmpNow.from)}–${short(cmpNow.to)}`) : null);
  let pop = null;
  const close = () => { if (pop) { pop.remove(); pop = null; btn.setAttribute('aria-expanded', 'false'); document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', esc); } closeRange = null; };
  const outside = (e) => { if (!wrap.contains(e.target)) close(); };
  const esc = (e) => { if (e.key === 'Escape') { close(); btn.focus(); } };
  const choose = (r) => {
    state.preset = r.preset; store.set('preset', r.preset);
    if (r.preset === 'custom') store.set('custom', { from: r.from, to: r.to });
    // A comparação só é alterada pelas telas que a mostram; nas outras, o que estava escolhido fica guardado.
    if (canCompare) { state.compare = r.compare ? (r.compare.mode === 'custom' ? { mode: 'custom', from: r.compare.from, to: r.compare.to } : { mode: 'previous' }) : null; store.set('compare', state.compare); }
    applyPreset(); close(); renderTools(); refresh();
  };
  btn.addEventListener('click', () => {
    if (pop) return close();
    const since = state.status && state.status.data_since;
    const two = !isPhone() && window.innerWidth >= 1180;
    pop = h('div', { class: `pop range-pop${two ? ' two' : ''}`, role: 'dialog', 'aria-label': 'Selecionar período' },
      dateRangePicker({ from: state.from, to: state.to, today: state.today, preset: state.preset,
        presets: presetRanges(state.today, since),
        compare: cmpNow, allowCompare: canCompare, tzLabel: state.status && state.status.timezone ? tzName(state.status.timezone) : '', months: two ? 2 : 1,
        onApply: choose, onCancel: () => { close(); btn.focus(); } }));
    wrap.append(pop); btn.setAttribute('aria-expanded', 'true');
    // A folha abre alinhada à direita do botão. Se assim ela passar por cima do menu lateral (ou sair da tela), vai para a
    // direita: de preferência alinhada à esquerda do botão, sem passar da borda da janela.
    if (!isPhone()) {
      const box = pop.getBoundingClientRect(); const side = document.getElementById('side');
      const sideRight = side ? side.getBoundingClientRect().right : 0;
      const minLeft = (sideRight > 0 && sideRight < window.innerWidth / 2 ? sideRight : 0) + 12;
      if (box.left < minLeft) {
        const maxLeft = window.innerWidth - 12 - box.width;
        const target = Math.max(12, Math.min(maxLeft, Math.max(minLeft, btn.getBoundingClientRect().left)));
        pop.style.right = `${-Math.round(target - box.left)}px`;
      }
    }
    closeRange = close;
    document.addEventListener('mousedown', outside); document.addEventListener('keydown', esc);
    pop.querySelector('.calendar-day[tabindex="0"]')?.focus({ preventScroll: true });
  });
  wrap.append(btn);
  return wrap;
}

let syncing = false;
let syncStep = null; // andamento da sincronização pedida pelo botão: { total, done, pending }
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * Atualizar: a tela mostra na hora o que já está gravado e a busca nas plataformas segue em segundo plano. O RedTrack
 * leva perto de um minuto; em vez de segurar a tela até ele terminar, cada parte que chega já entra nos números.
 */
async function syncNow() {
  if (syncing) return;
  syncing = true; syncStep = null; renderTools();
  refresh();
  let errors = []; let failed = null;
  try {
    const started = await api.post('/api/sync', { wait: false });
    const names = started.jobs || [];
    const until = Date.now() + 6 * 60000;
    let seen = 0;
    for (;;) {
      const p = syncProgress(names, await api.get('/api/sync/state'));
      syncStep = { total: p.total, done: p.done.length, pending: p.pending.map((x) => x.label) };
      paintSync();
      // Chegou uma parte nova: entra na tela sem piscar (e só quando ninguém estiver editando).
      if (p.done.length > seen) { seen = p.done.length; if (!p.finished && p.done.some((n) => n !== 'fx')) softRefresh(); }
      errors = p.errors;
      if (p.finished) break;
      if (Date.now() > until) { failed = 'A sincronização continua rodando no servidor. Os números entram na tela conforme ela terminar.'; break; }
      await pause(2500);
    }
  } catch (e) { if (e.status === 401) { syncing = false; syncStep = null; return; } failed = e.message; }
  syncing = false; syncStep = null;
  if (failed) toast(failed, { error: true, ms: 9000 });
  else if (errors.length) toast(`Sincronização com erro: ${errors.map((x) => `${x.label} — ${x.message}`).join(' | ')}`, { error: true, ms: 9000 });
  else toast('Dados atualizados.');
  try { await loadStatus(); lastStamp = dataStamp(state.status); } catch { /* sem conexão: o aviso acima já explicou */ }
  softRefresh();
}
/** Atualiza só o botão de sincronização (sem remontar a barra, para não fechar o que estiver aberto nela). */
function paintSync() {
  const btn = document.getElementById('sync-btn');
  if (!btn) return;
  const lbl = btn.querySelector('.lbl');
  if (lbl) lbl.textContent = syncStep && syncStep.total ? `Sincronizando ${syncStep.done}/${syncStep.total}` : 'Sincronizando…';
  btn.title = syncStep && syncStep.pending.length ? `A tela já mostra o que estava gravado. Buscando agora: ${syncStep.pending.join(', ')}. Pode continuar usando o painel.` : 'Buscando dados novos nas plataformas. Pode continuar usando o painel.';
}

/** Volta a tela para o topo. No celular quem rola é o miolo (#scroll); no computador, a página. */
export function toTop() {
  const sc = document.getElementById('scroll');
  if (sc && sc.scrollHeight > sc.clientHeight + 1 && getComputedStyle(sc).overflowY !== 'visible') sc.scrollTop = 0; else window.scrollTo(0, 0);
}

/** Tela de celular (mesmo corte do CSS). */
export const phoneQuery = window.matchMedia('(max-width: 940px)');
export const isPhone = () => phoneQuery.matches;

function renderTools() {
  if (closeRange) closeRange();
  const el = clear(document.getElementById('top-tools'));
  const sub = clear(document.getElementById('subtools'));
  const route = current.route;
  if (route && route.range) {
    // No celular, período e moeda ficam numa faixa abaixo do topo (rola com a página); o topo fica só com título e atualizar.
    const target = isPhone() ? sub : el;
    target.append(rangeControl());
    target.append(h('div', { class: 'seg', role: 'group', 'aria-label': 'Moeda' },
      ['USD', 'BRL'].map((c) => h('button', { 'aria-pressed': String(state.currency === c), title: c === 'BRL' ? 'Reais (convertido pela cotação de cada dia)' : 'Dólares', onclick: () => { state.currency = c; store.set('currency', c); renderTools(); refresh(); } }, c === 'USD' ? 'US$' : 'R$'))));
  }
  sub.hidden = !sub.childNodes.length;
  if (state.status && state.status.timezone) {
    // Relógio do painel: o dia vira à meia-noite deste fuso (o da conta de anúncio), não do computador.
    el.append(h('span', { class: 'tz-chip', title: `Todos os dias do painel (vendas, gasto, lucro, "hoje" e "ontem") seguem o fuso da conta de anúncio: ${state.status.timezone}. O dia vira à meia-noite de lá — o mesmo dia do Gerenciador de Anúncios e do DirectAds. Para trocar: Configurações › Sincronização e tracking.` },
      h('span', { class: 'muted' }, 'Fuso '), tzName(state.status.timezone), h('b', { class: 'num' }, ` · ${nowInPanelTz()}`)));
  }
  const s = state.status && state.status.sync;
  const last = s && s.redtrack && s.redtrack.last_ok ? s.redtrack.last_ok.finished_at : null;
  el.append(h('button', { class: 'btn', id: 'sync-btn', disabled: syncing, title: last ? `Mostra os números mais recentes e busca dados novos nas plataformas. Última sincronização do RedTrack: ${ago(last)}` : 'Ainda não sincronizado', onclick: () => syncNow() },
    syncing ? h('span', { class: 'spin' }) : icon('refresh', 16), h('span', { class: 'lbl' }, syncing ? 'Sincronizando…' : 'Atualizar'), !syncing && last ? h('span', { class: 'muted small' }, `· ${ago(last)}`) : null));
  el.append(skinControl());
  if (syncing) paintSync();
}

let navSig = '';
function renderNav() {
  const path = currentPath();
  // A cada minuto o status é relido; se nada do menu mudou, ele fica como está (remontar derruba um clique em andamento).
  const st0 = state.status;
  const sig = JSON.stringify([path, ROUTES.map((r) => (r.count ? r.count() : 0)), st0 ? [st0.version, st0.timezone, st0.integrations.redtrack.configured, st0.integrations.directads.configured, !!(st0.integrations.hwhub.last_sync || st0.integrations.hwhub.last_event), !!(st0.integrations.vturb && st0.integrations.vturb.configured)] : null]);
  if (sig === navSig && document.getElementById('nav').childNodes.length) return;
  navSig = sig;
  const nav = clear(document.getElementById('nav'));
  for (const r of ROUTES) {
    if (r.group) { nav.append(h('div', { class: 'nav-group' }, r.group)); continue; }
    const n = r.count ? r.count() : 0;
    nav.append(h('a', { href: `#${r.path}`, 'aria-current': r.path === path ? 'page' : null }, icon(r.icon), r.nav || r.short || r.title, n > 0 ? h('span', { class: 'count', title: `${n} alerta(s) na visão geral` }, n) : null));
  }
  const foot = clear(document.getElementById('side-foot'));
  const st = state.status;
  if (st) {
    const dot = (ok, label) => h('span', { title: ok ? `${label}: conectado` : `${label}: não configurado` }, h('i', { class: ok ? '' : 'off' }), label);
    foot.append(h('div', { class: 'conn' }, dot(st.integrations.redtrack.configured, 'RedTrack'), dot(st.integrations.directads.configured, 'DirectAds'), dot(!!(st.integrations.hwhub.last_sync || st.integrations.hwhub.last_event), 'H&W'), dot(!!(st.integrations.vturb && st.integrations.vturb.configured), 'VTurb')),
      h('div', null, `v${st.version} · fuso ${tzName(st.timezone)}`));
  }
  // atalhos na barra inferior (celular)
  const bar = clear(document.getElementById('tabbar'));
  for (const p of TABBAR) { const r = PAGES.find((x) => x.path === p); bar.append(h('a', { href: `#${r.path}`, 'aria-current': r.path === path ? 'page' : null }, icon(r.icon, 20), (r.short || r.title).replace(' (VTurb)', ''))); }
  bar.append(h('button', { onclick: () => document.getElementById('side').classList.toggle('open') }, icon('menu', 20), 'Menu'));
}

const currentPath = () => (location.hash.replace(/^#/, '').split('?')[0] || '/');

// Service worker: é ele que recebe as notificações de venda (e permite instalar o painel como aplicativo).
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('/sw.js').catch(() => { /* sem service worker o painel funciona igual, só não notifica */ });
  // Tocar numa notificação com o painel já aberto: vai para a tela indicada.
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'open' && typeof e.data.url === 'string') location.hash = e.data.url.replace(/^\/?#?/, '#'); });
}

export async function loadStatus() {
  state.status = await api.get('/api/status');
  setTimeZone(state.status.timezone);
  const prevToday = state.today;
  state.today = state.status.today;
  // visual: o deste aparelho vale; sem escolha local, usa o padrão salvo no painel
  if (store.get('skin', null) === null && state.status.ui && state.status.ui.skin && state.status.ui.skin !== currentSkin()) applySkin(state.status.ui.skin, false);
  if (!state.currency) state.currency = store.get('currency', state.status.currency || 'USD');
  if (prevToday !== state.today || !state.from) applyPreset();
  renderNav();
  if (!document.querySelector('#top-tools .pop, #subtools .pop')) renderTools();
  return state.status;
}

// ---- quem está no meio de alguma coisa não é interrompido ----
let lastInput = 0; // último clique, tecla ou rolagem com a roda ou o dedo (quem está lendo uma lista não é interrompido)
for (const ev of ['pointerdown', 'keydown', 'input', 'wheel', 'touchmove']) document.addEventListener(ev, () => { lastInput = Date.now(); }, { capture: true, passive: true });
/** Janela, menu ou campo de edição aberto, alguém digitando, ou um clique agora há pouco. */
export function busy() {
  const a = document.activeElement;
  const typingNow = !!a && (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable || (a.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'range', 'file'].includes(a.type)));
  return isBusy({ editing: !!document.querySelector('.modal-back, .pop, .meta-cell.editing, [data-editing]'), typing: typingNow, sinceInput: Date.now() - lastInput });
}
let pendingRefresh = false;
/**
 * Recarga em segundo plano (chegaram dados novos): espera a pessoa terminar o que está fazendo e então troca os
 * números sem escurecer a tela nem tirar a lista do lugar. Quem está editando um orçamento não perde a edição.
 */
export function softRefresh() {
  if (!current.route) return;
  if (document.hidden || busy()) { pendingRefresh = true; return; }
  pendingRefresh = false;
  refresh({ quiet: true });
}
setInterval(() => { if (pendingRefresh && !document.hidden && !busy()) softRefresh(); }, 1500);

/** Onde as listas estavam roladas, para devolver ao mesmo ponto depois de trocar os números. */
function scrollMarks(view) {
  const sc = document.getElementById('scroll');
  return { x: window.scrollX, y: window.scrollY, inner: sc ? sc.scrollTop : 0,
    wraps: [...view.querySelectorAll('.table-wrap')].map((w) => ({ cols: w.querySelectorAll('thead th').length, left: w.scrollLeft, top: w.scrollTop })),
    // listas com rolagem própria (ex.: os eventos de "Hoje nas contas e nos criativos"): guardadas pela classe e pela ordem na tela
    boxes: [...view.querySelectorAll('*')].filter((e) => (e.scrollTop > 0 || e.scrollLeft > 0) && !e.classList.contains('table-wrap') && e.className && typeof e.className === 'string')
      .map((e) => ({ cls: e.className, i: [...view.getElementsByClassName(e.className)].indexOf(e), top: e.scrollTop, left: e.scrollLeft })) };
}
function restoreScroll(view, marks) {
  const wraps = [...view.querySelectorAll('.table-wrap')];
  // Só devolve a rolagem lateral se as tabelas são as mesmas (mesma quantidade e mesmas colunas).
  if (wraps.length === marks.wraps.length) wraps.forEach((w, i) => { const m = marks.wraps[i]; if (m.cols === w.querySelectorAll('thead th').length) { if (m.left) w.scrollLeft = m.left; if (m.top) w.scrollTop = m.top; } });
  for (const b of marks.boxes || []) { const e = b.i >= 0 ? view.getElementsByClassName(b.cls)[b.i] : null; if (e) { if (b.top) e.scrollTop = b.top; if (b.left) e.scrollLeft = b.left; } }
  const sc = document.getElementById('scroll');
  if (sc && marks.inner && sc.scrollTop !== marks.inner) sc.scrollTop = marks.inner;
  if (window.scrollY !== marks.y || window.scrollX !== marks.x) window.scrollTo(marks.x, marks.y);
}

/**
 * Recarrega a tela atual mantendo o quadro. Com { quiet: true } (dados novos chegando sozinhos) a tela nem escurece.
 * Na mesma tela, a rolagem da página e das tabelas volta para onde estava.
 */
export async function refresh(opts) {
  const quiet = !!(opts && opts.quiet === true);
  const route = PAGES.find((r) => r.path === currentPath()) || PAGES[0];
  const view = document.getElementById('view');
  const seq = ++current.seq;
  const same = current.route === route;
  current.route = route;
  pendingRefresh = false;
  document.getElementById('page-title').textContent = isPhone() ? (route.short || route.title) : route.title;
  document.getElementById('page-crumb').textContent = route.range && state.from ? (state.from === state.to ? dateBr(state.from) : `${dateBr(state.from)} a ${dateBr(state.to)}`) : '';
  document.title = `${route.title} · FSFY`;
  renderNav(); if (!quiet || !document.querySelector('#top-tools .pop, #subtools .pop')) renderTools();
  if (!quiet) view.classList.add('loading');
  try {
    const mod = await route.load();
    if (seq !== current.seq) return;
    if (current.cleanup) { try { current.cleanup(); } catch { /* ignora */ } current.cleanup = null; }
    const frag = h('div', { class: 'grid', style: { gap: '16px' } });
    const cleanup = await mod.render(frag, { state, rangeParams, refresh, softRefresh, loadStatus, navigate, same });
    if (seq !== current.seq) { if (typeof cleanup === 'function') cleanup(); return; }
    const marks = same ? scrollMarks(view) : null;
    view.classList.toggle('still', same); // na mesma tela os blocos não "sobem" de novo: só os números trocam
    clear(view).append(...frag.childNodes);
    if (same) restoreScroll(view, marks); else toTop(); // tela nova começa do topo
    current.cleanup = typeof cleanup === 'function' ? cleanup : null;
  } catch (e) {
    if (seq !== current.seq) return;
    if (e.status === 401) return;
    clear(view).append(h('div', { class: 'card' }, h('div', { class: 'empty' }, h('strong', null, 'Não foi possível carregar esta tela'), e.message,
      h('div', { style: { marginTop: '12px' } }, h('button', { class: 'btn', onclick: refresh }, 'Tentar de novo')))));
  } finally {
    if (seq === current.seq) view.classList.remove('loading');
  }
}
export function navigate(path) { if (currentPath() === path) refresh(); else location.hash = `#${path}`; }

// ---- login (só aparece se uma senha foi definida) ----
function showLogin() {
  const app = document.getElementById('app');
  if (document.getElementById('login')) return;
  app.hidden = true;
  const pw = h('input', { type: 'password', autocomplete: 'current-password', 'aria-label': 'Senha' });
  const msg = h('div', { class: 'small neg', role: 'alert' });
  const form = h('form', { class: 'card', onsubmit: async (e) => {
    e.preventDefault(); msg.textContent = '';
    try {
      await api.post('/api/login', { password: pw.value });
      pw.blur(); // fecha o teclado ANTES de tirar o campo da tela: no iPhone, tirar o campo com o teclado aberto deixa a tela deslocada
      document.getElementById('login').remove(); app.hidden = false; settleViewport(); setTimeout(settleViewport, 350);
      await boot();
    } catch (err) { msg.textContent = err.message; }
  } }, h('div', { class: 'body', style: { display: 'grid', gap: '12px', paddingTop: '22px' } }, illoGrowth(), h('h2', { style: { textAlign: 'center', fontSize: '19px' } }, 'FSFY'), h('label', { class: 'field' }, 'Senha de acesso', pw), msg, h('button', { class: 'btn primary', type: 'submit', style: { justifyContent: 'center' } }, 'Entrar')));
  document.body.append(h('div', { class: 'login', id: 'login' }, form));
  pw.focus();
}
window.addEventListener('login-required', showLogin);

async function boot() {
  try { await loadStatus(); } catch (e) { if (e.status === 401) return; toast(e.message, { error: true, ms: 10000 }); return; }
  await refresh();
}

window.addEventListener('hashchange', () => { document.getElementById('side').classList.remove('open'); refresh(); });
document.getElementById('menu-btn').addEventListener('click', () => document.getElementById('side').classList.toggle('open'));
document.addEventListener('mousedown', (e) => { const side = document.getElementById('side'); if (side.classList.contains('open') && !side.contains(e.target) && !e.target.closest('#menu-btn, #tabbar')) side.classList.remove('open'); });
if (store.get('skin_gen', 0) < 2) { store.set('skin_gen', 2); applySkin('ciano'); api.put('/api/settings', { settings: { 'ui.skin': 'ciano' } }).catch(() => { /* sem sessão ainda: fica só neste aparelho */ }); }
else applySkin(currentSkin(), false);
// Girar o aparelho ou redimensionar a janela atravessando o corte de celular: remonta o topo e a tela.
phoneQuery.addEventListener('change', () => { renderTools(); if (current.route) refresh(); });

// iPhone: quando o teclado abre, o sistema empurra a tela para cima; às vezes ela não volta (o topo some e a barra de
// baixo fica no meio da tela). No celular a página em si não rola — só o miolo —, então dá para devolvê-la ao lugar
// sempre que ninguém estiver digitando.
const typing = () => { const a = document.activeElement; return !!a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'range', 'file'].includes(a.type))); };
function settleViewport() {
  if (!isPhone() || typing()) return;
  if (window.visualViewport && Math.abs(window.visualViewport.scale - 1) > 0.01) return; // a pessoa deu zoom com os dedos: não mexe
  if (window.scrollY !== 0 || window.scrollX !== 0 || (window.visualViewport && window.visualViewport.offsetTop > 0)) window.scrollTo(0, 0);
  document.documentElement.scrollTop = 0; document.body.scrollTop = 0;
}
document.addEventListener('focusout', () => { setTimeout(settleViewport, 80); setTimeout(settleViewport, 400); });
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', () => setTimeout(settleViewport, 60));
  window.visualViewport.addEventListener('scroll', () => setTimeout(settleViewport, 60));
}
window.addEventListener('pageshow', settleViewport);
window.addEventListener('scroll', () => { if (isPhone() && !typing()) settleViewport(); }, { passive: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(settleViewport, 50); });

// Explicações (o "title" dos indicadores) em telas de toque: não existe passar o mouse, então um toque abre a explicação.
const hintBox = document.getElementById('hint');
const closeHint = () => { hintBox.hidden = true; };
document.addEventListener('click', (e) => {
  if (!hintBox.hidden) { closeHint(); if (hintBox.contains(e.target)) return; }
  if (!window.matchMedia('(hover: none)').matches) return;
  const el = e.target.closest('.tile[title], .hstat[title], .tz-chip[title]');
  if (!el || e.target.closest('button, a, input, select, textarea, label')) return;
  const holder = el;
  const text = holder.getAttribute('title');
  if (!text) return;
  const label = holder.querySelector('.label');
  clear(hintBox).append(label ? h('b', null, label.textContent) : null, h('span', null, text), h('small', null, 'toque para fechar'));
  hintBox.hidden = false;
});
window.addEventListener('hashchange', closeHint);
// Atualização silenciosa: status a cada minuto; quando chegam dados novos (sincronização ou venda avisada pelo H&W),
// a tela aberta troca os números sem piscar, e só quando ninguém está editando nem com uma janela aberta.
let lastStamp = '';
setInterval(async () => {
  if (document.hidden || syncing) return;
  try {
    await loadStatus();
    const stamp = dataStamp(state.status);
    if (lastStamp && stamp !== lastStamp && current.route && current.route.range) softRefresh();
    lastStamp = stamp;
  } catch { /* painel fechado: o próximo clique avisa */ }
}, 60000);
boot();
