// Regras do Gerenciador de campanhas: ativar ou pausar campanhas sozinho, por horário ou por resultado.
// A hora é sempre a do painel (a mesma do Gerenciador de Anúncios); a tela mostra ao lado quanto é em Brasília.
import { api } from './api.js';
import { h, modal, badge, toast, confirmDialog, icon } from './ui.js';

const RESULT = { ok: ['Feito', 'good'], failed: ['Falhou', 'bad'], already: ['Já estava', ''], missed: ['Passou do horário', 'warn'], queued: ['Pausa agendada', 'info'], skipped: ['Ignorada', ''] };
const BRT = 'America/Sao_Paulo';
const fmt = (iso, tz) => new Intl.DateTimeFormat('pt-BR', { timeZone: tz, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
const city = (tz) => String(tz).split('/').pop().replace(/_/g, ' ');
/** Minutos que Brasília está à frente do fuso do painel, agora. */
function aheadMinutes(tz) {
  const at = (zone) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute); };
  return Math.round((at(BRT) - at(tz)) / 60000);
}
function inBrasilia(hhmm, tz) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || ''); if (!m) return '';
  const total = ((Number(m[1]) * 60 + Number(m[2]) + aheadMinutes(tz)) % 1440 + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** @param {{id: string, label: string, account?: string}[]} preselected campanhas marcadas na lista */
export async function openRules(preselected = [], refresh = () => {}) {
  const body = h('div', { class: 'rules', 'data-editing': '' }, h('p', { role: 'status' }, 'Carregando regras…'));
  let data = null; let editing = null;

  const reload = async () => { data = await api.get('/api/rules'); draw(); };

  // ---- formulário ----
  function form(start) {
    const tz = data.tz; const opt = data.options;
    const chosen = new Map((start.targets || []).map((t) => [String(t.id), t]));
    const state = { action: start.action || 'activate', kind: start.kind || 'time', repeat: (start.spec && start.spec.repeat) || 'once', days: new Set((start.spec && start.spec.days) || []) };
    const name = h('input', { type: 'text', maxlength: 80, placeholder: 'Opcional: o painel dá um nome', value: start.id ? start.name : '' });
    const time = h('input', { type: 'time', value: (start.spec && start.spec.time) || '05:00', 'aria-label': `Hora em ${city(tz)}` });
    const date = h('input', { type: 'date', value: (start.spec && start.spec.date) || '', 'aria-label': 'Data' });
    const equiv = h('small', { class: 'muted' });
    const win = h('select', null, Object.entries(opt.windows).map(([k, v]) => h('option', { value: k, selected: start.spec && start.spec.window === k ? '' : null }, v)));
    const conds = h('div', { class: 'rule-conds' });
    const addCond = (c = { metric: 'spend', op: 'gte', value: '' }) => {
      const row = h('div', { class: 'rule-cond' },
        h('select', { 'data-k': 'metric' }, Object.entries(opt.metrics).map(([k, v]) => h('option', { value: k, selected: c.metric === k ? '' : null }, v))),
        h('select', { 'data-k': 'op' }, Object.entries(opt.ops).map(([k, v]) => h('option', { value: k, selected: c.op === k ? '' : null }, v))),
        h('input', { type: 'number', step: 'any', 'data-k': 'value', value: c.value, placeholder: 'valor', inputmode: 'decimal' }),
        h('button', { class: 'btn sm ghost', type: 'button', title: 'Tirar esta condição', onclick: () => { if (conds.children.length > 1) row.remove(); } }, '×'));
      conds.append(row);
    };
    ((start.spec && start.spec.conditions) || [{ metric: 'spend', op: 'gte', value: '' }, { metric: 'purchases', op: 'lt', value: 1 }]).forEach(addCond);

    const chips = h('div', { class: 'rule-chips' });
    const search = h('input', { type: 'search', placeholder: 'Buscar campanha pelo nome ou conta…', 'aria-label': 'Buscar campanha' });
    const results = h('div', { class: 'rule-results' });
    const drawChips = () => {
      chips.replaceChildren(...(chosen.size ? [...chosen.values()].map((t) => h('span', { class: 'rule-chip' }, h('span', null, t.name), h('button', { type: 'button', 'aria-label': `Tirar ${t.name}`, onclick: () => { chosen.delete(String(t.id)); drawChips(); drawResults(); } }, '×')))
        : [h('small', { class: 'muted' }, 'Nenhuma campanha escolhida. Busque abaixo ou marque na lista antes de abrir as regras.')]));
    };
    const drawResults = () => {
      const q = search.value.trim().toLowerCase();
      const list = data.campaigns.filter((c) => !chosen.has(String(c.id)) && (!q || `${c.name} ${c.account || ''}`.toLowerCase().includes(q))).slice(0, q ? 30 : 8);
      results.replaceChildren(...list.map((c) => h('button', { type: 'button', class: 'rule-result', onclick: () => { if (chosen.size >= opt.max_targets) { toast(`Até ${opt.max_targets} campanhas por regra.`, { error: true }); return; } chosen.set(String(c.id), { id: String(c.id), name: c.name, account: c.account }); drawChips(); drawResults(); } },
        h('span', null, c.name), h('small', { class: 'muted' }, `${c.account || 'conta não identificada'} · ${c.status === 'ACTIVE' ? 'ativa' : 'pausada'}`))));
    };
    search.addEventListener('input', drawResults);

    const seg = (key, options, after) => { const el = h('div', { class: 'seg' }); const paint = () => el.replaceChildren(...options.map(([v, label]) => h('button', { type: 'button', 'aria-pressed': String(state[key] === v), onclick: () => { state[key] = v; paint(); after(); } }, label))); paint(); return el; };
    const timeBox = h('div', { class: 'rule-block' }); const metricBox = h('div', { class: 'rule-block' });
    const dayBox = h('div', { class: 'rule-days' });
    const sync = () => {
      timeBox.hidden = state.kind !== 'time'; metricBox.hidden = state.kind !== 'metric';
      date.parentElement.hidden = state.repeat !== 'once'; dayBox.hidden = state.repeat !== 'days';
      equiv.textContent = `${time.value || '--:--'} em ${city(tz)} = ${inBrasilia(time.value, tz) || '--:--'} em Brasília`;
    };
    time.addEventListener('input', sync);
    const repeat = h('select', { onchange: (e) => { state.repeat = e.target.value; sync(); } }, [['once', 'Uma vez'], ['daily', 'Todo dia'], ['days', 'Em dias da semana']].map(([v, l]) => h('option', { value: v, selected: state.repeat === v ? '' : null }, l)));
    dayBox.append(...opt.days.map((d, i) => h('label', { class: 'rule-day' }, h('input', { type: 'checkbox', checked: state.days.has(i) ? '' : null, onchange: (e) => { if (e.target.checked) state.days.add(i); else state.days.delete(i); } }), d.slice(0, 3))));
    timeBox.append(
      h('div', { class: 'rule-row' }, h('label', { class: 'ctl' }, h('span', null, `Hora (${city(tz)})`), time), h('label', { class: 'ctl' }, h('span', null, 'Repetir'), repeat), h('label', { class: 'ctl' }, h('span', null, 'Data'), date)),
      dayBox, equiv, h('small', { class: 'muted' }, 'Uma vez sem data = a próxima vez que esse horário chegar. Se o painel estiver fora do ar na hora, a regra ainda roda até 90 minutos depois.'));
    metricBox.append(h('div', { class: 'rule-row' }, h('label', { class: 'ctl' }, h('span', null, 'Período'), win)), conds,
      h('button', { class: 'btn sm', type: 'button', onclick: () => { if (conds.children.length < 4) addCond(); } }, '+ condição'),
      h('small', { class: 'muted' }, 'Todas as condições precisam valer. O painel confere a cada 5 minutos, com gasto oficial da Meta, e age uma vez por campanha por dia. Gasto, CPA e resultado em dólares.'));

    const msg = h('p', { class: 'neg small', role: 'alert', hidden: true });
    const saveBtn = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
      msg.hidden = true; saveBtn.disabled = true;
      try {
        await api.post('/api/rules', { id: start.id, name: name.value, action: state.action, kind: state.kind, targets: [...chosen.keys()], time: time.value, repeat: state.repeat, date: date.value, days: [...state.days], window: win.value,
          conditions: [...conds.children].map((r) => ({ metric: r.querySelector('[data-k=metric]').value, op: r.querySelector('[data-k=op]').value, value: r.querySelector('[data-k=value]').value === '' ? NaN : Number(r.querySelector('[data-k=value]').value) })) });
        toast(start.id ? 'Regra alterada.' : 'Regra criada e ligada.'); editing = null; await reload(); refresh();
      } catch (e) { msg.textContent = e.message; msg.hidden = false; } finally { saveBtn.disabled = false; }
    } }, start.id ? 'Salvar alterações' : 'Criar regra');

    const box = h('section', { class: 'rule-form' },
      h('h3', null, start.id ? 'Alterar regra' : 'Nova regra'),
      h('div', { class: 'rule-row' }, h('div', { class: 'ctl' }, h('span', null, 'O que fazer'), seg('action', [['activate', 'Ativar'], ['pause', 'Pausar']], sync)), h('div', { class: 'ctl' }, h('span', null, 'Quando'), seg('kind', [['time', 'Em um horário'], ['metric', 'Por resultado']], sync))),
      h('div', { class: 'ctl' }, h('span', null, 'Campanhas'), chips, search, results),
      timeBox, metricBox,
      h('label', { class: 'ctl' }, h('span', null, 'Nome da regra'), name),
      msg,
      h('div', { class: 'rule-row' }, saveBtn, h('button', { class: 'btn ghost', type: 'button', onclick: () => { editing = null; draw(); } }, 'Cancelar')));
    drawChips(); drawResults(); sync();
    return box;
  }

  // ---- lista ----
  function card(r) {
    const tz = data.tz;
    const next = r.next_at ? `Próxima execução: ${fmt(r.next_at, BRT)} em Brasília (${fmt(r.next_at, tz)} em ${city(tz)})` : r.enabled && r.kind === 'metric' ? 'Conferida a cada 5 minutos' : null;
    return h('section', { class: `rule-card${r.enabled ? '' : ' off'}` },
      h('header', null, h('b', null, r.name), badge(r.enabled ? 'Ligada' : 'Desligada', r.enabled ? 'good' : '')),
      h('p', null, `${r.action_label} ${r.when}`),
      h('ul', { class: 'rule-targets' }, r.targets.map((t) => h('li', null, t.name, h('small', { class: 'muted' }, ` · ${t.account || 'conta não identificada'}${t.status ? ` · agora ${t.status === 'ACTIVE' ? 'ativa' : t.status === 'PAUSED' ? 'pausada' : t.status.toLowerCase()}` : ''}`)))),
      next ? h('small', null, next) : null,
      r.last_result ? h('small', { class: 'muted' }, `Última vez${r.last_run_at ? ` (${fmt(r.last_run_at, BRT)} em Brasília)` : ''}: ${r.last_result}`) : null,
      h('div', { class: 'rule-row' },
        h('button', { class: 'btn sm', type: 'button', onclick: async () => { try { await api.post(`/api/rules/${r.id}/toggle`, { enabled: !r.enabled }); await reload(); } catch (e) { toast(e.message, { error: true }); } } }, r.enabled ? 'Desligar' : 'Ligar'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => { editing = r; draw(); } }, 'Alterar'),
        h('button', { class: 'btn sm danger', type: 'button', onclick: async () => { if (await confirmDialog('Apagar regra', `Apagar "${r.name}"? O que ela já fez continua no histórico.`, 'Apagar', true)) { try { await api.del(`/api/rules/${r.id}`); await reload(); } catch (e) { toast(e.message, { error: true }); } } } }, 'Apagar')));
  }

  function draw() {
    if (editing) { body.replaceChildren(form(editing)); return; }
    const log = data.log.length ? h('details', { class: 'rule-log' }, h('summary', null, `O que as regras fizeram (${data.log.length} mais recentes)`),
      h('ul', null, data.log.map((l) => h('li', null, h('small', { class: 'muted' }, `${fmt(l.at, BRT)} · `), badge((RESULT[l.result] || [l.result, ''])[0], (RESULT[l.result] || [l.result, ''])[1]), ` ${l.action === 'pause' ? 'Pausar' : 'Ativar'} · ${l.campaign_name || l.rule_name}`, l.detail ? h('small', { class: 'muted' }, ` · ${l.detail}`) : null)))) : null;
    body.replaceChildren(...[
      h('p', { class: 'small muted' }, `As regras ativam ou pausam campanhas na Meta sozinhas. A hora é a do painel (${city(data.tz)}), a mesma do Gerenciador de Anúncios. Cada execução entra no Histórico de alterações e pode ser desfeita.`),
      h('button', { class: 'btn primary', type: 'button', onclick: () => { editing = { targets: preselected.map((c) => ({ id: String(c.id), name: c.label, account: c.account })) }; draw(); } }, icon('plus', 14), preselected.length ? `Nova regra para ${preselected.length} campanha${preselected.length > 1 ? 's' : ''} marcada${preselected.length > 1 ? 's' : ''}` : 'Nova regra'),
      data.rules.length ? h('div', { class: 'rules-list' }, data.rules.map(card)) : h('p', { class: 'muted' }, 'Nenhuma regra criada ainda.'),
      log].filter(Boolean));
  }

  reload().catch((e) => body.replaceChildren(h('p', { class: 'neg', role: 'alert' }, e.message)));
  await modal({ title: 'Regras do Gerenciador de campanhas', body, actions: [{ label: 'Fechar', value: null, class: 'ghost' }] });
}
