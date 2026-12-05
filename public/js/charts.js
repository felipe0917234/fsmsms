// Gráficos em SVG puro (sem biblioteca): linha/área, colunas com base zero, funil, ranking em barras,
// participação, faixa de horas e sparkline.
// Regras seguidas: um eixo só, marcas finas (linha 2px, coluna <= 24px com ponta arredondada 4px), área como
// lavado suave, grade em fio contínuo, legenda para 2+ séries, tooltip com todas as séries, texto sempre em tinta neutra.
import { h, clear } from './ui.js';

const NS = 'http://www.w3.org/2000/svg';
function s(tag, attrs, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v);
  for (const k of kids) if (k !== null && k !== undefined) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}
let uid = 0;

const tip = () => document.getElementById('tooltip');
export function showTip(x, y, title, rows) {
  const t = tip();
  clear(t);
  if (title) t.append(h('div', { class: 'tt-title' }, title));
  for (const r of rows) {
    t.append(h('div', { class: 'tt-row' },
      h('span', { class: 'k' }, r.color && h('i', { style: { background: r.color } }), r.name),
      h('b', null, r.value)));
  }
  t.hidden = false;
  const w = t.offsetWidth; const hh = t.offsetHeight;
  let left = x + 14; let top = y - hh - 10;
  if (left + w > window.innerWidth - 8) left = x - w - 14;
  if (left < 8) left = 8;
  if (top < 8) top = y + 16;
  t.style.left = `${left}px`; t.style.top = `${top}px`;
}
export function hideTip() { tip().hidden = true; }
// ---- toque (celular): não existe "passar o mouse". Um toque mostra o valor; tocar fora ou rolar a página esconde. ----
const isTouch = (e) => e.pointerType === 'touch' || e.pointerType === 'pen';
let touchOff = null; // como esconder o que o último toque abriu
const dropTouch = () => { if (touchOff) { const f = touchOff; touchOff = null; f(); } };
document.addEventListener('pointerdown', (e) => { if (touchOff && !(e.target.closest && e.target.closest('[data-tiphit]'))) dropTouch(); }, true);
window.addEventListener('scroll', dropTouch, { passive: true, capture: true });
/** Liga mouse e toque num alvo: `on(e)` mostra, `off()` esconde. */
function hover(el, on, off) {
  el.setAttribute('data-tiphit', '');
  el.addEventListener('pointermove', (e) => { if (!isTouch(e)) on(e); });
  el.addEventListener('pointerleave', (e) => { if (!isTouch(e)) off(); });
  el.addEventListener('pointerdown', (e) => { if (!isTouch(e)) return; dropTouch(); on(e); touchOff = off; });
}

/** Tooltip simples num elemento qualquer (barras de ranking, células, segmentos). */
function tipOn(el, title, rows) {
  hover(el, (e) => showTip(e.clientX, e.clientY, title, typeof rows === 'function' ? rows() : rows), hideTip);
  el.addEventListener('focus', () => { const r = el.getBoundingClientRect(); showTip(r.left + r.width / 2, r.top, title, typeof rows === 'function' ? rows() : rows); });
  el.addEventListener('blur', hideTip);
}

/** Escala "redonda": devolve mínimo, máximo e marcas limpas. */
export function niceScale(min, max, count = 4) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) { min = 0; max = 1; }
  if (min > 0) min = 0;
  if (max < 0) max = 0;
  if (max === min) max = min + 1;
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step; const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.abs(v) < step / 1e6 ? 0 : v);
  return { min: lo, max: hi, ticks };
}

function mount(container, height, draw) {
  container.classList.add('chart');
  let raf = 0;
  const render = () => { const w = container.clientWidth; if (w > 0) draw(w, height); };
  const ro = new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(render); });
  ro.observe(container);
  render();
  return { destroy: () => { ro.disconnect(); hideTip(); } };
}

function xLabels(svg, labels, xAt, y, width, fmt, ticks) {
  const maxLabels = Math.max(2, Math.floor(width / 64));
  if (ticks) { for (const i of ticks(maxLabels)) if (i >= 0 && i < labels.length) svg.append(s('text', { x: xAt(i), y, 'text-anchor': 'middle' }, fmt(labels[i]))); return; }
  const step = Math.max(1, Math.ceil(labels.length / maxLabels));
  for (let i = 0; i < labels.length; i += step) {
    // evita que o último rótulo encoste no anterior
    if (i + step >= labels.length && i !== labels.length - 1 && labels.length - 1 - i < step / 2) continue;
    svg.append(s('text', { x: xAt(i), y, 'text-anchor': 'middle' }, fmt(labels[i])));
  }
}

