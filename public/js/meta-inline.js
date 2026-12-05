import { api } from './api.js';
import { h, modal, field, badge, icon } from './ui.js';
import { money, parseNum } from './format.js';
import { softRefresh } from './app.js';

const strategy = s => ({ LOWEST_COST_WITH_BID_CAP: 'Bid cap', COST_CAP: 'Cost cap' }[s] || 'Sem limite de lance');
let closeEditor = null;
const LAST_JOB = 'dtc.meta.last-bid-job';
const remember = id => { try { sessionStorage.setItem(LAST_JOB, id); } catch { /* opcional */ } };
export function hasMetaBatch() { try { return !!sessionStorage.getItem(LAST_JOB); } catch { return false; } }

export function metaEditableCell({ campaignId, adsetId, kind, value, name, refresh, onAdsets }) {
  const bulk = kind === 'bid' && !adsetId;
  const label = kind === 'bid' ? 'limite de lance' : 'orçamento diário';
  const box = h('div', { class: 'meta-cell', onclick: e => e.stopPropagation(), onkeydown: e => e.stopPropagation() });
  let generation = 0;
  const collapse = () => {
    generation++;
    box.classList.remove('editing');
    box.replaceChildren(...[h('button', { class: 'meta-value', 'aria-label': `Editar ${label}${bulk ? ' de todos os conjuntos' : ''}: ${name}`,
      title: bulk ? 'Definir o limite de lance para todos os conjuntos desta campanha' : `Editar ${label}`, onclick: open },
    h('span', null, value || '—'), icon('edit', 13)), bulk && h('small', { class: 'muted' }, 'Todos os conjuntos')].filter(Boolean));
  };
  async function open() {
    closeEditor?.(); closeEditor = collapse;
    const turn = ++generation;
    box.classList.add('editing');
    box.replaceChildren(h('span', { class: 'small muted', role: 'status' }, 'Consultando a Meta…'), h('button', { class: 'btn sm ghost', onclick: collapse }, 'Cancelar'));
    try {
      const d = await api.get(`/api/meta/campaigns/${encodeURIComponent(campaignId)}`);
      if (turn !== generation || !box.isConnected) return;
      const row = adsetId ? d.adsets.find(x => x.id === adsetId) : d.campaign;
      if (!row) throw new Error('Conjunto não encontrado na campanha. Atualize a lista.');
      const eligible = bulk ? d.adsets.filter(x => !x.bid_blocked) : [];
      const blocked = bulk ? (!eligible.length ? 'Nenhum conjunto aceita edição de limite de lance.' : null) : row[`${kind}_blocked`];
      if (blocked) {
        box.replaceChildren(...[h('span', { class: 'small muted' }, blocked),
          kind === 'budget' && !adsetId && /ABO/.test(blocked) && onAdsets ? h('button', { class: 'btn sm', onclick: onAdsets }, 'Ver conjuntos') : null,
          h('button', { class: 'btn sm ghost', onclick: collapse }, 'Fechar')].filter(Boolean));
        return;
      }
      const current = bulk ? (new Set(eligible.map(x => x.bid)).size === 1 ? eligible[0].bid : null) : kind === 'bid' ? row.bid : row.daily_budget;
      const input = h('input', { type: 'text', inputMode: 'decimal', autocomplete: 'off', value: current === null ? '' : String(current).replace('.', ','), placeholder: 'Ex.: 120,00' });
      const error = h('span', { class: 'small neg', role: 'alert' });
      const next = h('button', { class: 'btn primary sm', onclick: async () => {
        next.disabled = true; error.textContent = '';
        try {
          const p = await api.post(bulk ? '/api/meta/bulk-bid/preview' : '/api/meta/preview', { campaign_id: campaignId, amount: parseNum(input.value),
            ...(bulk ? {} : { id: row.id, level: row.level, kind }) });
          if (turn !== generation || !box.isConnected) return;
          await review(p, bulk, refresh);
        } catch (e) { if (turn === generation) error.textContent = e.message; }
        finally { next.disabled = false; }
      } }, 'Revisar');
      input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); if (!next.disabled) next.click(); } if (e.key === 'Escape') collapse(); });
      box.replaceChildren(...[h('small', { class: 'muted' }, bulk ? `${eligible.length} de ${d.adsets.length} conjuntos compatíveis · ativos e pausados` : `${d.account.name} · ${kind === 'bid' ? strategy(row.strategy) : row.level === 'campaign' ? 'CBO' : 'ABO'}`),
        field(`${bulk ? 'Novo limite para todos' : `Novo ${label}`} (${d.account.currency})`, input),
        bulk ? h('small', { class: 'muted' }, 'A prévia mostra cada conjunto, inclusive os que serão ignorados. O filtro de datas não limita o lote.') : null,
        error, h('div', { class: 'row' }, next, h('button', { class: 'btn sm ghost', onclick: collapse }, 'Cancelar'))].filter(Boolean));
      input.focus(); input.select();
    } catch (e) {
      if (turn === generation) box.replaceChildren(h('span', { class: 'small neg', role: 'alert' }, e.message), h('button', { class: 'btn sm ghost', onclick: collapse }, 'Fechar'));
    }
  }
  collapse(); return box;
}

