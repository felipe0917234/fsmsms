import { h } from '../ui.js';
import { render as checkout } from './live.js';
import { render as page } from './live-page.js';
import { render as backredirect } from './live-backredirect.js';
let selected = 'checkout';
try { const saved = sessionStorage.getItem('dtc-live-view'); selected = ['page', 'backredirect'].includes(saved) ? saved : 'checkout'; } catch { /* navegação privada */ }

export async function render(root, ctx) {
  root.append(h('div', { class: 'row live-switch' },
    h('div', { class: 'seg', role: 'group', 'aria-label': 'Visualização ao vivo' },
      ...[['page', 'Página'], ['checkout', 'Checkout'], ['backredirect', 'Backredirect']].map(([key, label]) => h('button', {
        'aria-pressed': String(selected === key), onclick: () => {
          if (selected === key) return;
          selected = key;
          try { sessionStorage.setItem('dtc-live-view', key); } catch { /* opcional */ }
          ctx.refresh();
        },
      }, label))),
    h('span', { class: 'small muted' }, selected === 'page' ? 'Presença nas páginas com o script instalado' : selected === 'backredirect' ? 'Entradas na recuperação e vendas atribuídas' : 'Eventos do checkout e vendas')));
  return ({ page, checkout, backredirect })[selected](root, ctx);
}
