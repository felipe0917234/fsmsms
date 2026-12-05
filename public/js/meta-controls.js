import { api } from './api.js';
import { h, modal, field, toast, badge, confirmDialog } from './ui.js';
import { money, parseNum, dateTime } from './format.js';

const strategyName = (v) => ({ LOWEST_COST_WITH_BID_CAP: 'Bid cap', COST_CAP: 'Cost cap', LOWEST_COST_WITHOUT_CAP: 'Maior volume', LOWEST_COST_WITH_MIN_ROAS: 'ROAS mínimo' }[v] || v || 'Estratégia automática');

export async function openMetaControls(campaignId, refresh) {
  let working = false;
  const body = h('div', { style: { display: 'grid', gap: '14px' }, role: 'status' }, 'Consultando valores atuais na Meta…');
  const fail = (e) => body.replaceChildren(h('div', { class: 'note warn' }, e.message), h('a', { class: 'btn', href: '#/config', onclick: () => body.closest('.modal-back')?.querySelector('footer button')?.click() }, 'Abrir Configurações'));
  async function load() {
    body.textContent = 'Consultando valores atuais na Meta…';
    try {
      const d = await api.get(`/api/meta/campaigns/${encodeURIComponent(campaignId)}`);
      const item = (r) => h('section', { class: 'note', style: { display: 'grid', gap: '9px' } },
        h('b', null, r.name), h('small', { class: 'muted' }, `${r.level === 'campaign' ? 'Campanha' : 'Conjunto'} · ${strategyName(r.strategy)} · ${r.status === 'ACTIVE' ? 'Ativo' : r.status === 'PAUSED' ? 'Pausado' : r.status}`),
        h('div', { class: 'row' },
          h('span', null, `Orçamento/dia: ${r.daily_budget > 0 ? money(r.daily_budget, d.account.currency) : '—'}`),
          !r.budget_blocked && h('button', { class: 'btn sm', onclick: () => edit(r, 'budget', d) }, 'Editar orçamento')),
        r.budget_blocked && h('small', { class: 'muted' }, r.budget_blocked),
        r.level === 'adset' && h('div', null, h('div', { class: 'row' }, h('span', null, `Lance: ${r.bid > 0 ? money(r.bid, d.account.currency) : '—'}`),
          !r.bid_blocked && h('button', { class: 'btn sm', onclick: () => edit(r, 'bid', d) }, 'Editar lance')),
        r.bid_blocked && h('small', { class: 'muted' }, r.bid_blocked)));
      body.replaceChildren(h('p', { class: 'small muted' }, `${d.account.name} · ${d.account.currency} · Valores consultados agora na Meta`), item(d.campaign),
        h('h3', null, `Conjuntos (${d.adsets.length})`), ...d.adsets.map(item));
    } catch (e) { fail(e); }
  }
  function edit(r, kind, d) {
    const label = kind === 'bid' ? 'lance' : 'orçamento diário';
    const input = h('input', { type: 'text', inputMode: 'decimal', value: String(kind === 'bid' ? r.bid : r.daily_budget).replace('.', ','), autocomplete: 'off' });
    const error = h('div', { class: 'neg small', role: 'alert' });
    const next = h('button', { class: 'btn primary', onclick: async () => {
      if (working) return; working = true; next.disabled = true; error.textContent = '';
      try {
        const p = await api.post('/api/meta/preview', { campaign_id: campaignId, id: r.id, level: r.level, kind, amount: parseNum(input.value) });
        review(p);
      } catch (e) { error.textContent = e.message; } finally { working = false; next.disabled = false; }
    } }, 'Revisar alteração');
    body.replaceChildren(h('b', null, r.name), h('p', { class: 'small muted' }, `${d.account.name} · ${strategyName(r.strategy)}`),
      field(`Novo ${label} (${d.account.currency})`, input, 'Use até duas casas decimais. O valor atual será consultado novamente.'), error,
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => { if (!working) load(); } }, 'Voltar'), next));
    input.focus(); input.select();
  }
  function review(p) {
    const override = h('input', { type: 'checkbox' }); const error = h('div', { class: 'small neg', role: 'alert' });
    const save = h('button', { class: 'btn primary', onclick: async () => {
      if (working) return;
      if (p.requires_override && !override.checked) { error.textContent = 'Marque a confirmação da mudança acima do limite.'; return; }
      working = true; save.disabled = true; save.textContent = 'Aplicando na Meta…'; error.textContent = '';
      try {
        const r = await api.post('/api/meta/apply', { preview_id: p.preview_id, confirm: true, override: override.checked });
        body.replaceChildren(h('div', { class: `note ${r.ok ? '' : 'warn'}` }, r.message), h('p', null, `Registro no histórico: #${r.acao_id}`), h('button', { class: 'btn', onclick: load }, 'Consultar valores atuais'));
        if (r.ok) { toast('Alteração confirmada pela Meta.'); refresh(); }
      } catch (e) {
        body.replaceChildren(h('div', { class: 'note warn', role: 'alert' }, e.message), h('button', { class: 'btn', onclick: load }, 'Atualizar e preparar nova prévia'));
      } finally { working = false; }
    } }, 'Confirmar e aplicar na Meta');
    body.replaceChildren(h('b', null, p.name), h('p', { class: 'small muted' }, `${p.account_name} · ${p.campaign_name}`),
      h('div', { class: 'note' }, h('b', null, p.kind === 'bid' ? 'Lance do conjunto' : 'Orçamento diário'),
        h('p', null, `${money(p.before, p.currency)} → ${money(p.after, p.currency)}`), h('span', null, `${p.percent > 0 ? '+' : ''}${p.percent.toFixed(1).replace('.', ',')}%`)),
      h('p', { class: 'small muted' }, 'Esta alteração será enviada à sua conta de anúncios. A prévia vence em 2 minutos e será recusada se o valor ou a configuração mudar.'),
      ...(p.requires_override ? [h('label', { class: 'check note warn' }, override, `Confirmo a alteração acima da trava de ${p.limit}% ou do limite de valor.`)] : []),
      error, h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => { if (!working) load(); } }, 'Voltar'), save));
  }
  const closed = modal({ title: 'Ajustes na Meta', body, actions: [{ label: 'Fechar', value: null, class: 'ghost' }] });
  await load(); await closed;
}

