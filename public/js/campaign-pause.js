import { api } from './api.js';
import { h, modal, badge } from './ui.js';
import { softRefresh } from './app.js';

const LAST = 'dtc.last-campaign-pause';
const remembered = () => { try { return sessionStorage.getItem(LAST); } catch { return null; } };
const remember = id => { try { sessionStorage.setItem(LAST, id); } catch { /* consulta ainda disponível nesta janela */ } };
export const hasCampaignPause = () => !!remembered();
const labels = { pause: 'Será pausada', unchanged: 'Já pausada', blocked: 'Não será alterada', pending: 'Aguardando', running: 'Enviando', ok: 'Pausada', failed: 'Falhou', unverified: 'Conferir no Gerenciador', not_sent: 'Não enviada' };
function list(rows, result = false) {
  return h('div', { class: 'meta-batch-rows' }, rows.map(r => h('section', { class: 'note' },
    h('b', null, r.name), h('small', { class: 'muted' }, `${r.account_name || 'Conta não identificada'} · ID ${r.id}`),
    badge(labels[result ? r.result : r.action] || 'Conferir', r.result === 'ok' ? 'good' : ['failed', 'unverified', 'not_sent', 'blocked'].includes(result ? r.result : r.action) ? 'warn' : ''),
    r.message ? h('small', { class: 'muted' }, r.message) : null)));
}
async function track(body, id, closed, refresh, onResult) {
  try {
    while (!closed()) {
      const j = await api.get(`/api/actions/campaign-pause/jobs/${encodeURIComponent(id)}`);
      if (closed()) return;
      body.replaceChildren(h('p', { role: 'status' }, `${j.confirmed} de ${j.total} pausas confirmadas`), h('p', { class: 'small muted' }, j.message), list(j.rows, true));
      if (j.status !== 'running') { onResult?.(j); refresh(); return; }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  } catch (e) {
    if (!closed()) body.replaceChildren(h('p', { class: 'neg', role: 'alert' }, e.message),
      h('p', { class: 'small muted' }, 'Consultar o resultado não envia outra pausa. Confira antes de tentar novamente.'),
      h('button', { class: 'btn', onclick: () => { body.replaceChildren(h('p', null, 'Consultando…')); void track(body, id, closed, refresh, onResult); } }, 'Consultar resultado'));
  }
}

export async function pauseSelected(ids, refresh, onResult) {
  let closed = false; let applying = false;
  const body = h('div', { class: 'meta-review' }, h('p', { role: 'status' }, 'Preparando a revisão…'));
  const done = modal({ title: 'Pausar campanhas selecionadas', body, actions: [{ label: 'Fechar', value: null, class: 'ghost' }] }).then(() => { closed = true; });
  try {
    const p = await api.post('/api/actions/campaign-pause/preview', { ids });
    if (closed) return;
    const count = p.rows.filter(r => r.action === 'pause').length;
    const all = h('input', { type: 'checkbox' }); const error = h('p', { class: 'neg small', role: 'alert' });
    const submit = h('button', { class: 'btn danger', disabled: !count, onclick: async () => {
      if (applying) return;
      if (p.requires_all && !all.checked) { error.textContent = 'Confirme também a pausa de todas as campanhas ativas.'; return; }
      applying = true; submit.disabled = true;
      remember(p.preview_id);
      body.replaceChildren(h('p', { role: 'status' }, 'Enviando a pausa…'), h('p', { class: 'small muted' }, 'Você pode fechar e consultar em Última pausa em massa.'));
      try {
        await api.post('/api/actions/campaign-pause/apply', { preview_id: p.preview_id, confirm: true, confirm_all: all.checked });
        if (!closed) await track(body, p.preview_id, () => closed, refresh, onResult);
        else softRefresh(); // a janela já foi fechada: a lista se atualiza sem interromper outra edição
      } catch (e) {
        if (!closed) body.replaceChildren(h('p', { class: 'neg', role: 'alert' }, e.message),
          h('p', { class: 'small muted' }, 'Nenhuma pausa será reenviada automaticamente. Se houve perda de conexão, consulte o resultado antes de repetir.'),
          h('button', { class: 'btn', onclick: () => { body.replaceChildren(h('p', null, 'Consultando…')); void track(body, p.preview_id, () => closed, refresh, onResult); } }, 'Consultar resultado'));
      }
    } }, `Confirmar pausa de ${count} campanha${count === 1 ? '' : 's'}`);
    body.replaceChildren(...[h('p', null, `${count} de ${p.rows.length} campanhas selecionadas serão pausadas no Meta pelo DirectAds.`), list(p.rows),
      h('p', { class: 'small muted' }, 'Confira os nomes e as contas. Status da última sincronização; a revisão vence em 2 minutos. Campanhas fora desta lista não serão alteradas.'),
      p.requires_all ? h('label', { class: 'check note warn' }, all, 'Confirmo pausar todas as campanhas ativas do painel.') : null,
      error, submit].filter(Boolean));
  } catch (e) { if (!closed) body.replaceChildren(h('p', { class: 'neg', role: 'alert' }, e.message)); }
  await done;
  if (applying) refresh();
}

export async function openLastCampaignPause(refresh, onResult) {
  const id = remembered(); if (!id) return;
  let closed = false; const body = h('div', { class: 'meta-review' }, 'Consultando resultado…');
  const done = modal({ title: 'Última pausa em massa', body, actions: [{ label: 'Fechar', value: null }] });
  void track(body, id, () => closed, refresh, onResult);
  await done; closed = true; refresh();
}
