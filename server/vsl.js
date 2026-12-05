'use strict';
// VSL: junta o que o VTurb vê dentro da página (visita, play, pitch, clique no botão) com o que o painel já tem
// (gasto do Meta, cliques e vendas do RedTrack, pedidos do H&W). É o funil inteiro, do anúncio à compra.
const store = require('./db');
const metrics = require('./metrics');
const vturb = require('./integrations/vturb');
const vslSales = require('./vsl-sales');
const { safeDiv, num } = require('./util');

const SUMS = ['views', 'visitors', 'plays', 'players', 'finished', 'clicks', 'clickers', 'over_pitch', 'under_pitch', 'conversions', 'amount_usd'];
const zero = () => Object.fromEntries(SUMS.map((k) => [k, 0]));
const simple = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

/** Taxas da VSL a partir das contagens. */
function rates(m) {
  return {
    ...m,
    play_rate: safeDiv(m.players, m.visitors),          // de quem abriu a página, quantos deram play
    pitch_rate: safeDiv(m.over_pitch, m.players),       // de quem deu play, quantos chegaram ao pitch (oferta)
    click_rate: safeDiv(m.clickers, m.visitors),        // de quem abriu a página, quantos clicaram no botão
    pitch_click_rate: safeDiv(m.clickers, m.over_pitch), // de quem viu a oferta, quantos clicaram
  };
}

/**
 * Compara a taxa de uma linha com a do restante do tráfego (teste de duas proporções).
 * Devolve 'acima' / 'abaixo' só quando a diferença dificilmente é acaso (|z| >= 1,96) e há volume.
 */
function versusRest(x, n, X, N, minN = 40) {
  const n2 = N - n; const x2 = X - x;
  if (n < minN || n2 < minN) return '';
  const p1 = x / n; const p2 = x2 / n2; const p = X / N;
  const se = Math.sqrt(p * (1 - p) * (1 / n + 1 / n2));
  if (!(se > 0)) return '';
  const z = (p1 - p2) / se;
  return z >= 1.96 ? 'acima' : z <= -1.96 ? 'abaixo' : '';
}

function playerTotals(from, to) {
  const map = new Map();
  for (const r of store.all(`SELECT player_id, ${SUMS.map((k) => `SUM(${k}) AS ${k}`).join(', ')} FROM vt_daily WHERE date >= ? AND date <= ? GROUP BY player_id`, from, to)) map.set(r.player_id, r);
  return map;
}

function originRows(playerIds, from, to, qkey) {
  if (!playerIds.length) return [];
  const marks = playerIds.map(() => '?').join(',');
  return store.all(`SELECT qvalue, ${SUMS.map((k) => `SUM(${k}) AS ${k}`).join(', ')} FROM vt_origin_daily
                    WHERE player_id IN (${marks}) AND qkey = ? AND date >= ? AND date <= ? GROUP BY qvalue`, ...playerIds, qkey, from, to);
}

/** Linha de origem (VTurb) + linha do painel (gasto e vendas) para a mesma campanha / conjunto / anúncio. */
function joined(label, v, p, tot) {
  const m = rates(v);
  const row = {
    label, ...m,
    spend: p ? p.spend : null, revenue: p ? p.revenue : null, purchases: p ? p.purchases : null, ic: p ? p.ic : null, rt_clicks: p ? p.clicks : null,
    cpa: p ? safeDiv(p.spend, p.purchases) : null, roas: p ? safeDiv(p.revenue, p.spend) : null,
    arrive_rate: p ? safeDiv(v.visitors, p.clicks) : null,         // dos cliques no anúncio, quantos chegaram a abrir a página
    cost_per_pitch: p ? safeDiv(p.spend, v.over_pitch) : null,     // quanto custa cada pessoa que chega à oferta
    matched: !!p,
  };
  // Qualidade do tráfego: retenção até o pitch e clique no botão, contra o resto do tráfego do mesmo vídeo.
  row.pitch_vs = versusRest(v.over_pitch, v.players, tot.over_pitch, tot.players);
  row.click_vs = versusRest(v.clickers, v.visitors, tot.clickers, tot.visitors);
  return row;
}

