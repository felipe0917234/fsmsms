// Status: API oficial Meta. Cadastro e dados administrativos: DirectAds.
import { api } from '../api.js';
import { h, card, dataTable, badge, empty, toast, tabs, confirmDialog, icon } from '../ui.js';
import { renderBilling, selectBillingAccount } from './billing.js';
import { money, int, roas, ago, dateShort, dateTime, timeOf } from '../format.js';
import { meter } from '../charts.js';

let filter = 'active';
let todayDays = 1;
let section = 'accounts';
// Organização interna do painel: a lista abre nas contas em operação; históricas ficam a um clique.
let scopeView = 'operation';
export async function render(root, { rangeParams, refresh, loadStatus }) {
  root.append(tabs([{id:'accounts',label:'Contas'},{id:'billing',label:'Cobranças'}], section, id => {
    if (section === id) return;
    section = id;
    if (id === 'billing') selectBillingAccount('');
    refresh();
  }));
  if (section === 'billing') return renderBilling(root, {rangeParams,refresh});
  const [d, feed] = await Promise.all([api.get('/api/accounts', rangeParams()), api.get('/api/accounts/today', { days: todayDays }).catch(() => null)]);
  if (!d.configured) { root.append(card(null, {}, empty('DirectAds não configurado', 'Cadastre a chave MCP (dca_…) para ler contas, gasto ao vivo e campanhas.', h('a', { class: 'btn primary', href: '#/config' }, 'Abrir configurações')))); return; }
  const cur = d.currency; const m = (v) => money(v, cur);
  const dash = d.dashboard && d.dashboard.value; const plan = d.plan && d.plan.value; const tok = d.tokens && d.tokens.value;
  const spendToday = d.accounts.reduce((a, x) => a + (x.spend_today_usd ?? x.spend_today), 0); const spendY = d.accounts.reduce((a, x) => a + (x.spend_yesterday_usd ?? x.spend_yesterday), 0);
  const tiles = h('div', { class: 'kpis' });
  const tile = (label, value, foot) => h('div', { class: 'tile' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'foot' }, foot));
  const monitor = d.health;
  const org = d.organization || { total: d.accounts.length, operation: d.accounts.length, historical: 0, returning: 0 };
  const isHistorical = (a) => a.organization?.scope === 'historical';
  const returning = d.accounts.filter((a) => a.organization?.returning);
  const move = async (a, scope, e) => {
    const toHistory = scope === 'historical';
    const btn = e && e.currentTarget;
    if (toHistory && !isHistorical(a) && !(await confirmDialog('Mover para históricas', `${a.name} sai da lista principal e dos avisos operacionais. Nada muda na Meta: campanhas, gastos, cobranças e histórico continuam guardados e nos relatórios. Você pode trazê-la de volta quando quiser.`, 'Mover para históricas'))) return;
    if (btn) btn.disabled = true;
    try {
      const r = await api.post('/api/accounts/organization', { key: a.organization.key, scope });
      toast(toHistory ? (r.previous === 'historical' ? `${a.name} continua como histórica. O aviso de atividade foi encerrado.` : `${a.name} movida para as contas históricas.`) : `${a.name} voltou para as contas em operação.`);
      await loadStatus(); refresh();
    } catch (error) { toast(error.message, { error: true }); if (btn) btn.disabled = false; }
  };
  if (feed) root.append(todayCard(feed, { refresh, loadStatus }));
  if (returning.length) root.append(h('div', { class: 'note', role: 'status' },
    h('strong', null, `${returning.length} conta(s) histórica(s) voltaram a apresentar atividade`),
    returning.map((a) => h('div', { style: { marginTop: '8px', display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } },
      h('span', { style: { flex: '1 1 260px' } }, `${a.name}: ${a.organization.returning.summary}.`),
      h('button', { class: 'btn sm primary', onclick: (e) => move(a, 'operation', e) }, 'Mover para operação'),
      h('button', { class: 'btn sm', title: 'Mantém a conta nas históricas e passa a observar a partir de agora', onclick: (e) => move(a, 'historical', e) }, 'Manter como histórica')))));
  if (monitor) root.append(card('Status das contas na Meta · em operação', {
    sub: monitor.configured ? `consulta a cada 5 min · última rodada ${monitor.last_sync ? ago(monitor.last_sync.at) : 'ainda não realizada'}` : 'Conecte o token Meta em Configurações para confirmar o status atual.',
    tools: h('button', { class: 'btn sm', disabled: !monitor.configured || monitor.running, onclick: async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try { await api.post('/api/sync', { job: 'meta_accounts', wait: false }); toast('Consulta iniciada. O resultado aparecerá após a leitura das contas.'); await loadStatus(); refresh(); }
      catch (error) { toast(error.message, { error: true }); btn.disabled = false; }
    } }, monitor.running ? 'Consultando…' : 'Consultar status agora'),
  }, h('div', { class: 'kpis' },
    tile('Contas ativas', int(monitor.active), 'em operação · status Ativa confirmado pela Meta'),
    tile('Confirmadas na Meta', `${monitor.confirmed}/${monitor.accounts}`, 'contas em operação · status atual'),
    tile('Desabilitadas', int(monitor.disabled), `em operação · ${monitor.blocked} com status que impede veiculação`),
    tile('Atenção ao pagamento', int(monitor.payment_attention), 'em operação · pendência, risco ou carência'),
    tile('Sem confirmação atual', int(monitor.unavailable), 'em operação · sem acesso, falha ou leitura antiga'),
    tile('Históricas / fora de operação', int(org.historical), h('button', { class: 'btn sm', onclick: () => { scopeView = scopeView === 'historical' ? 'operation' : 'historical'; refresh(); } },
      scopeView === 'historical' ? 'Voltar às contas em operação' : `Ver históricas · ${int(org.total)} cadastradas no total`))),
  h('p', { class: 'small muted' }, 'Os contadores acima consideram só as contas em operação. A classificação "histórica" é uma organização do painel: não altera nem representa o status da conta na Meta. Cartão cadastrado não confirma cobrança aceita. A Meta pode informar pagamento pendente ou risco sem revelar uma recusa bancária. Falhas de consulta preservam a última leitura, identificada abaixo.')));
  {
    const op = d.accounts.filter((a) => !isHistorical(a) && a.listed); const withLimit = op.filter((a) => a.limit);
    const hit = withLimit.filter((a) => a.limit.state === 'reached').length; const near = withLimit.filter((a) => a.limit.state === 'near').length;
    tiles.append(tile('Limite diário de gasto', withLimit.length ? `${int(hit)} no limite · ${int(near)} perto` : 'Não informado',
      `${int(withLimit.length)} de ${int(op.length)} contas em operação com limite informado · coluna Limite diário`));
  }
  tiles.append(tile('Gasto do dia das contas', money(spendToday, 'USD'), `todas as ${int(org.total)} cadastradas · dia anterior ${money(spendY, 'USD')} · no fuso de cada conta`));
  if (dash) {
    tiles.append(tile('Cadastros no DirectAds', int(dash.accounts.total), 'Inclui cadastros da mesma conta em perfis diferentes'));
    tiles.append(tile('Anúncios criados na semana', int(dash.productivity.adsCreatedThisWeek), `${int(dash.productivity.campaignsThisWeek)} campanha(s) · ${dash.performance.successRate}% de sucesso`));
    tiles.append(tile('Slots de página usados', `${int(dash.pages.usedSlots)} / ${int(dash.pages.totalSlots)}`, h('div', { style: { flex: 1 } }, meter(dash.pages.usedSlots, dash.pages.totalSlots))));
  }
  if (plan && plan.usage) tiles.append(tile(`Plano ${plan.subscription ? plan.subscription.plan : ''}`, `${int(plan.usage.adsCreated)} / ${int(plan.usage.limit)}`, h('div', { style: { flex: 1 } }, meter(plan.usage.adsCreated, plan.usage.limit, plan.usage.percentUsed >= 90 ? 'bad' : plan.usage.percentUsed >= 75 ? 'warn' : ''))));
  if (tok) tiles.append(tile('Conexão com o Facebook', tok.expired || tok.invalid ? 'Reconectar' : 'Saudável', tok.expired || tok.invalid ? badge(`${tok.expired + tok.invalid} token(s) expirado(s)`, 'bad') : badge(`${tok.valid} de ${tok.total} válido(s)`, 'good')));
  root.append(tiles);

  if (dash && dash.accounts.total > d.listed_registrations) root.append(h('div', { class: 'note' }, `O DirectAds informa ${dash.accounts.total} cadastros. A lista atual do perfil conectado inclui ${d.listed_registrations}.`));
  const PAY = { PRESENT: 'Forma cadastrada', MISSING: 'Forma não cadastrada', UNKNOWN: 'Cadastro não informado' };
  // Limite diário: informado aqui, guardado só no painel. Clicar abre um campo na própria célula.
  function limitCell(a) {
    const cur = a.currency || 'USD'; const box = h('div', { class: 'limit-cell' });
    const view = () => {
      const l = a.limit;
      delete box.dataset.editing;
      box.replaceChildren(...(l ? [
        h('div', { class: 'row', style: { gap: '6px', flexWrap: 'nowrap' } }, h('b', null, money(l.daily_limit, cur, 0)),
          h('button', { class: 'btn sm ghost icon-only', title: 'Trocar ou remover o limite', 'aria-label': `Editar o limite diário de ${a.name}`, onclick: form }, icon('edit', 13))),
        meter(l.spent_today, l.daily_limit, l.state === 'reached' ? 'bad' : l.state === 'near' ? 'warn' : ''),
        h('div', { class: 'small muted' }, l.state === 'reached' ? `limite atingido · ${Math.round(l.pct * 100)}%` : `${Math.round(l.pct * 100)}% usado · resta ${money(l.remaining, cur, 0)}`),
      ] : [h('button', { class: 'btn sm ghost', title: 'Informar o limite diário de gasto desta conta', onclick: form }, 'Informar')]));
    };
    const save = async (value) => {
      try {
        const r = await api.post('/api/accounts/limit', { key: a.organization.key, daily_limit: value });
        toast(r.daily_limit ? `Limite de ${a.name}: ${money(r.daily_limit, cur, 0)} por dia.` : `Limite de ${a.name} removido.`); refresh();
      } catch (e) { toast(e.message, { error: true }); }
    };
    function form() {
      const input = h('input', { type: 'number', min: '0', step: '1', inputMode: 'decimal', value: a.limit ? String(a.limit.daily_limit) : '', placeholder: 'ex.: 250', 'aria-label': `Limite diário de ${a.name}, em ${cur}`, style: { width: '96px' },
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); save(input.value); } if (e.key === 'Escape') view(); } });
      box.dataset.editing = '1'; // com o campo aberto, a tela não se recarrega sozinha
      box.replaceChildren(h('div', { class: 'row', style: { gap: '6px', flexWrap: 'nowrap' } }, input,
        h('button', { class: 'btn sm primary', onclick: () => save(input.value) }, 'Salvar'),
        h('button', { class: 'btn sm ghost icon-only', title: 'Cancelar', 'aria-label': 'Cancelar', onclick: view }, icon('x', 13))),
      h('div', { class: 'small muted' }, a.limit ? 'Deixe vazio para remover.' : `Valor por dia, em ${cur}.`));
      input.focus(); input.select();
    }
    view();
    return box;
  }
  const sub = (text, title) => h('div', { class: 'small muted', title, style: { marginTop: '4px', lineHeight: '1.4' } }, text);
  const inScope = (a) => scopeView === 'all' || (scopeView === 'historical' ? isHistorical(a) : !isHistorical(a) || !!a.organization?.returning);
  const PAYMENT = ['risk', 'unsettled', 'pending', 'grace'];
  const isDisabled = (a) => a.health?.account_status === 2;
  const groupOf = (a) => (isDisabled(a) ? 'disabled' : !a.health?.confirmed ? 'unknown' : a.health.account_status === 1 && !PAYMENT.includes(a.health.payment) ? 'active' : 'attention');
  const scoped = d.accounts.filter(inScope);
  const countOf = (g) => scoped.filter((a) => groupOf(a) === g).length;
  if (scopeView !== 'operation' && filter === 'active' && !countOf('active')) filter = 'all';
  const show = (a) => inScope(a) && (filter === 'all' || groupOf(a) === filter);
  const scopeTitle = { operation: 'Contas em operação', historical: 'Contas históricas / fora de operação', all: 'Todas as contas cadastradas' }[scopeView];
  root.append(h('div', { class: 'toolbar', style: { marginBottom: '12px', display: 'flex', gap: '8px', flexWrap: 'wrap' } },
    h('select', { 'aria-label': 'Organização das contas', onchange: e => { scopeView = e.target.value; refresh(); } },
      [['operation', `Em operação (${int(org.operation)})`], ['historical', `Históricas / fora de operação (${int(org.historical)})`], ['all', `Todas as cadastradas (${int(org.total)})`]].map(([value, label]) => h('option', { value, selected: value === scopeView }, label))),
    h('div', { class: 'seg', role: 'group', 'aria-label': 'Situação das contas' }, [['active', 'Ativas', 'Status Ativa confirmado pela Meta agora, sem pendência de pagamento'], ['attention', 'Pagamento ou aviso', 'Pagamento pendente, em risco ou outro aviso da Meta'], ['disabled', 'Desabilitadas', 'A Meta desabilitou a conta'], ['unknown', 'Sem confirmação', 'O painel não conseguiu ler o status na Meta (sem acesso, falha ou leitura antiga)'], ['all', 'Todas', '']]
      .map(([value, label, title]) => h('button', { 'aria-pressed': String(filter === value), title: title || null, onclick: () => { filter = value; refresh(); } }, `${label} (${int(value === 'all' ? scoped.length : countOf(value))})`))),
    filter === 'disabled' && scopeView === 'operation' && countOf('disabled') ? h('button', { class: 'btn sm', title: 'Tira as desabilitadas da lista principal e dos avisos. Nada muda na Meta e o histórico continua guardado.', onclick: async (e) => {
      const list = scoped.filter((a) => groupOf(a) === 'disabled' && !isHistorical(a)); const btn = e.currentTarget;
      if (!(await confirmDialog('Mover desabilitadas para históricas', `${list.length} conta(s) desabilitada(s) saem da lista principal e dos avisos. Nada muda na Meta: gastos, cobranças e histórico continuam guardados, e dá para trazer de volta quando quiser. Se alguma voltar a gastar, o painel avisa.`, 'Mover todas'))) return;
      btn.disabled = true; let done = 0;
      try { for (const a of list) { await api.post('/api/accounts/organization', { key: a.organization.key, scope: 'historical' }); done++; } toast(`${done} conta(s) movida(s) para as históricas.`); }
      catch (error) { toast(`${done} movida(s); parou em um erro: ${error.message}`, { error: true }); }
      await loadStatus(); filter = 'active'; refresh();
    } }, `Mover as ${int(countOf('disabled'))} para históricas`) : null));
  if (scopeView === 'historical') root.append(h('div', { class: 'note' }, 'Contas que você classificou como fora de operação. O diagnóstico completo continua aqui (situação, consulta e erros de acesso), sem gerar avisos no restante do painel. Gastos, cobranças e histórico delas seguem nos relatórios. Se uma delas voltar a gastar ou veicular, ela reaparece nos avisos.'));
  root.append(card(scopeTitle, { flush: true, sub: d.accounts[0] ? `atualizado ${ago(d.accounts[0].updated_at)} · desempenho de ${dateShort(d.from)} a ${dateShort(d.to)}` : null }, dataTable({
    rows: d.accounts.filter(show), sort: filter === 'active' ? { key: 'name', dir: 'asc' } : { key: 'status', dir: 'desc' }, emptyText: scopeView === 'historical' && !org.historical ? 'Nenhuma conta classificada como histórica.' : 'Nenhuma conta neste filtro.',
    columns: [
      { key: 'name', label: 'Conta', align: 'l', class: 'name', render: (a) => h('span', { title: a.fb_id }, a.name,
        isHistorical(a) && scopeView !== 'historical' ? h('span', null, ' ', badge(a.organization.returning ? 'Histórica · com atividade' : 'Histórica', a.organization.returning ? 'warn' : '')) : null,
        h('span', { class: 'sub' }, [a.bm && `BM ${a.bm}`, a.timezone, a.parent && `perfil ${a.parent}`].filter(Boolean).join(' · '))) },
      { key: 'status', label: 'Situação na Meta', align: 'l', class: 'wrap', value: a => a.health?.blocked ? ['risk','unsettled'].includes(a.health.payment) ? 100 : 90 : a.health?.problem ? 80 : !a.health?.confirmed ? 50 : 0, render: a => {
        const s = a.health;
        return h('div', { style: { minWidth: '190px', maxWidth: '280px' } },
          badge(s?.checked_at ? s.status_label : 'Sem confirmação Meta', s?.confirmed ? s.blocked ? 'bad' : s.problem ? 'warn' : 'good' : 'warn'),
          sub(s?.checked_at ? `${s.confirmed ? '' : 'Última leitura: '}${s.reason_label}` : `Cadastro DirectAds: ${a.status || 'não informado'}`),
          s?.checks?.length ? sub(`${s.checks_stale ? 'Diagnóstico anterior: ' : ''}${s.checks.map(x=>x.summary||x.description||x.check_name).join(' · ')}`) : null);
      } },
      { key: 'payment_state', label: 'Pagamento', align: 'l', class: 'wrap', render: a => h('div',{style:{minWidth:'185px'}},
        badge(a.health?.checked_at ? a.health.payment_label : 'Cobrança não confirmada', a.health?.confirmed && ['risk','unsettled'].includes(a.health.payment) ? 'bad' : ''),
        sub(`${PAY[a.payment_state] || 'Cadastro não informado'} · DirectAds`),
        a.last_charge && sub(['Última cobrança',a.last_charge.amount==null ? 'valor a conferir' : money(a.last_charge.amount,a.last_charge.currency,2),dateTime(a.last_charge.at)].join(' · ')),
        /^\d+$/.test(String(a.fb_id || '').replace(/^act_/,'')) && h('button',{class:'btn sm',style:{marginTop:'6px'},onclick:()=>{
          selectBillingAccount(String(a.fb_id).replace(/^act_/,'')); section='billing'; refresh();
        }},'Ver cobranças')) },
      { key: 'health_time', label: 'Consulta Meta', align: 'l', class: 'wrap', render: a => h('div',{style:{minWidth:'170px',maxWidth:'260px'}},
        a.health?.checked_at ? h('span',{title:dateTime(a.health.checked_at)},ago(a.health.checked_at)) : 'Nunca confirmada',
        sub(a.health?.error ? ({denied:'Sem permissão na Meta',token:'Token inválido ou expirado',error:'Falha na consulta'}[a.health.access] || 'Consulta indisponível') : a.health?.stale ? 'Leitura desatualizada' : 'API oficial',a.health?.error),
        a.health?.checks_error ? sub('Diagnóstico adicional indisponível') : null) },
      { key: 'spend_today', label: 'Gasto hoje', render: (a) => money(a.spend_today, a.currency || 'USD'), title: 'No "hoje" do fuso da conta' },
      { key: 'limit', label: 'Limite diário', align: 'l', value: (a) => (a.limit ? a.limit.pct : null), render: limitCell,
        title: 'Limite diário de gasto da conta. A Meta não entrega esse número pela API: você informa o valor que aparece no Gerenciador. A barra mostra quanto já foi usado hoje, no fuso da conta.' },
      { key: 'spend_yesterday', label: 'Ontem', render: (a) => money(a.spend_yesterday, a.currency || 'USD') },
      { key: 'amount_spent', label: 'Gasto total', render: (a) => money(a.amount_spent, a.currency || 'USD') },
      { key: 'balance', label: 'A faturar', render: (a) => money(a.balance, a.currency || 'USD'), title: 'Saldo devedor atual da conta no Meta' },
      { key: 'campaigns_active', label: 'Campanhas ativas', render: (a) => (a.campaigns_total ? `${int(a.campaigns_active)} de ${int(a.campaigns_total)}` : '—') },
      { key: 'active_budget', label: 'Orçamento ativo/dia', render: (a) => (a.active_budget ? money(a.active_budget, a.currency || 'USD', 0) : '—') },
      { key: 'p_rev', label: 'Receita no período', value: (a) => (a.perf ? a.perf.revenue : null), render: (a) => (a.perf ? m(a.perf.revenue) : '—') },
      { key: 'p_profit', label: 'Lucro no período', value: (a) => (a.perf ? a.perf.profit : null), render: (a) => (a.perf ? h('span', { class: a.perf.profit >= 0 ? 'pos' : 'neg' }, m(a.perf.profit)) : '—') },
      { key: 'p_roas', label: 'ROAS', value: (a) => (a.perf ? a.perf.roas : null), render: (a) => (a.perf ? roas(a.perf.roas) : '—') },
      { key: 'organization', label: 'Organização', align: 'l', sortable: false, title: 'Organização do painel. Não altera a conta nem as campanhas na Meta.', render: (a) => (isHistorical(a)
        ? h('div', { style: { minWidth: '150px' } }, h('button', { class: 'btn sm', onclick: (e) => move(a, 'operation', e) }, 'Mover para operação'),
          sub(a.organization.set_at ? `histórica desde ${dateShort(a.organization.set_at.slice(0, 10))}` : 'histórica'))
        : h('button', { class: 'btn sm ghost', onclick: (e) => move(a, 'historical', e) }, 'Mover para históricas')) },
    ],
  })));
  if (scopeView === 'operation' && org.historical) root.append(h('div', { class: 'small muted', style: { marginBottom: '8px' } },
    `${int(org.historical)} conta(s) histórica(s) fora desta lista. `, h('a', { href: '#/contas', onclick: (e) => { e.preventDefault(); scopeView = 'historical'; refresh(); } }, 'Ver contas históricas'), ' · ',
    h('a', { href: '#/contas', onclick: (e) => { e.preventDefault(); scopeView = 'all'; refresh(); } }, 'Ver todas')));
  root.append(h('div', { class: 'small muted' }, 'Status e motivos: última consulta da API oficial da Meta, com fonte alternativa identificada quando não há acesso. Não são o status histórico do período selecionado. Receita: RedTrack. Gasto e lucro seguem a fonte das Configurações. Saldo e cadastro da forma de pagamento: DirectAds.'));
  const historicalIds = new Set(d.accounts.filter(a => isHistorical(a) && !a.organization.returning).map(a => String(a.fb_id || '').replace(/^act_/, '')));
  root.append(card(`Mudanças de status observadas · ${scopeView === 'historical' ? 'históricas' : scopeView === 'all' ? 'todas as contas' : 'em operação'}`, { flush: true, sub: 'Primeira leitura registra o estado encontrado. O horário indica quando o painel observou a situação, não quando a Meta bloqueou a conta.' }, dataTable({
    rows: (d.health_history || []).filter(r => scopeView === 'all' || (scopeView === 'historical') === historicalIds.has(String(r.account_id))), sort: { key:'observed_at',dir:'desc' }, maxHeight:'340px',emptyText:'O histórico começa após a primeira consulta oficial.',
    columns:[{key:'observed_at',label:'Observado em',align:'l',render:r=>dateTime(r.observed_at)},
      {key:'name',label:'Conta',align:'l'}, {key:'kind',label:'Registro',align:'l',render:r=>r.kind==='initial'?'Primeira leitura':'Mudança observada'},
      {key:'status_label',label:'Situação',align:'l',render:r=>badge(r.status_label,r.blocked?'bad':r.problem?'warn':'')},
      {key:'reason_label',label:'Motivo informado',align:'l',class:'wrap'}],
  })));
}

