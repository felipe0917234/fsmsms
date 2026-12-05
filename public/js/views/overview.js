// Visão geral: lucro do período em destaque, alertas, hoje ao vivo, evolução diária, funil, ofertas e campanhas.
import { api } from '../api.js';
import { h, card, dataTable, empty, badge, tile, icon, toast } from '../ui.js';
import { money, moneyCompact, int, pct, roas, dateShort, dateLong, dateBr, dec, monthLabel, ago } from '../format.js';
import { lineChart, columnChart, funnel, sparkline, meter, legend } from '../charts.js';
import { illoEmpty } from '../illustrations.js';
import { rangeLabel, store } from '../app.js';

function deltaOf(cur, prev, { isPct = false } = {}) {
  if (typeof cur !== 'number' || typeof prev !== 'number' || !Number.isFinite(cur) || !Number.isFinite(prev)) return null;
  if (prev === 0 && cur === 0) return null;
  if (isPct) { const d = (cur - prev) * 100; if (Math.abs(d) < 0.05) return { flat: true, txt: '= igual' }; return { up: d > 0, txt: `${d > 0 ? '+' : ''}${dec(d, 1)} p.p.` }; }
  if (prev === 0) return { flat: true, txt: 'sem base anterior' };
  const d = (cur - prev) / Math.abs(prev);
  if (Math.abs(d) < 0.001) return { flat: true, txt: '= igual' };
  return { up: d > 0, txt: `${d > 0 ? '+' : ''}${pct(d, Math.abs(d) >= 1 ? 0 : 1)}` };
}
function delta(cur, prev, { goodUp = true, isPct = false, neutral = false } = {}) {
  const d = deltaOf(cur, prev, { isPct });
  if (!d) return null;
  if (d.flat) return h('span', { class: 'delta flat' }, d.txt);
  const good = d.up === goodUp;
  return h('span', { class: `delta ${neutral ? 'flat' : good ? 'good' : 'bad'}`, title: 'Comparado ao período anterior de mesmo tamanho' }, d.up ? '▲' : '▼', ` ${d.txt}`);
}
const ivState = { step: null, mode: null, date: null, picked: false };
const addDay = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
/**
 * Um dia por dentro. Escolhe-se o dia (hoje, ontem ou qualquer data), o tamanho do intervalo (1 h, 30 min, 15 min) e se
 * as linhas mostram cada intervalo ou o acumulado do dia. Recarrega só este quadro.
 */
