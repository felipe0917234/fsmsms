'use strict';
// Cálculos do painel: tudo parte dos fatos diários (RedTrack) + despesas + taxas + câmbio.
// Os valores ficam guardados em USD; a conversão para BRL é feita dia a dia, com a cotação de cada data.
const store = require('./db');
const orderLedger = require('./order-ledger');
const fx = require('./fx');
const expenses = require('./expenses');
const spendMix = require('./spend');
const officialSpend = require('./meta-spend');
const nbSpend = require('./integrations/newsbreak-spend');
const explodely = require('./explodely');
const nbAds = require('./integrations/newsbreak-ads');
const accountDirectory = require('./account-directory');
const accountScope = require('./account-scope');
const accountLimits = require('./account-limits');
const naming = require('./naming');
const products = require('./products');
const panelTz = require('./timezone');
const { addDays, diffDays, dateRange, dateInTz, monthOf, lastDayOfMonth, safeDiv, pad, safeTz, zonedToUtc } = require('./util');

// ---- nomes de campanha -------------------------------------------------------
// Ex.: "[MemoFlow][BIDCAP][1-50-1][AD05img]CA01 - BM Lunar 07"
//   -> produto MemoFlow, estratégia BIDCAP, estrutura 1-50-1, criativo AD05img, conta "CA01 - BM Lunar 07"
function parseName(name) {
  const out = { product: '', strategy: '', structure: '', creative: '', account: '', extras: [] };
  if (!name) return out;
  const tags = [];
  let rest = String(name);
  const re = /^\s*\[([^\]]*)\]/;
  let m;
  while ((m = re.exec(rest))) { tags.push(m[1].trim()); rest = rest.slice(m[0].length); }
  out.account = rest.trim().replace(/^[-–—\s]+/, '');
  tags.forEach((t, i) => {
    // 1-10-3, e também 1-5-x / 1-1-X (quantidade variável de anúncios)
    if (/^\d+\s*-\s*[\dxX]+\s*-\s*[\dxX]+$/.test(t)) out.structure = out.structure || t;
    else if (/^(CBO|ABO|BID\s?CAP|BID$|COST\s?CAP|ROAS|LOWEST|ASC|ADV\+?)/i.test(t)) out.strategy = out.strategy || t.toUpperCase();
    else if (/^(AD|VID|IMG|CR|CRIATIVO)\s?\d+/i.test(t)) out.creative = out.creative || t;
    else if (i === 0) out.product = t;
    else out.extras.push(t);
  });
  return out;
}

const ZERO = () => ({ spend: 0, revenue: 0, clicks: 0, unique_clicks: 0, lp_views: 0, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 });
const ADD_KEYS = Object.keys(ZERO());

function derive(m) {
  const profit = m.revenue - m.spend;
  return {
    ...m,
    profit,
    roas: safeDiv(m.revenue, m.spend),
    roi: safeDiv(profit, m.spend),
    cpc: safeDiv(m.spend, m.clicks),
    cpa: safeDiv(m.spend, m.purchases),
    cpic: safeDiv(m.spend, m.ic),
    cr: safeDiv(m.purchases, m.clicks),
    ic_rate: safeDiv(m.ic, m.clicks),
    ic_to_purchase: safeDiv(m.purchases, m.ic),
    // checkout qualificado = preencheu os dados de pagamento (AddPaymentInfo no RedTrack)
    ic_to_pay: safeDiv(m.payinfo, m.ic),
    pay_to_purchase: safeDiv(m.purchases, m.payinfo),
    cppay: safeDiv(m.spend, m.payinfo),
    lp_ctr: safeDiv(m.lp_clicks, m.clicks),
    epc: safeDiv(m.revenue, m.clicks),
    aov: safeDiv(m.revenue, m.purchases),
  };
}

// ---- fatos -------------------------------------------------------------------
function entityTitles() {
  const map = { campaign: new Map(), offer: new Map(), source: new Map() };
  for (const r of store.all("SELECT kind, id, title, extra FROM rt_entities WHERE kind IN ('campaign','offer','source')")) {
    let extra = {}; try { extra = JSON.parse(r.extra || '{}'); } catch { /* vazio */ }
    map[r.kind].set(r.id, { title: r.title, extra });
  }
  return map;
}
// Sem RedTrack, as linhas do NewsBreak (gasto oficial e vendas da Explodely) usam a fonte sintética NB_SOURCE.
const NB_SOURCE = 'newsbreak';
const sourceAlias = (r, ent) => String(ent.source.get(r.source_id)?.extra?.alias || (r.source_id === NB_SOURCE && !ent.source.has(NB_SOURCE) ? 'newsbreak' : '')).toLowerCase();
const acceptsMeta = (r, ent) => !!r.untracked || ['', 'facebook', 'meta'].includes(sourceAlias(r, ent));
function metaNames(kind) {
  const m = new Map();
  for (const r of store.all('SELECT id, name, parent_id FROM rt_names WHERE kind = ?', kind)) m.set(r.id, r);
  return m;
}
/** Etiquetas lidas do nome da campanha (e a data de criação na Meta), iguais nas linhas por campanha e por anúncio. */
const tagCache = new Map();
function campaignTags(metaName, d, tz) {
  const key = `${metaName}\u0001${(d && d.created_time) || ''}\u0001${tz}\u0001${products.version()}`;
  let t = tagCache.get(key);
  if (!t) {
    const old = parseName(metaName); const std = naming.parseCampaign(metaName);
    const created = d && d.created_time ? new Date(d.created_time) : null;
    t = { product_tag: products.canonical(old.product), account_tag: old.account, strategy: (std.bid ? std.strategy : old.strategy) || '(não identificada)', structure: old.structure || '(não identificada)',
      phase: std.phase ? naming.PHASES[std.phase] : '(não identificada)', page: std.page || '(não identificada)', bid_tag: std.bid ? `${std.strategy}${std.bid}` : '(sem lance no nome)',
      geo: std.geo || '(não identificado)', creative_type: std.creative_type || '(não identificado)',
      launched: created && !Number.isNaN(created.getTime()) ? dateInTz(created, tz) : '(sem data)' };
    if (tagCache.size > 5000) tagCache.clear();
    tagCache.set(key, t);
  }
  return t;
}

function daCampaigns() {
  const m = new Map();
  const status=require('./campaign-status'),proofs=status.saved();
  for (const r of store.all(`SELECT c.*,a.fb_id AS fb_account_id,a.listed AS account_listed,a.archived AS account_archived,
                             a.name AS account_name, a.business AS account_business, a.timezone AS account_tz
                             FROM da_campaigns c LEFT JOIN da_accounts a ON a.id = c.account_id`)) m.set(r.id,status.decorate(r,proofs[r.id]));
  for (const r of require('./meta-catalog').campaigns()) {
    const current = m.get(r.id);
    if (!current) m.set(r.id, r);
    else if (r.status_source === 'meta' && String(current.fb_account_id || '').replace(/^act_/, '') === r.fb_account_id)
      m.set(r.id, { ...current, ...r });
  }
  // Campanha ativa em conta que a Meta bloqueou não veicula: sai das ativas (server/pause-pending.js).
  const pp = require('./pause-pending'), blocked = pp.blockedAccounts(), pending = pp.saved();
  if (blocked.size || Object.keys(pending).length) for (const [id, c] of m) { const d = pp.decorate(c, blocked, pending); if (d !== c) m.set(id, d); }
  // Campanha ativa com todos os anúncios rejeitados na Meta também sai das ativas (server/ad-review.js).
  const review = require('./ad-review'), ads = review.byCampaign();
  if (ads.size) for (const [id, c] of m) { const d = review.decorate(c, ads.get(id)); if (d !== c) m.set(id, d); }
  return m;
}

/**
 * Tipo de lance da campanha: 'bidcap', 'costcap' ou 'other'. Vale a estratégia lida da Meta; sem ela
 * (campanha com orçamento nos conjuntos, ou sem leitura), vale a etiqueta do nome.
 */
function bidKind(strategy, tag) {
  const s = String(strategy || '').toUpperCase();
  if (s.includes('BID_CAP')) return 'bidcap';
  if (s.includes('COST_CAP')) return 'costcap';
  if (s) return 'other';
  const t = String(tag || '').toUpperCase().replace(/[\s_-]/g, '');
  if (/^BID/.test(t)) return 'bidcap';
  if (/^(COSTCAP|CC\d*$)/.test(t)) return 'costcap';
  return 'other';
}

/** Campanhas ligadas agora em cada conta de anúncio (status efetivo: conta bloqueada e anúncios todos rejeitados não contam). */
function activeByAccount() {
  const tz = panelTz.current(), map = new Map();
  for (const c of daCampaigns().values()) {
    if (c.status !== 'ACTIVE') continue;
    const tags = campaignTags(c.name || '', c, tz), name = c.account_name || tags.account_tag || '(sem conta)';
    const g = map.get(name) || { account: name, active: 0, bidcap: 0, costcap: 0, other: 0, campaigns: [] };
    g.active++; g[bidKind(c.bid_strategy, tags.strategy)]++; if (g.campaigns.length < 12) g.campaigns.push(c.name || `ID ${c.id}`); map.set(name, g);
  }
  const accounts = [...map.values()].sort((a, b) => a.account.localeCompare(b.account, 'pt-BR', { numeric: true }));
  const sum = (k) => accounts.reduce((n, a) => n + a[k], 0);
  return { accounts, total: { active: sum('active'), bidcap: sum('bidcap'), costcap: sum('costcap'), other: sum('other') } };
}

/** Lance (bid cap / cost cap) dos conjuntos, lido pelo DirectAds: por campanha (menor e maior entre os conjuntos ativos) e por conjunto. */
function daBids(campaigns) {
  const byCampaign = new Map(); const byAdset = new Map();
  const rows = store.all('SELECT id, campaign_id, status, bid_amount, daily_budget, currency, updated_at FROM da_adsets');
  for (const c of campaigns.values()) if (c.adsets) {
    for (const r of c.adsets) rows.push({ ...r, updated_at: c.checked_at });
  }
  for (const r of rows) {
    byAdset.set(r.id, { bid: r.bid_amount, status: r.status, daily_budget: r.daily_budget, currency: r.currency });
    if (!(r.bid_amount > 0)) continue;
    let g = byCampaign.get(r.campaign_id);
    if (!g) { g = { active: [], all: [], updated_at: r.updated_at }; byCampaign.set(r.campaign_id, g); }
    g.all.push(r.bid_amount); if (r.status === 'ACTIVE') g.active.push(r.bid_amount);
  }
  for (const [id, g] of byCampaign) { const v = g.active.length ? g.active : g.all; byCampaign.set(id, { bid_min: Math.min(...v), bid_max: Math.max(...v), bid_sets: v.length, bid_at: g.updated_at }); }
  return { byCampaign, byAdset };
}

/**
 * Ajustes de gasto (DirectAds) do período, já com a trava de segurança: enquanto o dia de uma campanha ainda tem
 * horas sem o número FECHADO do DirectAds (parcial, ou só RedTrack), o gasto nunca fica abaixo do custo que o
 * RedTrack tem hoje para aquele dia. Isso protege contra leituras parciais que ficaram velhas (painel fechado por
 * dias, DirectAds fora do ar): o RedTrack acaba recebendo o custo inteiro e passa a valer.
 */
function mergedSpend(from, to) {
  const adj = spendMix.adjustments(from, to);
  if (officialSpend.enabled()) return adj;
  if (!adj.size) return adj;
  const rt = new Map();
  const ent = entityTitles();
  for (const r of store.all("SELECT date, source_id, rt_campaign_id, cost FROM rt_daily WHERE date >= ? AND date <= ? AND rt_campaign_id != ''", from, to)) {
    if (!acceptsMeta(r, ent)) continue;
    const key = `${r.date}|${r.rt_campaign_id}`; rt.set(key, (rt.get(key) || 0) + (r.cost || 0));
  }
  for (const [k, a] of adj) if (a.open) a.spend = Math.max(a.spend, rt.get(k) || 0);
  return adj;
}

/**
 * Linhas diárias do nível campanha, já com nomes e tags. Valores em USD.
 * `spend` é o gasto que o painel usa (DirectAds para o Meta, quando disponível); `cost` continua sendo o custo do RedTrack.
 */
