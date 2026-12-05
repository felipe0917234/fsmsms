// Peças das planilhas editáveis (Organização e Biblioteca de criativos).
import { h, toast } from './ui.js';

/** Célula editável: mostra o valor; um clique abre o campo; Enter ou sair do campo salva; Esc cancela. */
export function cell(value, { type = 'text', save, placeholder = 'preencher', display, width = '120px', label, list }) {
  const box = h('div', { class: 'sheet-cell', style: { minWidth: width } });
  let current = value ?? '';
  const shown = () => (current === '' || current === null ? '' : display ? display(current) : String(current));
  const view = () => {
    delete box.dataset.editing;
    box.replaceChildren(h('button', { type: 'button', class: 'sheet-val', title: 'Clique para editar', 'aria-label': label ? `Editar ${label}` : 'Editar', onclick: edit }, shown() || h('span', { class: 'sheet-empty' }, placeholder)));
  };
  async function commit(raw) {
    const v = type === 'number' ? (raw === '' ? null : raw) : raw;
    if (String(v ?? '') === String(current ?? '')) { view(); return; }
    try { const r = await save(v); current = r === undefined ? (v ?? '') : r ?? ''; view(); }
    catch (e) { toast(e.message, { error: true }); view(); }
  }
  function edit() {
    let done = false;
    const input = h('input', { type: type === 'number' ? 'number' : type === 'date' ? 'date' : 'text', value: current ?? '', step: type === 'number' ? 'any' : null, min: type === 'number' ? '0' : null, 'aria-label': label || 'Valor', list: list || null,
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); done = true; commit(input.value.trim()); } if (e.key === 'Escape') { done = true; view(); } },
      onblur: () => { if (!done) { done = true; commit(input.value.trim()); } } });
    box.dataset.editing = '1'; // com o campo aberto, a tela não se recarrega sozinha
    box.replaceChildren(input); input.focus(); if (input.select) input.select();
  }
  view();
  return box;
}

/** Lista de escolha sempre visível: trocar a opção já salva. */
export function choice(value, options, save, { empty = '—', label, width = '120px' } = {}) {
  const el = h('select', { class: 'sheet-select', style: { minWidth: width }, 'aria-label': label || 'Escolher',
    onchange: async () => { const v = el.value; try { await save(v); el.dataset.v = v; } catch (e) { toast(e.message, { error: true }); el.value = el.dataset.v; } } },
  h('option', { value: '' }, empty), options.map((o) => (typeof o === 'string' ? h('option', { value: o, selected: o === value }, o) : h('option', { value: String(o.value), selected: String(o.value) === String(value ?? '') }, o.label))));
  el.dataset.v = String(value ?? '');
  return el;
}

/** Lista de sugestões para um campo de texto (as opções já usadas na planilha). */
export const datalist = (id, values) => h('datalist', { id }, values.map((v) => h('option', { value: v })));
