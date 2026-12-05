import { h, icon } from './ui.js';

/** Controle sempre visível, inclusive nos celulares que escondem a barra nativa. */
export function tableTopScroll(wrap) {
  const table = wrap.querySelector('table');
  const slider = h('input', {
    type: 'range', class: 'table-scroll-slider', min: '0', max: '0', step: '1', value: '0',
    'aria-label': 'Rolar colunas da tabela',
    oninput: (event) => { wrap.scrollLeft = Number(event.target.value); sync(); },
    onkeydown: (event) => {
      const step = { ArrowLeft: -40, ArrowRight: 40, PageUp: -wrap.clientWidth, PageDown: wrap.clientWidth }[event.key];
      if (step === undefined) return;
      event.preventDefault(); wrap.scrollLeft += step; sync();
    },
  });
  const control = h('div', { class: 'table-scroll-top', hidden: true },
    h('span', { class: 'small muted' }, 'Rolar colunas'),
    h('div', { class: 'table-scroll-track' }, icon('left', 14), slider, icon('right', 14)));
  const element = h('div', { class: 'table-scroll' }, control, wrap);
  wrap.tabIndex = 0;
  wrap.setAttribute('role', 'region');
  wrap.setAttribute('aria-label', 'Tabela de campanhas com rolagem');
  function sync() {
    const limit = Math.max(0, wrap.scrollWidth - wrap.clientWidth);
    slider.max = String(limit);
    slider.value = String(Math.max(0, Math.min(limit, wrap.scrollLeft)));
    slider.setAttribute('aria-valuetext', limit ? `${Math.round(Number(slider.value) / limit * 100)}% da rolagem horizontal` : 'Todas as colunas visíveis');
  }
  function resize() {
    if (!wrap.isConnected) return;
    const overflow = wrap.scrollWidth > wrap.clientWidth + 1;
    control.hidden = !overflow; slider.disabled = !overflow;
    const ratio = wrap.scrollWidth ? wrap.clientWidth / wrap.scrollWidth : 1;
    slider.style.setProperty('--scroll-thumb', `${Math.max(36, slider.clientWidth * ratio)}px`);
    sync();
  }
  wrap.addEventListener('scroll', sync, { passive: true });
  const observer = new ResizeObserver(resize);
  observer.observe(wrap); observer.observe(table); observer.observe(slider);
  const frame = requestAnimationFrame(resize);
  return { element, destroy() { cancelAnimationFrame(frame); observer.disconnect(); wrap.removeEventListener('scroll', sync); } };
}