function orderFact(r) {
  return {...ZERO(),date:r.date,source_id:r.source_id||'',campaign_id:r.campaign_id||'',offer_id:r.offer_id||'',
    rt_campaign_id:r.rt_campaign_id||'',rt_adgroup_id:r.rt_adgroup_id||'',rt_ad_id:r.rt_ad_id||'',
    purchases:1,revenue:r.payout,cost:0,spend:0,order_fact:r.id};
}
function loadDaily(from, to, ledger = orderLedger.shared(from,to)) {
  const ent = entityTitles(); const names = metaNames('campaign'); const da = daCampaigns();
  const adj = mergedSpend(from, to);
  // NewsBreak: nos dias com leitura da API do NewsBreak, o gasto de cada campanha é o oficial (o RedTrack só reparte).
  const nb = nbSpend.adjustments(from, to);
  const isNb = (r) => nb.days.has(r.date) && sourceAlias(r, ent) === 'newsbreak';
  const raw = store.all('SELECT * FROM rt_daily WHERE date >= ? AND date <= ?', from, to);
  const nbGroups = new Map();
  for (const r of raw) {
    if (!isNb(r)) continue;
    const k = `${r.date}|${r.rt_campaign_id}`; const g = nbGroups.get(k) || { cost: 0, clicks: 0, n: 0 };
    g.cost += r.cost; g.clicks += r.clicks; g.n++; nbGroups.set(k, g);
  }
  const nbUsed = new Set();
  // Uma campanha do Meta pode aparecer em mais de uma linha no mesmo dia (ofertas diferentes): o gasto mesclado
  // é repartido entre elas na proporção do custo do RedTrack (ou dos cliques, se o custo ainda não chegou).
  const groups = new Map();
  for (const r of raw) {
    const k = `${r.date}|${r.rt_campaign_id}`;
    if (!r.rt_campaign_id || !adj.has(k) || !acceptsMeta(r, ent)) continue;
    const g = groups.get(k) || { cost: 0, clicks: 0, n: 0 };
    g.cost += r.cost; g.clicks += r.clicks; g.n++;
    groups.set(k, g);
  }
  const used = new Set();
  const tz = panelTz.current();
  const decorate = (r) => {
    // O nome atual no Meta (DirectAds) vale mais que o nome guardado no tracker — campanhas são renomeadas.
    const d = acceptsMeta(r, ent) ? da.get(r.rt_campaign_id) : null;
    const metaName = (d && d.name) || (names.get(r.rt_campaign_id) || {}).name || '';
    const tags = campaignTags(metaName, d, tz);
    const offer = (ent.offer.get(r.offer_id) || {}).title || '';
    return {
      ...r,
      rt_campaign: (ent.campaign.get(r.campaign_id) || {}).title || (r.campaign_id ? r.campaign_id : (r.untracked ? '(sem tracking no RedTrack)' : '(sem campanha)')),
      offer: offer || (r.untracked ? '(sem tracking no RedTrack)' : '(sem oferta)'),
      source: (ent.source.get(r.source_id) || {}).title || (r.source_id === NB_SOURCE ? 'NewsBreak' : (r.untracked ? 'Meta (sem tracking)' : '(sem fonte)')),
      source_alias: ((ent.source.get(r.source_id) || {}).extra || {}).alias || (r.source_id === NB_SOURCE ? 'newsbreak' : ''),
      platform: d || ['facebook', 'meta'].includes(sourceAlias(r, ent)) ? 'meta' : sourceAlias(r, ent) || 'unknown',
      meta_campaign: metaName || (r.rt_campaign_id ? `ID ${r.rt_campaign_id}` : '(tráfego sem campanha de anúncio)'),
      product: tags.product_tag || products.ofOffer(offer) || '(sem produto)',
      strategy: tags.strategy, structure: tags.structure, geo: tags.geo, creative_type: tags.creative_type, launched: tags.launched, phase: tags.phase, page: tags.page, bid_tag: tags.bid_tag,
      account: (d && d.account_name) || (acceptsMeta(r, ent) ? tags.account_tag : '') || '(sem conta)',
      da_account_id: d?.account_id || null,
      bid_kind: bidKind(d && d.bid_strategy, tags.strategy),
    };
  };
  const out = raw.map((r) => {
    const k = `${r.date}|${r.rt_campaign_id}`;
    const a = r.rt_campaign_id && acceptsMeta(r, ent) ? adj.get(k) : null;
    let spend = r.cost; let src = 'redtrack';
    if (isNb(r)) {
      const k2 = `${r.date}|${r.rt_campaign_id}`; const g = nbGroups.get(k2);
      const share = g.cost > 0 ? r.cost / g.cost : (g.clicks > 0 ? r.clicks / g.clicks : 1 / g.n);
      spend = (nb.spend.get(k2) || 0) * share; src = 'newsbreak'; nbUsed.add(k2);
    } else if (a) {
      const g = groups.get(k);
      const share = g.cost > 0 ? r.cost / g.cost : (g.clicks > 0 ? r.clicks / g.clicks : 1 / g.n);
      spend = a.spend * share; src = a.source || 'directads'; used.add(k);
    }
    return decorate({ ...r, spend, spend_src: src, untracked: 0 });
  });
  // Campanhas que gastaram no Meta e não têm nenhuma linha no RedTrack naquele dia: o gasto entra mesmo assim.
  const refs = new Map();
  const refOf = (id) => { if (!refs.has(id)) refs.set(id, store.all('SELECT campaign_id, offer_id, source_id FROM rt_daily WHERE rt_campaign_id = ? ORDER BY date DESC', id).find(r => acceptsMeta(r, ent)) || {}); return refs.get(id); };
  for (const [k, a] of adj) {
    if (used.has(k) || !(a.spend > 0.005)) continue;
    const ref = refOf(a.rt_campaign_id);
    out.push(decorate({ date: a.date, campaign_id: ref.campaign_id || '', offer_id: ref.offer_id || '', source_id: ref.source_id || '', rt_campaign_id: a.rt_campaign_id,
      clicks: 0, unique_clicks: 0, lp_views: 0, lp_clicks: 0, impressions: 0, purchases: 0, ic: 0, payinfo: 0, total_conversions: 0, revenue: 0, cost: 0,
      spend: a.spend, spend_src: a.source || 'directads', untracked: ref.campaign_id ? 0 : 1 }));
  }
  // Campanha do NewsBreak com gasto no dia e nenhuma linha no RedTrack: o gasto entra mesmo assim.
  // Sem fonte NewsBreak no RedTrack (operação sem RedTrack), as linhas usam a fonte sintética NB_SOURCE.
  const nbSources = [...ent.source.entries()].filter(([, s]) => String(s?.extra?.alias || '').toLowerCase() === 'newsbreak').map(([id]) => id);
  const nbSourceId = nbSources[0] || NB_SOURCE;
  if (nb.spend.size) {
    const nbRef = new Map();
    const refNb = (id) => { if (!nbRef.has(id)) nbRef.set(id, store.all('SELECT campaign_id, offer_id, source_id FROM rt_daily WHERE rt_campaign_id = ? ORDER BY date DESC', id).find((r) => sourceAlias(r, ent) === 'newsbreak') || {}); return nbRef.get(id); };
    for (const [k, v] of nb.spend) {
      if (nbUsed.has(k) || !(v > 0.005)) continue;
      const i = k.indexOf('|'); const date = k.slice(0, i); const cid = k.slice(i + 1); const ref = refNb(cid);
      const row = decorate({ date, campaign_id: ref.campaign_id || '', offer_id: ref.offer_id || '', source_id: ref.source_id || nbSourceId, rt_campaign_id: cid,
        clicks: 0, unique_clicks: 0, lp_views: 0, lp_clicks: 0, impressions: 0, purchases: 0, ic: 0, payinfo: 0, total_conversions: 0, revenue: 0, cost: 0,
        spend: v, spend_src: 'newsbreak', untracked: 0 });
      if (!names.get(cid) && nb.names.get(cid)) row.meta_campaign = nb.names.get(cid);
      out.push(row);
    }
  }
  // Vendas da Explodely avisadas direto (sem RedTrack): faturamento na campanha do NewsBreak que veio na venda.
  if (explodely.countsRevenue()) {
    for (const x of explodely.sales(from, to)) {
      const cid = x.nb_campaign_id || '';
      const row = decorate({ date: x.date, campaign_id: '', offer_id: '', source_id: nbSourceId, rt_campaign_id: cid,
        clicks: 0, unique_clicks: 0, lp_views: 0, lp_clicks: 0, impressions: 0, purchases: 1, ic: 0, payinfo: 0, total_conversions: 1, revenue: x.payout || 0, cost: 0,
        spend: 0, spend_src: 'explodely', untracked: 0 });
      if (cid) { if (!names.get(cid)) row.meta_campaign = nb.names.get(cid) || explodely.campaignName(cid) || `ID ${cid}`; }
      else row.meta_campaign = '(Explodely sem campanha)';
      if (row.product === '(sem produto)' && x.product) row.product = x.product;
      out.push(row);
    }
  }
  for(const event of orderLedger.additions(from,to,raw,['date','campaign_id','offer_id','source_id','rt_campaign_id'],ledger))
    out.push(decorate({...orderFact(event),spend_src:'pedido_hw'}));
  return out;
}

const NO_TRACK = '(sem tracking no RedTrack)';

