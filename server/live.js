'use strict';
const checkoutOrigin = require('./backredirect');
// Tela "Ao vivo": o mesmo que a aba "Eventos em tempo real" do H&W, mas montado com o seu tracking (RedTrack + H&W).
//
// Cada clique do RedTrack que chegou ao checkout vira uma "sessão": entrou no checkout (InitiateCheckout), preencheu o
// pagamento (AddPaymentInfo), comprou (Purchase no RedTrack) e a venda na H&W (aviso em tempo real, com o pedido).
// Com a tela aberta, o painel busca no RedTrack só as conversões de hoje a cada minuto (pull); a sincronização normal
// continua cuidando do resto.
//
// Filtros heurísticos (não provam se o visitante é uma pessoa):
//  - "teste": país configurado para teste (Brasil por padrão) ou marcador explícito de QA;
//  - "robô": checkout vindo de servidor (provedores como Facebook, Amazon, Google, Microsoft, Fastly...), típico dos robôs
//    que conferem a página do anúncio. Quem comprou nunca é marcado como robô.
// Campanha ausente/macros não preenchidas são falhas de atribuição, sem excluir a sessão das taxas.
const store = require('./db');
const panelTz = require('./timezone');
const { dateInTz } = require('./util');

const PULL_EVERY_MS = Number(process.env.LIVE_PULL_MS || 55000);
const BOT_ISP = /facebook|meta platforms|amazon|\baws\b|google(?! fiber)|microsoft|azure|fastly|cloudflare|akamai|digitalocean|\bovh|hetzner|linode|oracle|alibaba|tencent|datacamp|m247|leaseweb|choopa|vultr|contabo|zscaler|hostinger|ionos|scaleway/i;
const BOT_CONN = /hosting|datacenter|data center|server/i;

const today = () => dateInTz(new Date(), panelTz.current());
const convNames = () => {
  const types = store.getSetting('redtrack.conversion_types') || {};
  return { ic: types[store.getSetting('redtrack.ic_type')] || 'InitiateCheckout', pay: types[store.getSetting('redtrack.payinfo_type')] || 'AddPaymentInfo' };
};
const testCountries = () => { const v = store.getSetting('live.test_countries'); return (Array.isArray(v) ? v : ['BR']).map((c) => String(c).toUpperCase()); };

// ---- busca no RedTrack (no máximo 1 vez por minuto, uma de cada vez) -------------------------------------------------
let lastPull = { at: null, error: null, result: null };
let inflight = null;

/** Puxa as conversões de hoje do RedTrack se a última busca tiver mais de ~1 min. Nunca lança erro. */
async function pull({ force = false, date = today(), now = Date.now(), syncDay, after } = {}) {
  const rt = require('./integrations/redtrack');
  if (!syncDay && !rt.configured()) return { skipped: 'sem RedTrack', ...lastPull };
  if (inflight) return inflight;
  if (!force && lastPull.at && now - Date.parse(lastPull.at) < PULL_EVERY_MS) return { skipped: 'recente', ...lastPull };
  inflight = (async () => {
    try {
      const result = await (syncDay || rt.syncConversionsDay)(date);
      lastPull = { at: new Date(now).toISOString(), error: null, result };
      // Compra ou checkout novo: confere na hora as vendas que chegaram sem clique (ver attrib.js).
      if (result && result.added) {
        const run = after || (() => require('./attrib').run());
        await Promise.resolve(run()).catch(() => {});
      }
    } catch (e) {
      lastPull = { at: new Date(now).toISOString(), error: String(e.message || e).slice(0, 300), result: null };
    } finally { inflight = null; }
    return lastPull;
  })();
  return inflight;
}
// ---- venda que acabou de chegar pelo H&W: busca a campanha no RedTrack sem esperar a próxima leitura ------------------
// O aviso do H&W traz o pedido e o clique, mas não a campanha; quem traz é a conversão do RedTrack, que só entrava
// na leitura de 15 em 15 minutos (ou de minuto em minuto com a tela Ao vivo aberta). Aqui o painel pede as conversões
// do dia algumas vezes, em intervalos crescentes, e para assim que a compra daquele clique aparece.
const CHASE_STEPS = (process.env.LIVE_CHASE_MS || '3000,8000,20000,45000,90000,180000').split(',').map(Number).filter((n) => n >= 0);
const chasing = new Map();
const chaseFound = (clickid) => !!store.get('SELECT 1 AS x FROM rt_conversions WHERE clickid = ? AND is_purchase = 1 LIMIT 1', clickid);
function chase(clickid, { steps = CHASE_STEPS, syncDay, wait } = {}) {
  const id = String(clickid || '').trim();
  const rt = require('./integrations/redtrack');
  if (!id || chasing.has(id) || chasing.size >= 50 || (!syncDay && !rt.configured())) return null;
  const sleep = wait || ((ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); }));
  const job = (async () => {
    let tries = 0;
    try {
      for (const ms of steps) {
        if (chaseFound(id)) break;
        await sleep(ms);
        if (chaseFound(id)) break;
        tries++; await pull({ force: true, syncDay });
      }
    } catch { /* a leitura normal cobre */ }
    chasing.delete(id);
    return { clickid: id, tries, found: chaseFound(id) };
  })();
  chasing.set(id, job);
  return job;
}
const pullState = () => lastPull;
const resetPull = () => { lastPull = { at: null, error: null, result: null }; inflight = null; };

