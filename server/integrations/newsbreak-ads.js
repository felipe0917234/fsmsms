'use strict';
// Campanhas, conjuntos e anúncios do NewsBreak (status, orçamento, lance e revisão dos anúncios) — só leitura (GET).
//
// Endpoints da Advertising API: /campaign/getList, /ad-set/getList, /ad/getList (por conta, paginados, até 500 por
// página) e /ad-account/getGroupsByOrgIds (contas das organizações da chave). A leitura de cada conta só substitui o
// que estava gravado depois de as três listas chegarem inteiras; falha preserva a leitura anterior.
//
// Formato visto na API real em 23/11/2026: data.list (não data.rows), status ON/OFF, onlineStatus ACTIVE/INACTIVE/
// WARNING/READY/REJECTED/PENDING/DELETED, auditStatus PENDING/APPROVED/REJECTED, statusTxt com o motivo da
// rejeição, budget do conjunto em centavos (DAILY), bidType MAX_CONVERSION (sem lance) ou TARGET_CPA (bidRate em
// centavos), datas em segundos desde 1970 (texto), link de destino em creative.content.clickThroughUrl.
const store = require('../db');
const nbSpend = require('./newsbreak-spend');

const MIN_GAP = 4 * 60000; // a rotina do gasto roda a cada 5 min; as listas acompanham
const STALE = 2 * 3600000;  // leitura com mais de 2 h: status sem confirmação