function loadAdDaily(from, to, filters = {}, opts = {}) {
  // The source of truth is the same campaign/day result as the financial report.
  // rt_ad_daily has no traffic-source or offer dimension. Those rows are weights,
  // never a second source of money. Two Meta profiles may share one campaign ID.
  const ledger = orderLedger.shared(from,to);
  const allParents=loadDaily(from,to,ledger),parents=applyFilters(allParents,filters),targets=new Map();
  const dayKey=r=>JSON.stringify([r.date,r.rt_campaign_id||'']);
  const platforms=new Map();
  for(const row of allParents){const k=dayKey(row);if(!platforms.has(k))platforms.set(k,new Set());platforms.get(k).add(row.platform);}
  for(const r of parents){
    const k=dayKey(r), t=targets.get(k)||{sample:r,spend:0,platforms:new Set(),sources:new Set(),ads:[]};
    t.spend+=r.spend;t.platforms.add(r.platform);t.sources.add(r.source_id||'');targets.set(k,t);
  }
  const adFacts=store.all('SELECT * FROM rt_ad_daily WHERE date BETWEEN ? AND ?',from,to);
  const additions=orderLedger.additions(from,to,adFacts,['date','rt_campaign_id','rt_adgroup_id','rt_ad_id'],ledger);
  const filtered=Object.values(filters).some(Boolean);
  const camp=metaNames('campaign'),adg=metaNames('adgroup'),ads=metaNames('ad'),da=daCampaigns(),tz=panelTz.current();
  const CAMPAIGN_TAGS=['product','strategy','structure','account','geo','creative_type','launched','phase','page','bid_tag','offer','source'];
  const angles=require('./creative-library').angles(),NO_ANGLE=require('./creative-library').NO_ANGLE;
  const tracking=require('./creative-tracking'),NO_LINK=tracking.NO_LINK;
  // nomes lidos da Meta, para anúncio e conjunto que ainda não têm clique (o RedTrack só conhece o nome de quem recebeu clique)
  let fbNames = null;
  const fbName = (kind, id) => {
    if (!fbNames) fbNames = { ad: new Map(store.all("SELECT ad_id id, name FROM meta_ad_review WHERE name != ''").map((x) => [x.id, x.name])), adset: new Map(store.all("SELECT adset_id id, name FROM meta_adsets WHERE name != ''").map((x) => [x.id, x.name])) };
    return fbNames[kind].get(String(id || '')) || '';
  };
  const decorate = (r, parent) => {
    const adName = (ads.get(r.rt_ad_id) || {}).name || (r.no_click ? fbName('ad', r.rt_ad_id) : '');
    const d = r.platform === 'meta' ? da.get(r.rt_campaign_id) : null;
    const metaName = (d && d.name) || (camp.get(r.rt_campaign_id) || {}).name || '';
    // Etiquetas da campanha: as da linha-mãe (mesma campanha e dia) ou, sem ela, as lidas do nome.
    const inherited = {};
    if (parent) for (const k of CAMPAIGN_TAGS) inherited[k] = parent[k];
    else { const t = campaignTags(metaName, d, tz); Object.assign(inherited, { product: t.product_tag || '(sem produto)', strategy: t.strategy, structure: t.structure, geo: t.geo, creative_type: t.creative_type, launched: t.launched, phase: t.phase, page: t.page, bid_tag: t.bid_tag, account: (d && d.account_name) || t.account_tag || '(sem conta)' }); }
    const adsetName = (adg.get(r.rt_adgroup_id) || {}).name || (r.no_click ? fbName('adset', r.rt_adgroup_id) : '');
    const creative = r.untracked ? NO_TRACK : adName || (r.rt_ad_id ? '(sem nome)' : '(sem anúncio)');
    // Criativo do Estúdio ligado a este anúncio: pela imagem (código da Meta) ou, sem imagem conhecida, pelo nome dentro do produto.
    const sc = r.untracked ? null : tracking.resolve(r.rt_ad_id, inherited.product, adName), scc = sc && sc.creative;
    const tag = (v, empty) => r.untracked ? NO_TRACK : scc ? v || empty : NO_LINK;
    const thumb = tracking.thumbOf(sc);
    return {
      ...r, ...inherited,
      platform: r.platform || 'unknown',
      meta_campaign: (d && d.name) || (camp.get(r.rt_campaign_id) || {}).name || (r.rt_campaign_id ? `ID ${r.rt_campaign_id}` : '(sem campanha)'),
      adset: r.untracked ? NO_TRACK : adsetName || (r.rt_adgroup_id ? `ID ${r.rt_adgroup_id}` : '(sem conjunto)'),
      ad: r.untracked ? NO_TRACK : adName || (r.rt_ad_id ? `ID ${r.rt_ad_id}` : '(sem anúncio)'),
      creative,
      // Código-base do criativo no padrão novo (PH-IMG05-V2 → PH-IMG05): as versões somam nele.
      creative_base: naming.creativeBase(creative),
      // Ângulo: da biblioteca de criativos, pelo código-base. Segmentação: o nome do conjunto sem o número (CJ03-BROAD-T-45+-AUTO → BROAD-T-45+-AUTO).
      angle: r.untracked ? NO_TRACK : angles.get(naming.creativeBase(creative)) || NO_ANGLE,
      targeting: r.untracked ? NO_TRACK : adsetName ? naming.targetingOf(adsetName) : '(sem conjunto)',
      sc_ref: scc ? scc.ref : '', sc_key: sc ? sc.key : '', image_hash: sc ? sc.hash : '', thumb,
      studio_creative: tag(scc && scc.name, '(sem nome)'), studio_format: tag(scc && scc.format_label, '(sem formato)'), studio_angle: tag(scc && scc.angle, '(sem ângulo)'), studio_avatar: tag(scc && scc.avatar, '(sem avatar)'),
    };
  };
  const out=[];
  for(const row of [...adFacts,...additions.map(orderFact)]){
    const t=targets.get(dayKey(row));
    if(t){
      // Supplementary sales have their own campaign-source dimensions.
      if(row.order_fact && filtered && !parents.some(p=>p.order_fact===row.order_fact ||
        ['date','rt_campaign_id','campaign_id','offer_id','source_id'].every(f=>(p[f]||'')===(row[f]||''))))continue;
      t.ads.push(row);
    } else if(!filtered)out.push(decorate({...row,spend:0}));
  }
  // Entrega por anúncio lida da Meta: anúncio que gastou (ou teve impressão) no dia e ainda não tem clique no RedTrack
  // entra com o gasto real dele; o resto do gasto da campanha segue repartido entre os anúncios com clique, como antes.
  const fbDay=new Map();
  for(const x of store.all('SELECT campaign_id, adset_id, ad_id, date, spend, impressions FROM meta_delivery_daily WHERE date BETWEEN ? AND ? AND (spend > 0 OR impressions > 0)',from,to)){
    const k=JSON.stringify([x.date,x.campaign_id]);if(!fbDay.has(k))fbDay.set(k,[]);fbDay.get(k).push(x);
  }
  for(const t of targets.values()){
    const r=t.sample,platform=t.platforms.size===1?r.platform:'mixed',source_id=t.sources.size===1?r.source_id:'';
    const mixed=platforms.get(dayKey(r)).size>1;
    const cost=t.ads.reduce((s,x)=>s+(x.cost||0),0),clicks=t.ads.reduce((s,x)=>s+(x.clicks||0),0);
    const seenAds=new Set(t.ads.map(x=>String(x.rt_ad_id||'')));
    const silent=!mixed&&platform==='meta'?(fbDay.get(dayKey(r))||[]).filter(x=>!seenAds.has(String(x.ad_id))):[];
    const silentSpend=silent.reduce((s,x)=>s+(x.spend||0),0);
    // sem nenhum anúncio com clique, o gasto da campanha inteiro é dos anúncios que a Meta entregou; com clique, eles levam só o deles
    const alone=!cost&&!clicks;
    const scale=silentSpend>0?(alone||silentSpend>t.spend?t.spend/silentSpend:1):0;
    const base=Math.max(0,t.spend-silentSpend*scale);
    for(const ad of t.ads){
      if(mixed && filtered && !ad.order_fact)continue;
      const c=ad.cost||0;
      const spend=mixed ? 0 : cost>=base && cost>0 ? base*c/cost :
        clicks>0 ? c+(base-cost)*(ad.clicks||0)/clicks : cost>0 ? base*c/cost : 0;
      out.push(decorate({...ad,platform,source_id,spend},r));
    }
    for(const x of silent)
      out.push(decorate({...ZERO(),date:r.date,rt_campaign_id:r.rt_campaign_id,rt_adgroup_id:String(x.adset_id||''),rt_ad_id:String(x.ad_id||''),platform,source_id,no_click:1,cost:0,spend:(x.spend||0)*scale},r));
    if((mixed||(alone&&!(silentSpend>0)))&&t.spend>0){
      const key='untracked:'+r.rt_campaign_id;
      out.push(decorate({...ZERO(),date:r.date,rt_campaign_id:r.rt_campaign_id,platform,source_id,rt_adgroup_id:key,rt_ad_id:key,untracked:1,cost:0,spend:t.spend},r));
    }
  }
  if(opts.listed==='adset'||opts.listed==='ad'){
    const last=new Map();
    for(const t of targets.values()){
      const r=t.sample;if(r.platform!=='meta'||t.platforms.size!==1||platforms.get(dayKey(r)).size>1||!r.rt_campaign_id)continue;
      const cur=last.get(r.rt_campaign_id);if(!cur||cur.sample.date<r.date)last.set(r.rt_campaign_id,t);
    }
    if(last.size){
      const col=opts.listed==='adset'?'rt_adgroup_id':'rt_ad_id';
      const have=new Set(out.map(x=>String(x[col]||'')));
      const known=opts.listed==='adset'
        ? store.all("SELECT campaign_id, adset_id, '' AS ad_id FROM meta_adsets WHERE status NOT IN ('ARCHIVED','DELETED')")
        : store.all("SELECT campaign_id, adset_id, ad_id FROM meta_ad_review WHERE status NOT IN ('ARCHIVED','DELETED')");
      for(const x of known){
        const t=last.get(String(x.campaign_id||''));if(!t)continue;
        const id=String((opts.listed==='adset'?x.adset_id:x.ad_id)||'');if(!id||have.has(id))continue;
        have.add(id);const r=t.sample;
        out.push(decorate({...ZERO(),date:r.date,rt_campaign_id:r.rt_campaign_id,rt_adgroup_id:String(x.adset_id||''),rt_ad_id:String(x.ad_id||''),platform:'meta',source_id:t.sources.size===1?r.source_id:'',no_click:1,listed:1,cost:0,spend:0},r));
      }
    }
  }
  return out;
}

const DIMS = {
  date: { level: 'campaign', key: (r) => r.date, label: (r) => r.date },
  offer: { level: 'campaign', key: (r) => r.offer_id || r.offer, label: (r) => r.offer },
  rt_campaign: { level: 'campaign', key: (r) => r.campaign_id, label: (r) => r.rt_campaign },
  source: { level: 'campaign', key: (r) => r.source_id, label: (r) => r.source },
  meta_campaign: { level: 'campaign', key: (r) => r.rt_campaign_id ? (r.platform === 'meta' ? r.rt_campaign_id : `${r.source_id}:${r.rt_campaign_id}`) : `none:${r.campaign_id}`, label: (r) => r.meta_campaign },
  product: { level: 'campaign', key: (r) => r.product, label: (r) => r.product },
  strategy: { level: 'campaign', key: (r) => r.strategy, label: (r) => r.strategy },
  structure: { level: 'campaign', key: (r) => r.structure, label: (r) => r.structure },
  account: { level: 'campaign', key: (r) => r.account, label: (r) => r.account },
  // lidas do nome da campanha (server/naming.js) e da data de criação na Meta
  geo: { level: 'campaign', key: (r) => r.geo, label: (r) => r.geo },
  creative_type: { level: 'campaign', key: (r) => r.creative_type, label: (r) => r.creative_type },
  launched: { level: 'campaign', key: (r) => r.launched, label: (r) => r.launched },
  // segunda versão do padrão de nomes: fase da campanha, página (VSL) e estratégia com o lance inicial
  phase: { level: 'campaign', key: (r) => r.phase, label: (r) => r.phase },
  page: { level: 'campaign', key: (r) => r.page, label: (r) => r.page },
  bid_tag: { level: 'campaign', key: (r) => r.bid_tag, label: (r) => r.bid_tag },
  adset: { level: 'ad', key: (r) => r.rt_adgroup_id, label: (r) => r.adset },
  ad: { level: 'ad', key: (r) => r.rt_ad_id, label: (r) => r.ad },
  // creative soma as versões no código-base; creative_version separa cada nome de anúncio
  creative: { level: 'ad', key: (r) => r.creative_base, label: (r) => r.creative_base },
  creative_version: { level: 'ad', key: (r) => r.creative, label: (r) => r.creative },
  // segmentação escrita no nome do conjunto e ângulo cadastrado na biblioteca de criativos
  targeting: { level: 'ad', key: (r) => r.targeting, label: (r) => r.targeting },
  angle: { level: 'ad', key: (r) => r.angle, label: (r) => r.angle },
  // criativo do Estúdio ligado ao anúncio pela imagem (não depende do nome do anúncio) e as três peças do conceito dele
  studio_creative: { level: 'ad', key: (r) => r.sc_ref || r.studio_creative, label: (r) => r.studio_creative },
  studio_format: { level: 'ad', key: (r) => r.studio_format, label: (r) => r.studio_format },
  studio_angle: { level: 'ad', key: (r) => r.studio_angle, label: (r) => r.studio_angle },
  studio_avatar: { level: 'ad', key: (r) => r.studio_avatar, label: (r) => r.studio_avatar },
};

const CAMPAIGN_ONLY_FILTERS = new Set(['accounts', 'bid_kind', 'offer_id', 'campaign_id', 'source_id', 'product', 'account', 'strategy', 'structure', 'source', 'geo', 'creative_type', 'launched', 'phase', 'page', 'bid_tag', 'platform', 'campaign_status']);

function applyFilters(rows, f = {}) {
  let out = rows;
  if (f.platform) out = out.filter(r => r.platform === f.platform);
  if (f.campaign_status) {
    const campaigns = daCampaigns(); let nb = new Map(); try { nb = nbAds.campaigns(); } catch { /* sem leitura do NewsBreak */ }
    // Pausada pela conta (ACCOUNT_BLOCKED) entra junto com as pausadas.
    const same = (s) => s === f.campaign_status || (f.campaign_status === 'PAUSED' && (s === 'ACCOUNT_BLOCKED' || s === 'ADS_REJECTED'));
    out = out.filter(r => same(r.platform === 'newsbreak' ? nb.get(String(r.rt_campaign_id))?.status : campaigns.get(r.rt_campaign_id)?.status));
  }
  // várias contas de uma vez (nomes separados por |), do filtro de contas do Gerenciador
  if (f.accounts) { const set = new Set(String(f.accounts).split('|').map((x) => x.trim()).filter(Boolean).slice(0, 200)); if (set.size) out = out.filter((r) => set.has(String(r.account))); }
  for (const k of ['bid_kind', 'offer_id', 'campaign_id', 'source_id', 'rt_campaign_id', 'rt_adgroup_id', 'rt_ad_id', 'product', 'account', 'strategy', 'structure', 'source', 'geo', 'creative_type', 'launched', 'phase', 'page', 'bid_tag', 'targeting', 'angle', 'studio_creative', 'studio_format', 'studio_angle', 'studio_avatar']) {
    if (f[k]) out = out.filter((r) => String(r[k]) === String(f[k]));
  }
  // seleção do Gerenciador: várias campanhas ou vários conjuntos de uma vez (ids separados por vírgula)
  for (const [k, col] of [['rt_campaign_ids', 'rt_campaign_id'], ['rt_adgroup_ids', 'rt_adgroup_id']]) {
    if (!f[k]) continue; const set = new Set(String(f[k]).split(',').map((x) => x.trim()).filter(Boolean).slice(0, 400));
    if (set.size) out = out.filter((r) => set.has(String(r[col])));
  }
  // criativo: vale o código-base (soma as versões) ou o nome exato de uma versão
  if (f.creative) out = out.filter((r) => String(r.creative_base) === String(f.creative) || String(r.creative) === String(f.creative));
  if (f.q) {
    const q = String(f.q).toLowerCase();
    out = out.filter((r) => [r.meta_campaign, r.rt_campaign, r.offer, r.adset, r.ad, r.account, r.product].some((v) => v && String(v).toLowerCase().includes(q)));
  }
  return out;
}

