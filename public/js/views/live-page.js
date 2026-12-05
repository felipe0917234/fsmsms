import { api } from '../api.js';
import { h, clear, card, badge, toast, modal, empty, dataTable } from '../ui.js';
import { int, ago, timeOf, addDays } from '../format.js';
import { countryLabel } from '../countries.js';
import { tableTopScroll } from '../table-scroll.js';

const view = { date: '', scope: 'online', q: '', page: '', limit: 100, sort: { key: 'last_at', dir: 'desc' } };
const STATUS = { active: ['Atividade recente', 'good'], visible: ['Aba visível', 'info'], hidden: ['Em segundo plano', 'warn'], closed: ['Saiu da página', 'plain'], offline: ['Sem sinal', 'plain'] };
const clock = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; };
const pageName = (url) => { try { const u = new URL(url); return u.pathname === '/' ? u.hostname : u.pathname; } catch { return url; } };
const iso = (at) => new Date(at).toISOString();
const hostOf = (url) => { try { return new URL(url).host; } catch { return ''; } };
const shownAt = (url) => { try { const u = new URL(url); return u.host + (u.pathname === '/' ? '' : u.pathname); } catch { return url; } };
// "endereço exibido = página original", um por linha.
const aliasText = (map) => Object.entries(map || {}).map(([k, v]) => `${k} = ${v}`).join('\n');
function aliasMap(value) {
  const out = {};
  for (const line of value.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const i = line.indexOf('=');
    if (i < 1) throw new Error(`Use o formato "endereço exibido = página original" em: ${line.slice(0, 60)}`);
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}
async function copy(text) { try { await navigator.clipboard.writeText(text); toast('Copiado.'); } catch { toast('Selecione e copie o texto.', { error: true }); } }

async function installation() {
  try {
    let cfg = await api.get('/api/page-live/config');
    const snippet = `<script defer src="${location.origin}/page-live.js" data-site="${cfg.site}" data-clarity="true"></script>`;
    const code = h('textarea', { class: 'page-live-code', rows: 4, readonly: true, 'aria-label': 'Script para instalar na página', value: snippet });
    const origins = h('textarea', { rows: 3, 'aria-label': 'Domínios permitidos', value: cfg.origins.join('\n'), placeholder: 'https://loja-exemplo.com' });
    const aliases = h('textarea', { rows: 3, 'aria-label': 'Endereços que exibem uma página de venda', value: aliasText(cfg.aliases), placeholder: 'https://www.exemplo.site/ph-01/ = https://loja-exemplo.com/pr1m3ml02/' });
    const save = h('button', { class: 'btn', onclick: async () => {
      save.disabled = true;
      try {
        cfg = await api.put('/api/page-live/config', { origins: origins.value.split(/\s+/).filter(Boolean), aliases: aliasMap(aliases.value) });
        origins.value = cfg.origins.join('\n'); aliases.value = aliasText(cfg.aliases); toast('Domínios salvos.');
      } catch (e) { toast(e.message, { error: true }); } finally { save.disabled = false; }
    } }, 'Salvar domínios');
    const auto = cfg.auto_origins || [], seen = cfg.seen || [];
    modal({ title: 'Instalar o ao vivo da página', body: h('div', { class: 'grid', style: { gap: '14px' } },
      h('p', null, 'Cole uma vez em cada página de vendas, no HTML antes de </body> ou no gerenciador de scripts. O mesmo código serve para todas as páginas dos domínios permitidos.'),
      code, h('button', { class: 'btn primary', onclick: () => copy(snippet) }, 'Copiar script'),
      h('label', null, 'Domínios permitidos (um por linha)', origins),
      h('p', { class: 'small muted' }, auto.length
        ? `Aceitos sozinhos, por serem o destino dos seus anúncios na Meta: ${auto.map(hostOf).join(', ')}.`
        : 'Os domínios para onde seus anúncios apontam na Meta são aceitos sozinhos, sem precisar entrar nesta lista.'),
      h('label', null, 'Endereços que exibem uma página de venda (opcional, um por linha)', aliases),
      h('p', { class: 'small muted' }, seen.length
        ? `Reconhecidos sozinhos até agora: ${seen.map((r) => `${shownAt(r.shown)} → ${pageName(r.page)}`).join('; ')}.`
        : 'Quando o endereço do anúncio mostra a página dentro dele, sem redirecionar, o painel reconhece sozinho qual é a página original. Preencha aqui só se uma visita aparecer com o endereço do anúncio no lugar do nome da página.'),
      save,
      h('p', { class: 'small muted' }, 'O Clarity é opcional: se já estiver instalado, o script envia o identificador anônimo dtc-ID para localizar a sessão pelo Custom user ID. Este código não instala o Clarity.'),
      h('p', { class: 'small muted' }, 'Use a configuração de consentimento da página. O script não lê formulários nem grava IP. Nas páginas PrimeHoney, acrescenta uma referência anônima em sub13 nos links dos kits para identificar a origem do checkout. Também lê o identificador desta visita no RedTrack; um parâmetro diferente pode ser definido com data-click-param.'),
      h('p', { class: 'small muted' }, cfg.last_signal ? `Último sinal recebido: ${timeOf(iso(cfg.last_signal), true)}` : 'Aguardando o primeiro sinal. Após instalar, abra sua página e volte aqui.')),
    actions: [{ label: 'Fechar', class: 'primary', value: null }] });
  } catch (e) { toast(e.message, { error: true }); }
}
function detail(s) {
  const entries = [
    ['Página', s.page], ['Exibida em', s.shown || 'No próprio endereço da página'], ['Situação', STATUS[s.status][0]], ['Entrada', timeOf(iso(s.first_at), true)], ['Último sinal', timeOf(iso(s.last_at), true)],
    ['Tempo aberto medido', clock(s.elapsed_ms)], ['Aba visível', clock(s.visible_ms)], ['Atividade recente', clock(s.active_ms)],
    ['Última atividade', s.last_action_at ? timeOf(iso(s.last_action_at), true) : 'Não informada'],
    ['Maior rolagem', `${s.scroll}%`], ['Cliques em links', int(s.clicks)], ['Origem', s.source || s.referrer || 'Direto / não informado'],
    ['Mídia', s.medium || '—'], ['Campanha', s.campaign_name || '—'], ['Criativo / conteúdo', s.content || '—'],
    ['Aparelho', `${s.device} · ${s.browser}`], ['País', s.country ? countryLabel(s.country) : 'Não disponível — exige vínculo com o RedTrack'],
    ['Clique RedTrack', s.clickid || 'Não recebido'], ['Checkout', s.checkout || 'Sem evento vinculado'], ['ID da visita', s.id],
  ];
  const dl = h('dl', { class: 'kv' }, ...entries.flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)]));
  modal({ title: 'Visita à página', body: h('div', { class: 'live-detail' }, dl,
    s.clarity ? h('button', { class: 'btn', onclick: () => copy('dtc-' + s.id) }, 'Copiar ID enviado ao Clarity') : h('p', { class: 'small muted' }, 'Clarity não detectado nesta visita.'),
    h('p', { class: 'small muted' }, 'Atividade recente considera entrada, retorno à aba e interações nos últimos 60 s. Aba visível não comprova atenção nem reprodução da VSL. Os tempos são medidos pelo script, sujeitos a suspensão ou bloqueio do navegador.')),
    actions: [{ label: 'Fechar', class: 'primary', value: null }] });
}