/** Curva suave que nunca passa do ponto (monótona): não inventa picos nem vales entre dois dias. */
function smoothPath(pts) {
  const n = pts.length;
  if (n < 3) return pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const dx = []; const m = []; const t = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1][0] - pts[i][0]; m[i] = dx[i] ? (pts[i + 1][1] - pts[i][1]) / dx[i] : 0; }
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i]; const b = t[i + 1] / m[i]; const q = a * a + b * b;
    if (q > 9) { const tau = 3 / Math.sqrt(q); t[i] = tau * a * m[i]; t[i + 1] = tau * b * m[i]; }
  }
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const k = dx[i] / 3;
    d += ` C${(pts[i][0] + k).toFixed(1)},${(pts[i][1] + t[i] * k).toFixed(1)} ${(pts[i + 1][0] - k).toFixed(1)},${(pts[i + 1][1] - t[i + 1] * k).toFixed(1)} ${pts[i + 1][0].toFixed(1)},${pts[i + 1][1].toFixed(1)}`;
  }
  return d;
}

/**
 * Linhas (uma ou mais séries, MESMA unidade — um eixo só).
 * opts: { labels, series:[{name,color,values}], format, xFormat, height, extra:(i)=>[{name,value}],
 *         area (lavado sob a linha; padrão: até 2 séries), smooth (padrão: sim), axis (padrão: sim),
 *         gaps (valor vazio = linha interrompida, em vez de zero), vlines:[{i,color}] (marcas verticais tracejadas),
 *         xTicks:(maxRótulos)=>[índices] (quais pontos do eixo X ganham rótulo; padrão: espaçados por igual) }
 */
