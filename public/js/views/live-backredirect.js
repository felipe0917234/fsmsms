import { api } from '../api.js';
import { h, clear, card, badge, dataTable } from '../ui.js';
import { int, money, dateTime, addDays } from '../format.js';
import { tableTopScroll } from '../table-scroll.js';
let chosenDate = '';
const path = value => { try { return new URL(value).pathname; } catch { return 'Direta / não informada'; } };
const duration = ms => `${Math.floor(ms / 60000)}m ${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}s`;
const when = ms => dateTime(new Date(ms).toISOString());
export async function render(root, { state: app }) {
  if (!chosenDate) chosenDate = app.today;
  let disposed = false, loading = false, pending = false, timer, cleanups = [];
  const status = h('span', { class: 'small muted', role: 'status' });
  const date = h('input', { type: 'date', value: chosenDate, min: addDays(app.today, -30), max: app.today, 'aria-label': 'Dia do backredirect', onchange: () => { if (date.value) { chosenDate = date.value; load(); } } });
  const content = h('div', { class: 'grid', style: { gap: '16px' } });
  root.append(h('div', { class: 'row live-top' }, h('label', { class: 'row' }, 'Dia', date), status), content);
  function draw(data) {
    cleanups.forEach(f => f()); cleanups = []; clear(content);
    status.textContent = `Atualizado ${when(data.generated_at)}`;
    const k = data.kpis;
    const tile = (label, value, foot) => h('div', { class: 'tile' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'foot' }, foot));
    content.append(h('div', { class: 'kpis page-live-kpis' },
      tile('Entradas no dia', int(k.entries), `PrimeHoney e CogniClear · tempo médio ${duration(k.avg_time)}`),
      tile('No backredirect agora', int(k.online), 'sinal nos últimos 60 segundos'),
      tile('Saídas para checkout', int(k.checkout_visits), 'visitas com clique em um kit no dia'),
      tile('Vendas atribuídas', int(k.sales), 'compras do dia · checkout originado aqui'),
      tile('Comissão atribuída', money(k.commission, data.currency), 'valor registrado no RedTrack')));
    const table = (title, sub, rows, columns, emptyText) => {
      const result = dataTable({ rows, columns, sort: { key: columns[0].key, dir: 'desc' }, emptyText });
      const scroll = tableTopScroll(result); cleanups.push(scroll.destroy);
      result.setAttribute('aria-label', title);
      content.append(card(title, { sub, flush: true }, scroll.element));
    };
    table('Entradas no backredirect', `${data.sessions.length} de ${k.entries} visitas · histórico de 30 dias`, data.sessions, [
      { key: 'first_at', label: 'Entrada', align: 'l', render: r => when(r.first_at) },
      { key: 'from_page', label: 'Veio de', align: 'l', render: r => path(r.from_page) },
      { key: 'online', label: 'Presença', align: 'l', render: r => badge(r.online ? 'Na página' : 'Sem sinal recente', r.online ? 'good' : 'plain') },
      { key: 'elapsed_ms', label: 'Tempo aberto', render: r => duration(r.elapsed_ms) },
      { key: 'visible_ms', label: 'Tempo visível', render: r => duration(r.visible_ms) },
      { key: 'checkout_at', label: 'Saída para checkout', align: 'l', render: r => r.checkout_at ? h('div', null, r.kit, h('div', { class: 'small muted' }, when(r.checkout_at))) : 'Sem clique registrado' },
      { key: 'checkout', label: 'Evento no checkout', align: 'l', render: r => r.checkout_confirmed ? badge(r.checkout, r.purchases ? 'good' : 'info') : 'Sem evento vinculado' },
      { key: 'purchases', label: 'Venda atribuída', align: 'l', render: r => r.purchases ? badge(`${r.purchases} venda(s)`, 'good') : r.has_clickid ? 'Ainda não atribuída' : 'Sem identificador' },
      { key: 'campaign', label: 'Origem · campanha', align: 'l', render: r => h('div', { class: 'page-live-path' }, r.source || 'Não informada', h('div', { class: 'small muted' }, r.campaign || '—')) },
    ], 'Nenhuma entrada registrada neste dia nas páginas de recuperação monitoradas.');
    table('Vendas atribuídas ao backredirect', `${data.sales.length} de ${k.sales} compras no dia selecionado`, data.sales, [
      { key: 'conv_time', label: 'Compra', align: 'l', render: r => dateTime(r.conv_time) },
      { key: 'order_id', label: 'Pedido', align: 'l', render: r => r.order_id || 'Não informado' },
      { key: 'payout', label: 'Comissão', render: r => money(r.payout, data.currency) },
      { key: 'checkout_kit', label: 'Kit clicado', align: 'l' },
      { key: 'checkout_from', label: 'Página anterior', align: 'l', render: r => path(r.checkout_from) },
      { key: 'checkout_at', label: 'Clique no backredirect', align: 'l', render: r => when(r.checkout_at) },
      { key: 'campaign', label: 'Campanha', align: 'l' },
    ], 'Nenhuma compra atribuída neste dia. Entrar no backredirect sozinho não atribui uma venda.');
    content.append(h('p', { class: 'small muted page-live-note' }, 'Cada saída recebe uma referência própria, vinculada aos eventos recebidos do RedTrack por até 7 dias. Assim, uma compra em um checkout já aberto mantém sua origem, mesmo após outro clique na VSL. “Saída para checkout” registra o clique; “Evento no checkout” depende do evento recebido. Histórico sem referência só é atribuído quando existe vínculo pelo mesmo ID; os demais casos ficam sem identificação. Bloqueadores podem limitar a coleta. Entradas e saídas são contadas no dia do evento; vendas, no dia da compra.'));
  }
  async function load() {
    if (disposed) return;
    if (loading) { pending = true; return; } loading = true;
    try { const data = await api.get('/api/backredirect', { date: chosenDate }); if (!disposed) draw(data); }
    catch (e) { if (!disposed) status.textContent = `Sem atualização: ${e.message}`; }
    finally { loading = false; if (pending && !disposed) { pending = false; load(); } }
  }
  await load(); timer = setInterval(() => { if (!document.hidden) load(); }, 15000);
  return () => { disposed = true; clearInterval(timer); cleanups.forEach(f => f()); };
}