// ---- origem pelo clique (click ID do RedTrack) -------------------------------------------------------
const CLICK_DIMS = {
  creative: 'c.rt_ad', campaign: 'c.rt_campaign_id', adset: 'c.rt_adgroup', placement: 'c.placement',
  country: 'c.country', os: 'c.os', device: 'c.device', hour: 'c.hour',
};
const DEVICE = { DevicePhone: 'Celular', DeviceTablet: 'Tablet', DeviceDesktop: 'Computador', DeviceTV: 'TV' };
const NO_CLICK = '(clique não encontrado no RedTrack)';
// Curva "até onde assistem": o vídeo em 40 fatias de 2,5%. Para cada fatia, quantos de quem deu play chegaram nela.
const STEP = 2.5; const STEPS = 40;
/** O "começo" da VSL: 5 minutos em vídeos longos; um quarto do vídeo nos curtos. É onde o anúncio e a página precisam combinar. */
const stayPoint = (duration) => { const d = Number(duration) || 0; return d >= 1200 ? 300 : Math.round(d * 0.25); };
const stillWatching = (counts) => { const out = new Array(STEPS).fill(0); let acc = 0; for (let i = STEPS - 1; i >= 0; i--) { acc += counts[i] || 0; out[i] = acc; } return out; };

/**
 * A VSL por anúncio, campanha, conjunto, posicionamento, país, sistema, aparelho e hora do clique — juntando cada
 * sessão do VTurb ao clique do RedTrack que a trouxe. Devolve null se ainda não há dados clique a clique no período.
 */