export function lineChart(container, opts) {
  const { labels, series, format = String, xFormat = String, height = 250, extra, smooth = true, axis = true, gaps = false, vlines = [], xTicks } = opts;
  const area = !gaps && (opts.area ?? series.length <= 2);
  const ok = (v) => Number.isFinite(v);
  const id = `g${++uid}`;
  return mount(container, height, (W, H) => {
    clear(container);
    const padL = axis ? 56 : 6; const padR = 14; const padT = 10; const padB = axis ? 24 : 8;
    const all = series.flatMap((x) => x.values).filter((v) => Number.isFinite(v));
    const sc = niceScale(Math.min(0, ...all), Math.max(0, ...all, 1e-9));
    const iw = W - padL - padR; const ih = H - padT - padB;
    const n = labels.length;
    const xAt = (i) => padL + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
    const yAt = (v) => padT + ih - ((v - sc.min) / (sc.max - sc.min)) * ih;
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', tabindex: 0,
      'aria-label': `Gráfico de linhas: ${series.map((x) => x.name).join(', ')}. Use as setas para percorrer os pontos; a tabela traz os mesmos números.` });
    const defs = s('defs');
    svg.append(defs);
    if (axis) {
      for (const t of sc.ticks) {
        svg.append(s('line', { class: t === 0 ? 'baseline' : 'gridline', x1: padL, x2: W - padR, y1: yAt(t), y2: yAt(t) }));
        svg.append(s('text', { x: padL - 8, y: yAt(t) + 4, 'text-anchor': 'end' }, format(t, true)));
      }
      xLabels(svg, labels, xAt, H - 6, iw, xFormat, xTicks);
    } else if (sc.min < 0) svg.append(s('line', { class: 'baseline', x1: padL, x2: W - padR, y1: yAt(0), y2: yAt(0) }));
    for (const v of vlines) if (v.i >= 0 && v.i < n) svg.append(s('line', { x1: xAt(v.i), x2: xAt(v.i), y1: padT, y2: padT + ih, stroke: v.color, 'stroke-width': 1.5, 'stroke-dasharray': '5 4', opacity: 0.85 }));
    series.forEach((sr, k) => {
      if (gaps) {
        // trechos contínuos: onde o valor some (ex.: o vídeo acabou), a linha para
        let run = []; let lastPt = null;
        const flush = () => {
          if (run.length > 1) svg.append(s('path', { d: smooth ? smoothPath(run) : run.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' '), fill: 'none', stroke: sr.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
          run = [];
        };
        sr.values.forEach((v, i) => { if (ok(v)) { lastPt = [xAt(i), yAt(v)]; run.push(lastPt); } else flush(); });
        flush();
        if (lastPt) svg.append(s('circle', { cx: lastPt[0], cy: lastPt[1], r: 4, fill: sr.color, stroke: 'var(--surface)', 'stroke-width': 2 }));
        return;
      }
      const pts = sr.values.map((v, i) => [xAt(i), yAt(Number.isFinite(v) ? v : 0)]);
      const line = smooth ? smoothPath(pts) : pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
      if (area && n > 1) {
        // lavado: a cor da série a ~18% junto da linha, sumindo até a base
        const g = s('linearGradient', { id: `${id}-${k}`, x1: 0, y1: 0, x2: 0, y2: 1 }, s('stop', { offset: '0%', 'stop-color': sr.color, 'stop-opacity': series.length === 1 ? 0.26 : 0.16 }), s('stop', { offset: '100%', 'stop-color': sr.color, 'stop-opacity': 0 }));
        defs.append(g);
        svg.append(s('path', { d: `${line} L${pts[n - 1][0].toFixed(1)},${yAt(0)} L${pts[0][0].toFixed(1)},${yAt(0)} Z`, fill: `url(#${id}-${k})` }));
      }
      if (n > 1) svg.append(s('path', { d: line, fill: 'none', stroke: sr.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      const last = pts[n - 1];
      if (last) svg.append(s('circle', { cx: last[0], cy: last[1], r: 4, fill: sr.color, stroke: 'var(--surface)', 'stroke-width': 2 }));
    });
    // camada de interação: a mira encontra o X; um tooltip lista todas as séries
    const cross = s('line', { class: 'cross', y1: padT, y2: padT + ih, visibility: 'hidden' });
    const dots = series.map((sr) => s('circle', { r: 4.5, fill: sr.color, stroke: 'var(--surface)', 'stroke-width': 2, visibility: 'hidden' }));
    svg.append(cross, ...dots);
    let cur = -1;
    const show = (i, clientX, clientY) => {
      cur = i;
      cross.setAttribute('x1', xAt(i)); cross.setAttribute('x2', xAt(i)); cross.setAttribute('visibility', 'visible');
      series.forEach((sr, k) => { const has = !gaps || ok(sr.values[i]); dots[k].setAttribute('cx', xAt(i)); dots[k].setAttribute('cy', yAt(has ? sr.values[i] || 0 : 0)); dots[k].setAttribute('visibility', has ? 'visible' : 'hidden'); });
      const rows = series.map((sr) => ({ name: sr.name, color: sr.color, value: gaps && !ok(sr.values[i]) ? '—' : format(sr.values[i]) }));
      if (extra) rows.push(...extra(i));
      showTip(clientX, clientY, xFormat(labels[i], true), rows);
    };
    const hide = () => { cur = -1; cross.setAttribute('visibility', 'hidden'); dots.forEach((d) => d.setAttribute('visibility', 'hidden')); hideTip(); };
    const hit = s('rect', { x: padL - 6, y: padT, width: iw + 12, height: ih + padB, fill: 'transparent' });
    hover(hit, (e) => {
      const r = svg.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * W;
      const i = n <= 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((x - padL) / iw) * (n - 1))));
      show(i, e.clientX, e.clientY);
    }, hide);
    svg.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const i = Math.max(0, Math.min(n - 1, (cur < 0 ? n - 1 : cur) + (e.key === 'ArrowRight' ? 1 : -1)));
      const r = svg.getBoundingClientRect();
      show(i, r.left + (xAt(i) / W) * r.width, r.top + padT + 20);
    });
    svg.addEventListener('blur', hide);
    svg.append(hit);
    container.append(svg);
  });
}

function roundedBar(x, y0, y1, w, r) {
  // y0 = base (reta), y1 = ponta do dado (arredondada)
  const up = y1 < y0; const hgt = Math.abs(y1 - y0); const rr = Math.min(r, hgt, w / 2);
  if (hgt < 0.5) return `M${x},${y0} h${w} v${up ? -1 : 1} h${-w} Z`;
  return up
    ? `M${x},${y0} V${y1 + rr} Q${x},${y1} ${x + rr},${y1} H${x + w - rr} Q${x + w},${y1} ${x + w},${y1 + rr} V${y0} Z`
    : `M${x},${y0} V${y1 - rr} Q${x},${y1} ${x + rr},${y1} H${x + w - rr} Q${x + w},${y1} ${x + w},${y1 - rr} V${y0} Z`;
}