/** Agrupa linhas por uma dimensão, convertendo para a moeda pedida com a cotação de cada dia. */
function group(rows, dim, currency = 'USD') {
  const map = new Map();
  for (const r of rows) {
    const k = dim.key(r);
    let g = map.get(k);
    if (!g) { g = { key: k, label: dim.label(r), ...ZERO(), rt_cost: 0, _sample: r }; map.set(k, g); }
    const rate = currency === 'BRL' ? fx.rate(r.date) : 1;
    g.spend += r.spend * rate; g.revenue += r.revenue * rate; g.rt_cost += (r.cost || 0) * rate;
    if (r.untracked) g.untracked = true;
    for (const m of ADD_KEYS) if (m !== 'spend' && m !== 'revenue') g[m] += r[m] || 0;
  }
  const groups=[...map.values()];
  // Allocate the final currency cent as well: adding the displayed rows must
  // produce the displayed total, even when one dollar is shared by three ads.
  const parts=groups.map(g=>{const v=g.spend*100,floor=Math.floor(v+1e-8);return {g,floor,rest:v-floor};});
  const cents=Math.round(groups.reduce((n,g)=>n+g.spend,0)*100);
  const remain=cents-parts.reduce((n,p)=>n+p.floor,0);
  parts.sort((a,b)=>b.rest-a.rest||String(a.g.key).localeCompare(String(b.g.key)));
  parts.forEach((p,i)=>{p.g.spend=(p.floor+(i<remain?1:0))/100;});
  return groups;
}

function accountPerformance({ from, to, currency }, accounts) {
  const byId = new Map(), byName = new Map();
  for (const aliases of accounts) {
    const id = aliases[0].id;
    for (const a of aliases) {
      byId.set(a.id, id);
      if (a.name) byName.set(a.name, !byName.has(a.name) || byName.get(a.name) === id ? id : null);
    }
  }
  const dim = { key: r => r.da_account_id ? byId.get(r.da_account_id) : byName.get(r.account), label: r => r.account };
  return new Map(group(loadDaily(from, to), dim, currency).filter(g => g.key).map(g => [g.key, derive(g)]));
}

/** Linhas-base já filtradas: por campanha/dia, ou por anúncio/dia quando a dimensão é de anúncio. */
function factRows(from, to, adLevel, filters = {}, opts = {}) {
  if (!adLevel) return applyFilters(loadDaily(from, to), filters);
  const campFilters = {}; const adFilters = {};
  for (const [k,v] of Object.entries(filters)) (CAMPAIGN_ONLY_FILTERS.has(k) ? campFilters : adFilters)[k]=v;
  return applyFilters(loadAdDaily(from,to,campFilters,opts), adFilters);
}

/**
 * Cruza duas ou três dimensões (ex.: produto × estrutura × criativo). O dinheiro é o mesmo do relatório por uma
 * dimensão: as linhas-base são as mesmas, só muda a chave do agrupamento.
 */
function crossBreakdown({ from, to, dims, currency = 'USD', filters = {} }) {
  const names = [...new Set(dims)].slice(0, 3);
  const ds = names.map((n) => { if (!DIMS[n]) throw new Error(`Dimensão desconhecida: ${n}`); return DIMS[n]; });
  // Filtro de anúncio (criativo, ângulo, segmentação, conjunto) pede as linhas por anúncio mesmo cruzando só etiquetas de campanha.
  const adFilter = ['creative', 'angle', 'targeting', 'rt_adgroup_id', 'rt_ad_id', 'studio_creative', 'studio_format', 'studio_angle', 'studio_avatar'].some((k) => filters[k]);
  const rows = factRows(from, to, adFilter || ds.some((d) => d.level === 'ad'), filters);
  const dim = { key: (r) => JSON.stringify(ds.map((d) => d.key(r))), label: (r) => ds.map((d) => d.label(r)).join(' · ') };
  const out = group(rows, dim, currency).map((g) => { const sample = g._sample; delete g._sample; const row = derive(g); row.parts = ds.map((d) => d.label(sample)); return row; });
  out.sort((a, b) => b.spend - a.spend || b.revenue - a.revenue);
  const total = derive(out.reduce((acc, r) => { for (const m of ADD_KEYS) acc[m] += r[m]; acc.rt_cost += r.rt_cost || 0; return acc; }, { ...ZERO(), rt_cost: 0 }));
  return { dims: names, from, to, currency, rows: out, total, spend_source: store.getSetting('spend.source') };
}

// Entrega dentro da Meta (impressões, cliques no link, visualizações da página e o gasto da mesma leitura), somada
// para cada linha do relatório. A entrega é da campanha ou do anúncio inteiro: não dá para separar por oferta, então
// com filtro de oferta/campanha do RedTrack, ou em dimensões que dividem uma campanha (oferta, fonte), fica de fora.
const DELIVERY_DIMS = { meta_campaign: 'campaign', product: 'campaign', strategy: 'campaign', structure: 'campaign', account: 'campaign', geo: 'campaign', creative_type: 'campaign', launched: 'campaign', phase: 'campaign', page: 'campaign', bid_tag: 'campaign',
  date: 'day', adset: 'adset', targeting: 'adset', ad: 'ad', creative: 'ad', creative_version: 'ad', angle: 'ad', studio_creative: 'ad', studio_format: 'ad', studio_angle: 'ad', studio_avatar: 'ad' };
function deliveryByGroup(rows, d, dim, from, to, filters) {
  const level = DELIVERY_DIMS[dim];
  if (!level || filters.offer_id || filters.campaign_id || filters.source_id) return null;
  const reports = require('./integrations/meta-reports');
  const del = reports.delivery(from, to);
  if (!del.byCampaign.size) return null;
  const out = new Map(); const seen = new Set();
  for (const r of rows) {
    if (r.platform !== 'meta') continue;
    const id = level === 'campaign' ? String(r.rt_campaign_id || '') : level === 'day' ? `${r.rt_campaign_id}|${r.date}` : level === 'adset' ? String(r.rt_adgroup_id || '') : String(r.rt_ad_id || '');
    const f = (level === 'campaign' ? del.byCampaign : level === 'day' ? del.byCampaignDate : level === 'adset' ? del.byAdset : del.byAd).get(id);
    if (!f) continue;
    const k = d.key(r); const mark = JSON.stringify([k, id]);
    if (seen.has(mark)) continue; // a mesma campanha aparece em várias linhas-base (dias, ofertas): conta uma vez
    seen.add(mark);
    if (!out.has(k)) out.set(k, reports.ZERO());
    reports.add(out.get(k), f);
  }
  return out;
}

const THUMB_DIMS = new Set(['ad', 'creative', 'creative_version']);
function breakdown({ from, to, dim = 'meta_campaign', currency = 'USD', filters = {}, rows: given = null }) {
  const d = DIMS[dim];
  if (!d) throw new Error(`Dimensão desconhecida: ${dim}`);
  // rows: linhas por anúncio já carregadas (o rastreio de criativos agrupa as mesmas linhas de vários jeitos sem reler tudo)
  const rows = given || factRows(from, to, d.level === 'ad', filters, dim === 'adset' || dim === 'ad' ? { listed: dim } : {});
  const da = dim === 'meta_campaign' ? daCampaigns() : null;
  const bids = dim === 'meta_campaign' || dim === 'adset' ? daBids(da || daCampaigns()) : null;
  const daDaily = dim === 'meta_campaign' ? daRangeByCampaign(from, to) : null;
  // NewsBreak: status, orçamento, lance e revisão dos anúncios lidos da API do NewsBreak (sem controles: só leitura).
  let nbc = null; let nbs = null;
  try { if (dim === 'meta_campaign') nbc = nbAds.campaigns(); if (dim === 'adset') nbs = nbAds.adsets(); } catch (e) { console.error(`[NewsBreak] ${e.message}`); }
  let fb = null; try { fb = deliveryByGroup(rows, d, dim, from, to, filters); } catch (e) { console.error(`[entrega Meta] ${e.message}`); }
  const fbRates = require('./integrations/meta-reports').rates;
  // status de cada conjunto e de cada anúncio, lido da Meta: o próprio (ligado/pausado) e o efetivo (o que de fato acontece)
  const setStatus = dim === 'adset' ? new Map(store.all('SELECT adset_id, status, effective_status FROM meta_adsets').map((r) => [r.adset_id, r])) : null;
  const adStatus = dim === 'ad' ? new Map(store.all('SELECT ad_id, status, own_status FROM meta_ad_review').map((r) => [r.ad_id, r])) : null;
  // rejeitados por conjunto e o motivo de cada anúncio rejeitado, lidos da Meta
  const setAds = dim === 'adset' ? require('./ad-review').byAdset() : null;
  const adNotes = dim === 'ad' ? require('./ad-review').adNotes() : null;
  // miniatura do criativo nas listas por anúncio e por criativo: a do anúncio de maior gasto dentro de cada linha
  const thumbs = THUMB_DIMS.has(dim) ? new Map() : null;
  if (thumbs) for (const r of rows) { if (!r.thumb) continue; const k = d.key(r); const t = thumbs.get(k); if (!t || r.spend > t.spend) thumbs.set(k, { spend: r.spend, thumb: r.thumb }); }
  const out = group(rows, d, currency).map((g) => {
    const s = g._sample; delete g._sample;
    const row = derive(g);
    if (thumbs && thumbs.has(g.key)) row.thumb = thumbs.get(g.key).thumb;
    if (fb && fb.has(g.key)) row.fb = fbRates(fb.get(g.key));
    if (dim === 'meta_campaign') {
      const tags = parseName(s.meta_campaign);
      Object.assign(row, { rt_campaign_id: s.rt_campaign_id, source_id: s.source_id, platform: s.platform, product: s.product, strategy: s.strategy, structure: s.structure, account: s.account, geo: s.geo, creative_type: s.creative_type, launched: s.launched, phase: s.phase, page: s.page, bid_tag: s.bid_tag, creative_tag: tags.creative, offer: s.offer, source: s.source });
      const c = s.platform === 'meta' ? da.get(s.rt_campaign_id) : null;
      if (!c && s.platform === 'newsbreak' && nbc && nbc.has(String(s.rt_campaign_id))) row.meta = nbc.get(String(s.rt_campaign_id));
      if (c) row.meta = { account_id: c.account_id, status: c.status, status_reason:c.status_reason, status_source:c.status_source, status_checked_at:c.status_checked_at, pause_pending: c.pause_pending || undefined, ads: c.ads || undefined, daily_budget: c.daily_budget, lifetime_budget: c.lifetime_budget,
        adset_budget: c.adsets?.some(s => s.daily_budget > 0 || s.lifetime_budget > 0), budget_remaining: c.budget_remaining, bid_strategy: c.bid_strategy, updated_at: c.updated_at, ...(bids.byCampaign.get(s.rt_campaign_id) || {}), ...(daDaily.get(s.rt_campaign_id) || {}) };
    }
    if (dim === 'adset' || dim === 'ad') Object.assign(row, { platform: s.platform, source_id: s.source_id, rt_campaign_id: s.rt_campaign_id, rt_adgroup_id: s.rt_adgroup_id, meta_campaign: s.meta_campaign, adset: s.adset });
    if (dim === 'adset') { const b = s.platform === 'meta' ? bids.byAdset.get(String(s.rt_adgroup_id || '')) : null; row.bid = b ? b.bid : null; row.adset_status = b ? b.status : null; row.daily_budget = b?.daily_budget ?? null; row.account_currency = b?.currency || 'USD';
      const nbSet = s.platform === 'newsbreak' && nbs ? nbs.get(String(s.rt_adgroup_id || '')) : null;
      if (nbSet) { row.bid = nbSet.bid; row.bid_label = nbSet.bid ? undefined : nbAds.bidLabel(nbSet.bid_type); row.adset_status = nbSet.status === 'ON' ? 'ACTIVE' : 'PAUSED'; row.daily_budget = nbSet.budget; } }
    if (dim === 'adset' && s.platform === 'meta') { const m = setStatus.get(String(s.rt_adgroup_id || '')); if (m) { row.adset_status = m.status || row.adset_status; row.adset_effective = m.effective_status || null; } const a = setAds.get(String(s.rt_adgroup_id || '')); if (a) row.ads = a; }
    if (dim === 'ad') { row.rt_ad_id = s.rt_ad_id; const m = s.platform === 'meta' ? adStatus.get(String(s.rt_ad_id || '')) : null; row.ad_status = m ? m.own_status || null : null; row.ad_effective = m ? m.status || null : null; const n = m ? adNotes.get(String(s.rt_ad_id || '')) : null; if (n) row.reject = n; }
    if (dim === 'rt_campaign') Object.assign(row, { campaign_id: s.campaign_id, source: s.source });
    return row;
  });
  out.sort((a, b) => (dim === 'date' ? (a.key < b.key ? -1 : 1) : b.spend - a.spend || b.revenue - a.revenue));
  const total = derive(out.reduce((acc, r) => { for (const m of ADD_KEYS) acc[m] += r[m]; acc.rt_cost += r.rt_cost || 0; return acc; }, { ...ZERO(), rt_cost: 0 }));
  if (fb) { const reports = require('./integrations/meta-reports'); const sum = reports.ZERO(); for (const r of out) if (r.fb) reports.add(sum, r.fb); total.fb = fbRates(sum); }
  return { dim, from, to, currency, rows: out, total, spend_source: store.getSetting('spend.source') };
}