function clickOrigins(playerIds, from, to, product) {
  if (!playerIds.length) return null;
  const marks = playerIds.map(() => '?').join(',');
  const args = [...playerIds, from, to];
  const cover = store.get(`SELECT COUNT(*) AS n, SUM(CASE WHEN c.id IS NULL THEN 0 ELSE 1 END) AS matched FROM vt_clicks v LEFT JOIN rt_clicks c ON c.id = v.clickid WHERE v.player_id IN (${marks}) AND v.date >= ? AND v.date <= ?`, ...args);
  if (!cover || !cover.n) return null;
  const filters = product ? { product } : {};
  // As campanhas do RedTrack que mandam tráfego para este vídeo (para contar os cliques que nem chegaram à página).
  const rtCamps = store.all(`SELECT DISTINCT c.campaign_id AS id FROM vt_clicks v JOIN rt_clicks c ON c.id = v.clickid WHERE v.player_id IN (${marks}) AND v.date >= ? AND v.date <= ? AND c.campaign_id != ''`, ...args).map((r) => r.id);
  const campMarks = rtCamps.map(() => '?').join(',') || "''";
  const icType = (store.getSetting('redtrack.conversion_types') || {})[store.getSetting('redtrack.ic_type')] || 'InitiateCheckout';
  const first = vturb.player(playerIds[0]) || {};
  const duration = Number(first.duration) || 0; const stayAt = stayPoint(duration);
  const stayPct = duration ? (stayAt / duration) * 100 : 101;
  const out = { source: 'clickid', coverage: safeDiv(cover.matched, cover.n), sessions: cover.n, stay_at: duration ? stayAt : null, duration, step: STEP };
  const panelCamps = metrics.breakdown({ from, to, dim: 'meta_campaign', filters }).rows;
  for (const [name, col] of Object.entries(CLICK_DIMS)) {
    const key = `CASE WHEN c.id IS NULL THEN '${NO_CLICK}' ELSE COALESCE(NULLIF(CAST(${col} AS TEXT), ''), '(vazio)') END`;
    const rows = store.all(`SELECT ${key} AS k, MAX(c.rt_campaign) AS cname, COUNT(*) AS visitors,
        SUM(CASE WHEN v.started > 0 THEN 1 ELSE 0 END) AS players, SUM(CASE WHEN v.over_pitch > 0 THEN 1 ELSE 0 END) AS over_pitch,
        SUM(CASE WHEN v.clicked > 0 THEN 1 ELSE 0 END) AS clickers, SUM(CASE WHEN v.finished > 0 THEN 1 ELSE 0 END) AS finished,
        SUM(v.viewed) AS views, SUM(v.started) AS plays, SUM(v.clicked) AS clicks, SUM(v.conversions) AS conversions, SUM(v.amount_usd) AS amount_usd,
        SUM(CASE WHEN v.started > 0 THEN v.watched ELSE 0 END) AS watched_sum, SUM(CASE WHEN v.started > 0 AND v.watched >= ? THEN 1 ELSE 0 END) AS stayed
      FROM vt_clicks v LEFT JOIN rt_clicks c ON c.id = v.clickid WHERE v.player_id IN (${marks}) AND v.date >= ? AND v.date <= ? GROUP BY k`, stayPct, ...args);
    const tot = rows.reduce((a, r) => { for (const k of ['visitors', 'players', 'over_pitch', 'clickers', 'stayed']) a[k] += r[k] || 0; return a; }, { visitors: 0, players: 0, over_pitch: 0, clickers: 0, stayed: 0 });
    // Até onde assistem, por linha: quantos de quem deu play pararam em cada fatia do vídeo.
    const stops = new Map();
    for (const r of store.all(`SELECT ${key} AS k, MIN(${STEPS - 1}, CAST(v.watched / ${STEP} AS INTEGER)) AS b, COUNT(*) AS n
      FROM vt_clicks v LEFT JOIN rt_clicks c ON c.id = v.clickid WHERE v.player_id IN (${marks}) AND v.date >= ? AND v.date <= ? AND v.started > 0 GROUP BY k, b`, ...args)) {
      if (!stops.has(r.k)) stops.set(r.k, new Array(STEPS).fill(0));
      stops.get(r.k)[r.b] += r.n;
    }
    if (!out.curve) { const all = new Array(STEPS).fill(0); for (const c of stops.values()) for (let i = 0; i < STEPS; i++) all[i] += c[i]; out.curve = stillWatching(all); }
    const kcol = `COALESCE(NULLIF(CAST(${col} AS TEXT), ''), '(vazio)')`;
    const clicks = new Map(store.all(`SELECT ${kcol} AS k, COUNT(*) AS n FROM rt_clicks c WHERE c.date >= ? AND c.date <= ? AND c.campaign_id IN (${campMarks}) GROUP BY k`, from, to, ...rtCamps).map((r) => [r.k, r.n]));
    const conv = new Map(store.all(`SELECT ${kcol} AS k, SUM(x.is_purchase) AS purchases, SUM(CASE WHEN x.type = ? THEN 1 ELSE 0 END) AS ic, SUM(CASE WHEN x.is_purchase = 1 THEN x.payout ELSE 0 END) AS revenue
      FROM rt_conversions x JOIN rt_clicks c ON c.id = x.clickid LEFT JOIN vsl_page_attrib pa ON pa.conv_id = x.id WHERE x.date >= ? AND x.date <= ?
        AND ((x.vsl_key_status = 'identified' AND x.vsl_player_id IN (${marks})) OR (x.vsl_key_status != 'identified' AND pa.player_id IN (${marks}))) GROUP BY k`, icType, from, to, ...playerIds, ...playerIds).map((r) => [r.k, r]));
    // Gasto: só existe por campanha, conjunto e anúncio (o Meta não informa por país, aparelho ou hora).
    let money = null;
    if (name === 'campaign') money = new Map(panelCamps.map((c) => [String(c.rt_campaign_id || ''), c]));
    if (name === 'creative' || name === 'adset') {
      money = new Map();
      for (const r of metrics.breakdown({ from, to, dim: name, filters }).rows) {
        const k = simple(r.label); const g = money.get(k);
        if (!g) money.set(k, { spend: r.spend, revenue: r.revenue, purchases: r.purchases, ic: r.ic, clicks: r.clicks });
        else { g.spend += r.spend; g.revenue += r.revenue; g.purchases += r.purchases; g.ic += r.ic; g.clicks += r.clicks; }
      }
    }
    const built = rows.map((v) => {
      const p = money ? money.get(name === 'campaign' ? v.k : simple(v.k)) : null;
      const cv = conv.get(v.k);
      const rtClicks = clicks.get(v.k) || (p ? p.clicks : null);
      const m = rates({ ...zero(), ...v });
      let label = v.k;
      if (name === 'campaign' && v.k !== NO_CLICK) label = (p && p.label) || v.cname || `ID ${v.k}`;
      if (name === 'device') label = DEVICE[v.k] || v.k;
      if (name === 'hour' && /^\d+$/.test(v.k)) label = `${String(v.k).padStart(2, '0')}h`;
      const purchases = cv ? cv.purchases : 0;
      return {
        label, id: name === 'campaign' ? v.k : undefined, sort_key: name === 'hour' && /^\d+$/.test(v.k) ? Number(v.k) : undefined, ...m,
        watch_avg: v.players ? v.watched_sum / v.players / 100 : null, // fração do vídeo assistida, em média, por quem deu play
        stayed: v.stayed || 0, stay_rate: duration ? safeDiv(v.stayed || 0, v.players) : null, // de quem deu play, quantos passaram do começo
        stay_vs: duration ? versusRest(v.stayed || 0, v.players, tot.stayed, tot.players) : '',
        curve: v.players >= 30 && stops.has(v.k) ? stillWatching(stops.get(v.k)) : null,
        rt_clicks: rtClicks, arrive_rate: rtClicks ? safeDiv(v.visitors, rtClicks) : null,
        // Neste recorte o gasto é da campanha inteira; não o divida pelas vendas de um único vídeo.
        spend: p ? p.spend : null, revenue: cv ? cv.revenue : 0, purchases, ic: p ? p.ic : (cv ? cv.ic : 0),
        cpa: null, roas: null, cost_per_pitch: null,
        sale_rate: safeDiv(purchases, v.over_pitch), // de quem chegou à oferta, quantos compraram
        matched: money ? !!p : true, status: name === 'campaign' && p && p.meta ? p.meta.status : undefined,
        pitch_vs: versusRest(v.over_pitch, v.players, tot.over_pitch, tot.players), click_vs: versusRest(v.clickers, v.visitors, tot.clickers, tot.visitors),
      };
    });
    // Compra entre quem chegou à oferta: acima/abaixo do restante (aponta problema ou vantagem DEPOIS da VSL).
    const sales = built.reduce((a, r) => a + (r.purchases || 0), 0); const pitch = built.reduce((a, r) => a + (r.over_pitch || 0), 0);
    for (const r of built) r.sale_vs = versusRest(Math.min(r.purchases || 0, r.over_pitch), r.over_pitch, Math.min(sales, pitch), pitch, 25);
    out[name] = built.sort((a, b) => b.visitors - a.visitors);
    out.totals = out.totals || { purchases: sales, over_pitch: pitch };
  }
  return out;
}

