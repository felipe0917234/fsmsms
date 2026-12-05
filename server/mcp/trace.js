'use strict';
// Rastreio de ponta a ponta (só leitura): a partir de um clique ou de um pedido, junta tudo o que o painel sabe da
// jornada — clique no anúncio, visita à página, vídeo, botão de compra, eventos do checkout, pedido no H&W, pagamento
// recusado e notificação — numa linha do tempo. Não devolve dados do comprador nem o conteúdo dos avisos do H&W.
const store = require('../db');
const panelTz = require('../timezone');

const MAX_CLICKS = 8;
const iso = (v) => { const d = typeof v === 'number' ? new Date(v) : new Date(String(v || '')); return Number.isFinite(d.getTime()) ? d.toISOString() : null; };
const clock = (value, tz) => {
  const d = new Date(value); if (!Number.isFinite(d.getTime())) return null;
  return new Intl.DateTimeFormat('pt-BR', { timeZone: tz, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(d);
};
const secs = (ms) => (ms === null || ms === undefined ? null : Math.round(ms / 1000));
const marks = (list) => list.map(() => '?').join(',');
const clean = (v) => String(v || '').trim().slice(0, 120);

/** Cliques ligados entre si: o clique da página e o clique da saída para o checkout são registros diferentes no RedTrack. */
function related(seeds) {
  const ids = new Set(seeds.filter(Boolean));
  for (let round = 0; round < 3; round++) {
    const before = ids.size;
    for (const id of [...ids]) {
      for (const r of store.all("SELECT c.clickid FROM rt_conversions r JOIN page_checkouts c ON c.checkout_key = r.checkout_key WHERE r.clickid = ? AND r.checkout_key != '' AND c.clickid != ''", id)) ids.add(r.clickid);
      for (const r of store.all("SELECT r.clickid FROM page_checkouts c JOIN rt_conversions r ON r.checkout_key = c.checkout_key WHERE c.clickid = ? AND c.checkout_key != '' AND r.clickid != ''", id)) ids.add(r.clickid);
      if (ids.size >= MAX_CLICKS) break;
    }
    if (ids.size === before || ids.size >= MAX_CLICKS) break;
  }
  return [...ids].slice(0, MAX_CLICKS);
}

function trace({ clique, pedido } = {}) {
  const click = clean(clique); const order = clean(pedido);
  if (!click && !order) throw new Error('Informe "clique" (clickid do RedTrack) ou "pedido" (número ou id do pedido no H&W).');
  const tz = panelTz.current();
  // O número do pedido da BuyGoods é gravado com o sufixo da oferta (140558:off_…): o número sozinho também vale.
  const prefix = `${order.replace(/[%_]/g, '')}:%`;
  const ORDER_IS = (idCol) => `(${idCol} = ? OR order_number = ? OR order_number LIKE ?)`;
  const seeds = [];
  if (click) seeds.push(click);
  if (order) {
    for (const r of store.all(`SELECT clickid FROM hw_orders WHERE ${ORDER_IS('id')}`, order, order, prefix)) seeds.push(r.clickid);
    for (const r of store.all(`SELECT clickid FROM hw_failed WHERE ${ORDER_IS('order_id')}`, order, order, prefix)) seeds.push(r.clickid);
    for (const r of store.all('SELECT clickid FROM rt_conversions WHERE order_id = ?', order)) seeds.push(r.clickid);
  }
  const ids = related(seeds);
  const q = marks(ids);
  const clicks = ids.length ? store.all(`SELECT k.*, a.name AS account FROM rt_clicks k LEFT JOIN da_campaigns c ON c.id = k.rt_campaign_id LEFT JOIN da_accounts a ON a.id = c.account_id WHERE k.id IN (${q})`, ...ids) : [];
  const convs = ids.length ? store.all(`SELECT * FROM rt_conversions WHERE clickid IN (${q}) ORDER BY conv_time`, ...ids) : [];
  const visits = ids.length ? store.all(`SELECT * FROM page_visits WHERE clickid IN (${q}) ORDER BY first_at`, ...ids) : [];
  const visitIds = visits.map((v) => v.id);
  const exits = ids.length ? store.all(`SELECT * FROM page_checkouts WHERE clickid IN (${q})${visitIds.length ? ` OR visit_id IN (${marks(visitIds)})` : ''} ORDER BY at`, ...ids, ...visitIds) : [];
  const video = ids.length ? store.all(`SELECT v.*, p.name AS player FROM vt_clicks v LEFT JOIN vt_players p ON p.id = v.player_id WHERE v.clickid IN (${q})`, ...ids) : [];
  const orderWhere = [ids.length ? `clickid IN (${q})` : null, order ? ORDER_IS('id') : null].filter(Boolean).join(' OR ');
  const orderArgs = [...ids, ...(order ? [order, order, prefix] : [])];
  const orders = orderWhere ? store.all(`SELECT id, order_number, status, type, product, kit, platform, net, currency, paid_at, created_at, release_at, clickid, is_test FROM hw_orders WHERE ${orderWhere}`, ...orderArgs) : [];
  const failedWhere = [ids.length ? `clickid IN (${q})` : null, order ? ORDER_IS('order_id') : null].filter(Boolean).join(' OR ');
  const failed = failedWhere ? store.all(`SELECT order_id, order_number, failed_at, created_at, product, platform, tries, clickid FROM hw_failed WHERE ${failedWhere}`, ...orderArgs) : [];
  const orderIds = [...new Set([...orders.map((o) => o.id), ...failed.map((f) => f.order_id)].filter(Boolean))];
  const events = orderIds.length ? store.all(`SELECT received_at, source, event, kind, order_id, result FROM hw_events WHERE order_id IN (${marks(orderIds)}) ORDER BY id`, ...orderIds) : [];
  const notices = orderIds.length ? store.all(`SELECT l.at, l.kind, l.title, l.sent, l.failed, n.order_id FROM push_queue n JOIN push_log l ON l.id = n.log_id WHERE n.order_id IN (${marks(orderIds)})`, ...orderIds) : [];
  if (!clicks.length && !convs.length && !visits.length && !orders.length && !failed.length) {
    return { encontrado: false, obs: 'Nada no painel com esse clique ou pedido. Cliques e conversões entram na leitura do RedTrack (até uns 10 minutos depois do evento); visitas ficam guardadas por 30 dias.' };
  }

  const keyToExit = new Map(exits.filter((e) => e.checkout_key).map((e) => [e.checkout_key, e]));
  const pageClicks = new Set([...visits.map((v) => v.clickid), ...exits.map((e) => e.clickid)]);
  const line = [];
  const add = (when, what, detail) => { const t = iso(when); if (t) line.push({ quando_utc: t, hora_painel: clock(t, tz), hora_brasilia: clock(t, 'America/Sao_Paulo'), o_que: what, ...detail }); };

  for (const k of clicks) add(k.t, pageClicks.has(k.id) || !convs.some((c) => c.clickid === k.id && c.checkout_key) ? 'clique no anúncio' : 'saída para o checkout (clique da oferta no RedTrack)',
    { clique: k.id, conta: k.account || null, campanha: k.rt_campaign || null, conjunto: k.rt_adgroup || null, anuncio: k.rt_ad || null, posicionamento: k.placement || null, pais: k.country || null, sistema: k.os || null, aparelho: k.device || null, navegador: k.browser || null });
  for (const v of visits) {
    add(v.first_at, 'abriu a página', { clique: v.clickid, pagina: v.page, exibida_em: v.shown || null, veio_de: v.from_page || null, tempo_aberta_s: secs(v.elapsed_ms), tempo_visivel_s: secs(v.visible_ms), rolagem_pct: v.scroll,
      carregamento: v.sv ? { primeiro_conteudo_ms: v.fcp_ms, completo_ms: v.load_ms, erros_de_script: v.js_errors, arquivos_que_falharam: v.res_errors } : 'visita sem medição de saúde',
      video: v.sv && v.has_player ? { player_pronto_s: secs(v.player_ms), play_s: secs(v.play_ms), assistiu_ate_s: v.video_max, pitch_s: v.pitch_s, chegou_ao_pitch: !!(v.pitch_s && v.video_max >= v.pitch_s), oferta_visivel_s: secs(v.offer_ms) } : null });
  }
  for (const e of exits) add(e.at, 'clicou no botão de compra', { clique: e.clickid, pagina: e.page, exibida_em: e.shown || null, kit: e.kit || null, recuperacao: e.kind === 'backredirect' || /bk/.test(e.page), referencia: e.checkout_key || null });
  for (const c of convs) {
    const exit = keyToExit.get(c.checkout_key);
    add(c.conv_time, c.is_purchase ? 'compra (RedTrack)' : c.type === 'InitiateCheckout' ? 'checkout iniciado (RedTrack)' : c.type === 'AddPaymentInfo' ? 'dados de pagamento (RedTrack)' : `${c.type} (RedTrack)`,
      { clique: c.clickid, oferta: c.offer, comissao: c.is_purchase ? c.payout : undefined, repetida: c.dup && c.dup !== '0' ? true : undefined, campanha: c.rt_campaign || null,
        origem: exit ? { pagina: exit.page, exibida_em: exit.shown || null, kit: exit.kit || null } : c.checkout_key_status === 'valid' ? 'referência válida, saída não gravada pelo painel' : 'sem referência da saída',
        vsl: c.vsl_key_status === 'identified' ? 'identificada pela chave da VTurb' : undefined });
  }
  for (const f of failed) add(f.failed_at, 'pagamento recusado (aviso do H&W)', { pedido: f.order_number || f.order_id, produto: f.product, plataforma: f.platform, tentativas: f.tries });
  for (const o of orders) add(o.paid_at || o.created_at, `pedido ${String(o.status || '').toLowerCase() === 'paid' ? 'pago' : o.status || ''} no H&W`.replace(/\s+/g, ' '), { pedido: o.order_number || o.id, produto: o.product, kit: o.kit || null, plataforma: o.platform || null, comissao: o.net, libera_em: o.release_at || null, teste: o.is_test ? true : undefined });
  for (const ev of events) add(ev.received_at, 'aviso do H&W recebido', { evento: ev.event, tipo: ev.kind, origem: ev.source, o_que_o_painel_fez: ev.result });
  for (const n of notices) add(n.at, 'notificação no celular', { titulo: n.title, tipo: n.kind, aceita_por: n.sent, falhas: n.failed });
  line.sort((a, b) => (a.quando_utc < b.quando_utc ? -1 : a.quando_utc > b.quando_utc ? 1 : 0));

  const purchase = convs.find((c) => c.is_purchase && (!c.dup || c.dup === '0'));
  const first = clicks.map((k) => k.t).filter(Boolean).sort()[0];
  const campaignClick = clicks.find((k) => k.rt_campaign) || clicks[0];
  return {
    encontrado: true, fuso_do_painel: tz,
    resumo: {
      conta: campaignClick ? campaignClick.account || null : null, campanha: campaignClick ? campaignClick.rt_campaign || null : null, anuncio: campaignClick ? campaignClick.rt_ad || null : null,
      pais: campaignClick ? campaignClick.country || null : null, sistema: campaignClick ? campaignClick.os || null : null,
      cliques_ligados: ids.length, visitas_a_pagina: visits.length, cliques_no_botao: exits.length,
      checkouts: convs.filter((c) => c.type === 'InitiateCheckout').length, dados_de_pagamento: convs.filter((c) => c.type === 'AddPaymentInfo').length,
      comprou: !!purchase, comissao: purchase ? purchase.payout : 0, pedidos_no_hw: orders.map((o) => o.order_number || o.id),
      pagamentos_recusados: failed.reduce((s, f) => s + (f.tries || 1), 0),
      minutos_do_clique_a_compra: purchase && first ? Math.round((Date.parse(purchase.conv_time) - Date.parse(first)) / 60000) : null,
      video_vturb: video.map((v) => ({ player: v.player || v.player_id, carregou: !!v.viewed, deu_play: !!v.started, passou_do_pitch: !!v.over_pitch, assistiu_pct_do_video: Math.round(v.watched || 0) })),
    },
    linha_do_tempo: line,
    obs: 'O clique no anúncio e a saída para o checkout são cliques diferentes no RedTrack; a referência da saída (sub13) liga um ao outro. Sem essa referência, só aparece o lado informado.',
  };
}

module.exports = { trace };