function intradayCard({ cur, today, date, mixed, charts, axisMoney, m }) {
  if (ivState.step === null) { const st = Number(store.get('intraday.step', 60)); ivState.step = [15, 30, 60].includes(st) ? st : 60; ivState.mode = store.get('intraday.mode', 'step') === 'sum' ? 'sum' : 'step'; }
  // o dia segue o período escolhido no topo, até a pessoa escolher outro aqui
  if (!ivState.picked || !ivState.date || ivState.date > today) ivState.date = date;
  const box = h('div'); const stats = h('div', { class: 'statline', style: { marginTop: '14px' } }); const note = h('div', { class: 'small muted', style: { marginTop: '10px' } });
  const title = h('h2', null, 'Hora a hora'); const sub = h('span', { class: 'sub' });
  let chart = null; let seq = 0;
  charts.push({ destroy: () => { if (chart) chart.destroy(); } });
  const dateInput = h('input', { type: 'date', max: today, value: ivState.date, 'aria-label': 'Dia', onchange: (e) => { if (e.target.value) go(e.target.value); } });
  const prev = h('button', { class: 'btn icon-only', title: 'Dia anterior', 'aria-label': 'Dia anterior', onclick: () => go(addDay(ivState.date, -1)) }, icon('left', 15));
  const next = h('button', { class: 'btn icon-only', title: 'Dia seguinte', 'aria-label': 'Dia seguinte', onclick: () => go(addDay(ivState.date, 1)) }, icon('right', 15));
  const todayBtn = h('button', { class: 'btn sm ghost', onclick: () => go(today) }, 'Hoje');
  const seg = (items, cur0, on) => h('div', { class: 'seg', role: 'group' }, items.map(([id, label, tip]) => h('button', { 'aria-pressed': String(id === cur0()), title: tip || null, onclick: (e) => { on(id); for (const b of e.currentTarget.parentNode.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); load(); } }, label)));
  const stepSeg = seg([[60, '1 h'], [30, '30 min'], [15, '15 min']], () => ivState.step, (id) => { ivState.step = id; store.set('intraday.step', id); });
  const modeSeg = seg([['step', 'Por intervalo', 'Quanto entrou e saiu em cada intervalo'], ['sum', 'Acumulado', 'Soma do dia até aquele momento: onde as linhas se cruzam o dia empata']], () => ivState.mode, (id) => { ivState.mode = id; store.set('intraday.mode', id); });
  function go(d) { if (d > today) d = today; ivState.date = d; ivState.picked = d !== date; load(); }

  async function load() {
    const mine = ++seq;
    dateInput.value = ivState.date; next.disabled = ivState.date >= today; todayBtn.hidden = ivState.date === today;
    box.style.opacity = '.5';
    let d;
    try { d = await api.get('/api/intraday', { date: ivState.date, step: ivState.step, currency: cur }); }
    catch (e) { if (mine === seq) { box.style.opacity = ''; box.replaceChildren(empty('Não foi possível carregar este dia', e.message)); } return; }
    if (mine !== seq) return;
    box.style.opacity = '';
    title.textContent = d.date === d.today ? `Hoje, ${d.step === 60 ? 'hora a hora' : `de ${d.step} em ${d.step} minutos`}` : `${dateLong(d.date)}, ${d.step === 60 ? 'hora a hora' : `de ${d.step} em ${d.step} minutos`}`;
    sub.textContent = d.spend_source === 'meta' ? 'horas cobertas: API oficial da Meta · 15/30 min: rateio dentro da hora · demais fontes: RedTrack' : mixed ? 'gasto do Meta (DirectAds) repartido conforme os cliques do RedTrack' : '';
    const bs = d.buckets;
    if (chart) { chart.destroy(); chart = null; }
    if (!bs.some((b) => b.spend > 0 || b.revenue > 0 || b.clicks > 0)) {
      box.replaceChildren(empty('Sem movimento neste dia', 'Nenhum clique, gasto ou venda registrados. Escolha outro dia.'));
      stats.replaceChildren(); note.textContent = '';
      return;
    }
    const sum = ivState.mode === 'sum';
    const run = (k) => { let a = 0; return bs.map((b) => (a += b[k])); };
    const rev = sum ? run('revenue') : bs.map((b) => b.revenue); const spd = sum ? run('spend') : bs.map((b) => b.spend);
    const endOf = (b) => { const e = b.minute + d.step - 1; return `${String(Math.floor(e / 60)).padStart(2, '0')}:${String(e % 60).padStart(2, '0')}`; };
    const byLabel = new Map(bs.map((b) => [b.t, b]));
    box.replaceChildren();
    chart = lineChart(box, { labels: bs.map((b) => b.t), height: 270, format: axisMoney, smooth: d.step === 60 && !sum,
      xFormat: (x, long) => (long ? (sum ? `até ${endOf(byLabel.get(x))}` : `${x} às ${endOf(byLabel.get(x))}`) : (d.step === 60 ? `${Number(x.slice(0, 2))}h` : x)),
      series: [{ name: sum ? 'Receita acumulada' : 'Receita', color: 'var(--s1)', values: rev }, { name: sum ? 'Gasto acumulado' : 'Gasto', color: 'var(--s2)', values: spd }],
      extra: (i) => [{ name: sum ? 'Saldo até aqui' : 'Saldo do intervalo', value: m(rev[i] - spd[i]) }, { name: 'Compras', value: int(bs[i].purchases) }, { name: 'Checkouts', value: int(bs[i].ic) }, { name: 'Cliques', value: int(bs[i].clicks) }] });
    const t = d.totals; const st = (label, value, extra) => h('div', null, h('span', null, label), h('b', null, value), extra ? h('em', null, extra) : null);
    // melhor e pior intervalo do dia (pelo saldo)
    const ranked = bs.filter((b) => b.spend > 0 || b.revenue > 0).slice().sort((a, b) => b.profit - a.profit);
    const best = ranked[0]; const worst = ranked[ranked.length - 1];
    stats.replaceChildren(
      st('Gasto', m(t.spend)), st('Receita', m(t.revenue)), st('Saldo', h('span', { class: t.profit >= 0 ? 'pos' : 'neg' }, m(t.profit)), t.spend > 0 ? `ROAS ${roas(t.revenue / t.spend)}` : null),
      st('Compras', int(t.purchases), t.ic ? `${int(t.ic)} checkout(s)` : null),
      best && ranked.length > 1 ? st('Melhor intervalo', `${best.t}`, m(best.profit)) : null, worst && ranked.length > 1 ? st('Pior intervalo', `${worst.t}`, m(worst.profit)) : null);
    const notes = [];
    if (d.asked !== d.step) notes.push(`Este dia só existe de hora em hora: o registro clique a clique começa em ${d.fine_from ? dateBr(d.fine_from) : 'data mais recente'}.`);
    if (d.step < 60) notes.push('Receita, compras e cliques estão no minuto em que aconteceram. O gasto o Meta só informa por hora; dentro da hora ele é repartido conforme os cliques de cada intervalo.');
    if (d.mode === 'clicks') notes.push('Neste dia o relatório por hora do RedTrack tem um buraco; o gasto do dia foi repartido pelos cliques.');
    if (d.date === d.today) notes.push('Hoje vai até o intervalo atual, e o gasto mostrado é o que o Meta já informou.');
    note.textContent = notes.join(' ');
  }
  load();
  return h('section', { class: 'card' },
    h('header', null, title, sub, h('span', { class: 'spacer' }), legend([{ name: 'Receita', color: 'var(--s1)' }, { name: 'Gasto', color: 'var(--s2)' }])),
    h('div', { class: 'body' },
      h('div', { class: 'row ivbar' }, prev, dateInput, next, todayBtn, h('span', { class: 'spacer' }), stepSeg, modeSeg),
      box, stats, note));
}

/** Faixa na borda da linha: verde no lucro, vermelha no prejuízo (igual à lista de campanhas). */
const tone = (r) => (!(r.spend > 0.005) && !(r.revenue > 0.005) ? '' : r.profit >= 0 ? 'win' : 'loss');
const ALERT_ICON = { danger: 'alert', warn: 'alert', info: 'info' };

