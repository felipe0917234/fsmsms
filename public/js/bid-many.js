// Limite de lance em várias campanhas de uma vez: a seleção do Gerenciador vira um lote só.
// O servidor lê os conjuntos de cada campanha na Meta, mostra a prévia e só envia depois da confirmação.
import { api } from './api.js';
import { h, modal, field, badge } from './ui.js';
import { money, parseNum } from './format.js';
import { softRefresh } from './app.js';

const LAST = 'dtc.meta.last-bid-many';
const RESULT = { completed: ['Confirmado', 'good'], partial: ['Parcial', 'warn'], failed: ['Falhou', 'bad'], skipped: ['Sem alteração', ''], pending: ['Aguardando', ''], running: ['Enviando', ''], waiting: ['Esperando a Meta', 'warn'] };
const range = (rows, cur) => { const v = [...new Set(rows.filter((r) => r.action !== 'blocked').map((r) => r.before))].sort((a, b) => a - b); return !v.length ? '—' : v.length === 1 ? money(v[0], cur) : `${money(v[0], cur)}–${money(v[v.length - 1], cur)}`; };

function line(c, after, results, budget) {
  const change = c.rows.filter((r) => r.action === 'change'); const same = c.rows.filter((r) => r.action === 'unchanged').length; const blocked = c.rows.filter((r) => r.action === 'blocked').length;
  const ok = c.rows.filter((r) => r.result === 'ok').length;
  const [label, tone] = results ? RESULT[c.status] || [c.status, ''] : c.error ? ['Não será alterada', 'warn'] : change.length ? [budget ? 'Será alterada' : `${change.length} conjunto${change.length > 1 ? 's' : ''}`, 'good'] : ['Já neste valor', ''];
  const notes = budget ? [c.account_name] : [c.account_name, !c.error && same ? `${same} já no valor` : null, !c.error && blocked ? `${blocked} sem limite de lance` : null, results && change.length ? `${ok} de ${change.length} confirmados` : null].filter(Boolean).join(' · ');
  const problem = results ? c.message || (c.rows.find((r) => ['failed', 'unverified'].includes(r.result)) || {}).message : c.error;
  return h('section', { class: 'note' }, h('b', { style: { overflowWrap: 'anywhere' } }, c.name), notes ? h('small', { class: 'muted' }, notes) : null,
    h('div', { class: 'row' }, h('span', null, c.error || !change.length ? range(c.rows, c.currency) : `${range(change, c.currency)} → ${money(after, c.currency)}`), badge(label, tone)),
    problem ? h('small', { class: results && c.status !== 'skipped' ? 'neg' : 'muted' }, problem) : null);
}

async function track(body, id, isClosed, refresh) {
  try {
    while (!isClosed()) {
      const j = await api.get(`/api/meta/bulk-bid/many/jobs/${encodeURIComponent(id)}`);
      if (isClosed()) return;
      body.replaceChildren(h('p', { role: 'status' }, h('b', null, j.kind === 'budget' ? `${j.confirmed} de ${j.total} campanhas confirmadas` : `${j.confirmed} de ${j.total} conjuntos confirmados`)), h('p', { class: 'small muted' }, j.message), h('div', { class: 'meta-batch-rows' }, j.campaigns.map((c) => line(c, j.after, true, j.kind === 'budget'))));
      if (!['checking', 'running'].includes(j.status)) { refresh(); return; }
      await new Promise((r) => setTimeout(r, 1500));
    }
  } catch (e) {
    if (!isClosed()) body.replaceChildren(h('p', { class: 'neg' }, e.message), h('button', { class: 'btn', onclick: () => track(body, id, isClosed, refresh) }, 'Consultar andamento'), h('p', { class: 'small muted' }, 'Consultar apenas lê o resultado e não reenvia alterações.'));
  }
}

