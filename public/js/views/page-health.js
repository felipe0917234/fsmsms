// Saúde das páginas: num dia ruim, responde "o problema está na página?". Junta o que o servidor confere de 5 em 5
// minutos (no ar, tempo de resposta, arquivos, certificado, alterações) com o que os visitantes mediram (carregamento,
// erros, player do vídeo, play, clique no botão) e mostra onde as pessoas tocam (mapa de calor). Só leitura.
import { api } from '../api.js';
import { h, clear, card, badge, toast, tile, tabs, dataTable, empty, icon } from '../ui.js';
import { int, timeOf, addDays, dateBr } from '../format.js';
import { lineChart, legend } from '../charts.js';

const view = { tab: 'diag', date: '', page: '', dim: 'route', heat: { page: '', device: 'mobile', days: 1, kind: 'all', offer: true } };
const LEVEL = { bad: ['Problema', 'bad'], warn: ['Atenção', 'warn'], info: ['Aviso', 'info'], ok: ['Certo', 'good'] };
const DIMS = [['route', 'Rota'], ['device', 'Aparelho'], ['browser', 'Navegador'], ['page', 'Página'], ['hour', 'Hora']];
const KIND = { buy: ['Botão de compra', 'good'], video: ['Vídeo', 'info'], link: ['Link', 'plain'], control: ['Controle', 'plain'], none: ['Sem resposta', 'warn'] };
const TAG = { a: 'link', img: 'imagem', div: 'bloco', span: 'texto', p: 'texto', h1: 'título', h2: 'título', h3: 'título', h4: 'título', li: 'item de lista', 'vturb-smartplayer': 'vídeo', video: 'vídeo', button: 'botão', section: 'bloco', body: 'fundo da página', html: 'fundo da página' };
const COLORS = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--deemph)'];
const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`);
const sec = (ms) => (ms == null ? '—' : `${(ms / 1000).toFixed(1).replace('.', ',')} s`);
const mins = (s) => (s == null ? '—' : s >= 60 ? `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s` : `${Math.round(s)} s`);
const pageName = (url) => { try { const u = new URL(url); return u.pathname === '/' ? u.hostname : u.pathname; } catch { return url; } };
const when = (ms) => timeOf(new Date(ms).toISOString());
const dayAndTime = (ms) => { const d = new Date(ms); return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${when(ms)}`; };
const fileName = (entry) => { const url = entry.replace(/^\w+ /, ''); try { const u = new URL(url); return `${u.pathname.split('/').pop() || u.pathname} · ${u.host}`; } catch { return entry; } };

