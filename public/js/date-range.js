// Seletor de período no formato do Gerenciador de Anúncios: atalhos à esquerda, calendários ao lado e, onde a tela
// permite, a comparação com outro período. Tudo é rascunho até "Atualizar". As datas seguem o dia do painel.
import { h, icon } from './ui.js';
import { addDays } from './format.js';
import { MAX_SPAN_DAYS, daysBetween, previousRange } from './period.js';

const monthOf = (date) => `${date.slice(0, 7)}-01`;
const moveMonth = (month, step) => {
  const date = new Date(`${month}T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + step);
  return date.toISOString().slice(0, 10);
};
const monthName = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayName = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'full', timeZone: 'UTC' });
const br = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

export const spanText = (from, to) => { const n = daysBetween(from, to) + 1; return `${from === to ? br(from) : `${br(from)} a ${br(to)}`} · ${n} dia${n > 1 ? 's' : ''}`; };

/**
 * presets: [{ id, label, from, to }] já calculados para hoje. compare: { mode: 'previous' | 'custom', from, to } ou null.
 * onApply recebe { preset, from, to, compare }. Só "Atualizar" muda o período da dashboard.
 */
export function dateRangePicker({ from, to, today, preset = 'custom', presets = [], compare = null, allowCompare = false, tzLabel = '', months = 2, onApply, onCancel }) {
  let start = from, end = to, waitingEnd = false, hover = null;
  let sel = presets.some((p) => p.id === preset) ? preset : 'custom';
  let anchor = monthOf(to <= today ? to : today); // mês mais à direita
  let focused = to <= today ? to : today;
  const cmp = { on: !!compare, mode: compare && compare.mode === 'custom' ? 'custom' : 'previous', from: (compare && compare.from) || '', to: (compare && compare.to) || '' };
  const cells = new Map();

  const valid = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= '0001-01-01' && value <= today &&
    !Number.isNaN(Date.parse(`${value}T12:00:00Z`)) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;
  const rangeError = (a, b) => (!valid(a) || !valid(b) ? 'Escolha duas datas válidas, até hoje.' : a > b ? 'A data inicial precisa ser anterior ou igual à final.'
    : daysBetween(a, b) > MAX_SPAN_DAYS ? `Período longo demais (máximo de ${MAX_SPAN_DAYS} dias).` : '');
  const validRange = () => !rangeError(start, end);
  /** Período de comparação do rascunho; null quando desligado ou ainda inválido. */
  const compareRange = () => {
    if (!allowCompare || !cmp.on || !validRange()) return null;
    if (cmp.mode === 'previous') { const p = previousRange(start, end); return p.from >= '0001-01-01' ? p : null; }
    return rangeError(cmp.from, cmp.to) ? null : { from: cmp.from, to: cmp.to };
  };
  const compareError = () => (!allowCompare || !cmp.on || cmp.mode !== 'custom' || !validRange() ? '' : rangeError(cmp.from, cmp.to).replace('Escolha duas datas', 'Comparação: escolha duas datas'));
  const matchPreset = () => { const p = presets.find((x) => x.from === start && x.to === end); return p ? p.id : 'custom'; };

  const hint = h('p', { class: 'small muted calendar-hint', role: 'status' });
  const error = h('p', { class: 'small neg', role: 'alert', hidden: true });
  const summary = h('span', { class: 'drp-summary num' });
  const apply = h('button', { type: 'button', class: 'btn primary', onclick: () => {
    if (!validRange() || compareError()) return;
    const c = compareRange();
    onApply({ preset: sel, from: start, to: end, compare: c ? { mode: cmp.mode, from: c.from, to: c.to } : null });
  } }, 'Atualizar');

  const manual = (part, value) => {
    if (part === 'start') start = value; else end = value;
    waitingEnd = false; hover = null; sel = validRange() ? matchPreset() : 'custom';
    if (valid(value)) { focused = value; show(value); }
    build();
  };
  const fromInput = h('input', { type: 'date', min: '0001-01-01', max: today, value: start, 'aria-label': 'Data inicial', onchange: (e) => manual('start', e.target.value) });
  const toInput = h('input', { type: 'date', min: '0001-01-01', max: today, value: end, 'aria-label': 'Data final', onchange: (e) => manual('end', e.target.value) });

  /** Garante que o dia esteja num dos meses à vista. */
  function show(day) {
    const m = monthOf(day); const first = moveMonth(anchor, -(months - 1));
    if (m > anchor) anchor = m; else if (m < first) anchor = moveMonth(m, months - 1);
    if (anchor > monthOf(today)) anchor = monthOf(today);
  }
  const focusDay = () => cells.get(focused)?.focus({ preventScroll: true });
  const select = (day) => {
    if (waitingEnd) { [start, end] = day < start ? [day, start] : [start, day]; waitingEnd = false; hover = null; sel = matchPreset(); }
    else { start = day; end = day; waitingEnd = true; sel = 'custom'; }
    focused = day;
    paint(); focusDay();
  };
  const keyDay = (event, day) => {
    const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (offset === undefined) return;
    event.preventDefault();
    const next = addDays(day, offset);
    if (!valid(next)) return;
    focused = next;
    if (cells.has(next)) paint(); else { show(next); build(); }
    focusDay();
  };
  const navigate = (step) => {
    anchor = moveMonth(anchor, step);
    focused = anchor === monthOf(today) ? today : anchor;
    build();
  };
  const prev = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Mês anterior', onclick: () => navigate(-1) }, icon('left', 16));
  const next = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Próximo mês', onclick: () => navigate(1) }, icon('right', 16));
  const monthsBox = h('div', { class: 'drp-months', onmouseleave: () => { if (hover) { hover = null; paint(); } } });

  // ---- atalhos ----
  const presetButtons = new Map();
  const pickPreset = (p) => { start = p.from; end = p.to; waitingEnd = false; hover = null; sel = p.id; focused = p.to; show(p.to); build(); };
  const presetList = h('div', { class: 'drp-presets', role: 'radiogroup', 'aria-label': 'Períodos rápidos' },
    presets.map((p) => { const b = h('button', { type: 'button', class: 'opt', role: 'radio', title: spanText(p.from, p.to), onclick: () => pickPreset(p) }, h('i', { class: 'radio' }), p.label); presetButtons.set(p.id, b); return b; }),
    (() => { const b = h('button', { type: 'button', class: 'opt', role: 'radio', title: 'Escolha os dias no calendário', onclick: () => { sel = 'custom'; paint(); focusDay(); } }, h('i', { class: 'radio' }), 'Personalizado'); presetButtons.set('custom', b); return b; })());

  // ---- comparação ----
  const cmpToggle = h('input', { type: 'checkbox', checked: cmp.on, onchange: (e) => { cmp.on = e.target.checked; paint(); } });
  const cmpMode = h('select', { 'aria-label': 'Comparar com', onchange: (e) => {
    cmp.mode = e.target.value;
    if (cmp.mode === 'custom' && rangeError(cmp.from, cmp.to) && validRange()) { const p = previousRange(start, end); cmp.from = p.from; cmp.to = p.to; }
    paint();
  } }, h('option', { value: 'previous' }, 'Período anterior'), h('option', { value: 'custom' }, 'Outro período'));
  const cmpFrom = h('input', { type: 'date', min: '0001-01-01', max: today, 'aria-label': 'Início da comparação', onchange: (e) => { cmp.from = e.target.value; paint(); } });
  const cmpTo = h('input', { type: 'date', min: '0001-01-01', max: today, 'aria-label': 'Fim da comparação', onchange: (e) => { cmp.to = e.target.value; paint(); } });
  const cmpDates = h('div', { class: 'calendar-inputs' }, h('label', { class: 'field' }, 'Comparar de', cmpFrom), h('label', { class: 'field' }, 'Até', cmpTo));
  const cmpText = h('span', { class: 'small muted num' });
  const cmpBox = allowCompare ? h('div', { class: 'drp-compare' },
    h('div', { class: 'row' }, h('label', { class: 'check' }, cmpToggle, h('b', null, 'Comparar')), cmpMode, cmpText),
    cmpDates) : null;

  /** Atualiza marcações e textos sem recriar os dias (o ponteiro pode estar em cima deles). */
  function paint() {
    const ok = validRange(); const c = compareRange();
    const lo = waitingEnd && hover ? (hover < start ? hover : start) : null; const hi = waitingEnd && hover ? (hover < start ? start : hover) : null;
    for (const [day, btn] of cells) {
      const inR = ok && day >= start && day <= end;
      const edge = inR && (day === start || day === end);
      const pv = lo !== null && day >= lo && day <= hi;
      const inC = !!c && day >= c.from && day <= c.to;
      btn.className = `calendar-day${inR ? ' in-range' : ''}${edge ? ' range-edge' : ''}${pv && !edge ? ' preview' : ''}${inC && !inR ? ' cmp-range' : ''}${day === today ? ' is-today' : ''}`;
      btn.setAttribute('aria-pressed', String(inR));
      btn.tabIndex = day === focused ? 0 : -1;
    }
    if (document.activeElement !== fromInput) fromInput.value = start;
    if (document.activeElement !== toInput) toInput.value = end;
    const err = rangeError(start, end) || compareError();
    apply.disabled = !!err; error.hidden = !err; error.textContent = err;
    fromInput.setAttribute('aria-invalid', String(!valid(start) || start > end));
    toInput.setAttribute('aria-invalid', String(!valid(end) || start > end));
    hint.textContent = waitingEnd ? 'Agora clique no último dia, ou atualize para ver só esse dia.' : 'Clique no primeiro dia e depois no último.';
    summary.textContent = ok ? spanText(start, end) : '';
    for (const [id, b] of presetButtons) b.setAttribute('aria-checked', String(id === sel));
    if (cmpBox) {
      cmpMode.hidden = !cmp.on; cmpMode.value = cmp.mode;
      cmpDates.hidden = !(cmp.on && cmp.mode === 'custom');
      if (document.activeElement !== cmpFrom) cmpFrom.value = cmp.from;
      if (document.activeElement !== cmpTo) cmpTo.value = cmp.to;
      cmpText.textContent = c ? `com ${spanText(c.from, c.to)}` : cmp.on ? '' : 'Mostra, em cada campanha, quanto mudou em relação a outro período.';
    }
  }

  /** Monta os meses à vista. */
  function build() {
    cells.clear();
    const list = Array.from({ length: months }, (_, i) => moveMonth(anchor, i - (months - 1)));
    prev.disabled = list[0] <= '0001-01-01'; next.disabled = anchor >= monthOf(today);
    monthsBox.replaceChildren(...list.map((month, idx) => {
      const offset = new Date(`${month}T12:00:00Z`).getUTCDay();
      const days = Number(addDays(moveMonth(month, 1), -1).slice(8, 10));
      const grid = h('div', { class: 'calendar-days', role: 'group', 'aria-label': monthName.format(new Date(`${month}T12:00:00Z`)) }, Array.from({ length: offset }, () => h('span', { 'aria-hidden': 'true' })));
      for (let number = 1; number <= days; number++) {
        const day = `${month.slice(0, 7)}-${String(number).padStart(2, '0')}`;
        const btn = h('button', { type: 'button', disabled: day > today, 'aria-label': dayName.format(new Date(`${day}T12:00:00Z`)), 'aria-current': day === today ? 'date' : null,
          onclick: () => select(day), onkeydown: (event) => keyDay(event, day), onmouseenter: () => { if (waitingEnd && hover !== day) { hover = day; paint(); } } }, number);
        cells.set(day, btn); grid.append(btn);
      }
      return h('div', { class: 'drp-month' },
        h('div', { class: 'calendar-nav' }, idx === 0 ? prev : h('span', { class: 'nav-gap' }), h('strong', { class: 'calendar-title', 'aria-live': idx === months - 1 ? 'polite' : null }, monthName.format(new Date(`${month}T12:00:00Z`))), idx === months - 1 ? next : h('span', { class: 'nav-gap' })),
        h('div', { class: 'calendar-weekdays', 'aria-hidden': 'true' }, ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((d) => h('span', null, d))),
        grid);
    }));
    if (!cells.has(focused)) focused = cells.has(end) ? end : [...cells.keys()].filter((d) => d <= today).pop() || focused;
    paint();
  }

  const root = h('div', { class: `drp${months > 1 ? ' two' : ''}` },
    presetList,
    h('div', { class: 'range-calendar' },
      monthsBox, hint,
      h('div', { class: 'calendar-inputs' }, h('label', { class: 'field' }, 'De', fromInput), h('label', { class: 'field' }, 'Até', toInput)),
      cmpBox, error),
    h('div', { class: 'drp-foot' },
      h('span', { class: 'small muted' }, tzLabel ? `Datas no fuso do painel: ${tzLabel}` : '', summary),
      h('div', { class: 'calendar-actions' }, h('button', { type: 'button', class: 'btn ghost', onclick: onCancel }, 'Cancelar'), apply)));
  build();
  // No celular os atalhos ficam numa faixa que rola de lado: deixa o escolhido à vista.
  requestAnimationFrame(() => { const b = presetButtons.get(sel); if (b && presetList.scrollWidth > presetList.clientWidth) presetList.scrollLeft = Math.max(0, b.offsetLeft - (presetList.clientWidth - b.offsetWidth) / 2); });
  return root;
}
