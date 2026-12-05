'use strict';
// Conferência dos nomes em uso contra o padrão (server/naming.js). Só leitura.
// Campanhas criadas antes da adoção do padrão ficam de fora: ninguém vai renomear o que já rodou.
const store = require('./db');
const naming = require('./naming');
const panelTz = require('./timezone');
const { dateInTz } = require('./util');

/** Primeiro dia (fuso do painel) em que o padrão vale para campanhas novas. */
const since = () => { const v = String(store.getSetting('naming.since') || ''); return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '2026-11-19'; };

const createdDay = (iso, tz) => { const d = new Date(iso || ''); return Number.isNaN(d.getTime()) ? null : dateInTz(d, tz); };

/** Campanhas criadas a partir da adoção, com o que falta em cada nome. Fora do padrão primeiro. */
function campaigns() {
  const tz = panelTz.current(); const from = since(); const out = [];
  for (const c of store.all("SELECT c.id, c.name, c.status, c.created_time, a.name AS account FROM da_campaigns c LEFT JOIN da_accounts a ON a.id = c.account_id WHERE c.created_time IS NOT NULL AND c.created_time != ''")) {
    const day = createdDay(c.created_time, tz); if (!day || day < from) continue;
    const r = naming.checkCampaign(c.name);
    out.push({ id: c.id, name: c.name, account: c.account || '', status: c.status, created: day, ok: r.ok, issues: r.issues });
  }
  return out.sort((a, b) => (a.ok - b.ok) || (a.created < b.created ? 1 : a.created > b.created ? -1 : 0) || String(a.name).localeCompare(String(b.name)));
}

/** Conjuntos das campanhas conferidas: quantos estão fora do padrão em cada campanha, com exemplos. */
function adsets(list = campaigns()) {
  const out = [];
  for (const c of list) {
    const rows = store.all('SELECT name FROM da_adsets WHERE campaign_id = ? ORDER BY name', c.id);
    const bad = rows.filter((r) => !naming.checkAdset(r.name).ok);
    if (rows.length) out.push({ campaign_id: c.id, campaign: c.name, total: rows.length, out: bad.length, examples: bad.slice(0, 3).map((r) => r.name) });
  }
  return out.sort((a, b) => b.out - a.out);
}

/** Nomes de anúncio (= criativo) com tráfego nas campanhas conferidas. */
function creatives(list = campaigns()) {
  if (!list.length) return [];
  const ids = new Set(list.map((c) => String(c.id))); const tz = panelTz.current();
  const b = require('./metrics').breakdown({ from: since(), to: dateInTz(new Date(), tz), dim: 'ad' });
  const names = new Map();
  for (const r of b.rows) {
    if (!ids.has(String(r.rt_campaign_id)) || !r.label || /^\(|^ID /.test(r.label)) continue;
    const n = names.get(r.label) || { name: r.label, campaigns: new Set(), spend: 0 };
    n.campaigns.add(String(r.rt_campaign_id)); n.spend += r.spend || 0; names.set(r.label, n);
  }
  return [...names.values()].map((n) => { const r = naming.checkCreative(n.name); return { name: n.name, campaigns: n.campaigns.size, spend: Math.round(n.spend * 100) / 100, ok: r.ok, issues: r.issues }; })
    .sort((a, b2) => (a.ok - b2.ok) || b2.spend - a.spend);
}

/**
 * Contas em operação: quais já se chamam CAnn e o código das outras. O código vem da planilha de Organização (o que
 * você deu, ou o próximo número livre do plano de numeração); conta desabilitada sem código fica sem sugestão.
 */
function accounts() {
  const org = require('./org'); const list = org.accounts(); const plan = new Map(org.numbering(list).plan.map((p) => [p.key, p.code]));
  return list.filter((a) => a.listed && a.scope !== 'historical')
    .map((a) => ({ key: a.key, name: a.name, business: a.bm ? a.bm.name : '', ok: a.named, suggestion: a.named ? null : a.code || plan.get(a.key) || null, planned: !!a.code, status: a.status_group, conflict: false }))
    .sort((a, b) => (a.ok - b.ok) || a.name.localeCompare(b.name, 'pt-BR', { numeric: true }));
}

/** Produtos e páginas já usados nos nomes de campanha (produto com a sigla dos criativos). */
function used() {
  const products = new Map(); const pages = new Set();
  for (const c of store.all('SELECT name FROM da_campaigns ORDER BY created_time DESC')) {
    const t = naming.parseCampaign(c.name);
    if (t.product && naming.RE.product.test(t.product) && !products.has(t.product)) products.set(t.product, { name: t.product, code: naming.productCode(t.product) });
    if (t.page) pages.add(t.page);
  }
  return { products: [...products.values()].slice(0, 30), pages: [...pages].sort().slice(0, 30) };
}
const products = () => used().products;

const counts = (list) => ({ total: list.length, out: list.filter((x) => !x.ok).length });
// Conta desabilitada sem código não está "fora do padrão": ela só não vai ser renomeada. Fica na lista, fora da contagem.
const accountCounts = (list) => counts(list.filter((x) => x.ok || x.suggestion));

function summary() {
  const c = campaigns(); const a = accounts();
  return { since: since(), campaigns: counts(c), accounts: accountCounts(a) };
}

/** Tudo o que a tela Nomes mostra. */
function report() {
  const c = campaigns(); const a = accounts(); const s = adsets(c); const k = creatives(c);
  return { since: since(), format: naming.FORMAT, spec: naming.SPEC,
    vocabulary: { strategies: naming.STRATEGIES, with_bid: naming.WITH_BID, phases: naming.PHASES, types: naming.TYPES, genders: naming.GENDERS, placements: naming.PLACEMENTS, ...used() },
    campaigns: { ...counts(c), list: c }, adsets: { total: s.reduce((n, x) => n + x.total, 0), out: s.reduce((n, x) => n + x.out, 0), list: s.filter((x) => x.out > 0) },
    creatives: { ...counts(k), list: k }, accounts: { ...accountCounts(a), list: a } };
}

/** Aviso leve quando há campanha nova fora do padrão. O id muda com a contagem: dispensar um não esconde os próximos. */
function alerts() {
  const out = campaigns().filter((c) => !c.ok);
  if (!out.length) return [];
  return [{ id: `naming_campaigns_${out.length}_${out[0].id}`, level: 'info', title: `${out.length} campanha(s) nova(s) com nome fora do padrão`,
    detail: `${out.slice(0, 3).map((c) => `${c.name}: ${c.issues[0]}`).join(' · ')} Confira em Nomes.`, link: '#/nomes' }];
}

module.exports = { since, campaigns, adsets, creatives, accounts, products, summary, report, alerts };