export async function render(root, { state: app, refresh }) {
  if (!view.date) view.date = app.today;
  const date = h('input', { type: 'date', value: view.date, min: addDays(app.today, -30), max: app.today, 'aria-label': 'Dia analisado', onchange: () => { if (date.value) { view.date = date.value; refresh(); } } });
  root.append(tabs([{ id: 'diag', label: 'Diagnóstico do dia' }, { id: 'heat', label: 'Mapa de calor' }], view.tab, (id) => { if (view.tab !== id) { view.tab = id; refresh(); } }));
  if (view.tab === 'heat') return renderHeat(root, date, refresh);

  const d = await api.get('/api/page-health', { date: view.date, page: view.page });
  if (view.page && !d.pages.includes(view.page)) view.page = '';
  const pages = h('select', { 'aria-label': 'Página', onchange: () => { view.page = pages.value; refresh(); } }, h('option', { value: '' }, 'Todas as páginas'), d.pages.map((p) => h('option', { value: p, selected: p === view.page }, pageName(p))));
  const now = h('button', { class: 'btn sm', title: 'Confere agora as páginas, os arquivos que elas usam e os certificados (pode levar até um minuto)', onclick: async () => {
    now.disabled = true; now.lastChild.textContent = 'Verificando…';
    try { const r = await api.post('/api/page-health/check', {}); toast(r.skipped ? 'Já havia uma verificação em andamento.' : r.failed ? `${r.failed} página(s) não responderam.` : `Verificação feita: ${r.pages} página(s) respondendo.`, { error: !!r.failed }); refresh(); }
    catch (e) { toast(e.message, { error: true }); now.disabled = false; now.lastChild.textContent = 'Verificar agora'; }
  } }, icon('sync', 14), h('span', null, 'Verificar agora'));
  const a = d.availability, day = d.day, base = d.base, v = d.verdict;

  root.append(card('O problema está na página?', { sub: `${dateBr(d.date)}${d.today ? ' · dia em andamento' : ''} · comparado com os 7 dias anteriores`, tools: h('div', { class: 'row' }, date, pages, now) },
    h('div', { class: `health-head ${v.level}` }, badge(...LEVEL[v.level]), h('strong', null, v.headline)),
    h('div', { class: 'health-list' }, v.items.map((i) => h('div', { class: `health-item ${i.level}` }, h('span', { class: 'dot', 'aria-hidden': 'true' }),
      h('div', null, h('b', null, i.title), h('p', null, i.detail)))))));

  const versus = (label, value) => (value == null || value === '—' ? '' : `${label}: ${value}`);
  root.append(h('div', { class: 'kpis' },
    tile({ label: 'No ar', value: a.total ? pct(a.uptime) : '—', d: h('span', null, a.total ? `${int(a.failed)} falha(s) em ${int(a.total)} verificações` : 'sem verificação neste dia'), hint: 'O servidor do painel pede cada página a cada 5 minutos, como um visitante qualquer, sem executar scripts (não gera clique nem visita).' }),
    tile({ label: 'Resposta ao servidor', value: sec(a.avg_ms), d: h('span', null, versus('7 dias', sec(a.base_ms)) || 'sem histórico ainda'), hint: 'Tempo para o servidor do painel receber o HTML inteiro. Mede a hospedagem; o tempo do visitante está no indicador ao lado.' }),
    tile({ label: 'Página aparece em', value: sec(day.fcp_p75), d: h('span', null, [versus('completa em', sec(day.load_p75)), versus('7 dias', sec(base.fcp_p75))].filter(Boolean).join(' · ') || 'aguardando visitas medidas'), hint: 'Medido no navegador de cada visitante: tempo até o primeiro conteúdo aparecer. O número é o de 75% das visitas (1 em cada 4 demorou mais).' }),
    tile({ label: 'Player carregou', value: pct(day.player_pct), d: h('span', null, versus('7 dias', pct(base.player_pct)) || `${int(day.engaged)} visitas de 10 s ou mais`), hint: 'Entre as visitas que ficaram 10 segundos ou mais em página com vídeo: em quantas o player do VTurb ficou pronto.' }),
    tile({ label: 'Deu play', value: pct(day.play_pct), d: h('span', null, versus('7 dias', pct(base.play_pct)) || `${int(day.engaged)} visitas de 10 s ou mais`), hint: 'Entre as visitas que ficaram 10 segundos ou mais em página com vídeo: em quantas o vídeo começou a tocar de verdade (a prévia sem som não conta).' }),
    tile({ label: 'Clicou no botão de compra', value: pct(day.exit_pct), d: h('span', null, [`${int(day.exits)} de ${int(day.visits)} visitas`, versus('7 dias', pct(base.exit_pct))].filter(Boolean).join(' · ')), hint: 'Visitas com clique num botão de compra, sobre todas as visitas do dia. A oferta só aparece no fim do vídeo, então o dia em andamento ainda sobe.' })));

  // Caminho do visitante na página, do dia contra os 7 dias anteriores.
  const steps = [
    ['Visitas', int(day.visits), int(base.visits), 'Aberturas de página (visitas de verificação ficam de fora).'],
    ['Com as medidas novas', int(day.measured), int(base.measured), 'Visitas em que o script já informou carregamento, vídeo e erros. As taxas abaixo usam só estas.'],
    ['Ficaram 1 min ou mais', pct(day.stayed_pct), pct(base.stayed_pct), 'Com a aba visível por 1 minuto ou mais, sobre todas as visitas.'],
    ['Player carregou', pct(day.player_pct), pct(base.player_pct), 'Sobre as visitas de 10 s ou mais em página com vídeo.'],
    ['Tempo até o player ficar pronto', sec(day.player_p50), sec(base.player_p50), 'Mediana, contada desde o início do carregamento da página.'],
    ['Deu play', pct(day.play_pct), pct(base.play_pct), 'Sobre as visitas de 10 s ou mais em página com vídeo.'],
    ['Tempo até o play', sec(day.play_p50), sec(base.play_p50), 'Mediana, contada desde o início do carregamento da página.'],
    ['Assistiu 1 min ou mais', pct(day.watched_1m_pct), pct(base.watched_1m_pct), 'Entre quem deu play.'],
    ['Assistiu 10 min ou mais', pct(day.watched_10m_pct), pct(base.watched_10m_pct), 'Entre quem deu play.'],
    ['Chegou ao pitch', pct(day.pitch_pct), pct(base.pitch_pct), 'Entre quem deu play, quem assistiu até o ponto em que a oferta aparece.'],
    ['Assistiu (mediana)', mins(day.watch_p50), mins(base.watch_p50), 'Ponto mais avançado do vídeo, entre quem deu play.'],
    ['Oferta apareceu', pct(day.offer_pct), pct(base.offer_pct), 'Visitas em que os botões de compra ficaram visíveis (inclui quem voltou e já tinha liberado a oferta).'],
    ['Clicou no botão de compra', pct(day.exit_pct), pct(base.exit_pct), 'Sobre todas as visitas.'],
    ['Arquivo da página que não carregou', pct(day.own_error_pct), pct(base.own_error_pct), 'Visitas em que um arquivo da própria página ou do vídeo falhou.'],
    ['Erro de script', pct(day.js_error_pct), pct(base.js_error_pct), 'Visitas com pelo menos um erro de script (inclui scripts de terceiros).'],
  ];
  root.append(card('Do clique ao botão de compra', { sub: base.days ? `7 dias anteriores: ${base.days} dia(s) com as medidas novas` : 'ainda sem dias anteriores com as medidas novas', flush: true },
    h('div', { class: 'table-wrap' }, h('table', { class: 'data health-steps' },
      h('thead', null, h('tr', null, h('th', { class: 'l' }, 'Etapa'), h('th', null, dateBr(d.date)), h('th', null, '7 dias anteriores'))),
      h('tbody', null, steps.map(([name, cur, prev, tip]) => h('tr', { title: tip }, h('td', { class: 'l' }, name), h('td', null, cur), h('td', { class: 'muted' }, prev))))))));

  // Tempo de resposta ao servidor ao longo do dia, uma linha por página.
  if (a.targets.length) {
    const start = Math.min(...a.targets.map((t) => t.series[0].at)), step = a.every_minutes * 60000;
    const buckets = Math.max(2, Math.ceil((Math.max(...a.targets.map((t) => t.series.at(-1).at)) - start) / step) + 1);
    const labels = Array.from({ length: buckets }, (_, i) => start + i * step);
    const series = a.targets.slice(0, 5).map((t, i) => {
      const values = new Array(buckets).fill(null);
      for (const p of t.series) values[Math.min(buckets - 1, Math.round((p.at - start) / step))] = p.ok ? p.ms : null;
      return { name: pageName(t.page), color: COLORS[i], values };
    });
    const fails = a.targets.flatMap((t) => t.series.filter((p) => !p.ok).map((p) => ({ i: Math.min(buckets - 1, Math.round((p.at - start) / step)), color: 'var(--bad)' })));
    const box = h('div');
    root.append(card('Resposta da página ao servidor', { sub: `uma verificação a cada ${a.every_minutes} min · falhas aparecem como marcas vermelhas` }, legend(series.map((s) => ({ name: s.name, color: s.color }))), box,
      h('p', { class: 'small muted' }, 'Tempo para o servidor do painel receber o HTML. Serve para ver se a hospedagem caiu ou ficou lenta em algum horário; não é o tempo que o visitante esperou.')));
    lineChart(box, { labels, series, format: (x) => `${int(x)} ms`, xFormat: (t) => when(t), height: 210, gaps: true, smooth: false, vlines: fails });
  }

  // Onde está pior: rota, aparelho, navegador, página ou hora.
  const dims = h('div', { class: 'seg', role: 'group', 'aria-label': 'Agrupar por' }, DIMS.map(([id, label]) => h('button', { 'aria-pressed': String(view.dim === id), onclick: () => { view.dim = id; refresh(); } }, label)));
  const keyLabel = (g) => (view.dim === 'hour' ? `${String(g.key).padStart(2, '0')}h` : view.dim === 'page' ? pageName(g.key) : String(g.key));
  root.append(card('Onde está pior', { sub: 'uma rota, aparelho ou navegador muito abaixo dos outros aponta onde a página quebrou', tools: dims, flush: true }, dataTable({
    rows: d.groups[view.dim], sort: view.dim === 'hour' ? { key: 'key', dir: 'asc' } : { key: 'visits', dir: 'desc' }, emptyText: 'Nenhuma visita neste dia.',
    columns: [
      { key: 'key', label: DIMS.find((x) => x[0] === view.dim)[1], align: 'l', render: (g) => h('span', { title: String(g.key) }, keyLabel(g)) },
      { key: 'visits', label: 'Visitas', render: (g) => int(g.visits) },
      { key: 'measured', label: 'Medidas', title: 'Visitas com as medidas novas', render: (g) => int(g.measured) },
      { key: 'fcp_p75', label: 'Aparece em', title: 'Tempo até o primeiro conteúdo, em 75% das visitas', render: (g) => sec(g.fcp_p75) },
      { key: 'load_p75', label: 'Completa em', title: 'Carregamento completo, em 75% das visitas', render: (g) => sec(g.load_p75) },
      { key: 'player_pct', label: 'Player carregou', render: (g) => pct(g.player_pct) },
      { key: 'play_pct', label: 'Deu play', render: (g) => pct(g.play_pct) },
      { key: 'stayed_pct', label: 'Ficou 1 min', render: (g) => pct(g.stayed_pct) },
      { key: 'exit_pct', label: 'Clicou no botão', render: (g) => `${pct(g.exit_pct)} · ${int(g.exits)}` },
      { key: 'own_error_pct', label: 'Arquivo falhou', title: 'Visitas em que um arquivo da própria página ou do vídeo não carregou', render: (g) => pct(g.own_error_pct) },
    ],
  })));

  // Erros que os visitantes tiveram.
  const errList = (list, own) => (list.length ? h('div', { class: 'health-errors' }, list.map((e) => h('div', null, h('span', { class: 'mono', title: e.text }, e.kind === 'r' ? fileName(e.text) : e.text),
    own && e.own ? badge('da página', 'bad') : own ? badge('de terceiros', 'plain') : null, h('b', null, `${int(e.visits)} visita(s)`)))) : h('p', { class: 'small muted' }, 'Nenhum registrado neste dia.'));
  root.append(card('Erros vistos pelos visitantes', { sub: 'cada erro conta uma vez por visita' },
    h('div', { class: 'health-cols' },
      h('div', null, h('h3', null, 'Arquivos que não carregaram'), errList(d.errors.files, true)),
      h('div', null, h('h3', null, 'Erros de script'), errList(d.errors.scripts, false))),
    h('p', { class: 'small muted' }, 'Arquivos de terceiros (pixels, medidores) falham com frequência por bloqueador de anúncio e não quebram a página. O que importa são os arquivos da própria página e do vídeo. "Script error." é um erro dentro de script de outro site, sem detalhe; ele não entra na conta de erros de script.')));

  // O que o servidor achou em cada página.
  const yes = (ok, good, badText) => (ok ? badge(good, 'good') : badge(badText, 'bad'));
  root.append(card('Conferência pelo servidor', { sub: 'última leitura de cada página', flush: true }, a.latest.length ? dataTable({
    rows: a.latest, sort: { key: 'page', dir: 'asc' },
    columns: [
      { key: 'page', label: 'Página', align: 'l', render: (l) => h('div', null, pageName(l.page), h('div', { class: 'small muted' }, l.check ? `conferida em ${dayAndTime(l.check.at)}` : 'ainda não conferida')) },
      { key: 'ok', label: 'Situação', align: 'l', value: (l) => (l.check ? l.check.ok : -1), render: (l) => (!l.check ? '—' : l.check.ok ? badge('No ar', 'good') : badge(l.check.error || 'Fora do ar', 'bad')) },
      { key: 'ms', label: 'Resposta', value: (l) => l.check?.ms ?? 0, render: (l) => (l.check ? sec(l.check.ms) : '—') },
      { key: 'facts', label: 'Itens da página', align: 'l', sortable: false, render: (l) => { const f = l.check && l.check.facts; return !f ? '—' : h('div', { class: 'health-facts' },
        yes(f.buttons > 0, `${f.buttons} botões de compra`, 'sem botão de compra'), yes(f.live, 'Ao vivo', 'sem o Ao vivo'), yes(f.track, 'rastreamento', 'sem rastreamento'),
        badge(f.player ? 'player do vídeo' : 'sem vídeo', 'plain'), f.ic === 'ausente' ? null : badge(`checkout pelo botão ${f.ic}`, 'plain')); } },
      { key: 'assets', label: 'Arquivos', align: 'l', sortable: false, render: (l) => (!l.assets ? '—' : l.assets.failed.length
        ? h('div', null, badge(`${l.assets.failed.length} de ${l.assets.total} com falha`, 'bad'), l.assets.failed.slice(0, 4).map((f) => h('div', { class: 'small mono', title: f.url }, `${f.url.split('/').pop() || f.url} (${f.status || f.error})`)))
        : h('span', { title: (l.assets.skipped || []).length ? `Não conferidos, por serem de terceiros: ${l.assets.skipped.join(', ')}` : null }, `${int(l.assets.total)} conferidos, todos respondem`)) },
      { key: 'modified', label: 'Arquivo modificado', align: 'l', sortable: false, render: (l) => { const m = l.check && l.check.modified ? Date.parse(l.check.modified) : NaN; return Number.isFinite(m) ? dayAndTime(m) : '—'; } },
    ],
  }) : empty('Nenhuma página conferida ainda', 'O servidor confere sozinho as páginas dos seus domínios que tiveram visitas nos últimos 7 dias. A primeira leitura sai em até 5 minutos.')));

  root.append(h('div', { class: 'health-cols' },
    card('Alterações nas páginas', { sub: 'últimos 14 dias' }, a.changes.length ? h('div', { class: 'health-list' }, a.changes.map((c) => h('div', { class: `health-item ${c.in_day ? 'warn' : 'info'}` }, h('span', { class: 'dot', 'aria-hidden': 'true' }),
      h('div', null, h('b', null, `${pageName(c.page)} · ${dayAndTime(c.at)}`), h('p', null, c.what.join('; '))))))
      : h('p', { class: 'small muted' }, 'Nenhuma alteração vista desde que o acompanhamento começou. O painel compara o arquivo da página a cada 5 minutos e avisa aqui quando ele muda.')),
    card('Certificados dos domínios', { sub: 'página, rastreamento e anúncios' }, a.tls.length ? h('div', { class: 'health-errors' }, a.tls.map((t) => h('div', null, h('span', { class: 'mono' }, t.host), badge(t.role || 'domínio', 'plain'),
      t.ok ? h('b', { class: t.days < 10 ? 'neg' : '' }, `válido por ${int(t.days)} dias`) : badge(t.error || 'inválido', 'bad'))))
      : h('p', { class: 'small muted' }, 'Ainda não conferidos. A primeira conferência sai junto com a primeira leitura das páginas.'),
    h('p', { class: 'small muted' }, 'Nos domínios de anúncio o painel confere só o certificado, sem pedir a página, para não contar como visita em quem a exibe.'))));

  root.append(h('p', { class: 'small muted page-live-note' }, `Horários no fuso do painel. As medidas dos visitantes (carregamento, vídeo, erros, toques) começaram em ${dateBr(d.measured_since)}; abas abertas antes continuam com o script antigo até recarregar. O servidor confere a partir da VPS, não do país do visitante. Esta tela não envia notificação nem cria alerta.`));
  return undefined;
}