export async function render(root, { state: app }) {
  if (!view.date) view.date = app.today;
  let disposed = false, loading = false, poll, searchTimer, data, cleanScroll = null;
  const status = h('span', { class: 'small muted', role: 'status' });
  const kpis = h('div', { class: 'kpis page-live-kpis' });
  const table = h('div');
  const routes = h('div');
  const pages = h('select', { 'aria-label': 'Página monitorada', onchange: () => { view.page = pages.value; load(); } });
  const scope = h('select', { 'aria-label': 'Visitas exibidas', onchange: () => { view.scope = scope.value; load(); } },
    h('option', { value: 'online', selected: view.scope === 'online' }, 'Agora'), h('option', { value: 'day', selected: view.scope === 'day' }, 'Todas do dia'));
  const date = h('input', { type: 'date', value: view.date, min: addDays(app.today, -30), max: app.today, 'aria-label': 'Dia das visitas', onchange: () => { if (date.value) { view.date = date.value; view.scope = 'day'; scope.value = 'day'; load(); } } });
  const search = h('input', { type: 'search', placeholder: 'Buscar página, campanha ou clique…', 'aria-label': 'Buscar visitas', value: view.q, oninput: () => {
    view.q = search.value; clearTimeout(searchTimer); searchTimer = setTimeout(load, 300);
  } });
  root.append(h('div', { class: 'row live-top' }, h('div', { class: 'row' }, h('span', { class: 'livedot', 'aria-hidden': 'true' }), status),
    h('button', { class: 'btn', onclick: installation }, 'Instalar script')),
  kpis,
  card('Visitantes da página', { sub: 'Cada abertura de página conta uma visita; a mesma pessoa pode abrir mais de uma aba.', flush: true },
    h('div', { class: 'row live-tools page-live-tools' }, scope, date, pages, search), table),
  routes,
  h('p', { class: 'small muted page-live-note' }, 'Atualização a cada 15 s. “Agora” considera sinais recebidos nos últimos 60 s, inclusive visitas iniciadas em outro dia. Sem sinal não confirma saída. Tempos e médias usam o último sinal recebido; histórico por dia de entrada, guardado por 30 dias.'));

  function draw() {
    if (disposed) return;
    status.textContent = `Atualizado ${timeOf(iso(data.generated_at), true)}`;
    clear(kpis);
    const k = data.kpis;
    const tile = (label, value, foot) => h('div', { class: 'tile' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'foot' }, foot));
    kpis.append(tile('Na página agora', int(k.online), `${k.visible} com aba visível · ${k.active} com atividade recente`),
      tile('Visitas no dia', int(k.visits), 'aberturas, incluindo retornos'),
      tile('Tempo médio aberto', clock(k.avg_time), 'nas visitas do dia selecionado'),
      tile('Tempo médio visível', clock(k.avg_visible), `atividade recente: ${clock(k.avg_active)}`),
      tile('Rolagem média', `${Math.round(k.avg_scroll)}%`, 'maior profundidade de cada visita'));
    clear(pages).append(h('option', { value: '' }, 'Todas as páginas'), ...data.pages.map((p) => h('option', { value: p }, pageName(p))));
    pages.value = view.page;
    drawRoutes();
    const scrollLeft = table.querySelector('.table-wrap')?.scrollLeft || 0;
    if (cleanScroll) { cleanScroll(); cleanScroll = null; }
    clear(table);
    if (!data.sessions.length) {
      table.append(empty(view.scope === 'online' ? 'Nenhuma visita com sinal recente' : 'Nenhuma visita encontrada', 'Depois de instalar o script, abra uma página permitida. Use “Todas do dia” para ver visitas que já terminaram.'));
      return;
    }
    const cols = [
      { key: 'status', label: 'Situação', align: 'l', render: (s) => badge(...STATUS[s.status]) },
      { key: 'page', label: 'Página · visita', align: 'l', render: (s) => h('div', { class: 'page-live-path', title: s.shown ? `${s.page} · exibida em ${s.shown}` : s.page }, pageName(s.page),
        s.shown ? h('div', { class: 'small muted' }, `via ${hostOf(s.shown)}`) : null, h('div', { class: 'small muted mono' }, s.id.slice(0, 8))) },
      { key: 'elapsed_ms', label: 'Tempo aberto', render: (s) => clock(s.elapsed_ms) },
      { key: 'visible_ms', label: 'Aba visível', render: (s) => clock(s.visible_ms) },
      { key: 'active_ms', label: 'Atividade', render: (s) => clock(s.active_ms) },
      { key: 'scroll', label: 'Rolagem', render: (s) => `${s.scroll}%` },
      { key: 'campaign_name', label: 'Origem · campanha', align: 'l', render: (s) => h('div', { class: 'page-live-path' }, s.source || s.referrer || 'Direto / não informado', h('div', { class: 'small muted' }, s.campaign_name || '—')) },
      { key: 'device', label: 'Aparelho · país', align: 'l', render: (s) => h('div', null, s.device, h('div', { class: 'small muted' }, s.country ? countryLabel(s.country) : 'País não disponível')) },
      { key: 'last_at', label: 'Último sinal', align: 'l', render: (s) => ago(iso(s.last_at)) },
      { key: 'checkout', label: 'Checkout', align: 'l', render: (s) => s.checkout || '—' },
      { key: 'act', label: '', sortable: false, render: (s) => h('button', { class: 'btn sm ghost', onclick: (e) => { e.stopPropagation(); detail(s); } }, 'Ver') },
    ];
    const result = dataTable({ columns: cols, rows: data.sessions, sort: view.sort, onRowClick: detail });
    const scrollTable = tableTopScroll(result);
    result.setAttribute('aria-label', 'Tabela de visitantes com rolagem');
    table.append(scrollTable.element);
    result.scrollLeft = scrollLeft;
    cleanScroll = scrollTable.destroy;
    table.append(h('div', { class: 'small muted page-live-count' }, `${data.sessions.length} de ${data.total} visitas${data.total > data.sessions.length ? ' · refine a busca ou selecione uma página' : ''}`));
  }
  // Uma linha por página e por endereço em que ela foi exibida: compara a rota direta com cada domínio de anúncio.
  function drawRoutes() {
    clear(routes);
    const rows = data.routes || [];
    if (!rows.length) return;
    const pct = (n, d) => d ? `${Math.round(100 * n / d)}%` : '—';
    const cols = [
      { key: 'page', label: 'Página', align: 'l', render: (r) => h('div', { class: 'page-live-path', title: r.page }, pageName(r.page)) },
      { key: 'shown', label: 'Exibida em', align: 'l', render: (r) => r.shown ? h('div', { class: 'page-live-path', title: r.shown }, shownAt(r.shown)) : h('span', { class: 'small muted' }, 'No próprio endereço') },
      { key: 'visits', label: 'Visitas', render: (r) => int(r.visits) },
      { key: 'avg_visible', label: 'Tempo visível médio', render: (r) => clock(r.avg_visible) },
      { key: 'stayed', label: 'Ficaram 1 min ou mais', render: (r) => `${int(r.stayed)} · ${pct(r.stayed, r.visits)}` },
      { key: 'avg_scroll', label: 'Rolagem', render: (r) => `${Math.round(r.avg_scroll)}%` },
      { key: 'exits', label: 'Clicaram no botão de compra', render: (r) => r.kind ? `${int(r.exits)} · ${pct(r.exits, r.visits)}` : '—' },
      { key: 'sales', label: 'Vendas ligadas', render: (r) => r.kind ? int(r.sales) : '—' },
    ];
    const result = dataTable({ columns: cols, rows, sort: { key: 'visits', dir: 'desc' } });
    result.setAttribute('aria-label', 'Visitas do dia por página e endereço exibido');
    routes.append(card('Por página e endereço exibido', { sub: `Visitas que entraram em ${view.date.split('-').reverse().join('/')}. “Exibida em” aparece quando o endereço do anúncio mostra a página dentro dele, sem redirecionar. Vendas ligadas usam a referência da saída para o checkout.`, flush: true }, result));
  }
  let pending = false;
  async function load() {
    if (disposed) return;
    if (loading) { pending = true; return; }
    loading = true;
    try {
      const result = await api.get('/api/page-live', { date: view.date, scope: view.scope, q: view.q, page: view.page, limit: view.limit });
      if (!disposed) { data = result; draw(); }
    } catch (e) { if (!disposed) status.textContent = `Sem atualização: ${e.message}`; }
    finally { loading = false; if (pending && !disposed) { pending = false; load(); } }
  }
  const onVisible = () => { if (!document.hidden) load(); };
  await load();
  poll = setInterval(() => { if (!document.hidden) load(); }, 15000);
  document.addEventListener('visibilitychange', onVisible);
  return () => { disposed = true; clearInterval(poll); clearTimeout(searchTimer); document.removeEventListener('visibilitychange', onVisible); if (cleanScroll) cleanScroll(); };
}
