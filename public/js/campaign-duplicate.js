// Duplicar campanhas pela aba Campanhas: a cópia é feita pelo DirectAds, na mesma conta, e nasce sempre pausada.
import { api } from './api.js';
import { h, modal, badge } from './ui.js';

const MAX_TOTAL = 10; const MAX_COPIES = 5;
const LABEL = { created: 'Cópia criada (pausada)', pending: 'Na fila do DirectAds', failed: 'Falhou', blocked: 'Não duplicada', uncertain: 'Sem resposta', not_sent: 'Não enviada', waiting: 'Não enviada', needs_confirmation: 'Aguardando confirmação de custo' };
const KIND = { created: 'good', pending: 'info' };
const newId = () => (window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : `dup-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);

function list(rows) {
  return h('div', { class: 'meta-batch-rows' }, rows.map((r) => h('section', { class: 'note' },
    h('b', null, r.name), h('small', { class: 'muted' }, `${r.account_name || 'Conta não identificada'} · ID ${r.id}${r.n ? ` · cópia ${r.n}` : ''}`),
    r.result ? badge(LABEL[r.result] || 'Conferir', KIND[r.result] || 'warn') : null,
    r.copy_id ? h('small', { class: 'muted' }, `ID da cópia: ${r.copy_id}`) : null,
    r.message ? h('small', { class: 'muted' }, r.message) : null)));
}

/** @param {{id: string, label: string, account?: string}[]} campaigns */
export async function duplicateCampaigns(campaigns, refresh) {
  const items = campaigns.filter((c) => /^\d+$/.test(String(c.id))).slice(0, MAX_TOTAL);
  if (!items.length) return;
  const requestId = newId();
  const maxCopies = Math.max(1, Math.min(MAX_COPIES, Math.floor(MAX_TOTAL / items.length)));
  const copies = h('input', { type: 'number', min: 1, max: maxCopies, step: 1, value: 1, inputmode: 'numeric', style: { width: '90px' }, 'aria-label': 'Cópias de cada campanha' });
  const body = h('div', { class: 'meta-review' });
  let busy = false;
  const amount = () => Math.max(1, Math.min(maxCopies, Math.round(Number(copies.value)) || 1));

  const show = (j) => {
    const s = j.summary; const parts = [];
    if (s.created) parts.push(`${s.created} criada${s.created > 1 ? 's' : ''}`);
    if (s.pending) parts.push(`${s.pending} na fila`);
    if (s.failed) parts.push(`${s.failed} com falha`);
    if (s.uncertain) parts.push(`${s.uncertain} sem resposta`);
    if (s.not_sent) parts.push(`${s.not_sent} não enviada${s.not_sent > 1 ? 's' : ''}`);
    const ask = j.rows.find((r) => r.result === 'needs_confirmation');
    // replaceChildren escreve "null" na tela se receber null: só entram os blocos que existem.
    body.replaceChildren(...[
      h('p', { role: 'status' }, parts.join(' · ') || 'Nada foi criado ainda.'),
      ask ? h('section', { class: 'note' }, h('b', null, 'O DirectAds pede confirmação de custo extra'), h('small', null, ask.message), ask.detail ? h('small', { class: 'muted' }, ask.detail) : null,
        h('small', { class: 'muted' }, 'Nada foi criado. O custo é do seu plano do DirectAds, não da Meta.'),
        h('button', { class: 'btn danger sm', onclick: () => send(true) }, 'Aceitar o custo e duplicar')) : null,
      s.uncertain ? h('section', { class: 'note' }, h('small', null, 'Uma tentativa ficou sem resposta. Tentar de novo é seguro: a mesma cópia não é criada duas vezes.'), h('button', { class: 'btn sm', onclick: () => send(false) }, 'Tentar de novo')) : null,
      list(j.rows),
      s.created || s.pending ? h('p', { class: 'small muted' }, 'As cópias nascem pausadas e entram na lista depois da próxima leitura do DirectAds (alguns minutos, ou clique em Atualizar).') : null].filter(Boolean));
    if (s.created || s.pending) refresh();
  };
  async function send(confirmExtra) {
    if (busy) return false;
    busy = true;
    const go = body.closest('.modal') && body.closest('.modal').querySelector('footer .btn.primary'); if (go) go.remove();
    body.replaceChildren(h('p', { role: 'status' }, 'Enviando ao DirectAds… Uma campanha com muitos anúncios pode levar um minuto ou mais.'));
    try { show(await api.post('/api/actions/campaign-duplicate', { ids: items.map((c) => String(c.id)), copies: amount(), request_id: requestId, confirm_extra: !!confirmExtra })); }
    catch (e) { body.replaceChildren(h('p', { class: 'neg', role: 'alert' }, e.message), h('p', { class: 'small muted' }, 'Tentar de novo é seguro: a mesma cópia não é criada duas vezes.'), h('button', { class: 'btn sm', onclick: () => send(confirmExtra) }, 'Tentar de novo')); }
    finally { busy = false; }
    return false;
  }

  body.append(
    h('p', null, items.length === 1 ? 'A campanha é copiada com todos os conjuntos e anúncios, na mesma conta de anúncios.' : `${items.length} campanhas são copiadas com todos os conjuntos e anúncios, cada uma na própria conta.`),
    h('p', { class: 'small muted' }, 'A cópia nasce pausada e só gasta depois que você ativar. Ela fica com o nome que o DirectAds der; renomeie antes de ativar, se quiser a data nova no nome.'),
    h('label', { class: 'ctl', style: { margin: '10px 0' } }, h('span', null, items.length === 1 ? 'Quantas cópias' : 'Cópias de cada campanha'), copies, h('small', { class: 'muted' }, `de 1 a ${maxCopies}`)),
    list(items.map((c) => ({ id: c.id, name: c.label, account_name: c.account }))));
  await modal({ title: items.length === 1 ? 'Duplicar campanha' : 'Duplicar campanhas selecionadas', body,
    actions: [{ label: 'Fechar', value: null, class: 'ghost' }, { label: 'Duplicar', class: 'primary', onclick: () => send(false) }] });
}
