import { h, badge } from './ui.js';
export function originText(r) {
  if (r.checkout_origin === 'backredirect') return 'Backredirect';
  if (r.checkout_origin === 'page') {
    try { const path = new URL(r.checkout_page).pathname.replace(/\/$/, ''); return path === '/n3ur0t4m1n3' ? 'VSL Neurotamine' : path === '/n3ur0t4m1n3ml02' ? 'VSL Neurotamine ML02' : path === '/c0gn1' ? 'VSL CogniClear' : path === '/pr1m3ml02' ? 'VSL ML02' : 'VSL ML01'; } catch { return 'Página VSL'; }
  }
  return r.checkout_status === 'multiple' ? 'Ver por evento' : 'Não identificada';
}
export function originTitle(r) {
  return r.checkout_method === 'checkout_key'
    ? 'Saída específica desta página vinculada ao evento do RedTrack. Janela de até 7 dias.'
    : r.checkout_method === 'button' ? 'Checkout marcado pelo botão desta página, no mesmo instante da saída.'
    : r.checkout_method === 'clickid' ? 'Última saída observada com o mesmo ID RedTrack, em até 7 dias.'
      : 'Sem vínculo suficiente entre a saída da página e o evento. O histórico anterior à correção pode ficar sem origem.';
}
export function originCell(r) {
  return h('div', { title: originTitle(r) },
    r.checkout_origin ? badge(originText(r), r.checkout_origin === 'backredirect' ? 'warn' : 'info') : h('span', { class: 'small muted' }, originText(r)),
    r.checkout_page ? h('div', { class: 'small muted' }, new URL(r.checkout_page).pathname + via(r)) : null);
}
// Quando a página foi exibida dentro do endereço do anúncio, mostra em qual domínio.
function via(r) {
  try { return r.checkout_shown ? ` · via ${new URL(r.checkout_shown).host}` : ''; } catch { return ''; }
}