export async function bidSelected(ids, refresh, kind = 'bid') {
  const budget = kind === 'budget';
  let closed = false; let busy = false; const isClosed = () => closed;
  const body = h('div', { class: 'meta-review' });
  const input = h('input', { type: 'text', inputMode: 'decimal', autocomplete: 'off', placeholder: budget ? 'Ex.: 500,00' : 'Ex.: 170,00' });
  const error = h('div', { class: 'small neg', role: 'alert' });
  const start = () => {
    const go = h('button', { class: 'btn primary', onclick: async () => {
      if (busy) return; busy = true; go.disabled = true; error.textContent = ''; go.textContent = 'Consultando a Meta…';
      try { const p = await api.post('/api/meta/bulk-bid/many/preview', { campaign_ids: ids, amount: parseNum(input.value), kind }); if (!closed) review(p); }
      catch (e) { error.textContent = e.message; go.disabled = false; go.textContent = 'Revisar'; }
      finally { busy = false; }
    } }, 'Revisar');
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!go.disabled) go.click(); } });
    body.replaceChildren(h('p', null, `${ids.length} campanha${ids.length > 1 ? 's' : ''} marcada${ids.length > 1 ? 's' : ''}. ${budget ? 'O valor passa a ser o orçamento diário de CADA campanha. Campanha com orçamento nos conjuntos (ABO) ou vitalício fica de fora.' : 'O valor vale para todos os conjuntos de cada uma, ativos e pausados, que usam limite de lance.'}`),
      field(budget ? 'Novo orçamento diário de cada campanha (US$)' : 'Novo limite de lance (US$)', input), h('p', { class: 'small muted' }, 'Nada é enviado agora: primeiro você vê a prévia, campanha por campanha.'), error, go);
    setTimeout(() => input.focus(), 50);
  };
  const review = (p) => {
    const override = h('input', { type: 'checkbox' }); const err = h('div', { class: 'small neg', role: 'alert' });
    const todo = p.campaigns.filter((c) => !c.error && c.rows.some((r) => r.action === 'change')).length;
    const save = h('button', { class: 'btn primary', onclick: async () => {
      if (busy) return;
      if (p.requires_override && !override.checked) { err.textContent = 'Confirme também a alteração acima do limite.'; return; }
      busy = true; save.disabled = true;
      body.replaceChildren(h('p', { role: 'status' }, 'Aplicando na Meta…'), h('p', { class: 'small muted' }, 'Se fechar esta janela, a operação continua. Confira o histórico antes de repetir.'));
      try {
        const r = await api.post('/api/meta/bulk-bid/many/apply', { preview_id: p.preview_id, confirm: true, override: override.checked });
        try { sessionStorage.setItem(LAST, r.job_id); } catch { /* opcional */ }
        if (!closed) await track(body, r.job_id, isClosed, refresh); else softRefresh();
      } catch (e) { if (!closed) body.replaceChildren(h('p', { class: 'neg', role: 'alert' }, e.message), h('p', { class: 'small muted' }, 'Confira os valores atuais e o histórico antes de tentar novamente.')); }
      finally { busy = false; }
    } }, `Confirmar e aplicar em ${todo} campanha${todo > 1 ? 's' : ''}`);
    const sumBefore = p.campaigns.reduce((n, c) => n + (c.error ? 0 : c.rows.filter((r) => r.action === 'change').reduce((a, r) => a + r.before, 0)), 0);
    body.replaceChildren(...[budget
      ? h('p', null, h('b', null, `${todo} campanha${todo > 1 ? 's' : ''}`), ` ${todo > 1 ? 'passam' : 'passa'} a ${money(p.after, 'USD')} por dia cada. Soma dos orçamentos dessas campanhas: de ${money(sumBefore, 'USD')} para `, h('b', null, money(p.after * todo, 'USD')), ' por dia.')
      : h('p', null, h('b', null, `${p.changes} conjunto${p.changes > 1 ? 's' : ''} em ${todo} campanha${todo > 1 ? 's' : ''}`), ` passam a ${money(p.after, 'USD')} de limite de lance.`),
      h('div', { class: 'meta-batch-rows' }, p.campaigns.map((c) => line(c, p.after, false, budget))),
      h('p', { class: 'small muted' }, 'A prévia vence em 5 minutos. Cada campanha é conferida de novo antes do envio; se uma falhar, as outras seguem. O que foi confirmado fica alterado e pode ser desfeito pelo histórico.'),
      p.requires_override ? h('label', { class: 'check note warn' }, override, `Confirmo a alteração acima da trava de ${p.limit}% ou do limite de valor.`) : null,
      err, h('div', { class: 'row' }, save, h('button', { class: 'btn ghost', onclick: start }, 'Trocar o valor'))].filter(Boolean));
  };
  start();
  await modal({ title: budget ? 'Orçamento diário das campanhas marcadas' : 'Limite de lance das campanhas marcadas', wide: true, body, actions: [{ label: 'Fechar', value: null, class: 'ghost' }] });
  closed = true;
}
