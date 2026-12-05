// H&W Hub: pedidos, saldo e o "Sincronizador" (botão de favoritos que lê seus dados logado no H&W).
import { api, qs } from '../api.js';
import { h, card, dataTable, badge, downloadLink, toast, modal } from '../ui.js';
import { money, int, dateTime, ago, dateBr } from '../format.js';
import { financeFreshnessNote } from '../hw-freshness.js';
import { failedCard } from '../hw-failed.js';

/** Código do favorito: roda na aba do H&W (logada), lê pedidos/extrato/saldo e entrega ao painel por postMessage. */
function bookmarklet(origin) {
  const code = `(async()=>{
if(!/(^|\\.)hwaffiliate\\.com$/.test(location.hostname)){alert('Abra o H&W Hub (hwaffiliate.com), faça login e clique de novo neste favorito.');return}
const P=${JSON.stringify(origin)},w=window.open(P+'/hw-sync.html','controle_hw');
const A='https://api.hwaffiliate.com',g=async p=>{const r=await fetch(A+p,{credentials:'include'});if(!r.ok)throw new Error('H&W respondeu '+r.status+' em '+p.split('?')[0]);return r.json()},
all=async p=>{let o=[],n=1,t=1;do{const j=await g(p+(p.includes('?')?'&':'?')+'page='+n+'&pageSize=100');o=o.concat(j.data||[]);t=(j.meta&&j.meta.totalPages)||1;n++}while(n<=t&&n<=300);return o};
let m;try{const[o,f,b,e]=await Promise.all([all('/sales/v2'),all('/finances/v2'),g('/finances/balance?'),g('/v2/transactional-fee').catch(()=>null)]);
m={type:'controle-hw-sync',payload:{orders:o.map(x=>({id:x.id,orderNumber:x.orderNumber,utm:x.utm,status:x.status,type:x.type,currency:x.currency,isTest:x.isTest,paidAt:x.paidAt,externalCreatedAt:x.externalCreatedAt,createdAt:x.createdAt,updatedAt:x.updatedAt,values:x.values,customer:{name:x.customer&&x.customer.name},products:(x.products||[]).map(p=>({sku:p.sku,name:p.name,isUpsell:p.isUpsell,offerInternalId:p.offerInternalId,affiliateCommission:p.affiliateCommission}))})),
finances:f.map(x=>({id:x.id,code:x.code,category:x.category,type:x.type,status:x.status,currency:x.currency,grossValue:x.grossValue,netValue:x.netValue,feeValue:x.feeValue,orderId:x.orderId,createdAt:x.createdAt,paidAt:x.paidAt,releaseAt:x.releaseAt,canceledAt:x.canceledAt,isRetention:x.isRetention})),balance:b,fee:e}}}
catch(e){m={type:'controle-hw-sync',error:e.message}}
if(!w){if(m.error){alert('Falha ao ler o H&W: '+m.error);return}
const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(m.payload)],{type:'application/json'}));a.download='controle-hw.json';document.body.appendChild(a);a.click();a.remove();
alert('O navegador bloqueou a janela do painel, entao baixei o arquivo controle-hw.json. No painel, abra H&W Hub e clique em "Importar arquivo".');return}
let k=0;const t=setInterval(()=>{w.postMessage(m,P);if(++k>60)clearInterval(t)},500);
addEventListener('message',e=>{if(e.origin===P&&e.data==='controle-hw-ok')clearInterval(t)})
})()`;
  return `javascript:${encodeURIComponent(code.replace(/\n/g, ''))}`;
}

