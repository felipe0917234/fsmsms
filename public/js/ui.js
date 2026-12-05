// Utilidades de interface: criação de elementos (sempre com textContent — nomes de campanha são dados
// externos e nunca entram como HTML), tabelas ordenáveis, modal, avisos.

/** h('div', {class:'x', onclick: fn}, 'texto', outroElemento) */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'value' || (k in el && !['list', 'form'].includes(k) && typeof v !== 'string')) el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
export const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

// ---- ícones (traço, 24x24) ----
export const ICON = {
  home: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  target: 'M12 3a9 9 0 1 0 9 9M12 8a4 4 0 1 0 4 4M12 12l8-8M16 4h4v4',
  compass: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm3.5 5.5l-2 5-5 2 2-5z',
  cart: 'M4 5h2l2 10h9l2-7H7M9 19a1 1 0 1 0 0 .01M17 19a1 1 0 1 0 0 .01',
  card: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18',
  wallet: 'M4 7a2 2 0 0 1 2-2h11v4M4 7v10a2 2 0 0 0 2 2h13a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1H6a2 2 0 0 1-2-2zM16 14h.01',
  hub: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5',
  plug: 'M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5',
  sync: 'M4 12a8 8 0 0 1 14-5l2-2v6h-6l2.5-2.5A5.5 5.5 0 0 0 6.5 12M20 12a8 8 0 0 1-14 5l-2 2v-6h6l-2.5 2.5A5.5 5.5 0 0 0 17.5 12',
  bulb: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.3 1 2.1h5c0-.8.4-1.6 1-2.1A6 6 0 0 0 12 3z',
  play: 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM10 7.5v5l4.5-2.5zM8 21h8',
  shield: 'M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6zM9 12l2 2 4-4',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0',
  gear: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM19 12l2-1.5-2-3.4-2.4.8-1.6-1-.4-2.4h-4l-.4 2.4-1.6 1-2.4-.8-2 3.4L4.9 12l-2 1.5 2 3.4 2.4-.8 1.6 1 .4 2.4h4l.4-2.4 1.6-1 2.4.8 2-3.4z',
  alert: 'M12 4l9 16H3zM12 10v4M12 17v.01',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8v.01',
  x: 'M6 6l12 12M18 6L6 18',
  plus: 'M12 5v14M5 12h14',
  download: 'M12 4v11M7 11l5 5 5-5M5 20h14',
  spark: 'M11 3l1.9 5.1L18 10l-5.1 1.9L11 17l-1.9-5.1L4 10l5.1-1.9zM18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z',
  table: 'M4 5h16v14H4zM4 10h16M4 15h16M10 5v14',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
  edit: 'M16 3l5 5M4 15L16 3l5 5L9 20l-6 1z',
  calendar: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM7 3v4M17 3v4M3 10h18M7 14h2M12 14h2M7 17h2M12 17h2',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  right: 'M5 12h14M13 6l6 6-6 6',
  left: 'M19 12H5M11 6l-6 6 6 6',
  palette: 'M12 3a9 9 0 1 0 0 18c1.2 0 2-.9 2-2 0-1.4-1-1.6-1-2.6 0-.8.6-1.4 1.4-1.4H17a4 4 0 0 0 4-4c0-4.4-4-8-9-8zM7.5 12h.01M9.5 8h.01M14.5 7.5h.01',
  coin: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM14.5 9.2c-.4-.8-1.3-1.2-2.5-1.2-1.5 0-2.5.8-2.5 2s1 1.7 2.5 2 2.5.8 2.5 2-1 2-2.5 2c-1.3 0-2.2-.5-2.6-1.3M12 6.5v11',
  trend: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  down: 'M3 7l6 6 4-4 8 8M15 17h6v-6',
  megaphone: 'M4 10v4a1 1 0 0 0 1 1h2l5 4V5L7 9H5a1 1 0 0 0-1 1zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11',
  click: 'M9 9l10 4-4.5 1.5L13 19zM9 3v3M3 9h3M4.8 4.8l2.1 2.1',
  bag: 'M5 8h14l-1 12H6zM9 8V7a3 3 0 0 1 6 0v1',
  percent: 'M6 18L18 6M7.5 9a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM16.5 18a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
  scale: 'M12 4v16M6 20h12M5 8h14M5 8l-2.5 6a3 3 0 0 0 5 0zM19 8l-2.5 6a3 3 0 0 0 5 0z',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  menu: 'M4 7h16M4 12h16M4 17h16',
  eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  eyeoff: 'M3 3l18 18M10.6 6.2A9.5 9.5 0 0 1 12 6c6.4 0 10 6 10 6a17 17 0 0 1-3.3 4M6.3 7.700A17 17 0 0 0 2 12s3.6 6 10 6c1.2 0 2.3-.2 3.3-.5M9.9 9.9a3 3 0 0 0 4.2 4.2',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 3 2.5 15 0 18M12 3c-2.5 3-2.5 15 0 18',
  phone: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2',
  zap: 'M13 3L5 13h6l-1 8 8-10h-6z',
  pulse: 'M3 12h4l2.5-6 4 12 2.5-6H21',
  funnel: 'M4 5h16l-6 7v6l-4 1v-7z',
  refresh: 'M20 11a8 8 0 0 0-14.5-3.5L4 9M4 4v5h5M4 13a8 8 0 0 0 14.5 3.5L20 15M20 20v-5h-5',
  table: 'M4 5h16v14H4zM4 10h16M4 14.5h16M10 5v14',
  cards: 'M4 4.5h16v6.5H4zM4 13.5h16V20H4z',
  chevron: 'M9 6l6 6-6 6',
  pause: 'M8 5v14M16 5v14',
  sort: 'M7 5v14M7 19l-3-3M7 19l3-3M17 19V5M17 5l-3 3M17 5l3 3',
};
const SVGNS = 'http://www.w3.org/2000/svg';
export function icon(name, size = 18) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', size); svg.setAttribute('height', size);
  svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVGNS, 'path'); p.setAttribute('d', ICON[name] || ICON.info); svg.append(p);
  return svg;
}