function daRangeByCampaign(from, to) {
  const m = new Map();
  for (const r of store.all(`SELECT campaign_id, SUM(spend) AS spend, SUM(impressions) AS impressions, SUM(clicks) AS clicks, SUM(link_clicks) AS link_clicks,
                             SUM(lpv) AS lpv, SUM(purchases) AS pixel_purchases FROM da_campaign_daily WHERE date >= ? AND date <= ? GROUP BY campaign_id`, from, to)) {
    m.set(r.campaign_id, { da_spend: r.spend, impressions: r.impressions, da_clicks: r.clicks, link_clicks: r.link_clicks, lpv: r.lpv, pixel_purchases: r.pixel_purchases,
      cpm: safeDiv(r.spend * 1000, r.impressions), ctr: safeDiv(r.link_clicks, r.impressions) });
  }
  return m;
}

// ---- resultado (do bruto ao líquido) ------------------------------------------
function fees() {
  return {
    ad: Number(store.getSetting('fees.ad_spend_pct')) / 100 || 0,
    rev: Number(store.getSetting('fees.revenue_pct')) / 100 || 0,
    tax: Number(store.getSetting('fees.tax_pct')) / 100 || 0,
    taxBase: store.getSetting('fees.tax_base') || 'profit',
  };
}

/**
 * Imposto do mês (USD) e a receita total do mês. A base é sempre o MÊS FECHADO DE CALENDÁRIO (ou o mês até hoje),
 * nunca o período que está na tela — assim o mesmo dia mostra o mesmo imposto em qualquer visão.
 */
function monthTax(month, f) {
  const from = `${month}-01`; const to = lastDayOfMonth(month);
  let revenue = 0; let spend = 0;
  for (const r of loadDaily(from, to)) { revenue += r.revenue; spend += r.spend; }
  if (!f.tax) return { revenue, tax: 0 };
  if (f.taxBase === 'revenue') return { revenue, tax: revenue * f.tax };
  let exp = 0; for (const v of expenses.byDay(from, to).values()) exp += v.total;
  const pre = revenue - spend - spend * f.ad - revenue * f.rev - exp;
  return { revenue, tax: Math.max(0, pre) * f.tax };
}

/** Série diária completa (todos os dias do período, inclusive sem dados) na moeda pedida. */
function dailySeries(from, to, currency = 'USD', filters = {}, pending = null) {
  const f = fees();
  const hasFilter = Object.values(filters).some(Boolean);
  const byDate = new Map(dateRange(from, to).map((d) => [d, { date: d, ...ZERO(), rt_cost: 0, spend_pending: 0 }]));
  for (const r of applyFilters(loadDaily(from, to), filters)) {
    const g = byDate.get(r.date); if (!g) continue;
    for (const m of ADD_KEYS) g[m] += r[m] || 0;
    g.rt_cost += r.cost || 0;
  }
  // Gasto de hoje que o Meta ainda não informou (estimado pelos cliques): entra no dia para o total bater com o "Hoje".
  if (pending && !hasFilter && byDate.has(pending.date)) { const g = byDate.get(pending.date); g.spend += pending.usd; g.spend_pending = pending.usd; }
  // Despesas gerais não pertencem a uma campanha: só entram na visão sem filtro.
  const exp = hasFilter ? new Map() : expenses.byDay(from, to);
  const taxByMonth = new Map();
  const taxOf = (month) => { if (!taxByMonth.has(month)) taxByMonth.set(month, monthTax(month, f)); return taxByMonth.get(month); };
  return [...byDate.values()].map((d) => {
    const e = exp.get(d.date) || { total: 0, byCategory: {} };
    const rate = currency === 'BRL' ? fx.rate(d.date) : 1;
    // O imposto do mês é repartido pelos dias na proporção da receita de cada dia.
    const mt = f.tax ? taxOf(monthOf(d.date)) : { revenue: 0, tax: 0 };
    const tax = mt.revenue > 0 ? mt.tax * (d.revenue / mt.revenue) : 0;
    const cat = {}; for (const [k, v] of Object.entries(e.byCategory)) cat[k] = v * rate;
    const o = {
      date: d.date, fx: fx.rate(d.date),
      spend: d.spend * rate, spend_pending: d.spend_pending * rate, rt_cost: d.rt_cost * rate, revenue: d.revenue * rate, ad_fee: d.spend * f.ad * rate, revenue_fee: d.revenue * f.rev * rate,
      expenses: e.total * rate, tax: tax * rate, expensesByCategory: cat,
      clicks: d.clicks, unique_clicks: d.unique_clicks, lp_views: d.lp_views, lp_clicks: d.lp_clicks, ic: d.ic, payinfo: d.payinfo, purchases: d.purchases,
    };
    o.gross_profit = o.revenue - o.spend;
    o.net_profit = o.gross_profit - o.ad_fee - o.revenue_fee - o.expenses - o.tax;
    return o;
  });
}

function totalsOf(series) {
  const t = { ...ZERO(), rt_cost: 0, ad_fee: 0, revenue_fee: 0, expenses: 0, tax: 0, gross_profit: 0, net_profit: 0 };
  const cats = {};
  for (const d of series) {
    for (const k of Object.keys(t)) t[k] += d[k] || 0;
    for (const [k, v] of Object.entries(d.expensesByCategory || {})) cats[k] = (cats[k] || 0) + v;
  }
  const d = derive(t);
  return {
    ...d, profit: undefined, gross_profit: t.gross_profit, net_profit: t.net_profit,
    total_cost: t.spend + t.ad_fee + t.revenue_fee + t.expenses + t.tax,
    net_roi: safeDiv(t.net_profit, t.spend + t.ad_fee + t.revenue_fee + t.expenses + t.tax),
    margin: safeDiv(t.net_profit, t.revenue),
    expensesByCategory: cats,
  };
}

// ---- hoje, ao vivo -------------------------------------------------------------
/**
 * O custo do RedTrack chega com atraso (ele busca no Meta de tempos em tempos). Para o dia de hoje,
 * estima o gasto das horas que já têm cliques mas ainda estão sem custo, usando o CPC médio das horas com custo.
 */
function costLag(date, detail = null) {
  const all = store.all('SELECT * FROM rt_hourly WHERE date = ? ORDER BY hour', date);
  const extra=orderLedger.additions(date,date,all,['date','rt_campaign_id','source_id'],orderLedger.shared(date,date));
  if(extra.length){
    const clock=new Intl.DateTimeFormat('en-US',{timeZone:panelTz.current(),hour:'2-digit',hourCycle:'h23'});
    for(const r of extra){const t=Date.parse(r.conv_time);if(Number.isFinite(t))all.push({...orderFact(r),hour:Number(clock.format(t))});}
  }
  // Horas de campanhas já cobertas por uma leitura do DirectAds não precisam de estimativa; as demais (inclusive as
  // horas depois da última leitura, se o DirectAds parar de responder) continuam sendo estimadas.
  const covered = detail ? detail.covered : spendMix.dayDetail(date).covered;
  const isCovered = (h) => { const set = covered.get(h.rt_campaign_id); return !!set && set.has(h.hour); };
  const hoursMap = new Map();
  for (const h of all) {
    const g = hoursMap.get(h.hour) || { hour: h.hour, clicks: 0, cost: 0, revenue: 0, ic: 0, purchases: 0 };
    g.clicks += h.clicks; g.cost += h.cost; g.revenue += h.revenue; g.ic += h.ic; g.purchases += h.purchases;
    hoursMap.set(h.hour, g);
  }
  const hours = [...hoursMap.values()].sort((a, b) => a.hour - b.hour);
  const out = { date, synced: hours.reduce((a, h) => a + h.cost, 0), estimated_missing: 0, lag_hours: 0, cpc: null, hours };
  // No modo oficial, lucro e gasto usam exclusivamente leituras recebidas, sem extrapolar CPC.
  if (officialSpend.enabled()) return out;
  // Só fontes PAGAS entram na estimativa: as que tiveram custo nos últimos dias guardados (orgânico nunca tem).
  const paid = new Set(store.all('SELECT source_id FROM rt_hourly WHERE date >= ? AND date <= ? GROUP BY source_id HAVING SUM(cost) > 0', addDays(date, -2), date).map((r) => r.source_id));
  if (!paid.size) return out;
  const lagging = new Set(); let missing = 0;
  for (const src of paid) {
    // junta as campanhas da fonte por hora, deixando de fora as que o DirectAds já cobre
    const byHour = new Map();
    for (const h of all) {
      if (h.source_id !== src || isCovered(h)) continue;
      const g = byHour.get(h.hour) || { hour: h.hour, clicks: 0, cost: 0 };
      g.clicks += h.clicks; g.cost += h.cost; byHour.set(h.hour, g);
    }
    const rows = [...byHour.values()];
    if (!rows.length) continue;
    const withCost = rows.filter((h) => h.cost > 0 && h.clicks > 0);
    let cpc = withCost.length ? withCost.reduce((a, h) => a + h.cost, 0) / withCost.reduce((a, h) => a + h.clicks, 0) : null;
    if (cpc === null) {
      const y = store.get('SELECT SUM(cost) AS c, SUM(clicks) AS k FROM rt_hourly WHERE date = ? AND source_id = ?', addDays(date, -1), src);
      cpc = y && y.k > 0 && y.c > 0 ? y.c / y.k : null;
    }
    if (!cpc) continue;
    // "Atrasadas" = horas com cliques depois da última hora que já tem custo cheio.
    const full = withCost.filter((h) => h.cost / h.clicks > cpc * 0.25).map((h) => h.hour);
    const lastCostHour = full.length ? Math.max(...full) : -1;
    for (const h of rows) {
      if (h.hour > lastCostHour && h.clicks > 0) { missing += Math.max(0, h.clicks * cpc - h.cost); lagging.add(h.hour); }
    }
    out.cpc = cpc;
  }
  out.estimated_missing = missing; out.lag_hours = lagging.size;
  return out;
}

/**
 * Cobertura do gasto oficial da Meta no período, separando o que é operacional do que é histórico:
 *  - operation.issues: contas em operação (ou históricas que voltaram a ter atividade) com leitura incompleta, antiga ou com erro;
 *  - gaps: gasto de campanhas Meta que, NESTE período, não veio da API oficial (fonte alternativa). Vale para qualquer conta,
 *    inclusive históricas: organizar a tela não faz um período incompleto parecer completo.
 * Contas históricas sem leitura e sem gasto no período não geram aviso; continuam listadas em accounts.
 */