export async function openMetaHistory(refresh) {
  const body = h('div', { style: { display: 'grid', gap: '12px' } }, 'Carregando…');
  const closed = modal({ title: 'Histórico de orçamento e lance', body, actions: [{ label: 'Fechar', value: null }] });
  try {
    const d = await api.get('/api/actions', { limit: 100 });
    const rows = d.actions.filter((a) => ['orçamento', 'lance'].includes(a.tipo)).slice(0, 30);
    body.replaceChildren(...(rows.length ? rows.map((a) => h('section', { class: 'note' }, h('b', null, a.alvo),
      h('p', { class: 'small muted' }, `${dateTime(a.quando)} · ${a.tipo} · #${a.id}`), h('p', null, `${money(a.antes, 'USD')} → ${money(a.depois, 'USD')}`),
      badge(a.resultado === 'ok' ? 'Confirmada' : a.resultado === 'unverified' ? 'Conferir na Meta' : 'Falhou', a.resultado === 'ok' ? 'good' : 'warn'),
      a.erro && h('p', { class: 'small neg' }, a.erro), a.desfeita_em && h('p', { class: 'small muted' }, 'Desfeita'),
      a.pode_desfazer && h('button', { class: 'btn sm', onclick: async (e) => {
        const btn = e.currentTarget;
        if (!(await confirmDialog('Desfazer alteração?', `Restaurar ${a.tipo} de ${a.alvo} para ${money(a.antes, 'USD')}?`, 'Restaurar na Meta'))) return;
        btn.disabled = true;
        try { await api.post(`/api/actions/${a.id}/undo`, {}); btn.textContent = 'Desfeita'; toast('Valor anterior restaurado.'); refresh(); }
        catch (err) { toast(err.message, { error: true, ms: 10000 }); btn.disabled = false; }
      } }, 'Desfazer'))) : [h('p', { class: 'muted' }, 'Nenhuma alteração de orçamento ou lance registrada.')]));
  } catch (e) { body.textContent = e.message; }
  await closed;
}
