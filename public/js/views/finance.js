// Financeiro: resultado mês a mês, despesas, fluxo de caixa do H&W e metas.
import { api, qs } from '../api.js';
import { h, card, dataTable, tabs, badge, toast, modal, confirmDialog, field, downloadLink, empty } from '../ui.js';
import { money, moneyCompact, int, pct, roas, dateBr, dateLong, dateShort, monthLabel, parseNum, dec, ago } from '../format.js';
import { columnChart, meter } from '../charts.js';
import { financeFreshnessNote } from '../hw-freshness.js';

const view = { tab: 'pnl', year: null };
const REC = { none: 'Única', daily: 'Todo dia', weekly: 'Toda semana', monthly: 'Todo mês' };

export async function render(root, ctx) {
  const { rangeParams, refresh, state } = ctx;
  if (!view.year) view.year = Number(state.today.slice(0, 4));
  root.append(tabs([{ id: 'pnl', label: 'Resultado mensal' }, { id: 'expenses', label: 'Despesas' }, { id: 'cash', label: 'Fluxo de caixa' }, { id: 'goals', label: 'Metas' }], view.tab, (id) => { view.tab = id; refresh(); }));
  if (view.tab === 'pnl') return pnl(root, ctx);
  if (view.tab === 'expenses') return expensesTab(root, ctx);
  if (view.tab === 'cash') return cash(root, ctx);
  return goals(root, ctx);
}

async function pnl(root, { state, refresh }) {
  const d = await api.get('/api/finance/pnl', { year: view.year, currency: state.currency });
  const cur = d.currency; const m = (v) => money(v, cur);
  // Esconde os meses vazios antes do primeiro mês com movimento.
  const live = d.months.filter((x) => !x.future);
  const firstIdx = live.findIndex((x) => x.revenue || x.spend || x.expenses);
  const months = firstIdx > 0 ? live.slice(firstIdx) : live;
  const cats = Object.keys(d.total.expensesByCategory || {}).sort();
  const yearSel = h('div', { class: 'seg' }, h('button', { onclick: () => { view.year--; refresh(); }, 'aria-label': 'Ano anterior' }, '‹'), h('button', { 'aria-pressed': 'true' }, String(view.year)), h('button', { disabled: view.year >= Number(state.today.slice(0, 4)), onclick: () => { view.year++; refresh(); }, 'aria-label': 'Próximo ano' }, '›'));
  const chartBox = h('div');
  root.append(card(`Lucro líquido por mês — ${view.year}`, { tools: yearSel }, chartBox));
  const chart = columnChart(chartBox, { labels: months.map((x) => x.month), values: months.map((x) => x.net_profit), xFormat: (x) => monthLabel(x), format: (v, axis) => (axis ? (Math.abs(v) < 10000 ? money(v, cur, 0) : moneyCompact(v, cur)) : m(v)), name: 'Lucro líquido',
    color: (v) => (v >= 0 ? 'var(--good)' : 'var(--bad)'), extra: (i) => [{ name: 'Receita', value: m(months[i].revenue) }, { name: 'Gasto em anúncios', value: m(months[i].spend) }, { name: 'Despesas', value: m(months[i].expenses) }] });

  const line = (label, get, cls = '', fmt = m) => ({ label, get, cls, fmt });
  const lines = [
    line('Receita (comissões)', (x) => x.revenue), line('− Gasto em anúncios', (x) => -x.spend, 'sub'), line('Lucro bruto', (x) => x.gross_profit, 'strong'),
    line('− Taxa sobre o gasto', (x) => -x.ad_fee, 'sub'), line('− Taxa sobre a receita', (x) => -x.revenue_fee, 'sub'),
    ...cats.map((c) => line(`− ${c}`, (x) => -((x.expensesByCategory || {})[c] || 0), 'sub')),
    line('− Imposto', (x) => -x.tax, 'sub'), line('Lucro líquido', (x) => x.net_profit, 'total'),
    line('ROAS', (x) => x.roas, 'meta', roas), line('Margem líquida', (x) => x.margin, 'meta', (v) => pct(v)), line('Compras', (x) => x.purchases, 'meta', int),
  ].filter((l) => l.cls !== 'sub' || months.some((x) => Math.abs(l.get(x)) > 0.004) || l.label.includes('Gasto em anúncios'));
  const table = h('table', { class: 'data' },
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, ''), months.map((x) => h('th', { scope: 'col' }, monthLabel(x.month))), h('th', { scope: 'col' }, 'Ano'))),
    h('tbody', null, lines.map((l) => h('tr', null,
      h('td', { style: { fontWeight: l.cls === 'total' || l.cls === 'strong' ? 700 : 400, paddingLeft: l.cls === 'sub' ? '28px' : null, color: l.cls === 'meta' ? 'var(--ink-2)' : null } }, l.label),
      months.map((x) => { const v = l.get(x); return h('td', { class: `num ${(l.cls === 'total' || l.cls === 'strong') && typeof v === 'number' ? (v >= 0 ? 'pos' : 'neg') : ''}`, style: { fontWeight: l.cls === 'total' ? 700 : null } }, l.fmt(v)); }),
      h('td', { class: 'num', style: { fontWeight: 700, background: 'var(--surface-2)' } }, l.fmt(l.get(d.total)))))));
  root.append(card('Demonstrativo de resultado', { flush: true, sub: cur === 'BRL' ? 'cada dia convertido pela cotação da data' : 'em dólares', tools: downloadLink(`/api/export?${qs({ what: 'daily', from: `${view.year}-01-01`, to: view.year === Number(state.today.slice(0, 4)) ? state.today : `${view.year}-12-31`, currency: cur })}`, 'Exportar dia a dia (CSV)') }, h('div', { class: 'table-wrap' }, table)));
  return () => chart.destroy();
}

