// Alertas: ocultar mantém aqui; excluir tira da lista sem desativar o monitoramento.
import { api } from '../api.js';
import { h, card, badge, icon, toast, empty, confirmDialog } from '../ui.js';
import { ago, dateTime } from '../format.js';
import { illoAllClear } from '../illustrations.js';

const ICONS = { danger: 'alert', warn: 'alert', info: 'info' };
const LEVEL = { danger: ['Urgente', 'bad'], warn: ['Atenção', 'warn'], info: ['Aviso', 'info'] };

export async function render(root, { refresh, loadStatus }) {
  const [alerts, guard] = await Promise.all([api.get('/api/alerts'), api.get('/api/alerts/history').catch(() => null)]);
  const open = alerts.filter((a) => !a.dismissed); const hidden = alerts.filter((a) => a.dismissed);
  const act = async (path, body, msg) => { try { await api.post(path, body); toast(msg); await loadStatus(); refresh(); } catch (e) { toast(e.message, { error: true }); } };
  const deleteButton = (a, source = 'alert') => h('button', { class: 'btn sm ghost', 'aria-label': `Excluir alerta: ${a.title}`, onclick: async (e) => {
    const button = e.currentTarget;
    const text = source === 'guard'
      ? 'Este aviso sairá da aba Alertas. O histórico e as ações realizadas continuam na tela Gatilhos.'
      : 'Este alerta sairá da aba Alertas e da visão geral. Se o problema se resolver e acontecer novamente, um novo alerta poderá aparecer.';
    if (!await confirmDialog('Excluir alerta?', text, 'Excluir', true)) return;
    button.disabled = true;
    try { await act('/api/alerts/delete', { id: a.id, source }, 'Alerta excluído.'); } finally { button.disabled = false; }
  } }, icon('trash', 15), 'Excluir');

  const row = (a) => h('div', { class: `alert stack ${a.level}${a.dismissed ? ' off' : ''}` },
    h('span', { class: 'ico', 'aria-hidden': 'true' }, icon(ICONS[a.level] || 'info', 16)),
    h('div', { style: { minWidth: 0 } },
      h('div', { class: 't' }, a.title, ' ', badge(...(LEVEL[a.level] || LEVEL.info))),
      a.detail && h('div', { class: 'd' }, a.detail),
      a.dismissed && h('div', { class: 'small muted' }, `Oculto da visão geral ${ago(a.dismissed_at)}`)),
    h('div', { class: 'acts' }, a.link && h('a', { class: 'go', href: a.link }, 'Ver →'),
      a.dismissed
        ? h('button', { class: 'btn sm', onclick: () => act('/api/alerts/restore', { id: a.id }, 'Alerta de volta à visão geral.') }, icon('eye', 15), 'Mostrar na visão geral')
        : h('button', { class: 'btn sm', onclick: () => act('/api/alerts/dismiss', { id: a.id }, 'Alerta oculto da visão geral.') }, icon('eyeoff', 15), 'Ocultar da visão geral'), deleteButton(a)));

  if (!alerts.length) {
    root.append(card(null, {}, empty('Nenhum alerta na lista', 'Novos avisos aparecerão aqui. O monitoramento continua ativo.', null, illoAllClear())));
  } else {
    root.append(card('Aparecendo na visão geral', { sub: open.length ? `${open.length} alerta(s)` : null,
      tools: open.length > 1 ? h('button', { class: 'btn sm ghost', onclick: () => act('/api/alerts/dismiss', { all: true }, 'Alertas ocultos da visão geral.') }, 'Ocultar todos') : null },
      open.length ? h('div', { class: 'alerts' }, open.map(row)) : empty('Nada na visão geral', 'Você ocultou todos os alertas ativos; eles estão logo abaixo.', null, illoAllClear())));
    if (hidden.length) {
      root.append(card('Ocultos da visão geral', { sub: 'continuam valendo; somem sozinhos quando o problema se resolve',
        tools: hidden.length > 1 ? h('button', { class: 'btn sm ghost', onclick: () => act('/api/alerts/restore', { all: true }, 'Todos de volta à visão geral.') }, 'Mostrar todos') : null },
        h('div', { class: 'alerts' }, hidden.map(row))));
    }
  }

  // Gatilhos de segurança: os avisos e pausas mais recentes também são alertas — resumo aqui, detalhe na tela deles.
  const log = guard && guard.log ? guard.log.slice(0, 6) : [];
  const RES = { alerted: ['Avisado', ''], paused: ['Pausado', 'warn'], failed: ['Falhou', 'bad'] };
  root.append(card('Gatilhos de segurança', { sub: guard ? guard.enabled ? 'vigiando as campanhas a cada sincronização' : 'desligados' : 'não foi possível carregar os avisos', tools: h('a', { class: 'btn sm ghost', href: '#/gatilhos' }, 'Abrir Gatilhos →') },
    log.length ? h('div', { class: 'alerts' }, log.map((r) => h('div', { class: `alert stack ${r.result === 'failed' ? 'danger' : r.result === 'paused' ? 'warn' : 'info'}` },
      h('span', { class: 'ico', 'aria-hidden': 'true' }, icon('shield', 16)),
      h('div', { style: { minWidth: 0 } }, h('div', { class: 't' }, r.title, ' ', r.undone_at ? badge('Reativado', 'good') : badge(...(RES[r.result] || [r.result, '']))),
        h('div', { class: 'd' }, (r.error ? `Motivo: ${r.error}` : r.detail || '').slice(0, 240)), h('div', { class: 'small muted', title: dateTime(r.at) }, ago(r.at))),
      h('div', { class: 'acts' }, deleteButton(r, 'guard')))))
      : h('p', { class: 'muted', style: { margin: 0 } }, guard ? 'Nenhum aviso de gatilho nesta lista. O histórico completo continua em Gatilhos.' : 'Tente atualizar a página.')));
}