function spendCoverage(from, to, rows) {
  const info = spendMix.info(from, to);
  if (info.source !== 'meta' || !Array.isArray(info.accounts)) return info;
  const scopes = accountScope.byMetaId();
  const owner = new Map(store.all('SELECT id,account_id FROM meta_spend_campaigns').map((r) => [r.id, r.account_id]));
  for (const r of store.all("SELECT c.id,a.fb_id FROM da_campaigns c JOIN da_accounts a ON a.id=c.account_id WHERE a.fb_id!=''")) {
    if (!owner.has(r.id)) owner.set(r.id, String(r.fb_id).replace(/^act_/, ''));
  }
  const fallback = new Map(); let unidentified = 0;
  for (const r of rows || loadDaily(from, to)) {
    if (r.platform !== 'meta' || r.spend_src === 'meta' || !(r.spend > 0.005)) continue;
    const id = owner.get(r.rt_campaign_id);
    if (id) fallback.set(id, (fallback.get(id) || 0) + r.spend); else unidentified += r.spend;
  }
  const names = new Map([...scopes].map(([id, s]) => [id, s.name]));
  const accounts = info.accounts.map((a) => {
    const s = scopes.get(a.id);
    return { ...a, scope: s ? s.scope : 'operation', returning: !!(s && s.returning), watched: accountScope.watched(s), fallback_spend: fallback.get(a.id) || 0 };
  });
  for (const a of accounts) if (!names.has(a.id)) names.set(a.id, a.name);
  const reason = (a) => (a.error ? 'falha na leitura oficial' : a.stale ? 'leitura desatualizada' : 'dias sem leitura oficial no período');
  const issues = accounts.filter((a) => a.watched && (!a.complete || a.stale || a.error)).map((a) => ({ id: a.id, name: a.name, reason: reason(a) }));
  const historical = accounts.filter((a) => a.scope === 'historical');
  const gapAccounts = [...fallback].map(([id, spend]) => ({ id, name: names.get(id) || id, scope: scopes.get(id)?.scope || 'operation', spend }))
    .filter((g) => g.spend > 0.005).sort((a, b) => b.spend - a.spend);
  const gapTotal = gapAccounts.reduce((n, g) => n + g.spend, 0) + unidentified;
  return { ...info, accounts, coverage: {
    scope: 'operation',
    operation: { accounts: accounts.filter((a) => a.scope !== 'historical').length, issues },
    historical: { accounts: historical.length, unread: historical.filter((a) => !a.complete || a.error).length, returning: historical.filter((a) => a.returning).length },
    gaps: { spend: gapTotal, accounts: gapAccounts, unidentified },
    // Atenção: pendência em conta em operação, ou conta histórica cujo gasto no período não veio da API oficial.
    attention: issues.length > 0 || gapAccounts.some((g) => g.scope === 'historical'),
  } };
}

function live(currency = 'USD') {
  const tz = panelTz.current();
  const today = dateInTz(new Date(), tz);
  const rate = currency === 'BRL' ? fx.rate(today) : 1;
  const t = { spend: 0, rt_cost: 0, da_spend: 0, meta_spend: 0, fallback_spend: 0, revenue: 0, purchases: 0, ic: 0, clicks: 0 };
  const todayRows = loadDaily(today, today);
  for (const r of todayRows) {
    t.spend += r.spend; t.rt_cost += r.cost; t.revenue += r.revenue; t.purchases += r.purchases; t.ic += r.ic; t.clicks += r.clicks;
    if (r.spend_src === 'directads') t.da_spend += r.spend;
    if (r.spend_src === 'meta') t.meta_spend += r.spend;
    else if (r.platform === 'meta') t.fallback_spend += r.spend;
  }
  const detail = spendMix.dayDetail(today);
  const lag = costLag(today, detail);
  // DirectAds: "hoje" de cada conta é no fuso da própria conta de anúncio (e na moeda dela: convertemos para USD).
  // É o número que o Gerenciador de Anúncios mostra como "hoje". Duas leituras: o resumo por conta (o DirectAds
  // atualiza de tempos em tempos) e a soma das campanhas (lida do Meta a cada sincronização) — vale a mais alta.
  const native = officialSpend.enabled() ? officialSpend.nativeSummary() : null;
  const accounts = native ? native.map(a => [a]) : accountDirectory.groups();
  let daToday = 0; let daYesterday = 0; let daAccounts = 0;
  const now = new Date();
  const groups = new Map(); // fuso da conta -> { contas, gasto de "hoje" da conta, a que horas do seu dia esse "hoje" começou }
  let lead = null; // conta que mais gastou hoje: define a que horas (no seu fuso) o "hoje" do Meta começou
  for (const aliases of accounts) {
    const a = aliases[0];
    const atz = safeTz(a.timezone);
    const d = dateInTz(now, atz); const y = addDays(d, -1);
    let st = a.today, sy = a.yesterday;
    if (!native) {
      const ids = aliases.map(x => x.id), acc = accountDirectory.dailySpend(ids, d, y);
      const camp = new Map(store.all(`SELECT d.date, SUM(d.spend) AS spend FROM da_campaign_daily d JOIN da_campaigns c ON c.id = d.campaign_id
        WHERE c.account_id IN (${ids.map(() => '?').join(',')}) AND d.date IN (?, ?) GROUP BY d.date`, ...ids, d, y).map(x => [x.date, x.spend]));
      st = fx.toUsd(Math.max(acc.get(d) || 0, camp.get(d) || 0), a.currency || 'USD', d);
      sy = fx.toUsd(Math.max(acc.get(y) || 0, camp.get(y) || 0), a.currency || 'USD', y);
    }
    daToday += st; daYesterday += sy; if (st > 0) daAccounts++;
    if (!groups.has(atz)) {
      const gs = zonedToUtc(d, 0, atz);
      groups.set(atz, { timezone: atz, accounts: 0, spending: 0, today: 0, yesterday: 0,
        start_hour: Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(gs)) % 24, started_today: dateInTz(gs, tz) === today });
    }
    const grp = groups.get(atz); grp.accounts++; grp.today += st; grp.yesterday += sy; if (st > 0) grp.spending++;
    if (st > 0 && (!lead || st > lead.spend)) lead = { spend: st, tz: atz, date: d };
  }
  // A que horas do SEU dia começou o dia da conta de anúncio (ex.: conta em Los Angeles -> 04h de Brasília).
  let accountDay = null;
  if (lead) {
    const ptz = tz;
    const start = zonedToUtc(lead.date, 0, lead.tz);
    const startHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: ptz, hour: '2-digit', hourCycle: 'h23' }).format(start)) % 24;
    // started_today = a virada do dia da conta já aconteceu dentro do seu dia de hoje (senão, o "hoje" do Meta começou ontem)
    accountDay = { timezone: lead.tz, start_hour: startHour, started_today: dateInTz(start, ptz) === today };
  }
  // De qual dia do Meta veio o gasto de hoje: horas antes da virada da conta ainda são o "ontem" do Gerenciador.
  let fromPrevDay = 0; let fromSameDay = 0;
  for (const [accDate, v] of detail.byAccDate) { if (accDate < today) fromPrevDay += v; else fromSameDay += v; }
  // Gasto de hoje = Meta pelo DirectAds + demais fontes pelo RedTrack (+ estimativa do que ainda não chegou nelas).
  const est = t.spend + lag.estimated_missing;
  const mix = spendCoverage(today, today, todayRows);
  // Hora a hora: custo do RedTrack + o que o DirectAds acrescentou (ou tirou) naquela hora.
  const deltas = detail.deltas;
  const hourSpend = new Map(lag.hours.map((h) => [h.hour, h.cost]));
  for (const [hour, v] of deltas) hourSpend.set(hour, (hourSpend.get(hour) || 0) + v);
  const hours = [...hourSpend.keys()].sort((a, b) => a - b).map((hour) => {
    const h = lag.hours.find((x) => x.hour === hour) || { hour, clicks: 0, cost: 0, revenue: 0, ic: 0, purchases: 0 };
    return { ...h, cost: h.cost * rate, spend: Math.max(0, hourSpend.get(hour)) * rate, revenue: h.revenue * rate };
  });
  // O que o H&W já avisou hoje (webhook/postback em tempo real): a contagem de vendas "de verdade".
  const hwDay = hwCompare({ from: today, to: today });
  const hwLast = store.snapshot('hwhub.last_event');
  return {
    hw: hwDay.has_hw || hwLast ? { count: hwDay.totals.hw_count, revenue: hwDay.totals.hw_revenue * rate, last_event_at: hwLast ? hwLast.value.at : null } : null,
    date: today, currency, spend_source: mix.source, directads_synced_at: mix.directads_synced_at,
    meta_synced_at: mix.meta_synced_at, spend_meta: t.meta_spend * rate, spend_meta_fallback: t.fallback_spend * rate, spend_info: mix,
    revenue: t.revenue * rate, purchases: t.purchases, ic: t.ic, clicks: t.clicks,
    spend: est * rate, spend_directads: t.da_spend * rate, spend_redtrack_only: t.rt_cost * rate,
    spend_synced: t.spend * rate, spend_estimated: est * rate, estimated_missing: lag.estimated_missing * rate, lag_hours: lag.lag_hours,
    profit: (t.revenue - est) * rate, profit_synced: (t.revenue - t.spend) * rate, profit_estimated: (t.revenue - est) * rate,
    directads_today: daToday * rate, directads_yesterday: daYesterday * rate, directads_accounts_spending: daAccounts,
    // por fuso das contas: cada grupo tem o seu "hoje" (contas em fusos diferentes viram o dia em horas diferentes)
    account_groups: [...groups.values()].map((g) => ({ ...g, today: g.today * rate, yesterday: g.yesterday * rate })).sort((a, b) => b.today - a.today || b.accounts - a.accounts),
    account_day: accountDay && {
      ...accountDay,
      // gasto de hoje (seu dia) que o Meta conta como "ontem" e como "hoje"
      spend_prev_day: fromPrevDay * rate, spend_same_day: fromSameDay * rate,
      // tracking do RedTrack no mesmo intervalo do "hoje" do Meta (da virada da conta até agora)
      revenue: accountDay.started_today ? hours.filter((h) => h.hour >= accountDay.start_hour).reduce((a, h) => a + h.revenue, 0) : null,
      purchases: accountDay.started_today ? hours.filter((h) => h.hour >= accountDay.start_hour).reduce((a, h) => a + h.purchases, 0) : null,
    },
    hours,
  };
}

// ---- visão geral ----------------------------------------------------------------
/**
 * Um dia por dentro, em intervalos de 60, 30 ou 15 minutos: receita, compras e checkouts no instante em que
 * aconteceram (conversões do RedTrack), cliques no instante do clique, e o gasto de cada hora (o mesmo do quadro
 * "hora a hora": custo do RedTrack + ajuste do DirectAds) repartido dentro da hora conforme os cliques de cada intervalo.
 * Dias sem o registro clique a clique (anteriores à captura) só existem de hora em hora.
 */