function expenseForm(categories, e, today) {
  const v = e || { date: today, category: categories[0], description: '', amount: '', currency: 'USD', recurrence: 'none', recur_until: '', spread: 0, active: 1 };
  const f = {
    date: h('input', { type: 'date', value: v.date, required: true }),
    category: h('select', null, [...new Set([...categories, v.category])].map((c) => h('option', { value: c, selected: c === v.category }, c))),
    description: h('input', { type: 'text', value: v.description || '', placeholder: 'Ex.: DirectAds plano Pro' }),
    amount: h('input', { type: 'text', inputMode: 'decimal', value: v.amount === '' ? '' : String(v.amount).replace('.', ','), placeholder: '0,00' }),
    currency: h('select', null, [['USD', 'US$ (dólar)'], ['BRL', 'R$ (real)']].map(([c, l]) => h('option', { value: c, selected: c === v.currency }, l))),
    recurrence: h('select', null, Object.entries(REC).map(([k, l]) => h('option', { value: k, selected: k === v.recurrence }, l))),
    recur_until: h('input', { type: 'date', value: v.recur_until || '' }),
    spread: h('input', { type: 'checkbox', checked: !!v.spread }),
    active: h('input', { type: 'checkbox', checked: v.active !== 0 }),
  };
  const body = h('div', { class: 'form-grid' },
    field('Data (ou início)', f.date), field('Categoria', f.category), field('Descrição', f.description),
    field('Valor', f.amount), field('Moeda', f.currency), field('Repete', f.recurrence), field('Repete até (opcional)', f.recur_until),
    h('label', { class: 'check', title: 'Em vez de pesar tudo num dia só, divide o valor igualmente pelos dias do mês — o lucro diário fica mais realista.' }, f.spread, 'Ratear pelos dias do mês'),
    h('label', { class: 'check' }, f.active, 'Ativa'));
  const read = () => ({ date: f.date.value, category: f.category.value, description: f.description.value, amount: parseNum(f.amount.value), currency: f.currency.value, recurrence: f.recurrence.value, recur_until: f.recur_until.value || null, spread: f.spread.checked, active: f.active.checked });
  return { body, read };
}

