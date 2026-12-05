// Sincronização: situação de cada integração e histórico.
import { api } from '../api.js';
import { h, card, dataTable, badge, toast, field } from '../ui.js';
import { int, dateTime, ago } from '../format.js';

const ST = { ok: ['OK', 'good'], partial: ['Parcial', 'warn'], error: ['Erro', 'bad'], running: ['Rodando…', 'info'], skipped: ['Pulada', ''] };
const NAME = { redtrack: 'RedTrack', directads: 'DirectAds', meta_spend: 'Meta — gastos oficiais', meta_accounts: 'Meta — status das contas', fx: 'Câmbio' };

export async function render(root, { refresh, loadStatus, state }) {
  const d = await api.get('/api/sync/log', { limit: 150 });
  const run = async (body, btn) => {
    btn.disabled = true; const old = btn.textContent; btn.textContent = 'Sincronizando…';
    try { const r = await api.post('/api/sync', ['meta_spend','meta_accounts'].includes(body.job) ? { ...body, wait: false } : body); const bad = (r.results || []).filter((x) => ['error', 'partial'].includes(x.status)); toast(r.started ? 'Leitura iniciada. Acompanhe o resultado no histórico.' : bad.length ? bad.map((x) => x.message).join(' | ') : 'Sincronização concluída.', { error: bad.length > 0, ms: bad.length ? 10000 : 4000 }); }
    catch (e) { toast(e.message, { error: true }); }
    btn.textContent = old; btn.disabled = false; await loadStatus(); refresh();
  };
  root.append(h('div', { class: 'kpis' }, Object.entries(d.state).map(([id, s]) => h('div', { class: 'tile' },
    h('div', { class: 'label' }, s.label, h('span', { class: 'spacer' }), s.running ? badge('Rodando…', 'info') : s.last ? badge(...(ST[s.last.status] || [s.last.status, ''])) : badge('Nunca rodou', '')),
    h('div', { class: 'value', style: { fontSize: '18px' } }, s.last_ok ? ago(s.last_ok.finished_at) : '—'),
    h('div', { class: 'foot', style: { display: 'block' } }, s.last && s.last.message ? h('div', { class: 'small', style: { overflowWrap: 'anywhere', marginBottom: '8px' } }, s.last.message) : null,
      h('button', { class: 'btn sm', onclick: (e) => run({ job: id }, e.currentTarget) }, 'Sincronizar agora'))))));

  const from = h('input', { type: 'date', max: state.today }); const to = h('input', { type: 'date', max: state.today, value: state.today });
  root.append(card('Recarregar um período', { sub: 'Meta: até 62 dias por solicitação; apenas consulta gastos. RedTrack: recarrega tracking e executa a conciliação existente.' },
    h('div', { class: 'form-grid' }, field('De', from), field('Até', to),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: (e) => { if (!from.value || !to.value || from.value > to.value) return toast('Escolha um período válido.', { error: true }); return run({ job: 'redtrack', from: from.value, to: to.value }, e.currentTarget); } }, 'Recarregar RedTrack'),
        h('button', { class: 'btn', onclick: (e) => { if (!from.value || !to.value || from.value > to.value) return toast('Escolha um período válido.', { error: true }); return run({ job: 'meta_spend', from: from.value, to: to.value }, e.currentTarget); } }, 'Conferir gastos na Meta'),
      h('button', { class: 'btn', onclick: (e) => run({ job: 'redtrack', full: true }, e.currentTarget), title: 'Recarrega os últimos dias configurados em "dias de histórico"' }, 'Recarga completa')))));

  root.append(card('Histórico', { flush: true }, dataTable({
    rows: d.log, sort: { key: 'started_at', dir: 'desc' }, maxHeight: '60vh', emptyText: 'Nenhuma sincronização ainda.',
    columns: [
      { key: 'started_at', label: 'Início', align: 'l', render: (r) => dateTime(r.started_at) },
      { key: 'integration', label: 'Integração', align: 'l', render: (r) => NAME[r.integration] || r.integration },
      { key: 'job', label: 'Tipo', align: 'l' },
      { key: 'status', label: 'Resultado', align: 'l', render: (r) => badge(...(ST[r.status] || [r.status, ''])) },
      { key: 'dur', label: 'Duração', value: (r) => (r.finished_at ? Date.parse(r.finished_at) - Date.parse(r.started_at) : null), render: (r) => (r.finished_at ? `${((Date.parse(r.finished_at) - Date.parse(r.started_at)) / 1000).toFixed(1)} s` : '—') },
      { key: 'rows', label: 'Linhas', render: (r) => int(r.rows) },
      { key: 'message', label: 'Detalhe', align: 'l', class: 'wrap', sortable: false },
    ],
  })));
}