function intraday({ date, step = 60, currency = 'USD' } = {}) {
  const tz = panelTz.current(); const now = new Date(); const today = dateInTz(now, tz);
  if (!date || date > today) date = today;
  const asked = [15, 30, 60].includes(Number(step)) ? Number(step) : 60;
  const rate = currency === 'BRL' ? fx.rate(date) : 1;
  const hmFmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const minuteOf = (v) => { const d = v instanceof Date ? v : new Date(v); if (Number.isNaN(d.getTime())) return null; const [hh, mm] = hmFmt.format(d).split(':').map(Number); return (hh % 24) * 60 + mm; };
  const clickTimes = store.all('SELECT t FROM rt_clicks WHERE date = ?', date);
  const fine = clickTimes.length > 0; // há registro clique a clique neste dia?
  step = fine ? asked : 60;
  const n = 1440 / step; const per = 60 / step;
  const B = Array.from({ length: n }, (_, i) => ({ minute: i * step, spend: 0, revenue: 0, purchases: 0, ic: 0, payinfo: 0, clicks: 0 }));
  const at = (min) => B[Math.min(n - 1, Math.floor(min / step))];
  for (const r of clickTimes) { const mnt = minuteOf(r.t); if (mnt !== null) at(mnt).clicks++; }
  const purchaseView=orderLedger.eventView(date,date);
  for (const r of store.all(`SELECT conv_time, type, is_purchase, payout FROM ${purchaseView.sql} WHERE date = ?`, ...purchaseView.params,date)) {
    const mnt = minuteOf(r.conv_time); if (mnt === null) continue;
    const b = at(mnt);
    if (r.is_purchase) { b.purchases++; b.revenue += (r.payout || 0) * rate; } else if (/initiate.?checkout/i.test(r.type || '')) b.ic++; else if (/payment/i.test(r.type || '')) b.payinfo++;
  }
  // gasto de cada hora (igual ao do "hoje, ao vivo")
  const det = spendMix.dayDetail(date);
  const hourly = new Map();
  for (const r of store.all('SELECT hour, SUM(clicks) AS k, SUM(cost) AS c FROM rt_hourly WHERE date = ? GROUP BY hour', date)) hourly.set(r.hour, { spend: Math.max(0, r.c + (det.deltas.get(r.hour) || 0)), clicks: r.k });
  for (const [hr, v] of det.deltas) if (!hourly.has(hr)) hourly.set(hr, { spend: Math.max(0, v), clicks: 0 });
  if (!fine) for (const [hr, x] of hourly) B[hr].clicks = x.clicks;
  const nowMin = minuteOf(now); const last = date === today ? Math.floor(nowMin / step) : n - 1; const curHour = date === today ? Math.floor(nowMin / 60) : 24;
  const hourClicks = (hr) => { let k = 0; for (let j = 0; j < per; j++) k += B[hr * per + j].clicks; return k; };
  // Hora já fechada, com cliques e sem linha no relatório por hora: aquele dia tem um buraco no hora a hora
  // (ex.: o dia em que o fuso da conta do RedTrack foi trocado). Aí o gasto do dia é repartido pelos cliques.
  const total = [...hourly.values()].reduce((a, x) => a + x.spend, 0);
  const gap = fine && [...Array(24).keys()].some((hr) => hr < curHour && !hourly.has(hr) && hourClicks(hr) >= 20);
  if (gap) { const K = clickTimes.length; for (const b of B) b.spend = total * (b.clicks / K) * rate; }
  else {
    for (const [hr, x] of hourly) {
      const s = x.spend * rate; if (!s) continue;
      const idx = []; for (let j = 0; j < per; j++) { const i = hr * per + j; if (i <= last) idx.push(i); }
      if (!idx.length) idx.push(Math.min(last, hr * per));
      const k = idx.reduce((a, i) => a + B[i].clicks, 0);
      for (const i of idx) B[i].spend += k > 0 ? s * (B[i].clicks / k) : s / idx.length;
    }
  }
  const pad2 = (x) => String(x).padStart(2, '0');
  const buckets = B.slice(0, last + 1).map((b) => ({ ...b, t: `${pad2(Math.floor(b.minute / 60))}:${pad2(b.minute % 60)}`, profit: b.revenue - b.spend }));
  const totals = buckets.reduce((a, b) => { for (const k of ['spend', 'revenue', 'purchases', 'ic', 'payinfo', 'clicks']) a[k] += b[k]; return a; }, { spend: 0, revenue: 0, purchases: 0, ic: 0, payinfo: 0, clicks: 0 });
  totals.profit = totals.revenue - totals.spend;
  const first = store.get('SELECT MIN(date) AS d FROM rt_clicks');
  return { date, today, timezone: tz, currency, step, asked, fine, fine_from: first ? first.d : null, mode: gap ? 'clicks' : 'hourly', spend_source: spendMix.info().source, buckets, totals };
}

function financialSeries({from,to,currency='USD',filters={}}) {
  // O período inclui hoje: soma ao gasto o que o Meta ainda não informou das últimas horas (mesma estimativa do "Hoje").
  const today = dateInTz(new Date(), panelTz.current());
  let pending = null;
  if (from <= today && to >= today && !Object.values(filters).some(Boolean)) {
    const lag = costLag(today);
    if (lag.estimated_missing > 0.005) pending = { date: today, usd: lag.estimated_missing, hours: lag.lag_hours };
  }
  return dailySeries(from,to,currency,filters,pending);
}

function overview({ from, to, currency = 'USD', filters = {} }) {
  const len = diffDays(from, to) + 1;
  const pFrom = addDays(from, -len); const pTo = addDays(from, -1);
  const series = financialSeries({from,to,currency,filters});
  const totals = totalsOf(series);
  totals.spend_pending = series.reduce((a, d) => a + (d.spend_pending || 0), 0);
  const prev = totalsOf(dailySeries(pFrom, pTo, currency, filters));
  const funnel = [
    { step: 'Cliques', value: totals.clicks },
    { step: 'Cliques na página', value: totals.lp_clicks },
    { step: 'Checkout iniciado', value: totals.ic },
    { step: 'Dados de pagamento', value: totals.payinfo },
    { step: 'Compras', value: totals.purchases },
  ];
  const byOffer = breakdown({ from, to, dim: 'offer', currency, filters }).rows;
  const byProduct = breakdown({ from, to, dim: 'product', currency, filters }).rows;
  const bySource = breakdown({ from, to, dim: 'source', currency, filters }).rows;
  const top = breakdown({ from, to, dim: 'meta_campaign', currency, filters }).rows.slice(0, 8);
  const goalProgress = goalStatus(monthOf(to));
  return {
    from, to, currency, prev_from: pFrom, prev_to: pTo,
    totals, prev, series, funnel, byOffer, byProduct, bySource, top,
    goal: goalProgress, fx: fx.info(), fees: fees(), spend_info: spendCoverage(from, to),
    has_data: !!store.get('SELECT 1 AS x FROM rt_daily LIMIT 1'),
  };
}

/** Meta do mês e o realizado, sempre na moeda em que a meta foi definida. */
function goalStatus(month) {
  const goal = store.get('SELECT * FROM goals WHERE month = ?', month);
  if (!goal) return null;
  const mt = totalsOf(dailySeries(`${month}-01`, lastDayOfMonth(month), goal.currency || 'USD'));
  return { ...goal, net_profit: mt.net_profit, revenue: mt.revenue, spend: mt.spend };
}

// ---- DRE mensal -------------------------------------------------------------------
function pnl({ year, currency = 'USD' }) {
  const months = [];
  const tz = panelTz.current();
  const today = dateInTz(new Date(), tz);
  for (let m = 1; m <= 12; m++) {
    const ym = `${year}-${pad(m)}`;
    const from = `${ym}-01`; const to = lastDayOfMonth(ym);
    if (from > today) { months.push({ month: ym, future: true }); continue; }
    const t = totalsOf(dailySeries(from, to, currency));
    months.push({ month: ym, revenue: t.revenue, spend: t.spend, gross_profit: t.gross_profit, ad_fee: t.ad_fee, revenue_fee: t.revenue_fee,
      expenses: t.expenses, expensesByCategory: t.expensesByCategory, tax: t.tax, net_profit: t.net_profit, roas: t.roas, margin: t.margin, purchases: t.purchases, cpa: t.cpa });
  }
  const sum = (k) => months.reduce((a, x) => a + (x[k] || 0), 0);
  const total = { revenue: sum('revenue'), spend: sum('spend'), gross_profit: sum('gross_profit'), ad_fee: sum('ad_fee'), revenue_fee: sum('revenue_fee'),
    expenses: sum('expenses'), tax: sum('tax'), net_profit: sum('net_profit'), purchases: sum('purchases') };
  total.roas = safeDiv(total.revenue, total.spend); total.margin = safeDiv(total.net_profit, total.revenue);
  const cats = {};
  for (const mo of months) for (const [k, v] of Object.entries(mo.expensesByCategory || {})) cats[k] = (cats[k] || 0) + v;
  total.expensesByCategory = cats;
  return { year, currency, months, total, goals: store.all('SELECT * FROM goals WHERE month LIKE ?', `${year}-%`) };
}

// ---- fluxo de caixa (H&W) -----------------------------------------------------------
function cashflow({ currency = 'USD' } = {}) {
  const tz = panelTz.current();
  const today = dateInTz(new Date(), tz);
  const rate = currency === 'BRL' ? fx.rate(today) : 1;
  const bal = store.snapshot('hwhub.balance');
  const lastSync = store.snapshot('hwhub.last_sync');
  const hasHw = !!(store.get('SELECT 1 AS x FROM hw_finance LIMIT 1') || store.get("SELECT 1 AS x FROM hw_orders WHERE is_test = 0 LIMIT 1"));
  const payouts = require('./payouts');
  let fc = null; let schedule = []; let source;
  if (hasHw) {
    // Extrato do H&W + pedidos do webhook com a regra de liberação (D+5 dias úteis; pagamentos seg/qua/sex).
    source = 'hwhub';
    fc = payouts.forecast({ currency });
    schedule = fc.schedule;
  } else {
    // Sem dados do H&W: estima pela regra de liberação em cima das compras do RedTrack.
    source = 'estimativa';
    const r = payouts.rule(); const hol = payouts.holidaySet(r, [Number(today.slice(0, 4)), Number(today.slice(0, 4)) + 1]);
    const map = new Map();
    for (const x of store.all('SELECT date, SUM(revenue) AS revenue, SUM(purchases) AS n FROM rt_daily WHERE date > ? AND revenue > 0 GROUP BY date ORDER BY date', addDays(today, -14))) {
      const d = x.date < r.since ? addDays(x.date, r.old_calendar_days) : payouts.addBusinessDays(x.date, r.business_days, hol);
      if (d < today) continue;
      const g = map.get(d) || { date: d, amount: 0, count: 0 }; g.amount += x.revenue * rate; g.count += x.n; map.set(d, g);
    }
    schedule = [...map.values()].sort((a, b) => (a.date < b.date ? -1 : 1)).map((g) => ({ ...g, paid_on: payouts.nextPayoutDay(g.date, r, hol) }));
  }
  const withdrawals = store.all("SELECT * FROM hw_finance WHERE category = 'WITHDRAW' ORDER BY created_at DESC LIMIT 50").map((w) => ({
    id: w.id, code: w.code, status: w.status, amount: Math.abs(w.net) * rate, created_at: w.created_at, release_at: w.release_at,
  }));
  return {
    currency, today, source, last_sync: lastSync ? lastSync.value : null,
    finance_freshness: require('./integrations/hwhub').financeStatus(),
    balance: bal ? Object.fromEntries(Object.entries(bal.value).map(([k, v]) => [k, v * rate])) : null, balance_at: bal ? bal.updated_at : null,
    pending_total: schedule.reduce((a, s) => a + s.amount, 0), schedule, withdrawals,
    forecast: fc, rule: fc ? fc.rule : payouts.rule(),
  };
}

// ---- conciliação RedTrack x H&W -------------------------------------------------------
function reconcile({ from, to }) {
  // Janela 1 dia mais larga só para CASAR (venda às 23:59 com postback 00:01); o que se reporta é o período pedido.
  const wFrom = addDays(from, -1); const wTo = addDays(to, 1);
  const rtWide = store.all('SELECT id, order_id, conv_time, date, payout, clickid, rt_campaign, rt_ad, offer, country FROM rt_conversions WHERE is_purchase = 1 AND date >= ? AND date <= ? ORDER BY conv_time', wFrom, wTo);
  const hwAll = store.all('SELECT id, order_number, status, type, date, paid_at, net, clickid, product, utm_campaign, utm_content FROM hw_orders WHERE is_test = 0 AND date >= ? AND date <= ? ORDER BY paid_at', wFrom, wTo);
  // A verdade do H&W é o extrato: um pedido "vale" se tem comissão não cancelada (mesmo reembolsado, no CPA a comissão fica).
  const fin = new Map(store.all("SELECT order_id, COUNT(*) AS n, SUM(CASE WHEN canceled_at IS NULL OR canceled_at = '' THEN 1 ELSE 0 END) AS alive FROM hw_finance WHERE type = 'IN' AND order_id != '' GROUP BY order_id").map((f) => [f.order_id, f]));
  const valid = (o) => (fin.has(o.id) ? fin.get(o.id).alive > 0 : o.status === 'PAID');
  const hwWide = hwAll.filter(valid);
  const inRange = (x) => x.date >= from && x.date <= to;
  const ledger=orderLedger.shared(wFrom,wTo);
  const unmatchedRt=new Set(rtWide.map(r=>r.id)),unmatchedHw=new Set(hwWide.map(o=>o.id));
  const hwKeys=new Map(),hwClicks=new Map();
  for(const o of hwWide){
    for(const k of [o.id,o.order_number].filter(Boolean))hwKeys.set(k,o);
    if(o.clickid){if(!hwClicks.has(o.clickid))hwClicks.set(o.clickid,[]);hwClicks.get(o.clickid).push(o);}
  }
  function claim(r,o){if(!o||!unmatchedHw.has(o.id))return;unmatchedRt.delete(r.id);unmatchedHw.delete(o.id);}
  for(const r of rtWide)claim(r,hwKeys.get(r.order_id||ledger.links.get(r.id)));
  for(const r of rtWide)if(unmatchedRt.has(r.id)&&!r.order_id&&!ledger.links.has(r.id))claim(r,hwClicks.get(r.clickid)?.find(o=>unmatchedHw.has(o.id)));
  const rt = rtWide.filter(inRange); const hw = hwWide.filter(inRange);
  const onlyRt = rt.filter((c) => unmatchedRt.has(c.id)); const onlyHw = hw.filter((o) => unmatchedHw.has(o.id));
  const inPeriod = hwAll.filter(inRange);
  const refunded = inPeriod.filter((o) => /REFUND|CHARGEBACK/i.test(o.status)).map((o) => ({ ...o, commission_kept: fin.has(o.id) ? fin.get(o.id).alive > 0 : null }));
  return {
    from, to, has_hw: inPeriod.length > 0,
    rt: { count: rt.length, revenue: rt.reduce((a, c) => a + c.payout, 0) },
    hw: { count: hw.length, revenue: hw.reduce((a, o) => a + o.net, 0) },
    matched: rt.length - onlyRt.length, only_rt: onlyRt, only_hw: onlyHw, refunded,
    statuses: inPeriod.reduce((acc, o) => { acc[o.status] = (acc[o.status] || 0) + 1; return acc; }, {}),
  };
}