// ---- mapa de calor ----------------------------------------------------------------------------------------------------
const SELECTOR = (anchor) => (anchor[0] === '#' ? '#' + CSS.escape(anchor.slice(1)) : anchor.startsWith('d:') ? `[data-id="${anchor.slice(2)}"]` : 'vturb-smartplayer');
function palette() {
  const c = document.createElement('canvas'); c.width = 1; c.height = 256;
  const x = c.getContext('2d'), g = x.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0.2, '#2a6bff'); g.addColorStop(0.45, '#19c3a6'); g.addColorStop(0.65, '#b8e04a'); g.addColorStop(0.82, '#ffb020'); g.addColorStop(1, '#e8322d');
  x.fillStyle = g; x.fillRect(0, 0, 1, 256);
  return x.getImageData(0, 0, 1, 256).data;
}
function paint(canvas, points, W, H) {
  const r = W > 600 ? 0.5 : 1, radius = (W > 600 ? 30 : 20) * r;
  canvas.width = Math.round(W * r); canvas.height = Math.min(30000, Math.round(H * r));
  canvas.style.width = `${W}px`; canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!points.length) return;
  const stamp = document.createElement('canvas'); stamp.width = stamp.height = radius * 2;
  const s = stamp.getContext('2d'), g = s.createRadialGradient(radius, radius, 0, radius, radius, radius);
  g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  s.fillStyle = g; s.fillRect(0, 0, radius * 2, radius * 2);
  ctx.globalAlpha = Math.max(0.05, Math.min(0.6, 3.2 / Math.sqrt(points.length)));
  for (const [x, y] of points) ctx.drawImage(stamp, x * r - radius, y * r - radius);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height), px = img.data, pal = palette();
  for (let i = 3; i < px.length; i += 4) {
    const a = px[i]; if (!a) continue;
    const k = Math.min(255, a) * 4;
    px[i - 3] = pal[k]; px[i - 2] = pal[k + 1]; px[i - 1] = pal[k + 2]; px[i] = Math.min(225, 60 + a * 1.4);
  }
  ctx.putImageData(img, 0, 0);
}