/** Indicador: rótulo (com ícone), valor, variação e mini-tendência. */
export function tile({ label, value, d, spark, hero, hint, icon: ico, live, extraClass }) {
  return h('div', { class: `tile${hero ? ' hero' : ''}${live ? ' live' : ''}${hint ? ' has-hint' : ''}${extraClass ? ` ${extraClass}` : ''}`, title: hint || null },
    h('div', { class: 'label' }, ico ? h('span', { class: 'ico' }, icon(ico, 15)) : null, h('span', { class: 'lt' }, label)),
    h('div', { class: 'value' }, value),
    h('div', { class: 'foot' }, d || h('span'), spark || null));
}

export function toast(message, { error = false, ms = 4500 } = {}) {
  const t = h('div', { class: `toast${error ? ' error' : ''}` }, message);
  document.getElementById('toasts').append(t);
  setTimeout(() => t.remove(), ms);
}

export function card(title, { sub, tools, flush = false } = {}, ...body) {
  return h('section', { class: 'card' },
    (title || tools) && h('header', null, title && h('h2', null, title), sub && h('span', { class: 'sub' }, sub), h('span', { class: 'spacer' }), tools),
    h('div', { class: `body${flush ? ' flush' : ''}` }, ...body));
}

export function empty(title, detail, action, illo) {
  return h('div', { class: 'empty' }, illo || null, h('strong', null, title), detail ? h('span', null, detail) : null, action && h('div', { style: { marginTop: '12px' } }, action));
}

export function badge(text, kind = '') { return h('span', { class: `badge ${kind}` }, text); }

/**
 * Tabela ordenável.
 * columns: [{ key, label, align:'l', value:(row)=>num|string (para ordenar), render:(row)=>Node|string, total:(totalRow)=>string, sortable:true, title, pin:true }]
 * sticky: cabeçalho, total e colunas "pin" ficam presos enquanto a tabela rola dentro da própria área.
 * select: { id:(row)=>string|null, selected:Set, onChange:()=>void } — caixa de seleção por linha.
 * sort: objeto { key, dir } — é atualizado no lugar, então quem guarda o objeto mantém a ordenação entre recargas.
 */