async function expensesTab(root, { rangeParams, refresh, state }) {
  const d = await api.get('/api/expenses', rangeParams());
  const cur = state.currency;
  async function edit(e) {
    const form = expenseForm(d.categories, e, state.today);
    await modal({ title: e ? 'Editar despesa' : 'Nova despesa', body: form.body, actions: [
      { label: 'Cancelar', value: null, class: 'ghost' },
      { label: 'Salvar', class: 'primary', onclick: async () => {
        const v = form.read();
        if (!Number.isFinite(v.amount) || v.amount <= 0) { toast('Informe um valor maior que zero.', { error: true }); return false; }
        try { if (e) await api.put(`/api/expenses/${e.id}`, v); else await api.post('/api/expenses', v); toast('Despesa salva.'); refresh(); return true; } catch (err) { toast(err.message, { error: true }); return false; }
      } }] });
  }
  async function del(e) {
    if (!(await confirmDialog('Excluir despesa?', `"${e.description || e.category}" (${money(e.amount, e.currency)}) deixa de entrar no lucro de todos os períodos.`, 'Excluir', true))) return;
    try { await api.del(`/api/expenses/${e.id}`); toast('Despesa excluída.'); refresh(); } catch (err) { toast(err.message, { error: true }); }
  }
  const byCat = Object.entries((d.period && d.period.byCategory) || {}).sort((a, b) => b[1] - a[1]);
  root.append(h('div', { class: 'kpis' },
    h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Despesas no período selecionado'), h('div', { class: 'value' }, money(d.period ? d.period.total : 0, cur)), h('div', { class: 'foot' }, `${dateShort(state.from)} a ${dateShort(state.to)}`)),
    ...byCat.slice(0, 4).map(([k, v]) => h('div', { class: 'tile' }, h('div', { class: 'label' }, k), h('div', { class: 'value' }, money(v, cur)), h('div', { class: 'foot' }, d.period.total ? pct(v / d.period.total, 0) + ' das despesas' : '')))));
  root.append(card('Despesas cadastradas', { flush: true, sub: 'ferramentas, contas, proxies, equipe… tudo que não é o gasto de anúncio',
    tools: [downloadLink(`/api/export?${qs({ what: 'expenses', from: state.from, to: state.to })}`), h('button', { class: 'btn primary sm', onclick: () => edit(null) }, '+ Nova despesa')] },
  d.expenses.length ? dataTable({
    rows: d.expenses, sort: { key: 'date', dir: 'desc' },
    columns: [
      { key: 'date', label: 'Data / início', align: 'l', render: (e) => dateBr(e.date) },
      { key: 'category', label: 'Categoria', align: 'l' },
      { key: 'description', label: 'Descrição', align: 'l', class: 'name' },
      { key: 'amount', label: 'Valor', render: (e) => money(e.amount, e.currency) },
      { key: 'recurrence', label: 'Repete', align: 'l', render: (e) => `${REC[e.recurrence] || e.recurrence}${e.recur_until ? ` até ${dateBr(e.recur_until)}` : ''}${e.spread ? ' · rateada' : ''}` },
      { key: 'active', label: 'Situação', align: 'l', render: (e) => badge(e.active ? 'Ativa' : 'Pausada', e.active ? 'good' : '') },
      { key: 'act', label: '', sortable: false, render: (e) => h('span', { class: 'row', style: { justifyContent: 'flex-end', gap: '6px' } }, h('button', { class: 'btn sm', onclick: () => edit(e) }, 'Editar'), h('button', { class: 'btn sm danger', onclick: () => del(e) }, 'Excluir')) },
    ],
  }) : empty('Nenhuma despesa lançada', 'Comece pelas mensalidades (DirectAds, RedTrack, proxies) como "Todo mês" e marque "Ratear" para diluir no lucro diário.', h('button', { class: 'btn primary', onclick: () => edit(null) }, '+ Nova despesa'))));
}

const WD_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const WD_LONG = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const listDays = (arr) => arr.map((x) => WD_SHORT[x]).join(', ').replace(/, ([^,]*)$/, ' e $1');