const iso = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? new Date(n * (n < 1e12 ? 1000 : 1)).toISOString() : null; };
const listOf = (d) => (d && (Array.isArray(d.list) ? d.list : Array.isArray(d.rows) ? d.rows : null));
const host = (u) => { try { return new URL(String(u)).host.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
const BID_TYPES = { MAX_CONVERSION: 'Máx. conversões', TARGET_CPA: 'CPA alvo', MAX_CLICK: 'Máx. cliques', TARGET_CPC: 'CPC alvo', TARGET_CPM: 'CPM alvo' };
const bidLabel = (t) => BID_TYPES[t] || (t ? String(t).toLowerCase().replace(/_/g, ' ') : undefined);
const cents = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n / 100 : null; };

async function pages(path, accountId) {
  const out = [];
  for (let page = 1; page <= 50; page++) {
    const q = new URLSearchParams({ adAccountId: accountId, pageNo: String(page), pageSize: '500' });
    const d = await nbSpend.call(`${path}?${q}`);
    const rows = listOf(d);
    if (!rows) throw new Error(`NewsBreak: lista sem linhas em ${path}. Leitura anterior preservada.`);
    out.push(...rows);
    if (!d.hasNext) return out;
  }
  throw new Error(`NewsBreak: lista longa demais em ${path}.`);
}

/** Contas das organizações da chave; sem resposta, as contas que já apareceram no relatório de gasto. */
async function accounts() {
  const ids = new Set();
  try {
    const orgs = await nbSpend.orgs();
    if (orgs.length) {
      const d = await nbSpend.call(`/ad-account/getGroupsByOrgIds?${new URLSearchParams(orgs.map((o) => ['orgIds', o.id]))}`);
      for (const g of listOf(d) || []) for (const a of g.adAccounts || []) if (/^\d+$/.test(String(a.id))) ids.add(String(a.id));
    }
  } catch (e) { if ([4031, 4033].includes(e.code)) throw e; }
  for (const r of store.all("SELECT DISTINCT account_id FROM nb_spend_hourly WHERE account_id != ''")) ids.add(r.account_id);
  return [...ids];
}

let last = 0; let busy = null;
async function sync({ force = false } = {}) {
  if (!nbSpend.configured()) return { skipped: true, message: 'Sem chave do NewsBreak.' };
  if (!force && Date.now() - last < MIN_GAP) return { skipped: true, message: 'Lida há pouco.' };
  if (busy) return busy;
  busy = (async () => {
    const accs = await accounts(); const errors = []; let ads = 0; let rejected = 0;
    for (const acc of accs) {
      let campaigns; let adsets; let list;
      try { [campaigns, adsets, list] = [await pages('/campaign/getList', acc), await pages('/ad-set/getList', acc), await pages('/ad/getList', acc)]; }
      catch (e) { errors.push(`${acc}: ${e.message}`); if ([4031, 4033, 4034].includes(e.code)) break; continue; }
      const now = new Date().toISOString();
      const prev = new Map(store.all('SELECT id, rejected_at FROM nb_ads WHERE account_id = ?', acc).map((r) => [r.id, r.rejected_at]));
      const first = !store.get('SELECT 1 x FROM nb_ads LIMIT 1');
      store.tx(() => {
        for (const t of ['nb_campaigns', 'nb_adsets', 'nb_ads']) store.run(`DELETE FROM ${t} WHERE account_id = ?`, acc);
        store.upsert('nb_campaigns', campaigns.map((c) => ({ id: String(c.id), account_id: acc, name: String(c.name || ''), objective: String(c.objective || ''), status: String(c.status || ''),
          online_status: String(c.onlineStatus || ''), budget: cents(c.budget), created_at: iso(c.createTime), updated_at: iso(c.updateTime), checked_at: now })));
        store.upsert('nb_adsets', adsets.map((s) => ({ id: String(s.id), account_id: acc, campaign_id: String(s.campaignId || ''), name: String(s.name || ''), status: String(s.status || ''),
          online_status: String(s.onlineStatus || ''), budget: cents(s.budget), budget_type: String(s.budgetType || ''), bid_type: String(s.bidType || ''), bid: cents(s.bidRate),
          delivery_rate: String(s.deliveryRate || ''), created_at: iso(s.createTime), updated_at: iso(s.updateTime), checked_at: now })));
        store.upsert('nb_ads', list.map((a) => {
          const content = (a.creative && a.creative.content) || {};
          const isRej = a.auditStatus === 'REJECTED' || a.onlineStatus === 'REJECTED';
          if (isRej) rejected++;
          // Hora da rejeição: a primeira vez que o painel viu; na primeira leitura de todas, a última alteração do anúncio.
          const rejectedAt = isRej ? (prev.get(String(a.id)) || (first ? iso(a.updateTime) : null) || now) : null;
          return { id: String(a.id), account_id: acc, campaign_id: String(a.campaignId || ''), adset_id: String(a.adSetId || ''), name: String(a.name || ''), status: String(a.status || ''),
            audit_status: String(a.auditStatus || ''), online_status: String(a.onlineStatus || ''), status_txt: String(a.statusTxt || '').slice(0, 1000),
            domain: host(content.clickThroughUrl || a.clickThroughUrl), type: String((a.creative && a.creative.type) || ''), created_at: iso(a.createTime), updated_at: iso(a.updateTime),
            rejected_at: rejectedAt, checked_at: now };
        }));
      });
      ads += list.length;
    }
    if (accs.length && errors.length === accs.length) throw new Error(errors[0]);
    last = Date.now();
    const value = { at: new Date().toISOString(), accounts: accs.length, ads, rejected, errors: errors.slice(0, 5) };
    store.snapshot('newsbreak_ads.last_sync', value);
    return value;
  })();
  try { return await busy; } finally { busy = null; }
}

/** Situação efetiva de cada campanha do NewsBreak, no formato que o Gerenciador de campanhas já mostra para a Meta. */
function campaigns(now = Date.now()) {
  const out = new Map();
  if (!nbSpend.configured()) return out;
  const adsets = new Map(); const ads = new Map();
  for (const s of store.all('SELECT * FROM nb_adsets')) { if (!adsets.has(s.campaign_id)) adsets.set(s.campaign_id, []); adsets.get(s.campaign_id).push(s); }
  for (const a of store.all('SELECT * FROM nb_ads')) { if (!ads.has(a.campaign_id)) ads.set(a.campaign_id, []); ads.get(a.campaign_id).push(a); }
  for (const c of store.all('SELECT * FROM nb_campaigns')) {
    const sets = (adsets.get(c.id) || []).filter((s) => s.online_status !== 'DELETED');
    const list = (ads.get(c.id) || []).filter((a) => a.online_status !== 'DELETED');
    const rej = list.filter((a) => a.audit_status === 'REJECTED' || a.online_status === 'REJECTED');
    const onSets = sets.filter((s) => s.status === 'ON');
    // O NewsBreak devolve onlineStatus ACTIVE no anúncio mesmo com a campanha desligada: entregando = anúncio, conjunto e campanha ligados.
    const onSetIds = new Set(onSets.map((s) => s.id));
    const live = c.status === 'ON' ? list.filter((a) => a.status === 'ON' && a.online_status === 'ACTIVE' && (!sets.length || onSetIds.has(a.adset_id))) : [];
    let status; let reason = '';
    if (Date.now() - Date.parse(c.checked_at) > STALE) { status = 'UNKNOWN'; reason = 'Leitura do NewsBreak com mais de 2 horas.'; }
    else if (c.online_status === 'DELETED') status = 'DELETED';
    else if (c.status !== 'ON') status = 'PAUSED';
    else if (list.some((a) => a.status === 'ON') && !live.length && rej.some((a) => a.status === 'ON')) { status = 'ADS_REJECTED'; reason = 'Ligada no NewsBreak, mas todos os anúncios ligados estão rejeitados.'; }
    else if (c.online_status === 'WARNING') { status = 'WITH_ISSUES'; reason = 'O NewsBreak marcou a campanha com aviso.'; }
    else if (c.online_status === 'ACTIVE' && live.length) status = 'ACTIVE';
    else { status = 'PAUSED'; reason = onSets.length ? 'Ligada no NewsBreak, mas sem anúncio entregando.' : 'Ligada no NewsBreak, mas com os conjuntos desligados.'; }
    const reasons = new Map(); for (const a of rej) if (a.status_txt) reasons.set(a.status_txt, (reasons.get(a.status_txt) || 0) + 1);
    const domains = new Map(); for (const a of list) if (a.domain) domains.set(a.domain, (domains.get(a.domain) || 0) + 1);
    const top = (m) => [...m].sort((x, y) => y[1] - x[1])[0]?.[0] || '';
    const budgetSets = onSets.filter((s) => s.budget > 0);
    const capped = onSets.filter((s) => s.bid > 0);
    const bids = capped.map((s) => s.bid);
    out.set(c.id, {
      source: 'newsbreak', status, status_reason: reason || undefined, status_source: 'newsbreak', status_checked_at: c.checked_at, nb_status: c.status, nb_online_status: c.online_status,
      ads: { total: list.length, active: live.length, rejected: rej.length, issues: list.filter((a) => a.online_status === 'WARNING').length, reason: top(reasons), domain: top(domains) },
      daily_budget: c.budget || (budgetSets.length ? budgetSets.reduce((t, s) => t + s.budget, 0) : null), adset_budget: !c.budget && budgetSets.length > 0,
      bid_min: bids.length ? Math.min(...bids) : null, bid_max: bids.length ? Math.max(...bids) : null,
      bid_label: !bids.length && onSets.length ? bidLabel(onSets[0].bid_type) : undefined,
      updated_at: c.updated_at,
    });
  }
  return out;
}

/** Conjuntos do NewsBreak (linha por conjunto no Gerenciador). */
function adsets() { return new Map(store.all('SELECT * FROM nb_adsets').map((s) => [s.id, s])); }

/** Tela Rejeições: anúncios do NewsBreak rejeitados ou com aviso, por campanha e domínio, e a blacklist aplicada. */
function report() {
  const snap = store.snapshot('newsbreak_ads.last_sync');
  if (!nbSpend.configured()) return { configured: false };
  const org = require('../org'); const list = org.blacklist();
  const camps = new Map(store.all('SELECT id, name, status, online_status FROM nb_campaigns').map((c) => [c.id, c]));
  const ads = store.all('SELECT * FROM nb_ads WHERE online_status != ?', 'DELETED');
  const eff = campaigns();
  const isRej = (a) => a.audit_status === 'REJECTED' || a.online_status === 'REJECTED';
  const setOn = new Map(store.all('SELECT id, status FROM nb_adsets').map((s) => [s.id, s.status === 'ON']));
  const isLive = (a) => a.status === 'ON' && a.online_status === 'ACTIVE' && camps.get(a.campaign_id)?.status === 'ON' && setOn.get(a.adset_id) !== false;
  const flagged = ads.filter((a) => isRej(a) || a.online_status === 'WARNING' || a.audit_status === 'PENDING')
    .map((a) => ({ id: a.id, name: a.name, campaign_id: a.campaign_id, campaign: camps.get(a.campaign_id)?.name || `ID ${a.campaign_id}`, campaign_on: camps.get(a.campaign_id)?.status === 'ON',
      status: a.status, audit_status: a.audit_status, online_status: a.online_status, reason: a.status_txt, domain: a.domain, rejected_at: a.rejected_at, type: a.type }))
    .sort((x, y) => (y.campaign_on - x.campaign_on) || String(y.rejected_at || '').localeCompare(String(x.rejected_at || '')));
  const byDomain = new Map();
  for (const a of ads) {
    if (!a.domain) continue;
    const d = byDomain.get(a.domain) || { domain: a.domain, ads: 0, rejected: 0, active: 0 };
    d.ads++; if (isRej(a)) d.rejected++; if (isLive(a)) d.active++; byDomain.set(a.domain, d);
  }
  const domains = [...byDomain.values()].map((d) => { const b = org.blockedMatch(d.domain, list); return { ...d, blocked: b ? b.name : null }; }).sort((x, y) => y.ads - x.ads);
  return { configured: true, read_at: snap?.value?.at || null, errors: snap?.value?.errors || [],
    totals: { ads: ads.length, active: ads.filter(isLive).length, rejected: ads.filter(isRej).length,
      campaigns_rejected: [...eff.values()].filter((c) => c.status === 'ADS_REJECTED').length },
    ads: flagged.slice(0, 300), domains };
}

/** Aviso amarelo: anúncio ativo do NewsBreak apontando para domínio da blacklist. */
function blacklistAlerts() {
  if (!nbSpend.configured()) return [];
  const r = report(); if (!r.configured) return [];
  return r.domains.filter((d) => d.blocked && d.active > 0).map((d) => ({ id: `nb_domain_blacklist_${d.domain}_${d.active}`, level: 'warn', title: `NewsBreak: domínio bloqueado em uso (${d.domain})`,
    detail: `${d.active} anúncio(s) ativo(s) no NewsBreak apontam para ${d.domain}, que está na blacklist (${d.blocked}).`, link: '#/rejeicoes' }));
}

module.exports = { sync, campaigns, adsets, report, blacklistAlerts, bidLabel };