// ---- montagem das sessões -------------------------------------------------------------------------------------------
function quality(s, purchased) {
  if (purchased) return { quality: 'ok', reason: '' };
  const camp = String(s.rt_campaign || '').trim();
  if (testCountries().includes(String(s.country || '').toUpperCase())) return { quality: 'teste', reason: `país configurado como teste (${s.country})` };
  if (/^(?:DTC_QA|dtc_verificacao)(?:$|[_\s-])/i.test(camp)) return { quality: 'teste', reason: 'marcador explícito de teste de rastreamento' };
  if (s.isp && BOT_ISP.test(s.isp)) return { quality: 'robo', reason: `veio de servidor (${s.isp})` };
  if (s.conn && BOT_CONN.test(s.conn)) return { quality: 'robo', reason: `conexão de servidor (${s.conn})` };
  return { quality: 'ok', reason: '' };
}

function campaignStatus(name) {
  const value = String(name || '').trim();
  return value && !/\{\{|\{[a-z0-9_.]+\}|__[a-z][a-z0-9_]*__/i.test(value) ? 'identified' : 'missing';
}

const pick = (rows, key) => { for (const r of rows) if (r[key]) return r[key]; return ''; };
const ATTRIB_LABEL = { sent: 'lançada no RedTrack pelo painel', manual: 'lançada no RedTrack à mão', hw: 'lançada no RedTrack pelo H&W', waiting: 'aguardando a compra no RedTrack', ambiguous: 'checkout ambíguo — conferir', not_found: 'sem checkout no RedTrack', error: 'erro ao lançar no RedTrack' };

/**
 * Sessões, funil, indicadores e avisos de um dia (no fuso do painel).
 * Fontes: rt_conversions (checkout, pagamento, compra) e hw_orders/hw_attrib (vendas da H&W e como foram lançadas).
 */
function feed({ date = today(), now = Date.now() } = {}) {
  const names = convNames();
  const dayRows = store.all(`SELECT clickid FROM rt_conversions WHERE date = ? AND clickid IS NOT NULL AND clickid != ''
    AND (type IN (?, ?) OR is_purchase = 1) GROUP BY clickid`, date, names.ic, names.pay);
  const orders = store.all("SELECT * FROM hw_orders WHERE date = ? AND is_test = 0 AND status IN ('PAID', 'REFUNDED', 'CHARGEBACK') ORDER BY paid_at", date);
  const attrib = new Map(orders.length ? store.all(`SELECT * FROM hw_attrib WHERE order_id IN (${orders.map(() => '?').join(',')})`, ...orders.map((o) => o.id)).map((a) => [a.order_id, a]) : []);
  const orderClick = (o) => o.clickid || (attrib.get(o.id) || {}).clickid || '';
  const ids = new Set(dayRows.map((r) => r.clickid));
  for (const o of orders) if (orderClick(o)) ids.add(orderClick(o));
  // Pagamentos que falharam no checkout neste dia (aviso do H&W): entram na sessão do mesmo clique.
  const failed = store.all('SELECT * FROM hw_failed WHERE date = ? AND is_test = 0 ORDER BY failed_at', date);
  const failedByClick = new Map();
  for (const f of failed) { if (!f.clickid) continue; ids.add(f.clickid); if (!failedByClick.has(f.clickid)) failedByClick.set(f.clickid, []); failedByClick.get(f.clickid).push(f); }

  // Todas as conversões dessas sessões (inclusive de ontem, quando o checkout começou antes da meia-noite).
  const convs = [];
  const list = [...ids];
  for (let i = 0; i < list.length; i += 400) {
    const part = list.slice(i, i + 400);
    convs.push(...store.all(`SELECT * FROM rt_conversions WHERE clickid IN (${part.map(() => '?').join(',')}) ORDER BY conv_time`, ...part));
  }
  const byClick = new Map();
  for (const c of convs) { if (!byClick.has(c.clickid)) byClick.set(c.clickid, []); byClick.get(c.clickid).push(c); }
  const ordersByClick = new Map();
  for (const o of orders) { const k = orderClick(o); if (!k) continue; if (!ordersByClick.has(k)) ordersByClick.set(k, []); ordersByClick.get(k).push(o); }

  const sessions = [];
  const accountsByCampaign = new Map(store.all(`SELECT c.id, a.id AS account_id, a.name AS account_name
    FROM da_campaigns c JOIN da_accounts a ON a.id = c.account_id`).map((c) => [c.id, c]));
  for (const c of require('./meta-spend').campaigns()) if (!accountsByCampaign.has(c.id)) accountsByCampaign.set(c.id, c);
  const aliases = new Map(store.all("SELECT id,extra FROM rt_entities WHERE kind='source'").map(s => { let x = {}; try { x = JSON.parse(s.extra || '{}'); } catch {} return [s.id, x.alias || '']; }));
  const players = new Map(store.all('SELECT id, name, pitch_time FROM vt_players').map((p) => [p.id, p]));
  const vslPage = require('./vsl-page'); const vslByPage = vslPage.lookup(convs.map((c) => c.id)); // VSL pelo clique da página, quando a chave da VTurb não veio
  const videoOf = (c) => players.get(vslPage.playerOf(c, vslByPage).id) || null;
  for (const id of ids) {
    const rows = byClick.get(id) || [];
    const ords = ordersByClick.get(id) || [];
    const events = [];
    let icRaw = 0;
    const seen = new Set();
    for (const c of rows) {
      const kind = c.is_purchase ? 'purchase' : c.type === names.ic ? 'ic' : c.type === names.pay ? 'pay' : null;
      if (!kind) continue;
      if (kind === 'ic') icRaw++;
      // o checkout dispara o mesmo evento 2x no mesmo segundo: mostra uma vez só
      const key = kind === 'purchase' ? `purchase|${c.id}` : `${kind}|${String(c.conv_time).slice(0, 19)}`;
      if (seen.has(key)) continue; seen.add(key);
      const video = videoOf(c);
      const origin = checkoutOrigin.decorate(c, false);
      events.push({ kind, at: c.conv_time, amount: c.is_purchase ? c.payout : null, offer: c.offer || '',
        checkout_origin: origin.checkout_origin, checkout_page: origin.checkout_page, checkout_from: origin.checkout_from, checkout_method: origin.checkout_method, checkout_shown: origin.checkout_shown || '',
        vsl_name: video ? video.name : '', vsl_player_id: video ? video.id : '', vsl_pitch_time: video ? video.pitch_time : null });
    }
    for (const o of ords) {
      const a = attrib.get(o.id);
      events.push({ kind: 'order', at: o.paid_at || o.created_at, amount: o.net, order: o.order_number || o.id, status: o.status, how: a ? (ATTRIB_LABEL[a.status] || a.status) : (o.clickid ? 'veio com o clique' : '') });
    }
    const fails = failedByClick.get(id) || [];
    for (const f of fails) events.push({ kind: 'failed', at: f.failed_at, order: f.order_number || f.order_id, tries: f.tries, platform: f.platform });
    events.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    if (!events.length) continue;
    const purchased = events.some((e) => e.kind === 'purchase') || ords.some((o) => o.status === 'PAID');
    const paid = events.some((e) => e.kind === 'pay');
    const lastFail = fails[fails.length - 1] || null;
    const base = {
      // sem conversão do RedTrack no dia, a campanha vem do que o próprio pedido recusado trazia
      rt_campaign: pick(rows, 'rt_campaign') || (lastFail ? lastFail.utm_campaign : ''), country: pick(rows, 'country'), isp: pick(rows, 'isp'), conn: pick(rows, 'conn'),
    };
    const q = quality(base, purchased);
    const main = ords.find((o) => o.status === 'PAID') || ords[0] || null;
    const a = main ? attrib.get(main.id) : null;
    const saleRows = rows.filter((c) => c.is_purchase);
    const videoIds = [...new Set(saleRows.map((c) => { const v = videoOf(c); return v ? v.id : ''; }))];
    const video = videoIds.length === 1 ? players.get(videoIds[0]) : null;
    // O nome pode se repetir entre contas. Só identifica por um único ID de campanha na sessão.
    const campaignIds = [...new Set(rows.map((c) => c.rt_campaign_id).filter(Boolean))];
    if (!campaignIds.length && lastFail && lastFail.utm_id) campaignIds.push(lastFail.utm_id);
    const metaSource = rows.every(c => !aliases.get(c.source_id) || ['facebook', 'meta'].includes(aliases.get(c.source_id)));
    const account = campaignIds.length === 1 && metaSource ? accountsByCampaign.get(campaignIds[0]) : null;
    const originEvents = events.some(e => e.kind === 'purchase') ? events.filter(e => e.kind === 'purchase') : events.filter(e => e.kind !== 'order');
    const originPages = [...new Set(originEvents.map(e => e.checkout_page || ''))];
    const origin = originPages.length === 1 && originPages[0] ? originEvents[0] : null;
    sessions.push({
      checkout_origin: origin?.checkout_origin || '', checkout_page: origin?.checkout_page || '', checkout_from: origin?.checkout_from || '', checkout_method: origin?.checkout_method || '', checkout_shown: origin?.checkout_shown || '',
      checkout_status: origin ? 'identified' : originPages.filter(Boolean).length ? 'multiple' : 'missing',
      source: pick(rows, 'source'), source_id: pick(rows, 'source_id'),
      account_id: account ? account.account_id : '', account_name: account ? (account.account_name || '') : '',
      vsl_name: video ? video.name : '', vsl_player_id: video ? video.id : '', vsl_pitch_time: video ? video.pitch_time : null,
      vsl_status: video ? 'identified' : videoIds.filter(Boolean).length ? 'multiple' : 'unassigned',
      id, first_at: events[0].at, last_at: events[events.length - 1].at,
      // "recusado" = o pagamento falhou e a pessoa não comprou depois; quem comprou depois conta como venda
      stage: purchased ? 'venda' : lastFail ? 'recusado' : paid ? 'pagamento' : 'checkout', quality: q.quality, reason: q.reason,
      refusal: lastFail ? { number: lastFail.order_number || lastFail.order_id, at: lastFail.failed_at, count: fails.length, tries: fails.reduce((t, f) => t + (f.tries || 1), 0), platform: lastFail.platform, recovered: purchased } : null,
      ic_raw: icRaw, events,
      offer: pick(rows, 'offer'), offer_id: pick(rows, 'offer_id'), product: main ? main.product : (lastFail ? lastFail.product : ''),
      campaign: base.rt_campaign, campaign_status: campaignStatus(base.rt_campaign), campaign_id: pick(rows, 'rt_campaign_id') || (lastFail ? lastFail.utm_id : ''), adset: pick(rows, 'rt_adgroup') || (lastFail ? lastFail.utm_term : ''), ad: pick(rows, 'rt_ad') || (lastFail ? lastFail.utm_content : ''), placement: pick(rows, 'placement'),
      country: base.country, region: pick(rows, 'region'), city: pick(rows, 'city'),
      device: pick(rows, 'device'), os: pick(rows, 'os'), browser: pick(rows, 'browser'), isp: base.isp,
      order: main ? { id: main.id, number: main.order_number || main.id, net: main.net, status: main.status, at: main.paid_at || main.created_at, attrib: a ? a.status : null, how: a ? (ATTRIB_LABEL[a.status] || a.status) : (main.clickid ? 'veio com o clique' : '') } : null,
      revenue: ords.filter((o) => o.status === 'PAID').reduce((t, o) => t + (o.net || 0), 0) || events.filter((e) => e.kind === 'purchase').reduce((t, e) => t + (e.amount || 0), 0),
    });
  }
  // Vendas da H&W sem nenhum clique conhecido: aparecem como sessão "sem clique".
  for (const o of orders) {
    if (orderClick(o) || o.status !== 'PAID') continue;
    const a = attrib.get(o.id);
    sessions.push({
      id: `pedido:${o.id}`, no_click: true, first_at: o.paid_at || o.created_at, last_at: o.paid_at || o.created_at, stage: 'venda', quality: 'ok', reason: '', ic_raw: 0,
      account_id: '', account_name: '', campaign_status: campaignStatus(o.utm_campaign),
      events: [{ kind: 'order', at: o.paid_at || o.created_at, amount: o.net, order: o.order_number || o.id, status: o.status, how: a ? (ATTRIB_LABEL[a.status] || a.status) : 'sem clique' }],
      offer: '', product: o.product || '', campaign: o.utm_campaign || '', adset: '', ad: '', placement: '', country: '', region: '', city: '', device: '', os: '', browser: '', isp: '',
      order: { id: o.id, number: o.order_number || o.id, net: o.net, status: o.status, at: o.paid_at || o.created_at, attrib: a ? a.status : null, how: a ? (ATTRIB_LABEL[a.status] || a.status) : 'sem clique' },
      revenue: o.net || 0,
    });
  }
  // Pagamento recusado que chegou sem o clique do RedTrack: aparece sozinho, fora do funil.
  for (const f of failed) {
    if (f.clickid) continue;
    sessions.push({
      id: `recusa:${f.order_id}`, no_click: true, first_at: f.failed_at, last_at: f.failed_at, stage: 'recusado', quality: 'ok', reason: '', ic_raw: 0,
      account_id: '', account_name: '', campaign_status: campaignStatus(f.utm_campaign),
      refusal: { number: f.order_number || f.order_id, at: f.failed_at, count: 1, tries: f.tries || 1, platform: f.platform, recovered: false },
      events: [{ kind: 'failed', at: f.failed_at, order: f.order_number || f.order_id, tries: f.tries, platform: f.platform }],
      offer: '', product: f.product || '', campaign: f.utm_campaign || '', campaign_id: f.utm_id || '', adset: f.utm_term || '', ad: f.utm_content || '', placement: '', country: '', region: '', city: '', device: '', os: '', browser: '', isp: '',
      order: null, revenue: 0,
    });
  }
  sessions.sort((x, y) => String(y.last_at).localeCompare(String(x.last_at)));

  // ---- funil (uma sessão = um clique que chegou ao checkout) ----
  // Quem teve o pagamento recusado tentou pagar: conta como qualificado, e o total de recusados vai à parte.
  const funnel = { total: sessions.filter((s) => !s.no_click).length, dropoff: 0, nao_qualificados: 0, qualificados: 0, recusados: 0, vendas: 0 };
  for (const s of sessions) {
    if (s.no_click) continue;
    if (s.stage === 'venda') funnel.vendas++;
    else if (s.quality !== 'ok') funnel.nao_qualificados++;
    else if (s.stage === 'recusado') { funnel.qualificados++; funnel.recusados++; }
    else if (s.stage === 'pagamento') funnel.qualificados++;
    else funnel.dropoff++;
  }

  // ---- indicadores (vendas = pedidos pagos da H&W mais as compras das ofertas fora do H&W; sem nenhum pedido, as compras do RedTrack) ----
  const real = sessions.filter((s) => !s.no_click && s.quality === 'ok');
  const paidOrders = orders.filter((o) => o.status === 'PAID' && o.net > 0);
  // Ofertas fora do H&W (Everflow): a venda não vira pedido do H&W, então entra pela compra do RedTrack ou pelo aviso direto.
  const direct = require('./direct-sales').dayPurchases(date);
  const saleTimes = (paidOrders.length ? [...paidOrders.map((o) => o.paid_at || o.created_at), ...direct.map((d) => d.at)]
    : convs.filter((c) => c.is_purchase && c.date === date).map((c) => c.conv_time)).map((t) => Date.parse(t)).filter(Number.isFinite).sort((a, b) => a - b);
  const sales = saleTimes.length;
  const revenue = paidOrders.length ? paidOrders.reduce((t, o) => t + (o.net || 0), 0) + direct.reduce((t, d) => t + (d.payout || 0), 0) : convs.filter((c) => c.is_purchase && c.date === date).reduce((t, c) => t + (c.payout || 0), 0);
  const ic = real.length; // quem comprou é sempre "ok"
  const icq = real.filter((s) => s.stage === 'pagamento' || s.stage === 'recusado' || s.stage === 'venda').length;
  const last = saleTimes.length ? saleTimes[saleTimes.length - 1] : null;
  // Recusas do dia: pessoas (com ou sem clique) cujo pagamento falhou; "recuperada" = comprou depois no mesmo clique.
  const refused = sessions.filter((s) => s.refusal && s.quality === 'ok');
  const refusedLost = refused.filter((s) => !s.refusal.recovered).length;
  const kpis = {
    refused: refusedLost, refused_recovered: refused.length - refusedLost,
    refusal_rate: refusedLost + sales ? refusedLost / (refusedLost + sales) : null,
    last_sale_at: last ? new Date(last).toISOString() : null,
    since_last_sale_s: last ? Math.max(0, Math.round((now - last) / 1000)) : null,
    sale_every_s: saleTimes.length >= 2 ? Math.round((saleTimes[saleTimes.length - 1] - saleTimes[0]) / 1000 / (saleTimes.length - 1)) : null,
    ic, ic_qualified: icq, sales, sales_direct: direct.length, revenue: Math.round(revenue * 100) / 100,
    cr: ic ? sales / ic : null, cr_qualified: icq ? Math.min(1, sales / icq) : null,
    filtered: { robo: sessions.filter((s) => s.quality === 'robo').length, teste: sessions.filter((s) => s.quality === 'teste').length,
      duplicados: sessions.reduce((t, s) => t + Math.max(0, s.ic_raw - 1), 0) },
  };

  // ---- avisos de rastreamento ----
  const warnings = [];
  for (const o of orders) {
    if (o.status !== 'PAID') continue;
    const a = attrib.get(o.id);
    const base = { order: o.order_number || o.id, at: o.paid_at || o.created_at, net: o.net, clickid: orderClick(o) };
    if (a && ['ambiguous', 'not_found', 'error'].includes(a.status)) {
      warnings.push({ ...base, level: a.status === 'error' ? 'bad' : 'warn', text: a.status === 'ambiguous' ? `Venda sem clique com ${a.candidates || 2} checkouts no mesmo horário: o painel não lançou para não errar. Confira o subid1 do pedido na H&W.`
        : a.status === 'not_found' ? 'Venda sem clique e sem checkout no RedTrack: não entrou no RedTrack nem no Meta.' : `Erro ao lançar no RedTrack: ${a.response || 'sem resposta'}. O painel tenta de novo.` });
    } else if (a && a.status === 'waiting') {
      warnings.push({ ...base, level: 'info', text: 'Aguardando a compra chegar ao RedTrack (o painel lança sozinho se não chegar em poucos minutos).' });
    } else if (!orderClick(o)) {
      warnings.push({ ...base, level: 'warn', text: 'Venda sem clique: o RedTrack não sabe de qual anúncio veio.' });
    } else if (!(byClick.get(orderClick(o)) || []).some((c) => c.is_purchase)) {
      const age = (now - Date.parse(base.at)) / 60000;
      if (age > 10) warnings.push({ ...base, level: 'warn', text: 'Venda com clique, mas a compra ainda não aparece no RedTrack.' });
    }
  }
  const orderClicks = new Set(orders.map(orderClick).filter(Boolean));
  const directClicks = new Set(direct.map((d) => d.clickid).filter(Boolean));
  for (const s of sessions) {
    if (s.no_click || orderClicks.has(s.id) || directClicks.has(s.id) || !s.events.some((e) => e.kind === 'purchase')) continue;
    if (orders.length) warnings.push({ order: '', at: s.last_at, net: s.revenue, clickid: s.id, level: 'info', text: 'Compra no RedTrack sem pedido da H&W neste dia (teste, compra lançada à mão ou pedido de outro dia).' });
  }
  warnings.sort((x, y) => String(y.at).localeCompare(String(x.at)));

  return { date, tz: panelTz.current(), is_today: date === today(), generated_at: new Date(now).toISOString(), funnel, kpis, warnings, sessions };
}

module.exports = { pull, chase, pullState, resetPull, feed, quality, BOT_ISP, PULL_EVERY_MS };