async function cash(root, { state, refresh }) {
  const d = await api.get('/api/finance/cashflow', { currency: state.currency });
  const cur = d.currency; const m = (v) => money(v, cur);
  const f = d.forecast; const r = d.rule;
  const freshnessNote = financeFreshnessNote(d.finance_freshness);
  if (freshnessNote) root.append(freshnessNote);
  const tile = (label, value, foot) => h('div', { class: 'tile' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'foot' }, foot));

  root.append(h('div', { class: 'note' },
    h('b', null, 'Regra do H&W: '), `cada comissão libera em D+${r.business_days} dias úteis (vendas a partir de ${dateBr(r.since)}; antes, D+${r.old_calendar_days} corridos)${r.br_holidays ? ', pulando feriados nacionais' : ''}. `,
    `Os pagamentos saem às ${listDays(r.payout_weekdays)} — só do que você pedir de saque na plataforma. `,
    f && f.last_sync ? `Extrato do H&W sincronizado ${ago(f.last_sync.at)}; as vendas depois disso entram sozinhas pelo webhook.` : 'As vendas entram sozinhas pelo webhook do H&W.'));
  if (d.source === 'estimativa') {
    root.append(h('div', { class: 'note warn' }, 'Ainda sem dados do H&W Hub: os valores abaixo são uma estimativa pelas compras do RedTrack. Cadastre o webhook ou rode o ', h('a', { href: '#/hwhub' }, 'Sincronizador H&W'), '.'));
  }

  const tiles = h('div', { class: 'kpis' });
  if (f) {
    const base = f.balance_at_sync;
    tiles.append(tile('Disponível agora (estimado)', m(f.available_now_est),
      base ? `${m(base.available)} na sincronização + ${m(f.released_since_sync)} liberados desde então` : `${m(f.released_since_sync)} liberados pelas vendas do webhook`));
    tiles.append(tile('A liberar', m(f.pending_total), `${int(f.counts.pending)} comissões`));
    tiles.append(tile('Próxima liberação', f.next_release ? m(f.next_release.amount) : '—', f.next_release ? dateLong(f.next_release.date) : 'nada pendente'));
    tiles.append(tile('Próximo pagamento', f.next_payout ? m(f.next_payout.amount) : '—', f.next_payout ? `${dateLong(f.next_payout.date)} · se pedir o saque` : 'sem saldo previsto'));
  } else tiles.append(tile('A liberar (estimado)', m(d.pending_total), 'pelas compras do RedTrack'));
  root.append(tiles);

  const chartBox = h('div'); let chart = null;
  root.append(card('Liberações por dia', { sub: f ? `extrato do H&W + vendas do webhook (D+${r.business_days} dias úteis)` : 'estimativa pelas compras do RedTrack' },
    d.schedule.length ? chartBox : empty('Nada a liberar', 'Não há comissões pendentes.')));
  if (d.schedule.length) chart = columnChart(chartBox, { labels: d.schedule.map((x) => x.date), values: d.schedule.map((x) => x.amount), xFormat: (x, long) => (long ? dateLong(x) : dateShort(x)), format: (v, axis) => (axis ? (Math.abs(v) < 10000 ? money(v, cur, 0) : moneyCompact(v, cur)) : m(v)), name: 'Libera', height: 200 });

  if (f && f.days.length) {
    root.append(card('Agenda dia a dia', { sub: 'saldo disponível previsto = disponível agora + o que vai liberando, sem contar saques que você ainda vai pedir', flush: true }, dataTable({
      rows: f.days, sort: { key: 'date', dir: 'asc' }, rowClass: (x) => (x.payout_day ? 'win' : ''),
      columns: [
        { key: 'date', label: 'Dia', align: 'l', render: (x) => h('span', { class: 'row', style: { gap: '6px', flexWrap: 'nowrap' } }, `${x.weekday}, ${dateShort(x.date)}`, x.date === f.today ? badge('hoje', '') : null, x.payout_day ? badge('dia de pagamento', 'good') : null, x.holiday ? badge('feriado', 'warn') : null) },
        { key: 'release_amount', label: 'Libera', render: (x) => (x.release_amount ? h('b', null, m(x.release_amount)) : '—') },
        { key: 'release_count', label: 'Comissões', render: (x) => (x.release_count ? int(x.release_count) : '—') },
        { key: 'sales_days', label: 'Vendas de', align: 'l', sortable: false, render: (x) => (x.sales_days.length ? x.sales_days.map(dateShort).join(', ') : '—') },
        { key: 'available_est', label: 'Saldo disponível previsto', render: (x) => m(x.available_est) },
      ],
    })));
  }
  if (f && f.payouts.length) {
    root.append(card('Quanto cai em cada dia de pagamento', { sub: 'se você pedir o saque de tudo o que estiver liberado antes de cada pagamento', flush: true }, dataTable({
      rows: f.payouts, sort: { key: 'date', dir: 'asc' },
      columns: [
        { key: 'date', label: 'Pagamento', align: 'l', render: (x) => `${WD_LONG[new Date(`${x.date}T12:00:00Z`).getUTCDay()]}, ${dateBr(x.date)}` },
        { key: 'releases', label: 'Liberações incluídas', align: 'l', sortable: false, render: (x) => (x.releases.length ? x.releases.map(dateShort).join(', ') : 'saldo já disponível') },
        { key: 'amount', label: 'Valor', render: (x) => h('b', null, m(x.amount)), total: (t) => m(t.amount) },
      ],
      total: { amount: f.payouts.reduce((a, x) => a + x.amount, 0) },
    })));
  }

  if (d.withdrawals.length) root.append(card('Saques', { flush: true }, dataTable({ rows: d.withdrawals, sort: { key: 'created_at', dir: 'desc' }, columns: [
    { key: 'created_at', label: 'Pedido em', align: 'l', render: (x) => dateBr(x.created_at) }, { key: 'code', label: 'Código', align: 'l' },
    { key: 'status', label: 'Situação', align: 'l', render: (x) => badge(x.status === 'RELEASED' ? 'Pago' : x.status, x.status === 'RELEASED' ? 'good' : 'warn') }, { key: 'amount', label: 'Valor', render: (x) => m(x.amount) }] })));

  // ---- regra de liberação (ajustável, caso o H&W mude de novo) ----
  const inp = { days: h('input', { type: 'number', min: 0, max: 60, value: r.business_days, style: { width: '90px' } }),
    since: h('input', { type: 'date', value: r.since }),
    tz: h('select', null, [['America/Sao_Paulo', 'Brasília'], ['America/New_York', 'Nova York'], ['America/Los_Angeles', 'Los Angeles'], ['UTC', 'UTC']].map(([v, l]) => h('option', { value: v, selected: r.timezone === v }, l))),
    br: h('input', { type: 'checkbox', checked: !!r.br_holidays }),
    extra: h('textarea', { rows: 3, value: (r.extra_holidays || []).join('\n'), placeholder: 'AAAA-MM-DD, um por linha', style: { fontFamily: 'inherit', fontSize: '13px' } }) };
  const wdBoxes = [1, 2, 3, 4, 5, 6, 0].map((x) => { const c = h('input', { type: 'checkbox', checked: r.payout_weekdays.includes(x), value: String(x) }); return { x, c, el: h('label', { class: 'check' }, c, WD_SHORT[x]) }; });
  const save = async () => {
    const settings = {
      'hwhub.release_business_days': inp.days.value, 'hwhub.release_rule_since': inp.since.value, 'hwhub.timezone': inp.tz.value, 'hwhub.br_holidays': inp.br.checked,
      'hwhub.payout_weekdays': wdBoxes.filter((b) => b.c.checked).map((b) => b.x), 'hwhub.holidays': inp.extra.value.split(/\s+/).map((x) => x.trim()).filter(Boolean),
    };
    try { await api.put('/api/settings', { settings }); toast('Regra de liberação salva.'); refresh(); } catch (e) { toast(e.message, { error: true }); }
  };
  root.append(card('Regra de liberação do H&W', { sub: 'mude aqui se o H&W alterar os prazos de novo' }, h('div', { class: 'form-grid' },
    field('Libera em (dias úteis)', inp.days, 'contando a partir do dia seguinte à venda'), field('Vale para vendas desde', inp.since, `antes: D+${r.old_calendar_days} corridos`),
    field('Fuso do H&W', inp.tz, 'para saber o dia da venda'), field('Dias de pagamento', h('div', { class: 'row', style: { gap: '10px' } }, wdBoxes.map((b) => b.el))),
    h('label', { class: 'check' }, inp.br, 'Pular feriados nacionais do Brasil'), field('Outros dias sem liberação', inp.extra),
    h('button', { class: 'btn primary', onclick: save }, 'Salvar regra'))));
  return () => { if (chart) chart.destroy(); };
}

