// Ilustrações do painel (SVG desenhado aqui, sem imagens externas). As cores vêm dos tokens do visual escolhido,
// então cada ilustração acompanha o visual: ver ".illo" em app.css.
const svg = (inner, w = 240, hgt = 180) => {
  const t = document.createElement('template');
  t.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${hgt}" class="illo" aria-hidden="true" fill="none">${inner}</svg>`;
  return t.content.firstChild;
};
const spark = (x, y, s = 1, fill = 'var(--il-a)') => `<path transform="translate(${x} ${y}) scale(${s})" d="M0-9l2.4 6.6L9 0 2.4 2.4 0 9l-2.4-6.6L-9 0l6.6-2.4z" fill="${fill}"/>`;

/** Painel crescendo: janela com colunas, linha subindo e uma moeda. */
export const illoGrowth = () => svg(`
  <ellipse cx="122" cy="158" rx="92" ry="11" fill="var(--il-shadow)"/>
  <rect x="30" y="26" width="176" height="118" rx="14" fill="var(--il-card)" stroke="var(--il-line)" stroke-width="1.5"/>
  <circle cx="46" cy="41" r="3.2" fill="var(--il-soft)"/><circle cx="57" cy="41" r="3.2" fill="var(--il-soft)"/><circle cx="68" cy="41" r="3.2" fill="var(--il-soft)"/>
  <path d="M30 54h176" stroke="var(--il-line)" stroke-width="1.5"/>
  <rect x="50" y="104" width="15" height="26" rx="4" fill="var(--il-soft)"/>
  <rect x="73" y="92" width="15" height="38" rx="4" fill="var(--il-soft)"/>
  <rect x="96" y="99" width="15" height="31" rx="4" fill="var(--il-soft)"/>
  <rect x="119" y="80" width="15" height="50" rx="4" fill="var(--il-a2)"/>
  <rect x="142" y="68" width="15" height="62" rx="4" fill="var(--il-a)"/>
  <path d="M48 96l32-14 24 8 24-22 44-20" stroke="var(--il-ink)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="172" cy="48" r="6" fill="var(--il-a)" stroke="var(--il-card)" stroke-width="3"/>
  <circle cx="200" cy="118" r="21" fill="var(--il-coin)"/><circle cx="200" cy="118" r="15" stroke="var(--il-card)" stroke-width="2" opacity=".7"/>
  <path d="M204.5 111.5c-1-1.7-2.7-2.5-4.8-2.5-2.8 0-4.7 1.5-4.7 3.8 0 5.2 10 2.3 10 7.5 0 2.3-2 3.7-4.9 3.7-2.3 0-4.2-.9-5.2-2.6M200 105.5v25" stroke="var(--il-card)" stroke-width="2.4" stroke-linecap="round"/>
  ${spark(22, 66, 1)}${spark(216, 40, .7, 'var(--il-coin)')}${spark(36, 150, .55, 'var(--il-soft)')}`);

/** Tudo em ordem: escudo com "check" e brilhos. */
export const illoAllClear = () => svg(`
  <ellipse cx="120" cy="160" rx="70" ry="9" fill="var(--il-shadow)"/>
  <circle cx="120" cy="88" r="62" fill="var(--il-soft)" opacity=".5"/>
  <path d="M120 30l46 18v34c0 30-19 53-46 64-27-11-46-34-46-64V48z" fill="var(--il-card)" stroke="var(--il-line)" stroke-width="1.5"/>
  <path d="M120 42l34 13v27c0 23-14 41-34 50-20-9-34-27-34-50V55z" fill="var(--il-a)"/>
  <path d="M103 86l12 12 24-26" stroke="var(--il-card)" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
  ${spark(58, 52, 1)}${spark(190, 70, .8, 'var(--il-coin)')}${spark(182, 128, .55, 'var(--il-soft)')}${spark(50, 120, .6, 'var(--il-soft)')}`);