/**
 * Colunas a partir da linha zero (valores negativos descem).
 * opts: { labels, values, format, xFormat, height, color:(v)=>css, name, extra:(i)=>rows }
 */
export function columnChart(container, opts) {
  const { labels, values, format = String, xFormat = String, height = 220, color = () => 'var(--s1)', name = 'Valor', extra } = opts;
  return mount(container, height, (W, H) => {
    clear(container);
    const padL = 56; const padR = 10; const padT = 10; const padB = 24;
    const sc = niceScale(Math.min(0, ...values), Math.max(0, ...values, 1e-9));
    const iw = W - padL - padR; const ih = H - padT - padB;
    const n = labels.length; const band = iw / Math.max(1, n);
    const bw = Math.max(2, Math.min(24, band - 2)); // 2px de respiro entre colunas vizinhas
    const xAt = (i) => padL + band * i + band / 2;
    const yAt = (v) => padT + ih - ((v - sc.min) / (sc.max - sc.min)) * ih;
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': `Gráfico de colunas: ${name}. A tabela traz os mesmos números.` });
    for (const t of sc.ticks) {
      if (t !== 0) svg.append(s('line', { class: 'gridline', x1: padL, x2: W - padR, y1: yAt(t), y2: yAt(t) }));
      svg.append(s('text', { x: padL - 8, y: yAt(t) + 4, 'text-anchor': 'end' }, format(t, true)));
    }
    xLabels(svg, labels, xAt, H - 6, iw, xFormat);
    values.forEach((v, i) => {
      const bar = s('path', { d: roundedBar(xAt(i) - bw / 2, yAt(0), yAt(v || 0), bw, 4), fill: color(v, i) });
      const hit = s('rect', { x: padL + band * i, y: padT, width: band, height: ih, fill: 'transparent', tabindex: 0, 'aria-label': `${xFormat(labels[i], true)}: ${format(v)}` });
      const on = (x, y) => { bar.setAttribute('opacity', 0.78); showTip(x, y, xFormat(labels[i], true), [{ name, color: color(v, i), value: format(v) }, ...(extra ? extra(i) : [])]); };
      const off = () => { bar.removeAttribute('opacity'); hideTip(); };
      hover(hit, (e) => on(e.clientX, e.clientY), off);
      hit.addEventListener('focus', () => { const r = hit.getBoundingClientRect(); on(r.left + r.width / 2, r.top + 20); });
      hit.addEventListener('blur', off);
      svg.append(bar, hit);
    });
    svg.append(s('line', { class: 'baseline', x1: padL, x2: W - padR, y1: yAt(0), y2: yAt(0) }));
    container.append(svg);
  });
}

/** Funil em barras horizontais (mesma cor: é uma série só), com a passagem de uma etapa para a outra. */
export function funnel(steps, fmt, { unit = 'dos cliques' } = {}) {
  const max = Math.max(1, ...steps.map((x) => x.value));
  const el = h('div', { class: 'funnel' });
  const first = steps[0] ? steps[0].value : 0;
  steps.forEach((st, i) => {
    const prev = i > 0 ? steps[i - 1].value : null;
    const share = i > 0 && first ? st.value / first : null;
    const pass = prev ? st.value / prev : null;
    if (pass !== null && pass <= 1) el.append(h('div', { class: 'frow', style: { padding: 0 } }, h('span'), h('div', { class: 'drop' }, '↓ ', h('b', null, `${(pass * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`), ' passam'), h('span')));
    const title = prev ? `${((st.value / prev) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% da etapa anterior (${steps[i - 1].step})` : null;
    el.append(h('div', { class: 'frow', title },
      h('span', null, st.step),
      h('div', { class: 'track' }, h('div', { class: 'fill', style: { width: `${Math.max(0.5, (st.value / max) * 100)}%` } })),
      h('span', { class: 'num nowrap' }, h('b', null, fmt(st.value)), share !== null && h('span', { class: 'rate' }, `  ${(share * 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}% ${unit}`))));
  });
  return el;
}