async function goals(root, { state, refresh }) {
  const d = await api.get('/api/goals');
  const month = d.month;
  const g = d.current || { month, currency: state.currency };
  const gm = (v) => money(v, g.currency);
  const inp = (v) => h('input', { type: 'text', inputMode: 'decimal', value: v === null || v === undefined ? '' : String(v).replace('.', ','), placeholder: 'sem meta' });
  const f = { profit: inp(g.profit_target), revenue: inp(g.revenue_target), spend: inp(g.spend_limit),
    currency: h('select', null, [['USD', 'US$ (dólar)'], ['BRL', 'R$ (real)']].map(([c, l]) => h('option', { value: c, selected: c === g.currency }, l))) };
  const val = (el) => (el.value.trim() === '' ? null : parseNum(el.value));
  const save = async () => {
    const body = { profit_target: val(f.profit), revenue_target: val(f.revenue), spend_limit: val(f.spend), currency: f.currency.value };
    if ([body.profit_target, body.revenue_target, body.spend_limit].some((v) => v !== null && (!Number.isFinite(v) || v < 0))) { toast('Use apenas números positivos.', { error: true }); return; }
    try { await api.put(`/api/goals/${month}`, body); toast('Metas salvas.'); refresh(); } catch (e) { toast(e.message, { error: true }); }
  };
  const prog = (label, value, target, kind) => (target ? h('div', null, h('div', { class: 'row small' }, label, h('span', { class: 'spacer' }), h('b', { class: 'num' }, `${gm(value || 0)} de ${gm(target)} (${pct((value || 0) / target, 0)})`)), meter(value || 0, target, kind)) : null);
  root.append(card(`Metas de ${monthLabel(month)}`, { sub: 'deixe em branco o que não quiser acompanhar' },
    h('div', { class: 'form-grid' }, field('Lucro líquido do mês', f.profit), field('Receita do mês', f.revenue), field('Teto de gasto em anúncios', f.spend), field('Moeda das metas', f.currency), h('button', { class: 'btn primary', onclick: save }, 'Salvar metas')),
    d.current && h('div', { style: { display: 'grid', gap: '12px', marginTop: '16px' } },
      prog('Lucro líquido', g.net_profit, g.profit_target, g.net_profit >= g.profit_target ? 'good' : ''),
      prog('Receita', g.revenue, g.revenue_target, ''),
      prog('Gasto em anúncios', g.spend, g.spend_limit, g.spend > g.spend_limit ? 'bad' : g.spend > g.spend_limit * 0.85 ? 'warn' : ''))));
  const others = d.goals.filter((x) => x.month !== month);
  if (others.length) root.append(card('Metas de outros meses', { flush: true }, dataTable({ rows: others, sort: { key: 'month', dir: 'desc' }, columns: [
    { key: 'month', label: 'Mês', align: 'l', render: (r) => monthLabel(r.month) }, { key: 'profit_target', label: 'Lucro', render: (r) => (r.profit_target ? money(r.profit_target, r.currency, 0) : '—') },
    { key: 'revenue_target', label: 'Receita', render: (r) => (r.revenue_target ? money(r.revenue_target, r.currency, 0) : '—') }, { key: 'spend_limit', label: 'Teto de gasto', render: (r) => (r.spend_limit ? money(r.spend_limit, r.currency, 0) : '—') }] })));
}