export function dataTable({ columns, rows, total, sort, onRowClick, emptyText = 'Nada para mostrar neste período.', maxHeight, rowClass, tight = false, sticky = false, select = null }) {
  const state = sort || null;
  const wrap = h('div', { class: `table-wrap${sticky ? ' sticky' : ''}` });
  if (maxHeight) { wrap.style.maxHeight = maxHeight; wrap.style.overflowY = 'auto'; }
  const table = h('table', { class: `data${tight ? ' tight' : ''}` });
  wrap.append(table);
  const sortVal = (col, r) => (col.value ? col.value(r) : r[col.key]);
  const pinned = columns.map((c) => !!c.pin);
  const lastPin = pinned.lastIndexOf(true);
  /** Posição das colunas presas: cada uma começa onde a anterior termina. */
  function placePins() {
    const heads = [...table.querySelectorAll('thead th')];
    let left = 0; const offs = [];
    heads.forEach((th) => { if (th.classList.contains('pin')) { offs.push(left); left += th.offsetWidth; } else offs.push(null); });
    for (const tr of table.rows) [...tr.cells].forEach((td, i) => { if (offs[i] !== null && offs[i] !== undefined && td.classList.contains('pin')) td.style.setProperty('--pin-left', `${offs[i]}px`); });
  }
  // Coluna com largura ajustável (col.resize = chave onde a largura fica guardada neste navegador): arrastar a alça
  // na borda direita do cabeçalho alarga ou estreita só essa coluna; dois cliques na alça voltam ao tamanho padrão.
  const sizeCol = columns.find((c) => c.resize);
  const sizeKey = sizeCol ? `controle.colw.${sizeCol.resize}` : null;
  const setWidth = (w) => { if (w) { table.classList.add('namew'); table.style.setProperty('--name-w', `${w}px`); } else { table.classList.remove('namew'); table.style.removeProperty('--name-w'); } placePins(); };
  if (sizeKey) { let w = 0; try { w = Number(localStorage.getItem(sizeKey)) || 0; } catch { /* sem armazenamento: fica no padrão */ } if (w >= 120 && w <= 1400) { table.classList.add('namew'); table.style.setProperty('--name-w', `${w}px`); } }
  const grip = (th) => {
    const g = h('span', { class: 'col-grip', role: 'separator', 'aria-orientation': 'vertical', title: 'Arraste para alargar ou estreitar esta coluna. Dois cliques voltam ao tamanho padrão.' });
    let start = null;
    g.addEventListener('click', (e) => e.stopPropagation());
    g.addEventListener('dblclick', (e) => { e.stopPropagation(); setWidth(0); try { localStorage.removeItem(sizeKey); } catch { /* nada a apagar */ } });
    g.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); const cell = table.querySelector('tbody td.name') || th; const cs = getComputedStyle(cell); start = { x: e.clientX, w: cell.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), now: 0 }; g.setPointerCapture(e.pointerId); g.classList.add('on'); wrap.dataset.editing = '1'; });
    g.addEventListener('pointermove', (e) => { if (!start) return; start.now = Math.round(Math.max(120, Math.min(1400, start.w + e.clientX - start.x))); setWidth(start.now); });
    const end = () => { if (!start) return; if (start.now) { try { localStorage.setItem(sizeKey, String(start.now)); } catch { /* vale só nesta tela */ } } start = null; g.classList.remove('on'); delete wrap.dataset.editing; };
    g.addEventListener('pointerup', end); g.addEventListener('pointercancel', end);
    return g;
  };
  function draw() {
    clear(table);
    const head = h('tr');
    let list = rows.slice();
    if (state && state.key) {
      const col = columns.find((c) => c.key === state.key);
      if (col) {
        const dir = state.dir === 'asc' ? 1 : -1;
        list.sort((a, b) => {
          const x = sortVal(col, a); const y = sortVal(col, b);
          const nx = x === null || x === undefined || x === ''; const ny = y === null || y === undefined || y === '';
          if (nx && ny) return 0; if (nx) return 1; if (ny) return -1; // vazios sempre no fim
          if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir;
          return String(x).localeCompare(String(y), 'pt-BR', { numeric: true }) * dir;
        });
      }
    }
    if (select) {
      const ids = list.map((r) => select.id(r)).filter(Boolean);
      const all = ids.length > 0 && ids.every((id) => select.selected.has(id));
      const box = h('input', { type: 'checkbox', checked: all, 'aria-label': 'Selecionar todas', title: 'Selecionar todas as linhas da lista',
        onchange: (e) => { for (const id of ids) { if (e.target.checked) select.selected.add(id); else select.selected.delete(id); } draw(); select.onChange(); } });
      box.indeterminate = !all && ids.some((id) => select.selected.has(id));
      head.append(h('th', { class: 'sel pin', scope: 'col' }, box));
    }
    columns.forEach((col, ci) => {
      const sortable = col.sortable !== false;
      const active = state && state.key === col.key;
      const th = h('th', { class: `${col.align === 'l' ? 'l' : ''}${sortable ? ' sortable' : ''}${col.pin ? ' pin' : ''}${ci === lastPin ? ' pin-last' : ''}${col.pinRight ? ' pin-r' : ''}`, title: col.title || null, scope: 'col',
        'aria-sort': active ? (state.dir === 'asc' ? 'ascending' : 'descending') : null,
        onclick: sortable && state ? () => { Object.assign(state, active ? { dir: state.dir === 'asc' ? 'desc' : 'asc' } : { key: col.key, dir: col.align === 'l' ? 'asc' : 'desc' }); draw(); } : null },
        col.label, sortable && h('span', { class: 'arrow' }, active ? (state.dir === 'asc' ? ' ↑' : ' ↓') : ''));
      if (col.resize) th.append(grip(th));
      head.append(th);
    });
    table.append(h('thead', null, head));
    const span = columns.length + (select ? 1 : 0);
    const body = h('tbody');
    if (!list.length) body.append(h('tr', null, h('td', { colSpan: span, class: 'l' }, h('div', { class: 'empty' }, emptyText))));
    for (const r of list) {
      const id = select ? select.id(r) : null;
      const tr = h('tr', { class: `${onRowClick ? 'clickable' : ''} ${rowClass ? rowClass(r) || '' : ''}${id && select.selected.has(id) ? ' selected' : ''}`, onclick: onRowClick ? (e) => { if (!e.target.closest('button, a, input, label')) onRowClick(r); } : null,
        tabIndex: onRowClick ? 0 : null, onkeydown: onRowClick ? (e) => { if (e.key === 'Enter' && e.target === tr) onRowClick(r); } : null });
      if (select) {
        tr.append(h('td', { class: 'sel pin' }, id ? h('input', { type: 'checkbox', checked: select.selected.has(id), 'aria-label': 'Selecionar',
          onchange: (e) => { if (e.target.checked) select.selected.add(id); else select.selected.delete(id); tr.classList.toggle('selected', e.target.checked); const hb = table.querySelector('thead .sel input'); if (hb) { const ids = list.map((x) => select.id(x)).filter(Boolean); const n = ids.filter((x) => select.selected.has(x)).length; hb.checked = n === ids.length; hb.indeterminate = n > 0 && n < ids.length; } select.onChange(); } }) : null));
      }
      columns.forEach((col, ci) => {
        const v = col.render ? col.render(r) : r[col.key];
        tr.append(h('td', { class: `${col.align === 'l' ? 'l' : 'num'} ${col.class || ''}${col.pin ? ' pin' : ''}${ci === lastPin ? ' pin-last' : ''}${col.pinRight ? ' pin-r' : ''}` }, v ?? '—'));
      });
      body.append(tr);
    }
    table.append(body);
    if (total && list.length) {
      const tr = h('tr');
      if (select) tr.append(h('td', { class: 'sel pin' }));
      columns.forEach((col, i) => tr.append(h('td', { class: `${col.align === 'l' ? 'l' : 'num'}${col.pin ? ' pin' : ''}${i === lastPin ? ' pin-last' : ''}${col.pinRight ? ' pin-r' : ''}` }, col.total ? col.total(total) : (i === 0 ? `Total (${list.length})` : ''))));
      table.append(h('tfoot', null, tr));
    }
    if (lastPin >= 0 || select) requestAnimationFrame(placePins);
  }
  draw();
  if (lastPin >= 0 || select) { const ro = new ResizeObserver(() => placePins()); ro.observe(table); }
  return wrap;
}

