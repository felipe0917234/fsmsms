// Notificações: avisa o celular a cada venda do H&W, direto do painel (sem aplicativo de terceiros).
import { api } from '../api.js';
import { h, card, badge, toast, field, dataTable } from '../ui.js';
import { ago, dateTime } from '../format.js';

const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const keyBytes = (b64u) => {
  const pad = '='.repeat((4 - (b64u.length % 4)) % 4);
  const raw = atob((b64u + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
const sameKey = (buf, b64u) => { if (!buf) return false; const a = new Uint8Array(buf); const b = keyBytes(b64u); return a.length === b.length && a.every((v, i) => v === b[i]); };
async function deviceId(endpoint) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}
async function currentSubscription() {
  if (!supported()) return null;
  try { const reg = await navigator.serviceWorker.getRegistration('/'); return reg ? await reg.pushManager.getSubscription() : null; } catch { return null; }
}

/** Liga as notificações neste aparelho (precisa ser chamado a partir de um toque/clique). */
async function enable(publicKey) {
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error(perm === 'denied' ? 'As notificações deste painel estão bloqueadas neste aparelho. Libere nos ajustes do aparelho/navegador e tente de novo.' : 'Você precisa permitir as notificações para ativar.');
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options && sub.options.applicationServerKey, publicKey)) { await sub.unsubscribe(); sub = null; } // inscrição de outra instalação do painel
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  await api.post('/api/push/subscribe', { subscription: sub.toJSON() });
}