const ATTRIB = {
  sent: ['lançada pelo painel', 'good'], manual: ['lançada à mão', 'good'], hw: ['lançada pelo H&W', 'good'], waiting: ['aguardando', ''],
  ambiguous: ['checkout ambíguo — confira', 'warn'], not_found: ['sem checkout no RedTrack', 'warn'], error: ['erro ao lançar', 'bad'],
};
function clickCell(o) {
  const a = o.attrib;
  if (!a) return h('span', { class: 'mono small' }, o.clickid || '—');
  const [label, kind] = ATTRIB[a.status] || [a.status, ''];
  const how = a.method === 'checkout_pagamento' ? 'pelo pagamento no checkout' : a.method === 'checkout_inicio' ? 'pelo início do checkout' : a.method === 'mesmo_pedido' ? 'pelo pedido principal' : a.method === 'clique_do_pedido' ? 'pelo clique que veio na venda (o H&W não lançou a compra)' : '';
  if (a.status === 'hw') return h('span', { title: 'O H&W já mandou esta compra ao RedTrack com o clique; o painel só conferiu.' }, h('span', { class: 'mono small' }, a.clickid || o.clickid || ''), h('span', { style: { display: 'block' } }, badge(ATTRIB.hw[0], 'good')));
  const gap = Number.isFinite(a.gap_s) && a.gap_s !== null ? ` · ${a.gap_s >= 60 ? `${Math.round(a.gap_s / 60)} min` : `${a.gap_s} s`} antes da compra` : '';
  return h('span', { title: [how && `Casada ${how}${gap}.`, a.candidates > 1 ? `${a.candidates} checkouts na janela.` : '', a.response ? `RedTrack: ${a.response}` : ''].filter(Boolean).join(' ') || null },
    a.clickid || o.clickid ? h('span', { class: 'mono small' }, a.clickid || o.clickid) : null, h('span', { style: { display: 'block' } }, badge(label, kind)));
}
const STATUS = { PAID: ['Pago', 'good'], REFUNDED: ['Reembolsado', 'warn'], CHARGEBACK: ['Chargeback', 'bad'], PENDING: ['Pendente', ''], CANCELED: ['Cancelado', ''], FAILED: ['Falhou', 'bad'] };