export function modal({ title, body, actions, wide = false }) {
  return new Promise((resolve) => {
    const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    const foot = h('footer');
    for (const a of actions) foot.append(h('button', { class: `btn ${a.class || ''}`, onclick: async () => { if (!a.onclick) { close(a.value); return; } const v = await a.onclick(); if (v !== false) close(v); } }, a.label));
    const box = h('div', { class: wide ? 'modal wide' : 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, h('header', null, h('h2', null, title)), h('div', { class: 'body' }, body), foot);
    const back = h('div', { class: 'modal-back', onmousedown: (e) => { if (e.target === back) close(null); } }, box);
    document.body.append(back);
    document.addEventListener('keydown', onKey);
    if (!wide && box.scrollWidth > box.clientWidth + 1) box.classList.add('wide'); // conteúdo mais largo que a janela: alarga em vez de cortar
    const first = box.querySelector('input, select, textarea, button');
    if (first) first.focus();
  });
}
export const confirmDialog = (title, text, okLabel = 'Confirmar', danger = false) => modal({
  title, body: h('p', { style: { margin: 0 } }, text),
  actions: [{ label: 'Cancelar', value: false, class: 'ghost' }, { label: okLabel, value: true, class: danger ? 'danger' : 'primary' }],
});

export function tabs(items, current, onChange) {
  const el = h('div', { class: 'tabs', role: 'tablist' });
  for (const it of items) el.append(h('button', { role: 'tab', 'aria-selected': String(it.id === current), onclick: () => onChange(it.id) }, it.label));
  // faixa de abas que rola de lado (celular): deixa a aba ativa à vista
  requestAnimationFrame(() => { const on = el.querySelector('[aria-selected="true"]'); if (on && el.scrollWidth > el.clientWidth) el.scrollLeft = Math.max(0, on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2); });
  return el;
}

export function field(label, input, hint) { return h('label', { class: 'field' }, label, input, hint && h('span', { class: 'hint' }, hint)); }
export function downloadLink(href, label = 'Exportar CSV') { return h('a', { class: 'btn sm', href, download: '' }, label); }