/** A VSL por origem: pelo clique do RedTrack quando há dados; senão, pelos parâmetros UTM que o VTurb vê na página. */
function origins(playerIds, from, to, product) {
  const byClick = clickOrigins(playerIds, from, to, product);
  if (byClick) return byClick;
  const filters = product ? { product } : {};
  const sumAll = (rows) => rows.reduce((a, r) => { for (const k of SUMS) a[k] += r[k] || 0; return a; }, zero());
  const out = { source: 'utm' };
  // Campanha: utm_id é o ID da campanha no Meta — o mesmo que o painel usa.
  const byId = originRows(playerIds, from, to, 'utm_id');
  const camps = metrics.breakdown({ from, to, dim: 'meta_campaign', filters }).rows;
  if (byId.length) {
    const tot = sumAll(byId); const idx = new Map(camps.map((c) => [String(c.rt_campaign_id || ''), c]));
    out.campaign = byId.map((v) => { const p = idx.get(v.qvalue); return { ...joined(p ? p.label : `ID ${v.qvalue}`, v, p, tot), id: v.qvalue, status: p && p.meta ? p.meta.status : null }; });
  } else {
    const byName = originRows(playerIds, from, to, 'utm_campaign');
    const tot = sumAll(byName); const idx = new Map(camps.map((c) => [simple(c.label), c]));
    out.campaign = byName.map((v) => { const p = idx.get(simple(v.qvalue)); return { ...joined(v.qvalue, v, p, tot), id: p ? p.rt_campaign_id : '', status: p && p.meta ? p.meta.status : null }; });
  }
  // Anúncio (criativo) e conjunto: pelo nome, somando as campanhas em que aparecem.
  for (const [name, qkey, dim] of [['creative', 'utm_content', 'creative'], ['adset', 'utm_term', 'adset']]) {
    // utm_content pode vir como "nome do anúncio|id do anúncio": o que identifica o criativo é o nome.
    const merged = new Map();
    for (const r of originRows(playerIds, from, to, qkey)) {
      const label = String(r.qvalue).split('|')[0].trim() || r.qvalue;
      const g = merged.get(label);
      if (!g) merged.set(label, { ...r, qvalue: label }); else for (const k of SUMS) g[k] += r[k] || 0;
    }
    const rows = [...merged.values()];
    const tot = sumAll(rows);
    const idx = new Map();
    for (const r of metrics.breakdown({ from, to, dim, filters }).rows) {
      const k = simple(r.label);
      const g = idx.get(k);
      if (!g) idx.set(k, { spend: r.spend, revenue: r.revenue, purchases: r.purchases, ic: r.ic, clicks: r.clicks });
      else { g.spend += r.spend; g.revenue += r.revenue; g.purchases += r.purchases; g.ic += r.ic; g.clicks += r.clicks; }
    }
    out[name] = rows.map((v) => joined(v.qvalue, v, idx.get(simple(v.qvalue)), tot));
  }
  for (const k of ['campaign', 'creative', 'adset']) out[k].sort((a, b) => b.visitors - a.visitors);
  // UTMs agregadas não ligam uma compra ao vídeo. Não apresentar totais do produto como vendas desta VSL.
  for (const k of ['campaign', 'creative', 'adset']) for (const r of out[k]) Object.assign(r, { purchases: null, revenue: null, cpa: null, roas: null, cost_per_pitch: null });
  return out;
}

