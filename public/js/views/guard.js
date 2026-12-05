// Gatilhos de segurança: o painel vigia as campanhas depois de cada sincronização e avisa (ou pausa) quando algo sai do trilho.
import { api } from '../api.js';
import { h, card, badge, toast, field, dataTable, confirmDialog, empty } from '../ui.js';
import { illoRadar } from '../illustrations.js';
import { money, int, ago, dateTime } from '../format.js';

const m = (v) => money(v, 'USD', 0);
const RULE_BADGE = { nosale: 'warn', dayloss: 'bad', tracking: 'bad' };
const RESULT = { alerted: ['Avisado', ''], paused: ['Pausado', 'warn'], failed: ['Não consegui pausar', 'bad'] };

export async function render(root, { refresh }) {
  const d = await api.get('/api/guard');
  const c = d.config; const p = d.preview; const hint = d.hint;
  const save = async (settings, okMsg = 'Salvo.') => { try { await api.put('/api/settings', { settings }); toast(okMsg); refresh(); } catch (e) { toast(e.message, { error: true, ms: 9000 }); refresh(); } };

  /** Seletor de modo de uma regra. "Pausar sozinho" pede confirmação: é o painel mexendo no Meta sem perguntar. */
  const modeSelect = (key, current, what) => h('select', { onchange: async (e) => {
    const v = e.target.value;
    if (v === 'act') {
      const ok = await confirmDialog('Deixar o painel pausar sozinho?', `Com esta opção, quando a regra disparar o painel pausa ${what} no Meta na hora, sem te perguntar, e manda um aviso no celular. Você pode reativar por aqui com um toque.`, 'Sim, pausar sozinho', true);
      if (!ok) { e.target.value = current; return; }
    }
    save({ [key]: v }, v === 'act' ? 'Regra em "pausar sozinho".' : v === 'alert' ? 'Regra em "só avisar".' : 'Regra desligada.');
  } }, Object.entries(d.modes).map(([id, label]) => h('option', { value: id, selected: id === current }, label)));
  const modeBadge = (mode) => (mode === 'act' ? badge('Pausa sozinho', 'warn') : mode === 'alert' ? badge('Só avisa', 'good') : badge('Desligado', ''));

  // ---- estado geral ----
  const fr = p.fresh || {};
  const freshTxt = ['redtrack', 'directads', 'vturb'].map((k) => { const f = fr[k]; const name = k === 'redtrack' ? 'RedTrack' : k === 'directads' ? 'DirectAds' : 'VTurb'; return f && f.at ? `${name} ${ago(f.at)}` : `${name} sem leitura`; }).join(' · ');
  const master = h('input', { type: 'checkbox', checked: c.enabled, onchange: (e) => save({ 'guard.enabled': e.target.checked }, e.target.checked ? 'Gatilhos ligados.' : 'Gatilhos desligados.') });
  root.append(card('Gatilhos de segurança', { tools: c.enabled ? badge('Ligados', 'good') : badge('Desligados', 'bad') },
    h('p', { style: { marginTop: 0 } }, 'Depois de cada sincronização o painel confere as campanhas ativas. Conforme o que você escolher em cada regra, ele só manda um aviso no celular ou pausa no Meta (pelo DirectAds) e avisa.'),
    h('div', { class: 'row' }, h('label', { class: 'check' }, master, 'Gatilhos ligados'), h('span', { class: 'spacer' }),
      h('span', { class: 'small muted' }, d.last_run ? `Última avaliação ${ago(d.last_run.at)} · ${int(p.active)} campanha(s) ativa(s) vigiada(s)` : 'Ainda sem avaliação — acontece na próxima sincronização')),
    h('p', { class: 'small muted', style: { marginBottom: 0 } }, `Dados usados: ${freshTxt}. Travas: nada é julgado com dado velho; o gasto das últimas ${Math.round(d.constants.grace_minutes / 60)} h não conta contra a campanha (a venda ainda pode chegar); o que o gatilho pausar e você reativar fica intocado por ${d.constants.snooze_hours} h.`)));

  // ---- regra 1: sem venda ----
  const adsets = h('input', { type: 'checkbox', checked: c.nosale.adsets, onchange: (e) => save({ 'guard.nosale.adsets': e.target.checked }) });
  root.append(card('1. Campanha que gasta e não vende', { tools: modeBadge(c.nosale.mode) },
    h('p', { style: { marginTop: 0 } }, 'Dispara quando uma campanha ativa já gastou o bastante, em 7 dias, para provar que dá prejuízo — a mesma régua do "Cortar" da tela Decisões.',
      hint ? ` Com a comissão de ${m(hint.payout)}: cerca de ${m(hint.cut_0)} gastos sem nenhuma venda, ${m(hint.cut_1)} com 1 venda ou ${m(hint.cut_2)} com 2.` : ''),
    h('div', { class: 'row' }, field('O que fazer', modeSelect('guard.nosale.mode', c.nosale.mode, 'a campanha (ou o conjunto)')), h('label', { class: 'check', style: { paddingTop: '16px' } }, adsets, 'Olhar também cada conjunto dentro das campanhas')),
    h('p', { class: 'small muted', style: { marginBottom: 0 } }, 'Se metade ou mais das campanhas for apontada de uma vez, o painel não pausa nada sozinho e só avisa: isso costuma ser dado errado, não realidade.')));

  // ---- regra 2: prejuízo do dia ----
  const day = p.day;
  const limit = h('input', { type: 'text', inputmode: 'decimal', value: c.dayloss.limit ? String(c.dayloss.limit) : '', placeholder: 'ex.: 300', style: { width: '120px' } });
  const chosen = c.dayloss.chosen_mode || 'off';
  root.append(card('2. Prejuízo do dia', { tools: modeBadge(c.dayloss.mode) },
    h('p', { style: { marginTop: 0 } }, 'Dispara quando o gasto de hoje menos a comissão de hoje passa do limite que você definir. Em "pausar sozinho", pausa todas as campanhas ativas.'),
    h('div', { class: 'row' },
      field('Limite de prejuízo no dia (US$)', limit),
      h('button', { class: 'btn', style: { marginTop: '16px' }, onclick: () => save({ 'guard.dayloss.limit': limit.value.trim() }, 'Limite salvo.') }, 'Salvar limite'),
      field('O que fazer', modeSelect('guard.dayloss.mode', chosen, 'todas as campanhas ativas'))),
    h('p', { class: 'small muted', style: { marginBottom: 0 } },
      day ? `Hoje até agora: ${m(day.spend)} gastos, ${m(day.revenue)} de comissão — ${day.loss > 0 ? `prejuízo de ${m(day.loss)}` : `lucro de ${m(-day.loss)}`}.` : '',
      !c.dayloss.limit ? ' Sem limite definido esta regra fica desligada.' : '',
      ' No começo do dia é normal o gasto sair na frente das vendas: escolha um limite que você só veria num dia realmente ruim.')));

  // ---- regra 3: tracking ----
  const stall = h('input', { type: 'text', inputmode: 'numeric', value: String(c.tracking.stall_sales), style: { width: '70px' } });
  root.append(card('3. Algo quebrou no caminho', { tools: modeBadge(c.tracking.mode) },
    h('p', { style: { marginTop: 0 } }, 'Dispara quando o dinheiro continua saindo, mas alguma etapa parou de responder:'),
    h('ul', { style: { margin: '0 0 12px', paddingLeft: '20px', display: 'grid', gap: '4px' } },
      h('li', null, h('b', null, 'Cliques sumindo: '), 'o Meta conta cliques e eles não chegam ao RedTrack (link de tracking fora do ar).'),
      h('li', null, h('b', null, 'Página fora do ar: '), 'os cliques chegam, mas o VTurb não vê quase ninguém na página da VSL.'),
      h('li', null, h('b', null, 'Checkout quebrado: '), 'as pessoas clicam no botão e nenhum checkout é registrado.'),
      h('li', null, h('b', null, 'Vendas paradas: '), `nenhuma venda desde que foi gasto o equivalente a ${c.tracking.stall_sales} vendas${hint ? ` (cerca de ${m(hint.stall_spend)})` : ''}, em toda a operação.`)),
    h('div', { class: 'row' },
      field('O que fazer', modeSelect('guard.tracking.mode', c.tracking.mode, 'as campanhas afetadas')),
      field('"Vendas paradas" depois de quantas vendas de gasto', stall),
      h('button', { class: 'btn', style: { marginTop: '16px' }, onclick: () => save({ 'guard.tracking.stall_sales': stall.value.trim() }, 'Salvo.') }, 'Salvar')),
    h('p', { class: 'small muted', style: { marginBottom: 0 } }, 'Em "pausar sozinho", esta regra só pausa se o problema aparecer em duas avaliações seguidas — a primeira sempre é só aviso.',
      p.stall ? ` Agora: ${m(p.stall.since_spend)} gastos desde a última venda (${p.stall.need.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} vendas de gasto).` : '')));

  // ---- o que dispararia agora ----
  const WOULD = { pausar: ['Pausaria agora', 'warn'], avisar: ['Avisaria', ''], nada: ['Regra desligada', ''] };
  const items = p.findings.map((f) => h('div', { style: { padding: '12px 16px', borderTop: '1px solid var(--border)', display: 'grid', gap: '4px' } },
    h('div', { class: 'row', style: { gap: '8px' } }, badge(d.rules[f.rule], RULE_BADGE[f.rule] || ''), h('b', null, f.title), h('span', { class: 'spacer' }), badge(...(WOULD[f.would] || WOULD.avisar))),
    h('div', { class: 'small' }, f.detail),
    f.targets.length > 1 ? h('div', { class: 'small muted' }, `${f.targets.length} campanha(s): ${f.targets.slice(0, 6).map((t) => t.name).join(' · ')}${f.targets.length > 6 ? ' …' : ''}`) : null,
    f.snoozed ? h('div', { class: 'small muted' }, `${f.snoozed} já foi(ram) pausada(s) pelo gatilho e reativada(s) por você nas últimas ${d.constants.snooze_hours} h: o gatilho não mexe de novo.`) : null));
  root.append(card('Se a avaliação rodasse agora', { sub: `${int(p.active)} campanha(s) ativa(s) com gasto hoje`, flush: true, tools: h('button', { class: 'btn sm', onclick: async (e) => {
    const ok = await confirmDialog('Avaliar agora?', 'O painel avalia com os dados atuais e age conforme o modo de cada regra (avisa ou pausa). Normalmente isso acontece sozinho depois de cada sincronização.', 'Avaliar agora');
    if (!ok) return;
    const btn = e.currentTarget; btn.disabled = true;
    try { const r = await api.post('/api/guard/run', {}); toast(r.skipped ? r.reason : `Avaliação feita: ${r.paused} pausa(s), ${r.alerted} aviso(s)${r.failed ? `, ${r.failed} falha(s)` : ''}.`, { ms: 7000 }); refresh(); } catch (err) { toast(err.message, { error: true, ms: 9000 }); btn.disabled = false; }
  } }, 'Avaliar agora') },
    items.length ? h('div', null, items) : empty('Nada dispararia agora', 'As campanhas ativas estão dentro das regras.', null, illoRadar()),
    (p.notes || []).length ? h('p', { class: 'small muted', style: { padding: '8px 16px 12px', margin: 0, borderTop: '1px solid var(--border)' } }, p.notes.join(' ')) : null));

  // ---- histórico ----
  const open = d.log.filter((r) => r.result === 'paused' && !r.undone_at);
  const undo = async (rows) => {
    const ok = await confirmDialog(rows.length > 1 ? `Reativar ${rows.length} itens no Meta?` : 'Reativar no Meta?', rows.length > 1 ? 'Volta a ativar tudo o que o gatilho pausou e ainda está pausado.' : `Volta a ativar "${rows[0].target_name}". O gatilho não mexe nele de novo pelas próximas ${d.constants.snooze_hours} h.`, 'Reativar');
    if (!ok) return;
    try { const r = await api.post('/api/guard/reactivate', { ids: rows.map((x) => x.id) }); toast(r.failed ? `${r.ok} reativado(s), ${r.failed} falharam: ${r.results.find((x) => !x.ok).error}` : `${r.ok} reativado(s).`, { error: r.failed > 0, ms: 8000 }); refresh(); }
    catch (e) { toast(e.message, { error: true, ms: 9000 }); }
  };
  root.append(card('Histórico', { sub: d.log.length ? `${d.log.length} registro(s)` : null, flush: d.log.length > 0, tools: open.length > 1 ? h('button', { class: 'btn sm', onclick: () => undo(open) }, `Reativar as ${open.length} pausadas`) : null },
    d.log.length ? dataTable({ rows: d.log, sort: { key: 'at', dir: 'desc' }, maxHeight: '60vh',
      columns: [
        { key: 'at', label: 'Quando', align: 'l', render: (r) => h('span', { title: dateTime(r.at) }, ago(r.at)) },
        { key: 'rule', label: 'Regra', align: 'l', render: (r) => d.rules[r.rule] || r.rule },
        { key: 'title', label: 'O que aconteceu', align: 'l', class: 'name', render: (r) => h('span', { title: r.detail || '' }, r.title, h('span', { class: 'sub' }, r.error ? `Motivo: ${r.error}` : (r.target_name && r.level === 'campaign' && !String(r.title).includes(r.target_name) ? r.target_name : (r.detail || '').slice(0, 160)))) },
        { key: 'result', label: 'Resultado', align: 'l', render: (r) => (r.undone_at ? badge('Reativado', 'good') : badge(...(RESULT[r.result] || [r.result, '']))) },
        { key: 'undo', label: '', sortable: false, render: (r) => (r.result === 'paused' && !r.undone_at ? h('button', { class: 'btn sm', onclick: () => undo([r]) }, 'Reativar') : '') },
      ] })
      : h('div', { class: 'empty' }, h('strong', null, 'Nada ainda'), 'Avisos e pausas dos gatilhos aparecem aqui.')));
}