/**
 * H&W × RedTrack, dia a dia: pedidos com comissão no H&W ao lado das compras e da receita do RedTrack (os números
 * que o painel usa). A diferença mostra o quanto o tracking deixou de registrar em cada dia.
 */
function hwCompare({ from, to }) {
  const fin = new Map(store.all("SELECT order_id, SUM(CASE WHEN canceled_at IS NULL OR canceled_at = '' THEN 1 ELSE 0 END) AS alive FROM hw_finance WHERE type = 'IN' AND order_id != '' GROUP BY order_id").map((f) => [f.order_id, f]));
  const valid = (o) => (fin.has(o.id) ? fin.get(o.id).alive > 0 : o.status === 'PAID');
  const days = new Map();
  const day = (d) => { if (!days.has(d)) days.set(d, { date: d, hw_count: 0, hw_revenue: 0, rt_count: 0, rt_revenue: 0 }); return days.get(d); };
  let any = false;
  for (const o of store.all('SELECT id, status, date, net FROM hw_orders WHERE is_test = 0 AND date >= ? AND date <= ?', from, to)) {
    any = true;
    if (!valid(o)) continue;
    const d = day(o.date); d.hw_count++; d.hw_revenue += o.net || 0;
  }
  for (const r of store.all('SELECT date, SUM(purchases) AS n, SUM(revenue) AS revenue FROM rt_daily WHERE date >= ? AND date <= ? GROUP BY date', from, to)) {
    if (!r.n && !r.revenue) continue;
    const d = day(r.date); d.rt_count = r.n || 0; d.rt_revenue = r.revenue || 0;
  }
  // Só dá para comparar a partir do primeiro pedido do H&W que o painel conhece: antes disso o lado do H&W fica vazio.
  const first = (store.get('SELECT MIN(date) AS d FROM hw_orders WHERE is_test = 0') || {}).d || null;
  const rows = [...days.values()].sort((a, b) => (a.date < b.date ? 1 : -1)).map((d) => (first && d.date >= first
    ? { ...d, diff_count: d.hw_count - d.rt_count, diff_revenue: d.hw_revenue - d.rt_revenue }
    : { ...d, hw_count: null, hw_revenue: null, diff_count: null, diff_revenue: null }));
  const totals = rows.reduce((a, d) => { for (const k of Object.keys(a)) a[k] += d[k] || 0; return a; }, { hw_count: 0, hw_revenue: 0, rt_count: 0, rt_revenue: 0, diff_count: 0, diff_revenue: 0 });
  return { from, to, has_hw: any, hw_since: first, rows, totals };
}

// ---- alertas ---------------------------------------------------------------------------
function alerts() {
  const out = [];
  const tz = panelTz.current();
  const today = dateInTz(new Date(), tz);
  const add = (id, level, title, detail, link) => out.push({ id, level, title, detail, link });

  const dash = store.snapshot('directads.dashboard');
  const pay = dash && dash.value && dash.value.alerts ? dash.value.alerts.accountsWithPaymentIssues : 0;
  const accountHealth = require('./meta-account-health');
  if (accountHealth.configured()) out.push(...accountHealth.alerts());
  else if (pay > 0) add('payment', 'danger', `${pay} conta(s) com aviso de pagamento no DirectAds`, 'Confirme o estado atual em Contas de anúncio. Cadastro de cartão não confirma cobrança aceita.', '#/contas');
  // Conta histórica que voltou a gastar/veicular reaparece aqui, mesmo sem token Meta configurado.
  const scopeList = accountScope.directory();
  out.push(...accountScope.alerts(scopeList));
  // Conta perto do limite diário de gasto (ou que já bateu nele): limite informado no painel.
  out.push(...accountLimits.alerts());
  // Checkout que parou de registrar eventos (as compras continuam chegando por outro envio).
  try { out.push(...require('./checkout-health').alerts()); } catch (e) { console.error(`[checkout] ${e.message}`); }
  try { out.push(...require('./pause-pending').alerts()); } catch (e) { console.error(`[pausa agendada] ${e.message}`); }
  try { out.push(...require('./ad-review').alerts()); } catch (e) { console.error(`[rejeições] ${e.message}`); }
  try { out.push(...require('./org').blacklistAlerts()); } catch (e) { console.error(`[blacklist] ${e.message}`); }
  try { out.push(...nbAds.blacklistAlerts()); } catch (e) { console.error(`[blacklist NewsBreak] ${e.message}`); }
  const outOfOperation = new Set(scopeList.filter((x) => !accountScope.watched(x)).map((x) => x.key));
  const bad = accountHealth.configured() ? [] : accountDirectory.groups().map(([a]) => a).filter(a => a.listed && !a.archived && a.status && a.status !== 'ACTIVE' && !outOfOperation.has(accountDirectory.keyOf(a)));
  if (!accountHealth.configured() && bad.length) add('account_status', 'danger', `${bad.length} conta(s) de anúncio fora do status ativo`, bad.slice(0, 4).map((a) => `${a.name} (${a.status})`).join(', '), '#/contas');
  const tokens = store.snapshot('directads.tokens');
  if (tokens && tokens.value && (tokens.value.expired > 0 || tokens.value.invalid > 0)) add('fb_token', 'danger', 'Conexão do Facebook expirada no DirectAds', 'Reconecte o perfil no DirectAds para voltar a ler gasto e campanhas.', '#/contas');
  const plan = store.snapshot('directads.plan');
  if (plan && plan.value && plan.value.usage && plan.value.usage.percentUsed >= 80) add('directads_quota', 'warn', `Cota do DirectAds em ${plan.value.usage.percentUsed}%`, `${plan.value.usage.remaining} anúncios restantes neste ciclo.`, '#/contas');
  // Limite de chamadas da chave do DirectAds (5.000 em 24 h no plano atual): bloqueado ou perto disso.
  const daCalls = require('./integrations/directads').quota.status();
  if (daCalls.blocked_until) add('directads_calls', 'warn', `DirectAds bloqueado até ${daCalls.blocked_until_brt} (horário de Brasília)`, `A chave atingiu o limite de ${daCalls.limit} chamadas em 24 horas. Até lá o painel pausa e ativa direto na Meta, nas contas em que o token tem permissão; o que depende só do DirectAds volta depois desse horário. O gasto oficial vem da Meta e continua atualizando.`, '#/sync');
  else if (daCalls.used_24h >= daCalls.limit - daCalls.reserve) add('directads_calls', 'info', 'DirectAds: leitura reduzida para poupar chamadas', `${daCalls.used_24h} de ${daCalls.limit} chamadas usadas nas últimas 24 horas. O painel guardou ${daCalls.reserve} para pausar e ajustar campanhas; a leitura de status e orçamento volta sozinha.`, '#/sync');

  const cfg = (k, d) => { const v = Number(store.getSetting(k)); return Number.isFinite(v) && v >= 0 ? v : d; };
  const roasMin = cfg('alerts.roas_min', 1);
  const minSpend = cfg('alerts.min_spend', 30);
  const recent = breakdown({ from: addDays(today, -2), to: today, dim: 'meta_campaign' }).rows.filter((r) => r.rt_campaign_id);
  const losing = roasMin <= 0 ? [] : recent.filter((r) => r.spend > 0 && r.spend >= minSpend && (r.roas === null || r.roas < roasMin) && (!r.meta || r.meta.status === 'ACTIVE'));
  if (losing.length) {
    const worst = losing.sort((a, b) => a.profit - b.profit).slice(0, 3).map((r) => `${r.label} (gasto $${r.spend.toFixed(0)}, ROAS ${(r.roas || 0).toFixed(2)})`).join(' · ');
    add('low_roas', 'warn', `${losing.length} campanha(s) abaixo de ROAS ${roasMin} nos últimos 3 dias`, worst, '#/campanhas');
  }
  const noIc = recent.filter((r) => r.spend > 0 && r.spend >= minSpend && r.ic === 0);
  if (noIc.length) add('no_checkout', 'warn', `${noIc.length} campanha(s) gastando sem nenhum checkout iniciado`, noIc.slice(0, 3).map((r) => r.label).join(' · '), '#/campanhas');

  const blind = recent.filter((r) => r.untracked && r.spend >= 5);
  if (blind.length) add('untracked', 'danger', `${blind.length} campanha(s) gastando no Meta sem nenhum clique no RedTrack`, `${blind.slice(0, 3).map((r) => `${r.label} ($${r.spend.toFixed(0)})`).join(' · ')}. Confira o link de tracking do anúncio.`, '#/campanhas');

  const lag = costLag(today);
  if (lag.lag_hours >= 2 && lag.estimated_missing > 1) add('cost_lag', 'info', 'Gasto de hoje ainda chegando do Meta', `Faltam cerca de $${lag.estimated_missing.toFixed(0)} de ${lag.lag_hours} hora(s) recentes que o Meta ainda não informou (estimado pelos cliques). O gasto e o lucro de hoje já contam essa estimativa.`, '#/');

  const mcpState = store.getSetting('redtrack.mcp_state');
  if (store.getSecret('redtrack.api_key') && mcpState && !mcpState.enabled) add('rt_mcp', 'info', 'RedTrack: MCP ainda não liberado no seu plano', mcpState.message, '#/mcp');

  for (const integ of ['redtrack', 'directads']) {
    const last = store.get('SELECT * FROM sync_log WHERE integration = ? ORDER BY id DESC LIMIT 1', integ);
    if (last && last.status === 'error') add(`sync_${integ}`, 'danger', `Última sincronização do ${integ === 'redtrack' ? 'RedTrack' : 'DirectAds'} falhou`, last.message || '', '#/sync');
  }
  if (!store.getSecret('redtrack.api_key')) add('rt_missing', 'warn', 'RedTrack não configurado', 'Cadastre a chave de API em Configurações.', '#/config');
  if (!store.getSecret('directads.api_key')) add('da_missing', 'warn', 'DirectAds não configurado', 'Cadastre a chave MCP em Configurações.', '#/config');

  const hwSync = store.snapshot('hwhub.last_sync');
  if (!hwSync) add('hw_never', 'info', 'H&W Hub ainda não sincronizado', 'Use o Sincronizador H&W (menu H&W Hub) para trazer pedidos, saldo e liberações.', '#/hwhub');
  else if (Date.now() - Date.parse(hwSync.value.at) > 3 * 86400000) add('hw_old', 'info', 'Dados do H&W Hub com mais de 3 dias', 'Rode o Sincronizador H&W para atualizar saldo e liberações.', '#/hwhub');
  return out;
}

module.exports = { daCampaigns, bidKind, activeByAccount, applyFilters, deliveryByGroup, DIMS_FOR_TEST: () => DIMS, goalStatus, parseName, derive, accountPerformance, breakdown, crossBreakdown, dailySeries, financialSeries, totalsOf, overview, live, intraday, costLag, pnl, cashflow, reconcile, hwCompare, alerts, spendCoverage, DIMS, loadDaily, loadAdDaily };