/** Tudo o que a tela da VSL mostra para um vídeo num período. */
function overview({ from, to, playerId }) {
  const all = vturb.players();
  const sales = vslSales.report(from, to);
  const totals = playerTotals(from, to);
  const last = store.snapshot('vturb.last_sync');
  const list = all.map((p) => ({ id: p.id, name: p.name, product: p.product || '', pitch_time: p.pitch_time, duration: p.duration, created_at: p.created_at,
    identified_purchases: (sales.byPlayer.get(p.id) || {}).purchases || 0, ...rates(totals.get(p.id) || zero()) }))
    .sort((a, b) => b.visitors - a.visitors || (a.created_at < b.created_at ? 1 : -1));
  const base = { from, to, configured: vturb.configured(), last_sync: last ? last.value : null, players: list, products: [...new Set([...metrics.breakdown({ from, to, dim: 'product' }).rows.map((r) => r.label), ...list.map((p) => p.product)].filter(Boolean))] };
  const sel = list.find((p) => p.id === playerId) || list.find((p) => p.visitors > 0) || list[0];
  if (!sel) return { ...base, player: null };
  const product = sel.product;
  const filters = product ? { product } : {};
  const panel = metrics.breakdown({ from, to, dim: 'date', filters });
  const panelDays = new Map(panel.rows.map((r) => [r.key, r]));
  const exact = sales.byPlayer.get(sel.id) || { purchases: 0, revenue: 0 };
  const allocation = attributed(from, to).get(sel.id);
  const spend = allocation && allocation.spend > 0 ? allocation.spend : null;
  const saleDays = new Map();
  for (const s of sales.rows.filter((s) => s.status === 'identified' && s.player_id === sel.id)) {
    const v = saleDays.get(s.date) || { purchases: 0, revenue: 0 }; v.purchases++; v.revenue += s.revenue; saleDays.set(s.date, v);
  }
  const videoDays = new Map(store.all('SELECT * FROM vt_daily WHERE player_id = ? AND date >= ? AND date <= ?', sel.id, from, to).map((d) => [d.date, d]));
  for (const date of saleDays.keys()) if (!videoDays.has(date)) videoDays.set(date, { ...zero(), date, player_id: sel.id });
  const days = [...videoDays.values()].sort((a, b) => a.date.localeCompare(b.date)).map((d) => {
    const p = panelDays.get(d.date);
    const s = saleDays.get(d.date) || { purchases: 0, revenue: 0 };
    return { ...rates(d), spend: p ? p.spend : 0, ...s, rt_clicks: p ? p.clicks : 0, ic: p ? p.ic : 0 };
  });
  // Vários vídeos do mesmo produto (teste A/B): o funil do anúncio à compra só fecha somando todos.
  const siblings = list.filter((p) => product && p.product === product && p.visitors > 0);
  const shared = siblings.length > 1;
  const t = panel.total;
  const hw = metrics.hwCompare({ from, to });
  const funnel = [
    { step: 'Cliques no anúncio', value: t.clicks, source: 'RedTrack', scope: 'product' },
    { step: 'Abriram a página', value: sel.visitors, source: 'VTurb' },
    { step: 'Deram play', value: sel.players, source: 'VTurb' },
    { step: 'Chegaram ao pitch', value: sel.over_pitch, source: 'VTurb' },
    { step: 'Clicaram no botão', value: sel.clickers, source: 'VTurb' },
    { step: 'Iniciaram checkout', value: t.ic, source: 'RedTrack', scope: 'product' },
    { step: 'Dados de pagamento', value: t.payinfo, source: 'RedTrack', scope: 'product' },
    { step: 'Compras com esta VSL', value: exact.purchases, source: 'RedTrack · chave da VSL', scope: 'player' },
  ];
  return {
    ...base, player: sel, product, shared_product: shared, siblings: shared ? siblings.map((p) => p.id) : [],
    sales: { ...sales.summary, rows: sales.rows.slice(0, 200), shown: Math.min(sales.rows.length, 200) },
    days, funnel, panel: { spend, ...exact, conversion_rate: safeDiv(exact.purchases, sel.players), clicks: t.clicks, ic: t.ic, payinfo: t.payinfo, roas: spend && safeDiv(exact.revenue, spend), cpa: spend && safeDiv(spend, exact.purchases), hw_orders: hw.has_hw ? hw.totals.hw_count : null },
    origins: origins([sel.id], from, to, product),
    // As UTMs que o VTurb enxerga na URL da página (independente do cruzamento pelo clique).
    utm: (() => { const r = store.get("SELECT SUM(visitors) AS visitors, MIN(date) AS since FROM vt_origin_daily WHERE player_id = ? AND qkey = 'utm_source' AND date >= ? AND date <= ?", sel.id, from, to); return { visitors: (r && r.visitors) || 0, since: (r && r.since) || null }; })(),
    // Vendas que o próprio VTurb registra (quando a plataforma de vendas está ligada a ele).
    vturb_sales: { count: sel.conversions || 0, amount_usd: sel.amount_usd || 0 },
    has_origin: !!(store.get('SELECT 1 AS x FROM vt_clicks WHERE player_id = ? AND date >= ? AND date <= ? LIMIT 1', sel.id, from, to) || store.get('SELECT 1 AS x FROM vt_origin_daily WHERE player_id = ? AND date >= ? AND date <= ? LIMIT 1', sel.id, from, to)),
  };
}