/** Sparkline: tendência em tom neutro, último ponto no destaque. */
export function sparkline(values, { width = 84, height = 26 } = {}) {
  const v = values.filter((x) => Number.isFinite(x));
  if (v.length < 2) return h('span');
  const min = Math.min(...v); const max = Math.max(...v); const span = max - min || 1;
  const pts = v.map((x, i) => [2 + (i / (v.length - 1)) * (width - 6), 3 + (1 - (x - min) / span) * (height - 6)]);
  const svg = s('svg', { viewBox: `0 0 ${width} ${height}`, width, height, class: 'spark', 'aria-hidden': 'true' });
  svg.append(s('path', { d: smoothPath(pts), fill: 'none', stroke: 'var(--deemph)', 'stroke-width': 1.6, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  const last = pts[pts.length - 1];
  svg.append(s('circle', { cx: last[0], cy: last[1], r: 2.8, fill: 'var(--accent)' }));
  return svg;
}

export function meter(value, max, kind = '') {
  const p = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return h('div', { class: `meter ${kind}`, role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(p * 100) }, h('i', { style: { width: `${p * 100}%` } }));
}

export function legend(items, box = false) {
  return h('div', { class: 'legend' }, items.map((it) => h('span', { class: 'key' }, h('span', { class: `swatch${box ? ' box' : ''}`, style: { background: it.color } }), it.name)));
}

/**
 * Ranking em barras horizontais: um nome, uma barra, um valor. Uma série só → uma cor só.
 * items: [{ label, value, sub (texto ao lado do valor), tip:[{name,value}], color }]
 */
export function barList(items, { format = String, max, onClick } = {}) {
  const top = max ?? Math.max(1e-9, ...items.map((x) => Math.abs(x.value) || 0));
  const el = h('div', { class: 'barlist' });
  for (const it of items) {
    const row = h('div', { class: 'bl', tabIndex: 0, style: onClick ? { cursor: 'pointer' } : null, onclick: onClick ? () => onClick(it) : null },
      h('span', { class: 'n', title: it.label }, it.label),
      h('span', { class: 'v' }, format(it.value), it.sub ? h('small', null, it.sub) : null),
      h('div', { class: 't' }, h('i', { style: { width: `${Math.max(0, Math.min(100, ((Math.abs(it.value) || 0) / top) * 100))}%`, background: it.color || null } })));
    tipOn(row, it.label, it.tip || [{ name: 'Valor', value: format(it.value) }]);
    el.append(row);
  }
  return el;
}

/** Participação no todo: uma barra empilhada (com respiro entre os trechos) e a legenda com os números. */
export function shareBar(parts, { format = String } = {}) {
  const total = parts.reduce((a, p) => a + Math.max(0, p.value || 0), 0) || 1;
  const bar = h('div', { class: 'sharebar', role: 'img', 'aria-label': parts.map((p) => `${p.label}: ${Math.round((p.value / total) * 100)}%`).join(', ') });
  for (const p of parts) {
    if (!(p.value > 0)) continue;
    const seg = h('i', { style: { width: `${(p.value / total) * 100}%`, background: p.color }, tabIndex: 0 });
    tipOn(seg, p.label, [{ name: 'Valor', value: format(p.value) }, { name: 'Parte do total', value: `${((p.value / total) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%` }]);
    bar.append(seg);
  }
  return h('div', { style: { display: 'grid', gap: '10px' } }, bar,
    h('div', { class: 'legend' }, parts.filter((p) => p.value > 0).map((p) => h('span', { class: 'key' }, h('span', { class: 'swatch box', style: { background: p.color } }), `${p.label} · ${Math.round((p.value / total) * 100)}%`))));
}

/**
 * Faixa das 24 horas: quanto mais forte a cor, maior o valor (uma cor só, do claro ao escuro).
 * values: 24 números; tips:(hora)=>[{name,value}]
 */
export function heatStrip(values, { tips, color = 'var(--s1)' } = {}) {
  const max = Math.max(1e-9, ...values.map((v) => v || 0));
  const grid = h('div', { class: 'heat', role: 'img', 'aria-label': 'Intensidade por hora do dia' });
  values.forEach((v, hour) => {
    const share = (v || 0) / max;
    const cell = h('i', { tabIndex: 0, style: { background: v > 0 ? `color-mix(in oklab, ${color} ${Math.round(14 + share * 86)}%, var(--surface-2))` : null } });
    tipOn(cell, `${String(hour).padStart(2, '0')}h às ${String(hour).padStart(2, '0')}h59`, tips ? () => tips(hour) : [{ name: 'Valor', value: String(v) }]);
    grid.append(cell);
  });
  return h('div', null, grid, h('div', { class: 'heat-x' }, values.map((_, i) => h('span', null, i % 3 === 0 ? `${i}h` : ''))));
}