export async function render(root, { rangeParams, refresh }) {
  const d = await api.get('/api/hwhub', rangeParams());
  const freshnessNote = financeFreshnessNote(d.finance_freshness, { link: false });
  if (freshnessNote) root.append(freshnessNote);
  const origin = location.origin;
  const link = h('a', { class: 'btn primary', href: bookmarklet(origin), title: 'Arraste para a barra de favoritos', onclick: (e) => { e.preventDefault(); toast('Não clique aqui: arraste este botão para a barra de favoritos do navegador. Depois, com o H&W Hub aberto e logado, clique no favorito.', { ms: 9000 }); } }, 'Sincronizar H&W → Controle');
  const copy = h('button', { class: 'btn sm', onclick: async () => { try { await navigator.clipboard.writeText(bookmarklet(origin)); toast('Código copiado. Crie um favorito novo e cole no campo "URL".'); } catch { toast('Não consegui copiar; arraste o botão azul para os favoritos.', { error: true }); } } }, 'Copiar código do favorito');

  // Plano B: se o navegador bloquear a janela do painel, o favorito baixa um arquivo .json — que entra por aqui.
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const payload = JSON.parse(await file.text());
      if (!payload || typeof payload !== 'object' || !Array.isArray(payload.orders)) throw new Error('Este arquivo não parece ter sido gerado pelo favorito "Sincronizar H&W".');
      const r = await api.post('/api/hwhub/ingest', payload);
      toast(`Importado: ${r.orders} pedido(s) e ${r.finances} lançamento(s).`); refresh();
    } catch (err) { toast(err.message.startsWith('Unexpected') || err.name === 'SyntaxError' ? 'Arquivo inválido: não é um JSON do sincronizador.' : err.message, { error: true, ms: 8000 }); }
    e.target.value = '';
  } });
  const fileBtn = h('button', { class: 'btn sm', onclick: () => fileInput.click() }, 'Importar arquivo');

  // ---- vendas em tempo real (webhook/postback) ----
  const KIND = { sale: ['Venda', 'good'], upsell: ['Upsell', 'good'], renewal: ['Renovação', 'good'], refund: ['Reembolso', 'warn'], cancel: ['Cancelamento', ''], failed: ['Pagamento falhou', 'bad'], other: ['Outro', ''] };
  const copyBtn = (text, label = 'Copiar') => h('button', { class: 'btn sm', onclick: async () => { try { await navigator.clipboard.writeText(text); toast('Endereço copiado.'); } catch { toast('Não consegui copiar; selecione o endereço e copie à mão.', { error: true }); } } }, label);
  const showEvent = async (id) => {
    try { const e = await api.get(`/api/hwhub/events/${id}`); modal({ title: `Evento recebido · ${dateTime(e.received_at)}`, body: h('pre', { class: 'json' }, JSON.stringify(e.payload, null, 2)), actions: [{ label: 'Fechar' }] }); }
    catch (err) { toast(err.message, { error: true }); }
  };
  root.append(card('Vendas em tempo real', { tools: d.last_event ? badge(`último aviso ${ago(d.last_event.at)}`, 'good') : badge('aguardando o primeiro aviso', 'warn') },
    d.relay?.configured
      ? h('div', { class: `note ${d.relay.error || d.relay.stale ? 'warn' : ''}` },
        h('b', null, 'Recebimento reserva configurado. '), 'O postback Dash DR deve usar o coletor protegido na hospedagem do site. Ele guarda os avisos durante quedas da VPS, e a dashboard os busca a cada 15 segundos. ',
        d.relay.error || d.relay.stale ? 'A conexão com o coletor precisa de atenção. ' : `Última consulta: ${dateTime(d.relay.last_ok)}. `,
        h('a', { href: '#/notificacoes' }, 'Ver fila e conexão'))
      : d.public
      ? h('div', null,
        h('p', { style: { marginTop: 0 } }, 'Cadastre este endereço no H&W para o painel ser avisado de cada venda na hora em que ela acontece — é o que alimenta a comparação com o RedTrack e as ', h('a', { href: '#/notificacoes' }, 'notificações no celular'), '.'),
        h('div', { class: 'row', style: { marginBottom: '10px' } }, h('code', { class: 'block', style: { flex: '1', minWidth: '0' } }, d.webhook_url), copyBtn(d.webhook_url)),
        h('ol', { style: { margin: '0 0 8px', paddingLeft: '20px', display: 'grid', gap: '4px' } },
          h('li', null, h('b', null, 'Webhook (recomendado): '), 'no H&W, crie um webhook, cole o endereço acima em "URL", deixe "Webhook Token" em branco, mantenha "Todas as ofertas" e "Todos os eventos" ligados e salve. Use "Testar" para conferir.'),
          h('li', null, h('b', null, 'Postback (alternativa): '), 'crie um postback com o mesmo endereço em "URL de destino", método POST, modo Global e todos os eventos marcados.')),
        h('p', { class: 'small muted', style: { marginBottom: 0 } }, 'Quem tiver este endereço consegue enviar vendas falsas ao painel: não o compartilhe.'))
      : h('p', { style: { margin: 0 } }, 'O H&W só consegue avisar um painel publicado na internet. Neste computador, use o sincronizador abaixo.'),
    d.events.length ? h('div', { style: { marginTop: '14px' } }, h('h3', { style: { margin: '0 0 6px' } }, 'Últimos avisos recebidos'), dataTable({
      rows: d.events, tight: true, maxHeight: '40vh',
      columns: [
        { key: 'received_at', label: 'Quando', align: 'l', render: (e) => dateTime(e.received_at) },
        { key: 'kind', label: 'Tipo', align: 'l', render: (e) => badge(...(KIND[e.kind] || [e.kind || '—', ''])) },
        { key: 'event', label: 'Evento do H&W', align: 'l', render: (e) => e.event || '—' },
        { key: 'order_id', label: 'Pedido', align: 'l', render: (e) => h('span', { class: 'mono small' }, e.order_id || '—') },
        { key: 'source', label: 'Via', align: 'l' },
        { key: 'id', label: '', sortable: false, render: (e) => h('button', { class: 'btn sm', onclick: () => showEvent(e.id) }, 'Ver') },
      ],
    })) : null));

  // ---- H&W × RedTrack, dia a dia ----
  const c = d.compare;
  if (c && c.has_hw) {
    const diffN = (v) => (v === null ? '—' : v === 0 ? h('span', { class: 'muted' }, '0') : h('span', { class: v > 0 ? 'neg' : 'muted', title: v > 0 ? 'vendas do H&W que o RedTrack não registrou' : 'o RedTrack tem mais compras que o H&W neste dia' }, `${v > 0 ? '+' : ''}${int(v)}`));
    const diffM = (v) => (v === null ? '—' : Math.abs(v) < 0.005 ? h('span', { class: 'muted' }, money(0, 'USD')) : h('span', { class: v > 0 ? 'neg' : 'muted' }, `${v > 0 ? '+' : '−'}${money(Math.abs(v), 'USD')}`));
    root.append(card('H&W × RedTrack, dia a dia', { sub: 'o H&W é a contagem verdadeira; a diferença é o que o tracking deixou de registrar', flush: true }, dataTable({
      rows: c.rows, total: c.totals, sort: { key: 'date', dir: 'desc' }, maxHeight: '50vh', emptyText: 'Sem vendas neste período.',
      columns: [
        { key: 'date', label: 'Dia', align: 'l', render: (r) => dateBr(r.date) },
        { key: 'hw_count', label: 'Pedidos H&W', render: (r) => (r.hw_count === null ? '—' : int(r.hw_count)), total: (t) => int(t.hw_count) },
        { key: 'rt_count', label: 'Compras RedTrack', render: (r) => int(r.rt_count), total: (t) => int(t.rt_count) },
        { key: 'diff_count', label: 'Diferença', render: (r) => diffN(r.diff_count), total: (t) => diffN(t.diff_count) },
        { key: 'hw_revenue', label: 'Faturamento H&W', render: (r) => (r.hw_revenue === null ? '—' : money(r.hw_revenue, 'USD')), total: (t) => money(t.hw_revenue, 'USD') },
        { key: 'rt_revenue', label: 'Receita RedTrack', render: (r) => money(r.rt_revenue, 'USD'), total: (t) => money(t.rt_revenue, 'USD') },
        { key: 'diff_revenue', label: 'Diferença', render: (r) => diffM(r.diff_revenue), total: (t) => diffM(t.diff_revenue) },
      ],
    }), h('p', { class: 'small muted', style: { padding: '0 16px 12px', margin: '8px 0 0' } }, `Diferença em vermelho = vendas do H&W que o RedTrack não registrou. Diferença negativa quase sempre quer dizer que faltam pedidos do H&W no painel naquele dia (antes de o aviso em tempo real ser ligado): rode o sincronizador abaixo para completar. O painel conhece pedidos do H&W desde ${dateBr(c.hw_since)}. Para ver quais vendas faltaram, abra `, h('a', { href: '#/vendas' }, 'Vendas › Conciliação'), '.')));
  }

  root.append(card('Sincronizador H&W', { sub: d.last_sync ? `última sincronização ${ago(d.last_sync.at)} · ${int(d.last_sync.orders)} pedidos, ${int(d.last_sync.finances)} lançamentos` : 'ainda não sincronizado' },
    h('p', { style: { marginTop: 0 } }, 'As vendas chegam sozinhas pelo aviso em tempo real acima. O que o aviso não traz — ',
      h('b', null, 'saldo, liberações, saques, reembolsos e o histórico de pedidos antigos'), ' — entra por este botão: ele roda no seu navegador, com o seu login do H&W, e manda os dados só para este painel.'),
    h('ol', { style: { margin: '0 0 12px', paddingLeft: '20px', display: 'grid', gap: '4px' } },
      h('li', null, 'Mostre a barra de favoritos do navegador (Ctrl+Shift+B) e arraste o botão abaixo para ela (só na primeira vez).'),
      h('li', null, 'Abra o H&W Hub e faça login normalmente.'),
      h('li', null, 'Com a aba do H&W aberta, clique no favorito. Uma janela deste painel abre e confirma quantos pedidos entraram. Se o navegador bloquear a janela, o favorito baixa o arquivo controle-hw.json — traga-o com "Importar arquivo".')),
    h('div', { class: 'row' }, link, copy, fileBtn, fileInput),
    h('p', { class: 'small muted', style: { marginBottom: 0 } }, 'Faça isso quando quiser conferir o caixa (1 vez por dia é suficiente). É uma leitura não oficial das mesmas telas que você vê no H&W; se eles mudarem o site, o botão pode precisar de ajuste.')));

  const refusals = failedCard(d.failed);
  if (refusals) root.append(refusals);

  const cur = d.currency;
  if (d.total_orders) {
    const by = (st) => d.summary.find((x) => x.status === st) || { n: 0, net: 0 };
    const tile = (label, value, foot) => h('div', { class: 'tile' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'foot' }, foot));
    const bal = d.balance && d.balance.value;
    root.append(h('div', { class: 'kpis' },
      tile('Pedidos pagos no período', int(by('PAID').n), money(by('PAID').net, 'USD') + ' em comissões'),
      tile('Reembolsados no período', int(by('REFUNDED').n), by('PAID').n + by('REFUNDED').n ? `${Math.round((by('REFUNDED').n / (by('PAID').n + by('REFUNDED').n)) * 100)}% dos pedidos` : '—'),
      bal ? tile('Saldo na última importação', money(bal.available, 'USD'), h('a', { href: '#/financeiro' }, 'ver previsão de caixa →')) : null,
      bal ? tile('A liberar no último extrato', money(bal.pending_release, 'USD'), d.finance_freshness.last_import_at ? dateTime(d.finance_freshness.last_import_at) : 'importe o extrato para confirmar') : null));
    const autoBox = h('label', { class: 'check small', title: 'Venda do H&W que chega sem o clique do RedTrack (checkout de terceiros, ex.: BuyGoods): o painel acha o checkout da mesma oferta, pouco antes do pagamento, e lança a compra no RedTrack. Se houver dois checkouts parecidos, não lança e marca para conferir.' },
      h('input', { type: 'checkbox', checked: d.auto_postback, onchange: async (e) => { try { await api.put('/api/settings', { settings: { 'hwhub.auto_postback': e.target.checked } }); toast(e.target.checked ? 'Vendas sem clique serão lançadas no RedTrack.' : 'Lançamento automático desligado.'); } catch (err) { toast(err.message, { error: true }); e.target.checked = !e.target.checked; } } }),
      'Lançar no RedTrack vendas sem clique');
    root.append(card('Pedidos', { flush: true, tools: h('div', { class: 'row', style: { gap: '12px' } }, autoBox, downloadLink(`/api/export?${qs({ ...rangeParams(), what: 'hwhub' })}`)) }, dataTable({
      rows: d.orders, sort: { key: 'created_at', dir: 'desc' }, emptyText: 'Nenhum pedido do H&W neste período.', maxHeight: '70vh',
      columns: [
        { key: 'created_at', label: 'Criado', align: 'l', render: (o) => dateTime(o.created_at) },
        { key: 'order_number', label: 'Pedido', align: 'l', render: (o) => h('span', { class: 'mono small' }, o.order_number) },
        { key: 'product', label: 'Produto', align: 'l', class: 'name', render: (o) => h('span', { title: o.kit || o.product }, o.product || '—', o.kit && o.kit !== o.product ? h('span', { class: 'sub' }, o.kit) : null) },
        { key: 'status', label: 'Status', align: 'l', render: (o) => badge(...(STATUS[o.status] || [o.status, ''])) },
        { key: 'type', label: 'Tipo', align: 'l', render: (o) => (o.type === 'RECURRING' ? 'Recorrência' : o.type === 'INITIAL' ? 'Venda inicial' : o.type) },
        { key: 'net', label: 'Comissão', render: (o) => money(o.net, o.currency || 'USD') },
        { key: 'release_at', label: 'Libera em', align: 'l', title: 'Data em que o H&W libera a comissão, informada pelo próprio H&W no aviso da venda. Pedidos que chegaram só pelo postback não trazem essa data.', render: (o) => (o.release_at ? h('span', { class: 'nowrap small', title: dateTime(o.release_at) }, dateBr(String(o.release_at).slice(0, 10))) : h('span', { class: 'muted' }, '—')) },
        { key: 'utm_campaign', label: 'Campanha (UTM)', align: 'l', class: 'name', render: (o) => h('span', { title: o.utm_campaign }, o.utm_campaign || '—', h('span', { class: 'sub' }, [o.utm_term, o.utm_content].filter(Boolean).join(' · '))) },
        { key: 'clickid', label: 'Clique (RedTrack)', align: 'l', title: 'O clique do RedTrack que trouxe a venda. Em checkout de terceiros (ex.: BuyGoods) a venda chega sem ele: o painel acha o checkout da mesma oferta e lança a venda no RedTrack.', render: clickCell },
      ],
    })));
  }
}