// ---- comparar vídeos ----------------------------------------------------------------------------------
const MAX_COMPARE = 4;
// Momentos da curva que viram linha na tabela (só os que existem no vídeo).
const CHECKPOINTS = [30, 60, 180, 300, 600, 1200, 1800, 2700];
const GRID_STEPS = [1, 2, 5, 10, 15, 20, 30, 60, 120];
const round1 = (x) => Math.round(x * 10) / 10;

/** Duas proporções independentes: 'acima' / 'abaixo' quando a diferença dificilmente é acaso (|z| >= 1,96). */
function twoProp(x1, n1, x2, n2, minN = 30) {
  if (!(n1 >= minN && n2 >= minN)) return '';
  const p = (x1 + x2) / (n1 + n2);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  if (!(se > 0)) return '';
  const z = (x1 / n1 - x2 / n2) / se;
  return z >= 1.96 ? 'acima' : z <= -1.96 ? 'abaixo' : '';
}

/**
 * Gasto estimado de cada vídeo, distribuído pelas visitas da campanha por dia.
 * Vendas nunca são rateadas: vêm da chave de cada compra no RedTrack.
 */
function attributed(from, to) {
  const rows = store.all(`SELECT v.player_id AS pid, v.date, c.rt_campaign_id AS camp, COUNT(DISTINCT v.clickid) AS n
    FROM vt_clicks v JOIN rt_clicks c ON c.id = v.clickid
    WHERE v.date >= ? AND v.date <= ? AND c.rt_campaign_id IS NOT NULL AND c.rt_campaign_id != '' GROUP BY v.player_id, v.date, c.rt_campaign_id`, from, to);
  const cell = new Map();
  for (const r of rows) { const key = `${r.date}|${r.camp}`; const g = cell.get(key) || { n: 0, videos: 0 }; g.n += r.n; g.videos++; cell.set(key, g); }
  const money = new Map();
  for (const r of metrics.loadDaily(from, to)) {
    if (!r.rt_campaign_id) continue;
    const key = `${r.date}|${r.rt_campaign_id}`; const g = money.get(key) || { spend: 0 };
    g.spend += r.spend || 0; money.set(key, g);
  }
  const out = new Map();
  for (const r of rows) {
    const key = `${r.date}|${r.camp}`; const c = cell.get(key); const m = money.get(key);
    const o = out.get(r.pid) || { spend: 0, sessions: 0, exclusive: 0, campaigns: new Set() };
    o.sessions += r.n; if (c.videos === 1) o.exclusive += r.n; o.campaigns.add(r.camp);
    if (m) {
      const share = r.n / c.n;
      o.spend += m.spend * share;
    }
    out.set(r.pid, o);
  }
  return out;
}

/** Quantos ainda assistiam em cada segundo do vídeo (a curva do VTurb vem em trechos). */
function perSecond(points, duration) {
  const out = new Float64Array(duration + 1); let j = 0; let cur = points.length ? points[0].users : 0;
  for (let s = 0; s <= duration; s++) { while (j < points.length && points[j].t <= s) { cur = points[j].users; j++; } out[s] = cur; }
  return out;
}