// ---- Hoje nas contas: contas que mudaram de status e anúncios rejeitados no dia, com a hora em que o painel detectou ----
function todayCard(f, { refresh, loadStatus }) {
  const s = f.summary; const quiet = !f.events.length;
  const stat = (n, label, kind, title) => h('div', { class: `today-stat${n ? ` ${kind}` : ''}`, title }, h('b', null, int(n)), h('span', null, label));
  const when = (at) => (f.days === 1 ? timeOf(at) : dateTime(at));
  const row = (e) => {
    if (e.kind === 'account') {
      const [label, kind] = { disabled: ['Conta desabilitada', 'bad'], payment: ['Pagamento pendente', 'warn'], restored: ['Conta liberada', 'good'], changed: ['Status mudou', 'info'] }[e.type];
      return h('li', { class: `today-row ${kind}` }, h('time', { title: dateTime(e.at) }, when(e.at)), h('div', null, h('div', { class: 'head' }, badge(label, kind), h('strong', null, e.account), e.bm ? h('span', { class: 'muted small' }, `BM ${e.bm}`) : null),
        h('div', { class: 'small muted' }, [e.before && e.before !== e.status ? `${e.before} → ${e.status}` : e.status, e.type === 'restored' ? null : e.reason].filter(Boolean).join(' · '))));
    }
    return h('li', { class: 'today-row bad' }, h('time', { title: e.first !== e.at ? `primeira às ${timeOf(e.first)}, última às ${timeOf(e.at)}` : dateTime(e.at) }, when(e.at)),
      h('div', null, h('div', { class: 'head' }, badge(`${int(e.count)} anúncio(s) rejeitado(s)`, 'bad'), h('strong', null, e.account), e.source === 'newsbreak' ? null : e.bm ? h('span', { class: 'muted small' }, `BM ${e.bm}`) : null),
        h('div', { class: 'small', style: { overflowWrap: 'anywhere' } }, e.campaign),
        h('div', { class: 'small muted', style: { overflowWrap: 'anywhere' } }, [e.reason && `motivo: ${e.reason}`, e.domain && `domínio ${e.domain}`, e.names.length ? `anúncios: ${e.names.slice(0, 4).join(', ')}${e.count > 4 ? '…' : ''}` : null].filter(Boolean).join(' · '))));
  };
  const check = h('button', { class: 'btn sm', title: 'Relê agora o status das contas e a revisão dos anúncios na Meta. Leva até um minuto.', onclick: async () => {
    check.disabled = true; check.textContent = 'Verificando…';
    try { await api.post('/api/accounts/today/check', {}); toast('Verificação concluída.'); await loadStatus(); } catch (error) { toast(error.message, { error: true }); }
    refresh();
  } }, 'Verificar agora');
  return card(f.days === 1 ? 'Hoje nas contas e nos criativos' : `Últimos ${f.days} dias nas contas e nos criativos`, {
    sub: `contas verificadas ${f.checked.accounts_at ? ago(f.checked.accounts_at) : 'ainda não'} (a cada ${f.checked.accounts_every_min} min) · anúncios ${f.checked.ads_at ? ago(f.checked.ads_at) : 'ainda não'} (a cada ${f.checked.ads_every_min} min)`,
    tools: h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } }, h('div', { class: 'seg', role: 'group', 'aria-label': 'Período' }, [[1, 'Hoje'], [2, 'Hoje e ontem'], [7, '7 dias']].map(([v, l]) => h('button', { 'aria-pressed': String(todayDays === v), onclick: () => { todayDays = v; refresh(); } }, l))), check) },
  h('div', { class: 'today-stats' },
    stat(s.disabled, 'conta(s) desabilitada(s)', 'bad', 'Contas que a Meta desabilitou no período'), stat(s.payment, 'com pagamento pendente', 'warn', 'Contas que entraram em pendência ou risco de pagamento'),
    stat(s.restored, 'conta(s) liberada(s)', 'good', 'Contas que voltaram a ficar ativas'), stat(s.ads_rejected, s.ads_rejected ? `anúncio(s) rejeitado(s) em ${int(s.ads_campaigns)} campanha(s)` : 'anúncio(s) rejeitado(s)', 'bad', 'Anúncios que o painel viu rejeitados pela primeira vez no período (Meta e NewsBreak)')),
  quiet ? h('div', { class: 'today-quiet' }, icon('check', 18), f.days === 1 ? 'Nada mudou hoje: nenhuma conta caiu e nenhum anúncio foi rejeitado.' : 'Nada mudou no período.')
    : h('ul', { class: 'today-list' }, f.events.map(row)),
  f.more ? h('div', { class: 'small muted' }, `Mais ${int(f.more)} registro(s) no período. Os detalhes dos anúncios estão em Rejeições.`) : null,
  h('div', { class: 'small muted', style: { marginTop: '8px' } }, 'O horário é o da detecção pelo painel, no fuso do painel. Contas históricas ficam de fora. ', h('a', { href: '#/rejeicoes' }, 'Ver todos os anúncios rejeitados')));
}