const rowList = (rows, currency, results = false) => h('div', { class: 'meta-batch-rows' }, rows.map(r => {
  const status = { blocked: 'Não compatível', unchanged: 'Já neste valor', pending: 'Aguardando', running: 'Enviando', ok: 'Confirmado', failed: 'Falhou', unverified: 'Conferir na Meta', not_sent: 'Não enviado', change: 'Será alterado' }[results ? r.result : r.action];
  return h('section', { class: 'note' }, h('b', null, r.name), h('small', { class: 'muted' }, `${r.status === 'PAUSED' ? 'Pausado' : r.status === 'ACTIVE' ? 'Ativo' : r.status} · ${strategy(r.strategy)}`),
    h('div', { class: 'row' }, h('span', null, `${money(r.before, currency)} → ${r.action === 'blocked' ? 'mantido' : money(r.after, currency)}`), badge(status, r.result === 'ok' ? 'good' : ['blocked', 'failed', 'unverified', 'not_sent'].includes(results ? r.result : r.action) ? 'warn' : '')),
    r.reason || r.message ? h('small', { class: 'muted' }, r.message || r.reason) : null);
}));

async function review(p, bulk, refresh) {
  let closed = false; let applying = false;
  const body = h('div', { class: 'meta-review' });
  const override = h('input', { type: 'checkbox' }); const error = h('div', { class: 'small neg', role: 'alert' });
  const save = h('button', { class: 'btn primary', onclick: async () => {
    if (applying) return;
    if (p.requires_override && !override.checked) { error.textContent = 'Confirme também a alteração acima do limite.'; return; }
    applying = true; save.disabled = true; error.textContent = '';
    body.replaceChildren(h('p', { role: 'status' }, 'Aplicando na Meta…'), h('p', { class: 'small muted' }, 'Se fechar esta janela, a operação continua. Confira o histórico antes de repetir.'));
    try {
      const r = await api.post(bulk ? '/api/meta/bulk-bid/apply' : '/api/meta/apply', { preview_id: p.preview_id, confirm: true, override: override.checked });
      if (bulk) {
        remember(r.job_id);
        if (!closed) await track(body, r.job_id, () => closed, refresh);
        else softRefresh();
      } else {
        if (!closed) body.replaceChildren(h('div', { class: `note ${r.ok ? '' : 'warn'}` }, r.message), h('p', null, `Registro no histórico: #${r.acao_id}`));
        if (closed) softRefresh(); else refresh();
      }
    } catch (e) {
      if (!closed) body.replaceChildren(h('p', { class: 'neg', role: 'alert' }, e.message), h('p', { class: 'small muted' }, 'Confira os valores atuais e o histórico antes de tentar novamente.'));
    }
  } }, bulk ? 'Confirmar e aplicar nos conjuntos' : 'Confirmar e aplicar na Meta');
  const count = bulk ? p.rows.filter(r => r.action === 'change').length : 1;
  body.append(...[h('b', null, bulk ? p.campaign_name : p.name), h('p', { class: 'small muted' }, p.account_name),
    bulk ? h('p', null, `${count} conjunto(s) receberão ${money(p.after, p.currency)} de limite. Ativos e pausados estão incluídos.`) : h('p', null, `${money(p.before, p.currency)} → ${money(p.after, p.currency)} (${p.percent > 0 ? '+' : ''}${p.percent.toFixed(1)}%)`),
    bulk ? rowList(p.rows, p.currency) : null,
    h('p', { class: 'small muted' }, bulk ? 'A prévia vence em 2 minutos. O lote para na primeira falha; os conjuntos já confirmados permanecem alterados e podem ser desfeitos pelo histórico.' : 'A prévia vence em 2 minutos. O valor atual será conferido novamente antes de aplicar.'),
    p.requires_override ? h('label', { class: 'check note warn' }, override, `Confirmo a alteração acima da trava de ${p.limit}% ou do limite de valor.`) : null,
    error, save].filter(Boolean));
  await modal({ title: bulk ? 'Revisar limite de lance em massa' : 'Revisar alteração', body, actions: [{ label: 'Fechar', value: null, class: 'ghost' }] });
  closed = true;
}
async function track(body, id, isClosed, refresh) {
  try {
    while (!isClosed()) {
      const j = await api.get(`/api/meta/bulk-bid/jobs/${encodeURIComponent(id)}`);
      if (isClosed()) return;
      body.replaceChildren(h('p', { role: 'status' }, `${j.confirmed} de ${j.total} alterações confirmadas`), h('p', { class: 'small muted' }, j.message), rowList(j.rows, 'USD', true));
      if (!['checking', 'running'].includes(j.status)) { refresh(); return; }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  } catch (e) {
    if (!isClosed()) body.replaceChildren(h('p', { class: 'neg' }, e.message), h('button', { class: 'btn', onclick: () => track(body, id, isClosed, refresh) }, 'Consultar andamento'), h('p', { class: 'small muted' }, 'Consultar apenas lê o resultado e não reenvia alterações.'));
  }
}
export async function openLastMetaBatch(refresh) {
  let id; try { id = sessionStorage.getItem(LAST_JOB); } catch { return; }
  if (!id) return;
  let closed = false; const body = h('div', { class: 'meta-review' }, 'Consultando lote…');
  const done = modal({ title: 'Último lote de lances', body, actions: [{ label: 'Fechar', value: null }] });
  void track(body, id, () => closed, refresh);
  await done; closed = true;
}