/** A curva de retenção de um vídeo pronta para comparar: na grade de tempo comum, em % do vídeo e nos momentos-chave. */
function shapeRetention(ret, p, grid) {
  const points = (ret && ret.points) || [];
  if (!points.length) return { ok: false, error: 'O VTurb não devolveu a curva de retenção deste vídeo no período.' };
  if (!(points[0].users > 0)) return { ok: false, error: 'Ninguém deu play neste vídeo no período: não há curva de retenção.' };
  const duration = Math.max(1, Math.round(Number(p.duration) || points[points.length - 1].t || 1));
  const sec = perSecond(points, duration);
  const top = Math.max(1, points[0].users);
  const rate = (s) => sec[Math.max(0, Math.min(duration, Math.round(s)))] / top;
  const time = []; for (let t = 0; t <= grid.max; t += grid.step) time.push(t <= duration ? round1(rate(t) * 100) : null);
  const pct = []; for (let i = 0; i <= 200; i++) pct.push(round1(rate((duration * i) / 200) * 100));
  const checkpoints = {};
  for (const t of CHECKPOINTS) if (t < duration) checkpoints[t] = { users: Math.round(sec[t]), rate: rate(t) };
  const pitch = p.pitch_time > 0 && p.pitch_time < duration ? { t: p.pitch_time, users: Math.round(sec[p.pitch_time]), rate: rate(p.pitch_time) } : null;
  // Onde o vídeo perde mais gente num minuto, depois do primeiro (o começo sempre derruba muito): o trecho do roteiro a rever.
  let drop = null;
  for (let t = 60; t + 60 <= duration; t += 15) { const d = rate(t) - rate(t + 60); if (!drop || d > drop.rate) drop = { from: t, to: t + 60, rate: d }; }
  const avg = num(ret.average_watched);
  return { ok: true, n: top, duration, average_watched: avg, average_pct: avg ? avg / duration : null, engagement_rate: ret.engagement_rate || null, time, pct, checkpoints, pitch, drop };
}

/**
 * Compara até 4 vídeos no período: funil dentro da página, curva de retenção, gasto e vendas de cada um.
 * O primeiro da lista é a base: cada taxa dos outros ganha 'acima' / 'abaixo' quando a diferença contra ela não é acaso.
 * Sem lista: os vídeos do mesmo produto que receberam tráfego (teste A/B); senão, os 2 com mais visitantes.
 */