export async function render(root, { rangeParams, state, navigate, refresh, loadStatus }) {
  const p = rangeParams();
  const includesToday = state.to >= state.today;
  const [o, alerts, live] = await Promise.all([
    api.get('/api/overview', p), api.get('/api/alerts'), includesToday ? api.get('/api/live', { currency: p.currency }) : Promise.resolve(null),
  ]);
  const cur = o.currency;
  const m = (v) => money(v, cur);
  const t = o.totals; const pv = o.prev;
  const pendingSpend = t.spend_pending || 0; // gasto de hoje ainda não informado pelo Meta (estimado pelos cliques)
  const charts = [];
  const ser = o.series;
  const axisMoney = (v, axis) => (axis ? (Math.abs(v) < 10000 ? money(v, cur, 0) : moneyCompact(v, cur)) : m(v));
  const xf = (d, long) => (long ? dateLong(d) : dateShort(d));

  if (!o.has_data) {
    root.append(card(null, {}, empty('Ainda não há dados sincronizados',
      'Cadastre as chaves do RedTrack e do DirectAds em Configurações e clique em "Atualizar". A primeira carga traz os últimos 60 dias.',
      h('a', { class: 'btn primary', href: '#/config' }, 'Abrir configurações'), illoEmpty())));
  }

  // ---- faixa principal: o lucro do período ----
  if (o.has_data) {
    // good: para qual lado a variação é boa (true = subir). Gasto fica neutro: gastar mais ou menos não é bom nem ruim por si só.
    const stat = (ico, label, value, d, good) => h('div', { class: 'hstat' }, h('span', null, icon(ico, 14), label), h('b', null, value),
      d && !d.flat ? h('em', { class: good == null ? null : d.up === good ? 'up' : 'down' }, `${d.up ? '▲' : '▼'} ${d.txt}`) : null);
    const dProfit = deltaOf(t.net_profit, pv.net_profit);
    // Com vários dias no período, a linha do lucro por dia ocupa uma faixa embaixo, na largura toda do card.
    let trend = null;
    if (ser.length > 2) {
      const box = h('div');
      trend = h('div', { class: 'trend' }, h('div', { class: 'cap' }, 'Lucro líquido por dia'), box);
      charts.push(lineChart(box, { labels: ser.map((d) => d.date), xFormat: xf, format: axisMoney, height: 120, axis: false,
        series: [{ name: 'Lucro líquido', color: 'var(--hero-line)', values: ser.map((d) => d.net_profit) }],
        extra: (i) => [{ name: 'Receita', value: m(ser[i].revenue) }, { name: 'Gasto', value: m(ser[i].spend) }, { name: 'Compras', value: int(ser[i].purchases) }] }));
    }
    root.append(h('section', { class: 'hero' },
      h('div', { class: 'hmain' },
        h('div', { class: 'eyebrow' }, includesToday ? h('i') : null, `Lucro líquido · ${rangeLabel().toLowerCase()}`),
        h('div', { class: `big${t.net_profit < 0 ? ' neg' : ''}` }, m(t.net_profit)),
        h('div', { class: 'hmeta' }, dProfit ? h('span', { class: `delta${dProfit.flat ? '' : dProfit.up ? ' up' : ' down'}`, title: 'Comparado ao período anterior de mesmo tamanho' }, dProfit.flat ? dProfit.txt : `${dProfit.up ? '▲' : '▼'} ${dProfit.txt} vs. período anterior`) : null,
          h('span', { class: 'delta' }, `margem ${pct(t.margin)}`)),
        h('div', { class: 'line' }, 'Entraram ', h('b', null, m(t.revenue)), ' de comissão e saíram ', h('b', null, m(t.spend)), ' em anúncios', t.purchases ? [': ', h('b', null, `${int(t.purchases)} compra(s)`), ' a ', h('b', null, m(t.cpa)), ' cada.'] : '.',
          pendingSpend > 0.5 ? ` Desse gasto, ${m(pendingSpend)} são estimativa das últimas horas, que o Meta ainda não informou.` : '')),
      h('div', { class: 'hstats' },
        stat('coin', 'Receita', moneyCompact(t.revenue, cur), deltaOf(t.revenue, pv.revenue), true),
        stat('megaphone', 'Gasto', moneyCompact(t.spend, cur), deltaOf(t.spend, pv.spend), null),
        stat('trend', 'ROAS', roas(t.roas), deltaOf(t.roas, pv.roas), true),
        stat('bag', 'Compras', int(t.purchases), deltaOf(t.purchases, pv.purchases), true)),
      trend));
  }

  // ---- checkout: as seis métricas do painel do H&W, na mesma ordem e posição (3 colunas x 2 linhas) ----
  if (o.has_data) {
    const ck = (ico, label, sub, value, d, hint) => tile({ icon: ico, label: h('span', null, label, h('small', null, sub)), value, d, hint: hint ? `${sub}. ${hint}` : `${sub}.`, extraClass: 'ck' });
    const cv = (a, b) => (b > 0 ? a / b : null);
    root.append(card('Checkout', { sub: `${rangeLabel().toLowerCase()} · eventos do RedTrack, no mesmo formato do painel do H&W` },
      h('div', { class: 'ckgrid' },
        ck('eye', 'Visualizações de checkout', 'Acessos à página de checkout', int(t.ic), delta(t.ic, pv.ic), 'Checkouts iniciados (InitiateCheckout no RedTrack).'),
        ck('card', 'Initiate checkout qualificado', 'Campos de pagamento preenchidos', int(t.payinfo), delta(t.payinfo, pv.payinfo), 'Quem preencheu os dados de pagamento (AddPaymentInfo no RedTrack).'),
        ck('coin', 'Faturamento', 'Total ganho', m(t.revenue), delta(t.revenue, pv.revenue), 'Comissões das compras registradas no período.'),
        ck('percent', 'Conversão · visualizações de checkout', 'Pedidos ÷ visualizações de checkout', pct(cv(t.purchases, t.ic), 2), delta(cv(t.purchases, t.ic), cv(pv.purchases, pv.ic), { isPct: true })),
        ck('percent', 'Conversão · check-out inicial qualificado', 'Pedidos ÷ initiate checkout qualificado', pct(cv(t.purchases, t.payinfo), 2), delta(cv(t.purchases, t.payinfo), cv(pv.purchases, pv.payinfo), { isPct: true })),
        ck('bag', 'Pedidos', 'Compras finalizadas', int(t.purchases), delta(t.purchases, pv.purchases)))));
  }

  // ---- alertas: só os que você ainda não tirou daqui; todos ficam na aba Alertas ----
  const open = alerts.filter((a) => !a.dismissed);
  if (open.length) {
    const hide = async (a) => {
      try { await api.post('/api/alerts/dismiss', a ? { id: a.id } : { all: true }); toast(a ? 'Alerta guardado na aba Alertas.' : 'Alertas guardados na aba Alertas.'); await loadStatus(); refresh(); }
      catch (e) { toast(e.message, { error: true }); }
    };
    root.append(h('div', { class: 'alerts', role: 'region', 'aria-label': 'Alertas' },
      h('div', { class: 'row' }, h('h3', null, `${open.length} alerta(s)`), h('span', { class: 'spacer' }),
        open.length > 1 ? h('button', { class: 'btn sm ghost', onclick: () => hide(null) }, 'Ocultar todos') : null, h('a', { class: 'btn sm ghost', href: '#/alertas' }, 'Aba Alertas →')),
      open.slice(0, 4).map((a) => h('div', { class: `alert ${a.level}` },
        h('span', { class: 'ico', 'aria-hidden': 'true' }, icon(ALERT_ICON[a.level] || 'info', 16)),
        h('div', { style: { minWidth: 0 } }, h('div', { class: 't' }, a.title), a.detail && h('div', { class: 'd' }, a.detail)),
        h('div', { class: 'acts' }, a.link && h('a', { class: 'go', href: a.link }, 'Ver →'),
          h('button', { class: 'x', title: 'Tirar da visão geral (continua na aba Alertas)', 'aria-label': 'Ocultar alerta', onclick: () => hide(a) }, icon('x', 16))))),
      open.length > 4 ? h('a', { class: 'small', href: '#/alertas' }, `+ ${open.length - 4} na aba Alertas`) : null));
  }

  // ---- hoje, ao vivo ----
  const official = o.spend_info?.source === 'meta';
  const mixed = official || (o.spend_info && o.spend_info.source === 'directads');
  if (live && (live.clicks > 0 || live.directads_today > 0 || live.spend > 0)) {
    const lagging = live.lag_hours > 0 && live.estimated_missing > 0.5;
    // O "hoje" do Gerenciador de Anúncios começa na meia-noite da conta (ex.: Los Angeles = 04h de Brasília),
    // não na sua meia-noite. Mostramos os dois recortes para o número bater com o que você vê no Meta/DirectAds.
    const ad = live.account_day; const hh = ad ? `${String(ad.start_hour).padStart(2, '0')}h` : null;
    // Contas em fusos diferentes viram o dia em horas diferentes: mostramos cada grupo com o seu "hoje".
    const groups = (live.account_groups || []).filter((g) => g.today > 0 || g.accounts > 0);
    const offGroups = groups.filter((g) => g.start_hour !== 0 && g.today > 0.005);
    const mixedTz = offGroups.length > 0 && groups.some((g) => g.start_hour === 0);
    const shifted = mixedTz ? true : (!!ad && ad.start_hour > 0);
    const city = (z) => String(z || '').split('/').pop().replace(/_/g, ' ');
    const since = (g) => { const gh = `${String(g.start_hour).padStart(2, '0')}h`; return g.start_hour === 0 ? 'desde 00h' : g.started_today ? `desde as ${gh}` : `desde ontem às ${gh}`; };
    const groupLine = groups.filter((g) => g.today > 0.005 || g.start_hour === 0).map((g) => `${g.accounts} conta(s) de ${city(g.timezone)}: ${m(g.today)} ${since(g)}`).join(' · ');
    const daTile = tile({ icon: 'megaphone', label: shifted ? 'Hoje no Gerenciador de Anúncios' : 'DirectAds — gasto do dia das contas', value: m(live.directads_today),
      d: h('span', null, mixedTz ? groupLine
        : !shifted ? `${live.directads_accounts_spending} conta(s) gastando · dia anterior ${m(live.directads_yesterday)}`
        : ad.started_today ? `dia da conta, desde as ${hh} · ontem ${m(live.directads_yesterday)}` : `dia da conta começou ontem às ${hh} · anterior ${m(live.directads_yesterday)}`),
      hint: mixedTz ? `É a soma do que o Gerenciador mostra como "hoje" em cada conta. ${offGroups.map((g) => `A(s) conta(s) de ${city(g.timezone)} vira(m) o dia às ${String(g.start_hour).padStart(2, '0')}h do seu horário, então o "hoje" dela(s) já traz gasto de antes da sua meia-noite`).join('. ')}. Por isso este número é maior que o "Gasto hoje", que conta só desde a sua meia-noite. Dia anterior das contas: ${m(live.directads_yesterday)}.`
        : shifted ? `É o número que o Meta e o DirectAds mostram como "hoje": o dia da conta de anúncio (${ad.timezone}) vira às ${hh} do seu horário. Por isso ele é diferente do "Gasto hoje", que conta desde a sua meia-noite, como o RedTrack.${ad.started_today && ad.revenue !== null ? ` Receita do RedTrack no mesmo intervalo: ${m(ad.revenue)} (${int(ad.purchases)} compra(s)).` : ''}`
        : 'Lido ao vivo do Meta via MCP do DirectAds, no dia de cada conta de anúncio.' });
    const split = shifted && ad.spend_prev_day > 0.5
      ? (ad.started_today ? `${m(ad.spend_prev_day)} de 00h às ${hh} (no Meta ainda era ontem) + ${m(live.spend - ad.spend_prev_day)} desde as ${hh}` : `desde 00h · no Meta este gasto ainda está no dia que começou ontem às ${hh}`)
      : null;
    // H&W avisando as vendas em tempo real: a contagem verdadeira de hoje, ao lado da do RedTrack.
    const hwGap = live.hw ? live.hw.count - live.purchases : 0;
    const hwTile = live.hw ? tile({ icon: 'hub', label: 'Vendas hoje no H&W', value: int(live.hw.count),
      d: h('span', null, `${m(live.hw.revenue)} · `, hwGap > 0 ? h('span', { class: 'neg' }, `${int(hwGap)} a mais que o RedTrack`) : hwGap < 0 ? `${int(-hwGap)} a menos que o RedTrack` : 'igual ao RedTrack'),
      hint: 'Pedidos pagos que o H&W avisou ao painel hoje (webhook/postback). O RedTrack pode perder uma ou outra venda; esta é a contagem do próprio H&W. Detalhes em H&W Hub.' }) : null;
    const liveBadge = h('span', { class: 'badge good' }, 'ao vivo');
    if (official) {
      // Só contas em operação (ou históricas com gasto hoje fora da leitura oficial) pedem conferência aqui.
      // O diagnóstico das contas históricas fica em Contas de anúncio → Históricas.
      const cov = live.spend_info?.coverage;
      const issues = cov ? [...cov.operation.issues.map(a => `${a.name}: ${a.reason}`), ...cov.gaps.accounts.filter(g => g.scope === 'historical').map(g => `${g.name} (histórica): ${money(g.spend, 'USD')} fora da leitura oficial`)]
        : (live.spend_info?.accounts || []).filter(a => !a.complete || a.stale || a.error).map(a => a.name);
      const coverBadge = issues.length ? h('a', { href: '#/contas', class: 'badge warn', title: `Contas em operação — ${issues.join(' · ')}` }, 'Conferir cobertura') : null;
      root.append(card('Hoje', { tools: coverBadge || liveBadge,
        sub: `${dateLong(live.date)} · gasto: API oficial da Meta · leitura a cada 5 min${live.meta_synced_at ? ` · última rodada ${ago(live.meta_synced_at)}` : ''}` },
        h('div', { class: 'kpis' },
          tile({ icon: 'coin', label: 'Receita hoje', value: m(live.revenue), d: `${int(live.purchases)} compra(s) · RedTrack` }),
          tile({ icon: 'megaphone', label: 'Gasto hoje', value: m(live.spend), d: 'Valores reportados · sem projeção por cliques', hint: 'Todas as fontes no fuso do painel. Meta: API oficial; sem cobertura oficial, última fonte alternativa disponível. NewsBreak: integração existente via RedTrack.' }),
          tile({ icon: live.profit >= 0 ? 'trend' : 'down', label: 'Lucro hoje', value: h('span', { class: live.profit >= 0 ? 'pos' : 'neg' }, m(live.profit)), d: 'Receita − gasto reportado' }),
          tile({ icon: 'layers', label: 'Meta — gasto oficial', value: m(live.spend_meta), d: 'Mesmo período e fuso do painel', hint: 'Total por campanha lido diretamente da Meta. Rateios por oferta/anúncio continuam dependendo do tracking; não são gastos oficiais independentes desses recortes.' }),
          tile({ icon: 'megaphone', label: 'Meta — dias das contas', value: m(live.directads_today), d: groupLine || 'Total diário nativo das contas consultadas', hint: 'Soma dos relatórios diários oficiais no fuso próprio de cada conta. Pode diferir do gasto no dia do painel. Não é somado novamente ao gasto.' }),
          hwTile)));
    } else if (mixed) {
      // Tracking do RedTrack + gasto do Meta pelo DirectAds.
      const behind = live.spend - live.estimated_missing - live.spend_redtrack_only;
      root.append(card('Hoje', { tools: liveBadge, sub: `${dateLong(live.date)} · vendas e cliques: RedTrack (na hora) · gasto do Meta: DirectAds${live.directads_synced_at ? `, lido ${ago(live.directads_synced_at)}` : ''}` },
        h('div', { class: 'kpis' },
          tile({ icon: 'coin', label: 'Receita hoje', value: m(live.revenue), d: h('span', null, `${int(live.purchases)} compra(s) · ${int(live.ic)} checkout(s)`) }),
          tile({ icon: 'megaphone', label: shifted ? 'Gasto hoje (desde 00h)' : 'Gasto hoje', value: m(live.spend),
            d: h('span', null, split || (lagging ? `${m(live.spend - live.estimated_missing)} já informados pelo Meta + ${m(live.estimated_missing)} estimados pelos cliques` : (live.spend_directads > 0 ? 'valor cobrado pelo Meta, via DirectAds' : 'aguardando a primeira leitura do DirectAds'))),
            hint: `Desde a meia-noite do fuso do painel (o mesmo da receita de hoje). Campanhas do Meta: gasto lido do DirectAds e repartido pelas horas do seu dia. Outras fontes de tráfego: custo do RedTrack.${lagging ? ` O Meta demora a informar o gasto das últimas horas: enquanto não chega, ${m(live.estimated_missing)} são estimados (cliques dessas horas × custo por clique recente). A estimativa some sozinha quando o número real chega.` : ''}` }),
          tile({ icon: live.profit >= 0 ? 'trend' : 'down', label: 'Lucro hoje', value: h('span', { class: live.profit >= 0 ? 'pos' : 'neg' }, m(live.profit)),
            d: h('span', null, live.spend > 0 ? `ROAS ${roas(live.revenue / live.spend)} · receita − gasto em anúncios` : 'receita − gasto em anúncios') }),
          tile({ icon: 'layers', label: 'Custo que o RedTrack já tem', value: m(live.spend_redtrack_only),
            d: h('span', null, behind > 0.5 ? `${m(behind)} a menos que o Meta — ainda não chegou no tracker` : (behind < -0.5 ? `${m(-behind)} a mais que o DirectAds` : 'igual ao Meta neste momento')),
            hint: 'Só para comparação: é o custo que o RedTrack sincronizou do Meta até agora. O painel não usa este número para as campanhas do Meta.' }),
          daTile, hwTile)));
    } else {
      root.append(card('Hoje', { tools: liveBadge, sub: `${dateLong(live.date)} · receita chega na hora pelo postback; o custo o RedTrack busca no Meta de tempos em tempos` },
        h('div', { class: 'kpis' },
          tile({ icon: 'coin', label: 'Receita hoje', value: m(live.revenue), d: h('span', null, `${int(live.purchases)} compra(s) · ${int(live.ic)} checkout(s)`) }),
          tile({ icon: 'layers', label: 'Gasto sincronizado', value: m(live.spend_synced), d: h('span', null, 'custo já recebido pelo RedTrack') }),
          tile({ icon: 'megaphone', label: lagging ? 'Gasto estimado agora' : 'Gasto agora', value: m(live.spend_estimated),
            d: lagging ? h('span', null, `+${m(live.estimated_missing)} estimados em ${live.lag_hours} h ainda sem custo`) : h('span', null, 'sem atraso de custo detectado'),
            hint: 'Horas recentes com cliques e ainda sem custo são estimadas pelo CPC médio do dia.' }),
          tile({ icon: 'trend', label: lagging ? 'Lucro estimado hoje' : 'Lucro hoje', value: h('span', { class: live.profit_estimated >= 0 ? 'pos' : 'neg' }, m(live.profit_estimated)),
            d: lagging ? h('span', null, `sem a estimativa seria ${m(live.profit_synced)}`) : h('span', null, 'receita − gasto em anúncios') }),
          daTile)));
    }
  }

  // ---- números do período ----
  const sp = (k) => (ser.length > 2 ? sparkline(ser.map((d) => d[k])) : null);
  root.append(h('div', { class: 'section-title' }, h('h2', null, 'Números do período'), h('span', { class: 'sub' }, 'comparados ao período anterior de mesmo tamanho')));
  root.append(h('div', { class: 'kpis' },
    tile({ icon: 'coin', label: 'Receita', value: m(t.revenue), d: delta(t.revenue, pv.revenue), spark: sp('revenue') }),
    tile({ icon: 'megaphone', label: 'Gasto em anúncios', value: m(t.spend), d: delta(t.spend, pv.spend, { neutral: true }), spark: sp('spend'),
      hint: `${official ? 'Meta: gasto reportado pela API oficial nos dias com cobertura. Outras fontes e períodos sem cobertura: integração existente. Sem projeção de custo.' : mixed ? 'Campanhas do Meta: valor cobrado, lido pelo DirectAds. Dias anteriores à captura e outras fontes: custo do RedTrack.' : 'Custo sincronizado pelo RedTrack.'}${pendingSpend > 0.5 ? ` Inclui ${m(pendingSpend)} estimados de hoje, que o Meta ainda não informou.` : ''}` }),
    tile({ icon: 'scale', label: 'ROAS', value: roas(t.roas), d: delta(t.roas, pv.roas), hint: 'Receita ÷ gasto em anúncios' }),
    tile({ icon: 'bag', label: 'Compras', value: int(t.purchases), d: delta(t.purchases, pv.purchases), spark: sp('purchases') }),
    tile({ icon: 'target', label: 'Custo por compra (CPA)', value: m(t.cpa), d: delta(t.cpa, pv.cpa, { goodUp: false }) }),
    tile({ icon: 'cart', label: 'Checkouts iniciados', value: int(t.ic), d: delta(t.ic, pv.ic), spark: sp('ic') }),
    tile({ icon: 'percent', label: 'Custo por checkout', value: m(t.cpic), d: delta(t.cpic, pv.cpic, { goodUp: false }) }),
    tile({ icon: 'click', label: 'Cliques', value: int(t.clicks), d: delta(t.clicks, pv.clicks), spark: sp('clicks') }),
    tile({ icon: 'zap', label: 'Custo por clique', value: m(t.cpc), d: delta(t.cpc, pv.cpc, { goodUp: false }) })));

  // Falta real de leitura oficial NESTE período: aparece só quando existe, para qualquer conta (inclusive históricas).
  const gaps = official ? o.spend_info?.coverage?.gaps : null;
  if (gaps && gaps.spend >= 0.5) {
    const names = gaps.accounts.slice(0, 4).map(g => `${g.name}${g.scope === 'historical' ? ' (histórica)' : ''}`);
    const rest = gaps.accounts.length - names.length;
    root.append(h('div', { class: 'small muted', style: { marginTop: '-6px' } },
      `Cobertura do período: ${money(gaps.spend, 'USD')} do gasto Meta vieram de fonte alternativa, sem leitura oficial nestes dias`,
      names.length ? ` — ${names.join(', ')}${rest > 0 ? ` e mais ${rest}` : ''}` : '',
      gaps.unidentified >= 0.5 ? `${names.length ? ';' : ' —'} ${money(gaps.unidentified, 'USD')} de campanhas sem conta identificada` : '',
      '. O total do período inclui esse valor. ', h('a', { href: '#/contas' }, 'Ver contas')));
  }

  if (!official && mixed && o.has_data) {
    const si = o.spend_info; const diff = t.spend - t.rt_cost;
    const parts = ['Tracking (cliques, checkouts, vendas e receita): RedTrack.'];
    if (!si.since) parts.push('Gasto do Meta: passa a vir do DirectAds a partir da próxima leitura; por enquanto vale o custo do RedTrack.');
    else if (si.since > o.to) parts.push(`Gasto: neste período ainda é o custo do RedTrack — o DirectAds só informa o dia de hoje e o de ontem de cada conta, então a captura começou em ${dateBr(si.since)}.`);
    else parts.push(`Gasto das campanhas do Meta: DirectAds${si.since > o.from ? ` desde ${dateBr(si.since)} (antes disso, custo do RedTrack)` : ''}.`);
    if (si.since && si.since <= o.to && Math.abs(diff) >= 0.5) parts.push(`No mesmo período o RedTrack registrou ${m(t.rt_cost)} de custo — ${m(Math.abs(diff))} a ${diff > 0 ? 'menos' : 'mais'}.`);
    if (pendingSpend > 0.5) parts.push(`O gasto de hoje inclui ${m(pendingSpend)} estimados pelos cliques das últimas horas (o Meta ainda não informou); nas listas por campanha aparece só o que já foi informado.`);
    root.append(h('div', { class: 'small muted', style: { marginTop: '-6px' } }, parts.join(' ')));
  }

  // ---- evolução diária ----
  const dailyTable = () => dataTable({
    sort: { key: 'date', dir: 'desc' }, maxHeight: '340px',
    columns: [
      { key: 'date', label: 'Dia', align: 'l', render: (r) => dateLong(r.date) },
      { key: 'spend', label: 'Gasto', render: (r) => m(r.spend) }, mixed && { key: 'rt_cost', label: 'Custo RedTrack', render: (r) => m(r.rt_cost), title: 'O que o RedTrack tem de custo no mesmo dia (só para comparar)' }, { key: 'revenue', label: 'Receita', render: (r) => m(r.revenue) },
      { key: 'gross_profit', label: 'Lucro bruto', render: (r) => h('span', { class: r.gross_profit >= 0 ? 'pos' : 'neg' }, m(r.gross_profit)) },
      { key: 'expenses', label: 'Despesas + taxas', value: (r) => r.expenses + r.ad_fee + r.revenue_fee + r.tax, render: (r) => m(r.expenses + r.ad_fee + r.revenue_fee + r.tax) },
      { key: 'net_profit', label: 'Lucro líquido', render: (r) => h('span', { class: r.net_profit >= 0 ? 'pos' : 'neg' }, m(r.net_profit)) },
      { key: 'roas', label: 'ROAS', value: (r) => (r.spend ? r.revenue / r.spend : null), render: (r) => roas(r.spend ? r.revenue / r.spend : null) },
      { key: 'clicks', label: 'Cliques', render: (r) => int(r.clicks) }, { key: 'ic', label: 'Checkouts', render: (r) => int(r.ic) }, { key: 'purchases', label: 'Compras', render: (r) => int(r.purchases) },
    ].filter(Boolean), rows: ser,
  });
  if (ser.length > 1) {
    const c1 = h('div'); const c2 = h('div');
    const tableBox = h('div', { hidden: true });
    const toggle = h('button', { class: 'btn sm ghost', onclick: () => { tableBox.hidden = !tableBox.hidden; toggle.textContent = tableBox.hidden ? 'Ver tabela' : 'Ocultar tabela'; if (!tableBox.hidden && !tableBox.firstChild) tableBox.append(dailyTable()); } }, 'Ver tabela');
    root.append(h('div', { class: 'grid cols-2' },
      card('Receita e gasto por dia', { tools: legend([{ name: 'Receita', color: 'var(--s1)' }, { name: 'Gasto em anúncios', color: 'var(--s2)' }]) }, c1),
      card('Lucro líquido por dia', { sub: 'acima da linha = lucro, abaixo = prejuízo', tools: toggle }, c2)));
    root.append(tableBox);
    charts.push(lineChart(c1, { labels: ser.map((d) => d.date), xFormat: xf, format: axisMoney,
      series: [{ name: 'Receita', color: 'var(--s1)', values: ser.map((d) => d.revenue) }, { name: 'Gasto em anúncios', color: 'var(--s2)', values: ser.map((d) => d.spend) }],
      extra: (i) => [{ name: 'Lucro líquido', value: m(ser[i].net_profit) }, { name: 'Compras', value: int(ser[i].purchases) }] }));
    charts.push(columnChart(c2, { labels: ser.map((d) => d.date), values: ser.map((d) => d.net_profit), xFormat: xf, format: axisMoney, name: 'Lucro líquido',
      color: (v) => (v >= 0 ? 'var(--good)' : 'var(--bad)'), extra: (i) => [{ name: 'Receita', value: m(ser[i].revenue) }, { name: 'Gasto', value: m(ser[i].spend) }, { name: 'Despesas e taxas', value: m(ser[i].expenses + ser[i].ad_fee + ser[i].revenue_fee + ser[i].tax) }] }));
  }

  // ---- um dia por dentro: hora a hora, de 30 em 30 ou de 15 em 15 minutos, para hoje ou qualquer outro dia ----
  if (o.has_data) root.append(intradayCard({ cur, today: state.today, date: state.to > state.today ? state.today : state.to, mixed, charts, axisMoney, m }));

  // ---- do bruto ao líquido + funil ----
  root.append(h('div', { class: 'section-title' }, h('h2', null, 'Para onde vai o dinheiro')));
  const feesPct = o.fees;
  const dre = h('table', { class: 'dre' }, h('tbody', null,
    h('tr', null, h('td', null, 'Receita (comissões)'), h('td', null, m(t.revenue))),
    h('tr', { class: 'sub' }, h('td', null, '− Gasto em anúncios'), h('td', null, m(-t.spend))),
    h('tr', null, h('td', null, 'Lucro bruto'), h('td', { class: t.gross_profit >= 0 ? 'pos' : 'neg' }, m(t.gross_profit))),
    feesPct.ad > 0 && h('tr', { class: 'sub' }, h('td', null, `− Taxa sobre o gasto (${pct(feesPct.ad)})`), h('td', null, m(-t.ad_fee))),
    feesPct.rev > 0 && h('tr', { class: 'sub' }, h('td', null, `− Taxa sobre a receita (${pct(feesPct.rev)})`), h('td', null, m(-t.revenue_fee))),
    ...Object.entries(t.expensesByCategory || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => h('tr', { class: 'sub' }, h('td', null, `− ${k}`), h('td', null, m(-v)))),
    feesPct.tax > 0 && h('tr', { class: 'sub' }, h('td', null, `− Imposto (${pct(feesPct.tax)} sobre ${feesPct.taxBase === 'revenue' ? 'a receita' : 'o lucro'})`), h('td', null, m(-t.tax))),
    h('tr', { class: 'total' }, h('td', null, 'Lucro líquido'), h('td', { class: t.net_profit >= 0 ? 'pos' : 'neg' }, m(t.net_profit)))));
  const noCosts = !t.expenses && !feesPct.ad && !feesPct.rev && !feesPct.tax;
  const g = o.goal; const gm = (v) => money(v, g.currency);
  const goalRow = (label, value, target, kind) => h('div', null, h('div', { class: 'row small' }, label, h('span', { class: 'spacer' }), h('b', { class: 'num' }, `${gm(value)} de ${gm(target)}`)), meter(value, target, kind));
  const goalBox = g && (g.profit_target || g.revenue_target || g.spend_limit) ? h('div', { style: { display: 'grid', gap: '10px', marginTop: '14px' } },
    h('h3', null, `Meta de ${monthLabel(g.month)}`),
    g.profit_target ? goalRow('Lucro líquido', g.net_profit, g.profit_target, g.net_profit >= g.profit_target ? 'good' : '') : null,
    g.revenue_target ? goalRow('Receita', g.revenue, g.revenue_target, '') : null,
    g.spend_limit ? goalRow('Teto de gasto', g.spend, g.spend_limit, g.spend > g.spend_limit ? 'bad' : g.spend > g.spend_limit * 0.85 ? 'warn' : '') : null) : null;
  root.append(h('div', { class: 'grid cols-2' },
    card('Do faturamento ao lucro líquido', { sub: cur === 'BRL' ? `convertido pela cotação de cada dia (hoje ${dec(o.fx.rate, 4)})` : null }, dre,
      noCosts && h('p', { class: 'note', style: { marginBottom: 0 } }, 'Nenhuma despesa, taxa ou imposto cadastrado ainda — por isso o líquido é igual ao bruto. Lance ferramentas, contas e taxas em ', h('a', { href: '#/financeiro' }, 'Financeiro'), ' e ', h('a', { href: '#/config' }, 'Configurações'), '.'),
      goalBox),
    card('Funil do clique à compra', { sub: 'eventos registrados no RedTrack' }, funnel(o.funnel, int),
      h('p', { class: 'small muted', style: { marginBottom: 0 } }, `De cada 1.000 cliques: ${t.clicks ? dec((t.ic / t.clicks) * 1000, 1) : '—'} checkouts e ${t.clicks ? dec((t.purchases / t.clicks) * 1000, 1) : '—'} compras. Receita por clique: ${m(t.epc)}.`))));

  // ---- por oferta / campanhas ----
  root.append(h('div', { class: 'section-title' }, h('h2', null, 'Ofertas e campanhas')));
  const perfCols = (first, withRevenue = true) => [
    first,
    { key: 'spend', label: 'Gasto', render: (r) => m(r.spend), total: (x) => m(x.spend) },
    withRevenue && { key: 'revenue', label: 'Receita', render: (r) => m(r.revenue), total: (x) => m(x.revenue) },
    { key: 'profit', label: 'Lucro', render: (r) => h('span', { class: r.profit >= 0 ? 'pos' : 'neg' }, m(r.profit)), total: (x) => m(x.profit) },
    { key: 'roas', label: 'ROAS', render: (r) => roas(r.roas), total: (x) => roas(x.roas) },
    { key: 'purchases', label: 'Compras', render: (r) => int(r.purchases), total: (x) => int(x.purchases) },
  ].filter(Boolean);
  const sumRows = (rows) => { const s = rows.reduce((a, r) => ({ spend: a.spend + r.spend, revenue: a.revenue + r.revenue, purchases: a.purchases + r.purchases }), { spend: 0, revenue: 0, purchases: 0 }); return { ...s, profit: s.revenue - s.spend, roas: s.spend ? s.revenue / s.spend : null }; };
  const offers = o.byOffer.filter((r) => r.spend || r.revenue || r.clicks);
  root.append(h('div', { class: 'grid cols-2' },
    card('Por oferta', { flush: true }, dataTable({ rows: offers, total: sumRows(offers), sort: { key: 'spend', dir: 'desc' }, tight: true, rowClass: tone,
      columns: perfCols({ key: 'label', label: 'Oferta', align: 'l', class: 'name' }) })),
    card('Campanhas que mais gastaram', { flush: true, tools: h('a', { class: 'btn sm ghost', href: '#/campanhas' }, 'Ver todas →') }, dataTable({ rows: o.top, sort: { key: 'spend', dir: 'desc' }, tight: true, rowClass: tone,
      onRowClick: () => navigate('/campanhas'),
      columns: perfCols({ key: 'label', label: 'Campanha (Meta)', align: 'l', class: 'name', render: (r) => h('span', { title: r.label }, r.label, r.meta && r.meta.status ? h('span', { class: 'sub' }, badge(r.meta.status === 'ACTIVE' ? 'Ativa' : r.meta.status === 'PAUSED' ? 'Pausada' : r.meta.status, r.meta.status === 'ACTIVE' ? 'good' : ''), ' ', r.account) : h('span', { class: 'sub' }, r.account)) }, false) }))));

  return () => charts.forEach((c) => c.destroy());
}