async function renderHeat(root, date, reload) {
  const hv = view.heat;
  const d = await api.get('/api/page-health/heatmap', { date: view.date, page: hv.page, device: hv.device, days: hv.days });
  hv.page = d.page;
  const report = await api.get('/api/page-health', { date: view.date });
  const options = [...new Set([...d.pages.map((p) => p.page), ...report.pages, d.page].filter(Boolean))];
  let redraw = () => {};
  const pages = h('select', { 'aria-label': 'Página', onchange: () => { hv.page = pages.value; reload(); } }, options.length ? options.map((p) => h('option', { value: p, selected: p === d.page }, pageName(p))) : h('option', { value: '' }, 'Nenhuma página'));
  const device = h('div', { class: 'seg', role: 'group', 'aria-label': 'Aparelho' }, [['mobile', 'Celular'], ['desktop', 'Computador']].map(([id, text]) => h('button', { 'aria-pressed': String(hv.device === id), onclick: () => { if (hv.device !== id) { hv.device = id; reload(); } } }, text)));
  const days = h('div', { class: 'seg', role: 'group', 'aria-label': 'Período' }, [[1, 'O dia'], [7, '7 dias'], [30, '30 dias']].map(([n, text]) => h('button', { 'aria-pressed': String(hv.days === n), onclick: () => { if (hv.days !== n) { hv.days = n; reload(); } } }, text)));
  const KINDS = [['all', 'Todos'], ['buy', 'Botões de compra'], ['video', 'Vídeo'], ['none', 'Sem resposta'], ['rage', 'Insistência']];
  const kinds = h('div', { class: 'seg', role: 'group', 'aria-label': 'Toques mostrados' }, KINDS.map(([id, text]) => h('button', { 'aria-pressed': String(hv.kind === id), title: id === 'none' ? 'Toques em algo que não é link, botão nem vídeo' : id === 'rage' ? 'Três toques no mesmo ponto em pouco mais de um segundo' : null,
    onclick: () => { hv.kind = id; [...kinds.children].forEach((b, i) => b.setAttribute('aria-pressed', String(KINDS[i][0] === id))); redraw(); } }, text)));
  const offer = h('input', { type: 'checkbox', checked: hv.offer, onchange: () => { hv.offer = offer.checked; redraw(); } });
  const status = h('p', { class: 'small muted', role: 'status' }, d.page ? 'Carregando o retrato da página…' : '');
  const W = hv.device === 'mobile' ? 390 : 1280;
  const stageWrap = h('div', { class: 'heat-view', dataset: { editing: 'heat' } });
  root.append(card('Mapa de calor', { sub: 'onde os visitantes tocam ou clicam na página', tools: h('div', { class: 'row' }, date, pages) },
    h('div', { class: 'row heat-tools' }, device, days, kinds, h('label', { class: 'row small', title: 'A oferta fica escondida até o ponto do vídeo em que ela é liberada. Marque para ver os toques nos botões de compra.' }, offer, 'Mostrar a oferta')),
    status));
  if (!d.page) { root.append(empty('Ainda não há toques registrados', 'Os toques passam a ser registrados nas visitas abertas a partir desta versão. Volte em algumas horas.')); return undefined; }

  const frame = h('iframe', { class: 'heat-frame', sandbox: 'allow-same-origin', scrolling: 'no', title: 'Retrato da página, sem scripts', tabindex: '-1', src: `/api/page-health/frame?page=${encodeURIComponent(d.page)}`, style: { width: `${W}px` } });
  const canvas = h('canvas', { class: 'heat-canvas', 'aria-hidden': 'true' });
  const stage = h('div', { class: 'heat-stage', style: { width: `${W}px` } }, frame, canvas);
  const scaler = h('div', { class: 'heat-scale' }, stage);
  stageWrap.append(scaler);
  const friendly = (e) => { const [tag, ...rest] = String(e.label || '').split(' '); const text = rest.join(' '); return text ? `${TAG[tag] ? TAG[tag] + ': ' : ''}${text}` : TAG[tag] || tag || 'elemento'; };
  const side = h('div', { class: 'heat-side' },
    card('Onde tocaram', { sub: `${int(d.total)} toques · ${int(d.visits)} visitas no período`, flush: true }, dataTable({
      rows: d.elements, sort: { key: 'taps', dir: 'desc' }, emptyText: 'Nenhum toque registrado neste período.', tight: true,
      columns: [
        { key: 'label', label: 'Elemento', align: 'l', render: (e) => h('div', { class: 'heat-label', title: e.label }, friendly(e), h('div', null, badge(...(KIND[e.kind] || KIND.none)))) },
        { key: 'taps', label: 'Toques', render: (e) => int(e.taps) },
        { key: 'visits', label: 'Visitas', render: (e) => int(e.visits) },
        { key: 'rage', label: 'Insistência', title: 'Três toques no mesmo ponto em pouco mais de um segundo', render: (e) => (e.rage ? int(e.rage) : '—') },
      ],
    })),
    card('Até onde rolaram a página', { sub: 'parte das visitas que chegou a cada altura' }, d.visits ? h('div', { class: 'heat-reach' }, d.reach.map((r) => h('div', null, h('span', null, `${r.depth}%`), h('div', { class: 'meter' }, h('i', { style: { width: `${Math.round((r.share || 0) * 100)}%` } })), h('b', null, pct(r.share)))))
      : h('p', { class: 'small muted' }, 'Sem visitas neste recorte.'),
    h('p', { class: 'small muted' }, 'A altura é a da página no momento da visita. Antes de a oferta aparecer a página é curta, então quase todos chegam ao fim dela.')));
  root.append(h('div', { class: W > 600 ? 'heat-layout wide' : 'heat-layout' }, card(null, { flush: true }, stageWrap, h('div', { class: 'heat-legend' }, h('span', null, 'poucos toques'), h('i'), h('span', null, 'muitos toques'))), side));

  let disposed = false, timers = [];
  function layout() {
    if (disposed) return;
    const doc = frame.contentDocument;
    if (!doc || !doc.body || !/html/i.test(doc.contentType || '')) { status.textContent = 'Não foi possível mostrar a página agora. O mapa não pode ser desenhado sem o retrato dela.'; return; }
    let style = doc.getElementById('dtc-heat-style');
    if (!style) { style = doc.createElement('style'); style.id = 'dtc-heat-style'; (doc.head || doc.body).append(style); }
    const ratio = d.player_ratio || 178;
    style.textContent = `${hv.offer ? '.esconder{display:block!important}' : ''}vturb-smartplayer{display:block!important;aspect-ratio:100/${ratio};background:#15171c linear-gradient(135deg,#23262e,#15171c);border-radius:8px}a,button{pointer-events:none}`;
    const H = Math.max(200, doc.documentElement.scrollHeight, doc.body.scrollHeight);
    frame.style.height = `${H}px`; stage.style.height = `${H}px`;
    const k = Math.min(1, (stageWrap.clientWidth || W) / W);
    stage.style.transform = `scale(${k})`; scaler.style.height = `${Math.round(H * k)}px`; scaler.style.width = `${Math.round(W * k)}px`;
    const found = new Map(), points = [];
    let exact = 0, approx = 0, hidden = 0;
    for (const [x, y, docH, , anchor, rx, ry, kind, rage] of d.taps) {
      if (hv.kind === 'rage' ? !rage : hv.kind !== 'all' && kind !== hv.kind) continue;
      if (anchor) {
        if (!found.has(anchor)) { let el = null; try { el = doc.querySelector(SELECTOR(anchor)); } catch { el = null; } found.set(anchor, el ? el.getBoundingClientRect() : null); }
        const box = found.get(anchor);
        if (box && box.width > 0 && box.height > 0) { points.push([box.left + (rx / 1000) * box.width, box.top + (ry / 1000) * box.height]); exact++; continue; }
        if (box) { hidden++; continue; } // bloco existe mas está escondido neste retrato (ex.: oferta oculta)
      }
      points.push([(x / 1000) * W, docH ? y * (H / docH) : y]); approx++;
    }
    paint(canvas, points, W, H);
    status.textContent = `${int(points.length)} toque(s) desenhados${d.total > d.taps.length ? ` (os ${int(d.taps.length)} mais recentes de ${int(d.total)})` : ''}${approx ? ` · ${int(approx)} em posição aproximada` : ''}${hidden ? ` · ${int(hidden)} em blocos escondidos neste retrato${hv.offer ? '' : ' (marque "Mostrar a oferta")'}` : ''}. O retrato é a página atual sem scripts: o vídeo aparece como um bloco escuro.`;
  }
  redraw = layout;
  frame.addEventListener('load', () => { layout(); timers = [700, 2000, 5000].map((ms) => setTimeout(layout, ms)); });
  const onResize = () => layout();
  window.addEventListener('resize', onResize);
  return () => { disposed = true; timers.forEach(clearTimeout); window.removeEventListener('resize', onResize); };
}