async function compare({ from, to, ids = '' }) {
  const all = vturb.players();
  const sales = vslSales.report(from, to);
  const totals = playerTotals(from, to);
  const span = new Map(store.all('SELECT player_id, MIN(date) AS first, MAX(date) AS last FROM vt_daily WHERE date >= ? AND date <= ? AND visitors > 0 GROUP BY player_id', from, to).map((r) => [r.player_id, r]));
  const list = all.map((p) => ({ id: p.id, name: p.name, product: p.product || '', pitch_time: p.pitch_time || 0, duration: p.duration || 0, created_at: p.created_at,
    first_date: (span.get(p.id) || {}).first || null, last_date: (span.get(p.id) || {}).last || null,
    identified_purchases: (sales.byPlayer.get(p.id) || {}).purchases || 0, ...rates(totals.get(p.id) || zero()) }))
    .sort((a, b) => b.visitors - a.visitors || (a.created_at < b.created_at ? 1 : -1));
  const last = store.snapshot('vturb.last_sync');
  const base = { from, to, configured: vturb.configured(), last_sync: last ? last.value : null, max: MAX_COMPARE,
    sales: { ...sales.summary, rows: sales.rows.slice(0, 200), shown: Math.min(sales.rows.length, 200) },
    candidates: list.filter((p) => p.visitors > 0 || p.identified_purchases > 0).map((p) => ({ id: p.id, name: p.name, product: p.product, visitors: p.visitors, duration: p.duration, pitch_time: p.pitch_time })) };
  const want = [...new Set(String(ids || '').split(',').map((s) => s.trim()).filter(Boolean))];
  let picked = want.map((id) => list.find((p) => p.id === id)).filter(Boolean).slice(0, MAX_COMPARE);
  const auto = !picked.length;
  if (auto) {
    const withTraffic = list.filter((p) => p.visitors > 0 || p.identified_purchases > 0);
    const group = withTraffic.map((p) => (p.product ? withTraffic.filter((x) => x.product === p.product) : [])).find((g) => g.length >= 2);
    picked = (group || withTraffic).slice(0, group ? MAX_COMPARE : 2);
  }
  if (!picked.length) return { ...base, auto, selected: [], videos: [], conversion: { purchases: 0, unique_plays: 0, rate: null } };

  const maxDur = Math.max(60, ...picked.map((p) => p.duration || 0));
  const grid = { step: GRID_STEPS.find((s) => maxDur / s <= 240) || 120, max: maxDur };
  const money = attributed(from, to);
  const videos = await Promise.all(picked.map(async (p) => {
    let retention;
    try { retention = shapeRetention(await vturb.retention(p.id, from, to), p, grid); } catch (e) { retention = { ok: false, error: `Não consegui ler a retenção no VTurb: ${e.message}` }; }
    const a = money.get(p.id);
    const sale = sales.byPlayer.get(p.id) || { purchases: 0, revenue: 0 };
    const spend = a && a.spend > 0 ? a.spend : null;
    return {
      ...p, retention,
      money: {
        spend, ...sale, conversion_rate: safeDiv(sale.purchases, p.players), sales_source: 'redtrack_sub12', spend_estimated: true,
        sessions: a ? a.sessions : 0, campaigns: a ? a.campaigns.size : 0,
        exclusive_share: a ? safeDiv(a.exclusive, a.sessions) : null, coverage: a ? safeDiv(a.sessions, p.visitors) : null,
        cost_per_visitor: spend && safeDiv(spend, p.visitors), cost_per_pitch: spend && safeDiv(spend, p.over_pitch), cost_per_click: spend && safeDiv(spend, p.clickers),
        cpa: spend && safeDiv(spend, sale.purchases), roas: spend && safeDiv(sale.revenue, spend), sale_per_click: safeDiv(sale.purchases, p.clickers),
      },
    };
  }));
  // Diferença contra a base que dificilmente é acaso.
  const b = videos[0];
  for (const v of videos.slice(1)) {
    const vs = {
      play_rate: twoProp(v.players, v.visitors, b.players, b.visitors),
      pitch_rate: twoProp(v.over_pitch, v.players, b.over_pitch, b.players),
      pitch_click_rate: twoProp(v.clickers, v.over_pitch, b.clickers, b.over_pitch, 20),
      click_rate: twoProp(v.clickers, v.visitors, b.clickers, b.visitors),
    };
    if (v.retention.ok && b.retention.ok) {
      for (const t of CHECKPOINTS) { const x = v.retention.checkpoints[t]; const y = b.retention.checkpoints[t]; if (x && y) vs[`ret_${t}`] = twoProp(x.users, v.retention.n, y.users, b.retention.n); }
      if (v.retention.pitch && b.retention.pitch) vs.ret_pitch = twoProp(v.retention.pitch.users, v.retention.n, b.retention.pitch.users, b.retention.n);
    }
    v.vs = vs;
  }
  const products = [...new Set(videos.map((v) => v.product || '(sem produto)'))];
  // Soma das contagens dos vídeos selecionados, nunca a média das taxas.
  // players contém plays únicos por dia/player; não deduplica pessoas entre dias ou vídeos.
  const conversion = videos.reduce((s, v) => ({ purchases: s.purchases + v.money.purchases, unique_plays: s.unique_plays + v.players }), { purchases: 0, unique_plays: 0 });
  conversion.rate = safeDiv(conversion.purchases, conversion.unique_plays);
  return { ...base, auto, selected: videos.map((v) => v.id), grid, checkpoints: CHECKPOINTS, same_product: products.length === 1 && !!videos[0].product, products, videos, conversion };
}

/** Totais da VSL de um produto (todos os vídeos dele) — usado pela tela de decisões. */
function productTotals(product, from, to) {
  const ids = vturb.players().filter((p) => p.product === product).map((p) => p.id);
  if (!ids.length) return null;
  const marks = ids.map(() => '?').join(',');
  const r = store.get(`SELECT ${SUMS.map((k) => `SUM(${k}) AS ${k}`).join(', ')} FROM vt_daily WHERE player_id IN (${marks}) AND date >= ? AND date <= ?`, ...ids, from, to);
  if (!r || !r.visitors) return null;
  const m = zero(); for (const k of SUMS) m[k] = r[k] || 0;
  return { ...rates(m), player_ids: ids };
}

module.exports = { overview, compare, origins, clickOrigins, productTotals, rates, versusRest, twoProp };