export async function render(root, { refresh }) {
  const d = await api.get('/api/push');
  const sub = await currentSubscription();
  const thisId = sub ? await deviceId(sub.endpoint) : null;
  const registered = !!thisId && d.devices.some((x) => x.id === thisId);
  const s = d.settings;

  // ---- este aparelho ----
  let stateBadge; let body;
  const activate = h('button', { class: 'btn primary', onclick: async (e) => {
    const btn = e.currentTarget; btn.disabled = true;
    try { await enable(d.public_key); toast('Notificações ativadas neste aparelho.'); refresh(); } catch (err) { toast(err.message || 'Não consegui ativar as notificações.', { error: true, ms: 9000 }); btn.disabled = false; }
  } }, 'Ativar notificações neste aparelho');
  if (!supported() && isIos && !isStandalone()) {
    stateBadge = badge('Falta instalar', 'warn');
    body = h('div', null,
      h('p', { style: { marginTop: 0 } }, 'No iPhone, as notificações só funcionam com o painel instalado na Tela de Início (como um aplicativo):'),
      h('ol', { style: { margin: '0 0 10px', paddingLeft: '20px', display: 'grid', gap: '4px' } },
        h('li', null, 'Abra este endereço no ', h('b', null, 'Safari'), '.'),
        h('li', null, 'Toque no botão ', h('b', null, 'Compartilhar'), ' (o quadrado com a seta para cima).'),
        h('li', null, 'Escolha ', h('b', null, 'Adicionar à Tela de Início'), ' e confirme.'),
        h('li', null, 'Abra o painel pelo ícone novo, entre com a sua senha e volte nesta tela para tocar em "Ativar notificações".')),
      h('p', { class: 'small muted', style: { marginBottom: 0 } }, 'Precisa de iOS 16.4 ou mais novo.'));
  } else if (!supported()) {
    stateBadge = badge('Sem suporte', 'bad');
    body = h('p', { style: { margin: 0 } }, 'Este navegador não oferece notificações push. Use o Safari (iPhone, pela Tela de Início), o Chrome ou o Edge.');
  } else if (Notification.permission === 'denied') {
    stateBadge = badge('Bloqueadas', 'bad');
    body = h('p', { style: { margin: 0 } }, 'As notificações deste painel estão bloqueadas neste aparelho. No iPhone: Ajustes › Notificações › Controle › Permitir Notificações. No computador: clique no cadeado ao lado do endereço e libere "Notificações". Depois recarregue esta tela.');
  } else if (registered) {
    stateBadge = badge('Ativas neste aparelho', 'good');
    body = h('div', { class: 'row' },
      h('button', { class: 'btn primary', onclick: async (e) => {
        const btn = e.currentTarget; btn.disabled = true;
        try { const r = await api.post('/api/push/test'); const ok = r.results.filter((x) => x.ok).length; toast(ok ? `Teste enviado para ${ok} aparelho(s). Deve chegar em instantes.` : `O serviço de notificações recusou o envio: ${r.results.map((x) => x.detail || x.status).join(' | ')}`, { error: !ok, ms: 8000 }); refresh(); }
        catch (err) { toast(err.message, { error: true, ms: 8000 }); }
        btn.disabled = false;
      } }, 'Enviar notificação de teste'),
      h('button', { class: 'btn', onclick: async () => {
        try { await api.post('/api/push/unsubscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); toast('Notificações desligadas neste aparelho.'); refresh(); } catch (err) { toast(err.message, { error: true }); }
      } }, 'Desligar neste aparelho'));
  } else {
    stateBadge = badge('Desligadas neste aparelho', '');
    body = h('div', null, h('p', { style: { marginTop: 0 } }, isIos ? 'Toque no botão e depois em "Permitir" para receber um aviso a cada venda.' : 'Clique no botão e depois em "Permitir" para receber um aviso a cada venda neste aparelho.'), activate);
  }
  root.append(card('Este aparelho', { tools: stateBadge }, body));

  const q = d.queue || { counts: {}, deliveries: [] };
  if (d.relay?.configured) root.append(card('Recebimento reserva de vendas', { tools: badge(d.relay.error || d.relay.stale ? 'Verificar conexão' : 'Conectado', d.relay.error || d.relay.stale ? 'warn' : 'good') },
    h('p', { class: 'small', style: { marginTop: 0 } }, 'Os avisos recebidos pelo coletor do site ficam guardados até a dashboard confirmar a gravação. A consulta ocorre a cada 15 segundos e retoma após um reinício.'),
    h('p', { class: 'small muted', style: { marginBottom: 0 } }, `Última consulta: ${d.relay.last_ok ? dateTime(d.relay.last_ok) : 'aguardando'} · Pendentes no coletor: ${d.relay.pending ?? '—'}`),
    d.relay.error ? h('p', { class: 'note warn' }, d.relay.error) : null));
  const waiting = (q.counts.pending || 0) + (q.counts.sending || 0);
  const attention = (q.counts.blocked || 0) + (q.counts.expired || 0) + (q.counts.removed || 0);
  const states = { pending: 'Aguardando nova tentativa', sending: 'Enviando', accepted: 'Aceita pelo serviço', blocked: 'Requer atenção', expired: 'Prazo esgotado', removed: 'Aparelho removido' };
  root.append(card('Fila de notificações', { tools: badge(attention ? `${attention} requerem atenção` : waiting ? `${waiting} aguardando` : 'Em dia', attention ? 'bad' : waiting ? 'warn' : 'good') },
    h('p', { class: 'small muted', style: { marginTop: 0 } }, 'Falhas de conexão são tentadas novamente por até 7 dias, inclusive após reiniciar a dashboard. Cada aparelho é acompanhado separadamente. Aceite pelo serviço não confirma leitura no celular.'),
    !s['notify.enabled'] ? h('p', { class: 'note warn' }, 'Envios pausados: as notificações estão desligadas.') : null,
    q.deliveries.length ? dataTable({ rows: q.deliveries, maxHeight: '38vh', columns: [
      { key: 'order_id', label: 'Pedido', align: 'l', render: x => x.order_id },
      { key: 'label', label: 'Aparelho', align: 'l' },
      { key: 'state', label: 'Situação', align: 'l', render: x => h('span', { title: x.last_error || '' }, states[x.state] || x.state, x.state === 'pending' ? h('span', { class: 'sub', style: { display: 'block' } }, `Próxima: ${dateTime(new Date(x.next_at).toISOString())}`) : null) },
      { key: 'attempts', label: 'Tentativas' },
    ] }) : h('p', { class: 'muted' }, 'Os próximos avisos de venda aparecerão aqui.')));

  if (!d.receiving) {
    root.append(h('div', { class: 'note warn' }, 'O painel ainda não recebeu nenhum aviso de venda do H&W. As notificações saem quando o H&W chama o endereço que está em ', h('a', { href: '#/hwhub' }, 'H&W Hub › Vendas em tempo real'), '.'));
  }

  // ---- texto ----
  const f = {
    enabled: h('input', { type: 'checkbox', checked: !!s['notify.enabled'] }),
    title: h('input', { type: 'text', value: s['notify.title'] || '', maxLength: 120, style: { width: '100%' } }),
    body: h('textarea', { rows: 3, value: s['notify.body'] || '', maxLength: 400, style: { fontFamily: 'inherit', fontSize: '13px' } }),
    kinds: Object.fromEntries(Object.keys(d.kinds).map((k) => [k, h('input', { type: 'checkbox', checked: (s['notify.kinds'] || {})[k] !== false })])),
  };
  let lastField = f.body;
  f.title.addEventListener('focus', () => { lastField = f.title; }); f.body.addEventListener('focus', () => { lastField = f.body; });
  const sample = { valor: 'US$ 97,00', produto: 'Produto de exemplo', pedido: 'HW-0000', campanha: 'Campanha de exemplo', tipo: 'Venda', total_hoje: 'US$ 485,00', vendas_hoje: '5', hora: '14:32' };
  const fill = (t) => String(t || '').replace(/\{(\w+)\}/g, (m, k) => (k in sample ? sample[k] : m));
  const pvTitle = h('div', { style: { fontWeight: 650 } }); const pvBody = h('div', { class: 'small', style: { whiteSpace: 'pre-line' } });
  const preview = () => { pvTitle.textContent = fill(f.title.value) || '—'; pvBody.textContent = fill(f.body.value); };
  f.title.addEventListener('input', preview); f.body.addEventListener('input', preview); preview();
  const chips = Object.entries(d.vars).map(([k, label]) => h('button', { class: 'btn sm', type: 'button', title: label, onclick: () => {
    const el = lastField; const at = el.selectionStart ?? el.value.length; const end = el.selectionEnd ?? at;
    el.value = `${el.value.slice(0, at)}{${k}}${el.value.slice(end)}`; el.focus(); el.setSelectionRange(at + k.length + 2, at + k.length + 2); preview();
  } }, `{${k}}`));
  const KIND_LABEL = { sale: 'Venda', upsell: 'Upsell com comissão a mais', renewal: 'Renovação de assinatura', refund: 'Reembolso' };
  root.append(card('O que a notificação diz', {},
    h('div', { style: { display: 'grid', gap: '12px' } },
      h('label', { class: 'check' }, f.enabled, 'Avisar a cada venda'),
      field('Título', f.title),
      field('Texto', f.body, 'pode ter mais de uma linha'),
      h('div', null, h('div', { class: 'small muted', style: { marginBottom: '6px' } }, 'Toque para inserir uma informação da venda:'), h('div', { class: 'row', style: { gap: '6px' } }, chips)),
      h('div', null, h('div', { class: 'small muted', style: { marginBottom: '6px' } }, 'Avisar quando houver:'), h('div', { class: 'row' }, Object.entries(f.kinds).map(([k, el]) => h('label', { class: 'check' }, el, KIND_LABEL[k] || d.kinds[k])))),
      h('div', null, h('div', { class: 'small muted', style: { marginBottom: '6px' } }, 'Como vai aparecer:'),
        h('div', { style: { border: '1px solid var(--border)', borderRadius: '12px', padding: '10px 12px', background: 'var(--surface-2)', maxWidth: '380px' } }, pvTitle, pvBody)),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', onclick: async () => {
          try {
            await api.put('/api/settings', { settings: { 'notify.enabled': f.enabled.checked, 'notify.title': f.title.value, 'notify.body': f.body.value, 'notify.kinds': Object.fromEntries(Object.entries(f.kinds).map(([k, el]) => [k, el.checked])) } });
            toast('Notificação salva.'); refresh();
          } catch (err) { toast(err.message, { error: true, ms: 8000 }); }
        } }, 'Salvar'),
        h('button', { class: 'btn', onclick: () => { f.title.value = d.defaults.title; f.body.value = d.defaults.body; preview(); } }, 'Voltar ao texto padrão')))));

  // ---- aparelhos ----
  root.append(card('Aparelhos que recebem', { sub: d.devices.length ? `${d.devices.length} cadastrado(s)` : null, flush: d.devices.length > 0 },
    d.devices.length ? dataTable({
      rows: d.devices, emptyText: '',
      columns: [
        { key: 'label', label: 'Aparelho', align: 'l', class: 'name', render: (x) => h('span', null, x.label, x.id === thisId ? h('span', { class: 'sub' }, 'este aparelho') : null) },
        { key: 'created_at', label: 'Cadastrado', align: 'l', render: (x) => ago(x.created_at) },
        { key: 'last_ok', label: 'Última entrega', align: 'l', render: (x) => (x.last_error ? h('span', { class: 'neg', title: x.last_error }, 'falhou') : x.last_ok ? ago(x.last_ok) : '—') },
        { key: 'id', label: '', sortable: false, render: (x) => h('button', { class: 'btn sm', onclick: async () => {
          try { await api.post('/api/push/unsubscribe', { id: x.id }); if (x.id === thisId && sub) await sub.unsubscribe().catch(() => {}); toast('Aparelho removido.'); refresh(); } catch (err) { toast(err.message, { error: true }); }
        } }, 'Remover') },
      ],
    }) : h('p', { class: 'muted', style: { margin: 0 } }, 'Nenhum aparelho ainda. Ative as notificações em cada aparelho que deve receber (iPhone, computador…).')));

  if (d.recent.length) {
    root.append(card('Últimas notificações enviadas', { flush: true }, dataTable({
      rows: d.recent, maxHeight: '50vh',
      columns: [
        { key: 'at', label: 'Quando', align: 'l', render: (x) => dateTime(x.at) },
        { key: 'title', label: 'Notificação', align: 'l', class: 'name', render: (x) => h('span', null, x.title, h('span', { class: 'sub' }, x.body)) },
        { key: 'sent', label: 'Aceitas pelo serviço', render: (x) => (x.failed ? h('span', { class: 'neg' }, `${x.sent} de ${x.sent + x.failed}`) : String(x.sent)) },
      ],
    })));
  }
}
