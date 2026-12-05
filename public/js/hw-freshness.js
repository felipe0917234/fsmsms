import { h } from './ui.js';
import { dateTime, ago } from './format.js';

export function financeFreshnessNote(status, { link = true } = {}) {
  if (!status) return null;
  const title = status.status === 'missing' ? 'Saldo e extrato ainda não confirmados' : status.status === 'stale' ? 'Extrato do H&W desatualizado' : 'Último extrato do H&W';
  return h('div', { class: status.status === 'fresh' ? 'note' : 'note warn', role: 'status' },
    h('b', null, title + '. '),
    status.last_import_at ? `Importado em ${dateTime(status.last_import_at)} (${ago(status.last_import_at)}). ` : 'Importe o extrato e o saldo pelo Sincronizador H&W. ',
    'As vendas chegam pelo webhook; saldo, saques e liberações oficiais dependem da importação. ',
    link ? h('a', { href: '#/hwhub' }, 'Atualizar extrato →') : 'Use o sincronizador abaixo para atualizar.');
}