/** Nada por aqui: caixa aberta com uma lupa. */
export const illoEmpty = () => svg(`
  <ellipse cx="116" cy="158" rx="78" ry="9" fill="var(--il-shadow)"/>
  <path d="M52 78l64-22 64 22v54l-64 24-64-24z" fill="var(--il-card)" stroke="var(--il-line)" stroke-width="1.5" stroke-linejoin="round"/>
  <path d="M52 78l64 24 64-24M116 102v54" stroke="var(--il-line)" stroke-width="1.5" stroke-linejoin="round"/>
  <path d="M52 78L34 58l64-20 18 18zM180 78l18-20-64-20-18 18z" fill="var(--il-soft)" stroke="var(--il-line)" stroke-width="1.5" stroke-linejoin="round"/>
  <path d="M84 121l14-9 10 5 12-11" stroke="var(--il-a2)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="1 6"/>
  <circle cx="176" cy="42" r="19" fill="var(--il-card)" stroke="var(--il-a)" stroke-width="4"/>
  <path d="M190 56l14 14" stroke="var(--il-a)" stroke-width="5" stroke-linecap="round"/>
  ${spark(40, 34, .8)}${spark(214, 108, .6, 'var(--il-coin)')}`);

/** Selecione para analisar: lista com caixas marcadas e uma lente com gráfico. */
export const illoSelect = () => svg(`
  <ellipse cx="120" cy="160" rx="84" ry="9" fill="var(--il-shadow)"/>
  <rect x="28" y="30" width="150" height="112" rx="13" fill="var(--il-card)" stroke="var(--il-line)" stroke-width="1.5"/>
  <rect x="42" y="46" width="14" height="14" rx="4" fill="var(--il-a)"/><path d="M45.5 53l2.6 2.6 5-5.2" stroke="var(--il-card)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  <rect x="64" y="49" width="74" height="8" rx="4" fill="var(--il-soft)"/><rect x="146" y="49" width="20" height="8" rx="4" fill="var(--il-a2)"/>
  <rect x="42" y="72" width="14" height="14" rx="4" fill="var(--il-a)"/><path d="M45.5 79l2.6 2.6 5-5.2" stroke="var(--il-card)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  <rect x="64" y="75" width="58" height="8" rx="4" fill="var(--il-soft)"/><rect x="146" y="75" width="20" height="8" rx="4" fill="var(--il-a2)"/>
  <rect x="42" y="98" width="14" height="14" rx="4" stroke="var(--il-line)" stroke-width="1.5"/>
  <rect x="64" y="101" width="68" height="8" rx="4" fill="var(--il-soft)"/><rect x="146" y="101" width="20" height="8" rx="4" fill="var(--il-soft)"/>
  <circle cx="176" cy="104" r="36" fill="var(--il-card)" stroke="var(--il-a)" stroke-width="4"/>
  <path d="M156 114l11-12 9 6 15-18" stroke="var(--il-ink)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="191" cy="90" r="4.5" fill="var(--il-a)" stroke="var(--il-card)" stroke-width="2"/>
  <path d="M202 130l18 18" stroke="var(--il-a)" stroke-width="7" stroke-linecap="round"/>
  ${spark(206, 44, .8, 'var(--il-coin)')}${spark(18, 120, .6)}`);

/** Vigia ligado: radar com escudo no centro. */
export const illoRadar = () => svg(`
  <ellipse cx="120" cy="162" rx="74" ry="8" fill="var(--il-shadow)"/>
  <circle cx="120" cy="88" r="66" stroke="var(--il-line)" stroke-width="1.5"/><circle cx="120" cy="88" r="46" stroke="var(--il-line)" stroke-width="1.5"/><circle cx="120" cy="88" r="26" fill="var(--il-soft)" opacity=".6"/>
  <path d="M120 88L166 42A66 66 0 0 1 186 88z" fill="var(--il-a)" opacity=".28"/>
  <path d="M120 88L166 42" stroke="var(--il-a)" stroke-width="2.4" stroke-linecap="round"/>
  <path d="M120 66l17 7v13c0 11-7 20-17 24-10-4-17-13-17-24V73z" fill="var(--il-a)"/>
  <path d="M113 87l5 5 9-10" stroke="var(--il-card)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="160" cy="64" r="5" fill="var(--il-coin)"/><circle cx="78" cy="118" r="4" fill="var(--il-a2)"/><circle cx="92" cy="50" r="3.5" fill="var(--il-a2)"/>
  ${spark(206, 120, .7, 'var(--il-coin)')}${spark(32, 60, .7)}`);
