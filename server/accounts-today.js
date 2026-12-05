'use strict';
// "Hoje nas contas": o que mudou no dia nas contas de anúncio (desabilitada, pagamento pendente, liberada) e os
// anúncios rejeitados no dia (Meta e NewsBreak), numa linha do tempo só. Tudo sai do que o painel já lê:
// status das contas a cada 5 minutos e revisão dos anúncios a cada 15. O horário é o da detecção pelo painel.
// Só leitura: nada é enviado à Meta.
const store = require('./db');
const metaAccounts = require('./meta-account-health');
const accountScope = require('./account-scope');
const { dateInTz, addDays } = require('./util');

const json = (s, d) => { try { const v = JSON.parse(s); return v ?? d; } catch { return d; } };
const top = (map) => { let best = null; for (const [k, n] of map) if (!best || n > best[1]) best = [k, n]; return best ? best[0] : ''; };

function feed({ days = 1 } = {}) {
  const n = [1, 2, 7].includes(Number(days)) ? Number(days) : 1;
  const tz = require('./timezone').current(); const today = dateInTz(new Date(), tz); const from = addDays(today, -(n - 1));
  const since = new Date(Date.now() - (n + 1) * 86400000).toISOString();
  const inWindow = (at) => { const t = Date.parse(at || ''); return Number.isFinite(t) && dateInTz(new Date(t), tz) >= from; };
  const scopes = accountScope.byMetaId();
  const bms = new Map(store.all("SELECT account_id, business_name FROM meta_account_funding WHERE business_name != ''").map((r) => [r.account_id, r.business_name]));
  const accountOf = (id, fallback) => { const s = scopes.get(String(id)); return { id: String(id), name: (s && s.name) || fallback || `Conta ${id}`, bm: bms.get(String(id)) || '', historical: !!s && s.scope === 'historical' && !s.returning }; };
  const events = [];

  // ---- contas: mudanças de status observadas ----
  const hist = store.all('SELECT * FROM meta_account_health_history WHERE observed_at >= ? ORDER BY id', since);
  for (const r of hist) {
    if (r.kind !== 'change' || !inWindow(r.observed_at)) continue;
    const acc = accountOf(r.account_id, r.name); if (acc.historical) continue;
    const prev = store.get('SELECT account_status, disable_reason FROM meta_account_health_history WHERE account_id = ? AND id < ? ORDER BY id DESC LIMIT 1', r.account_id, r.id);
    const now = metaAccounts.classify(r); const before = prev ? metaAccounts.classify(prev) : null;
    const type = r.account_status === 1 && before && before.blocked ? 'restored' : r.account_status === 2 ? 'disabled' : [3, 8, 9].includes(r.account_status) || now.payment === 'risk' ? 'payment' : now.blocked ? 'disabled' : 'changed';
    events.push({ kind: 'account', type, at: r.observed_at, account: acc.name, account_id: acc.id, bm: acc.bm, status: now.status_label, reason: now.reason_label, before: before ? before.status_label : null });
  }

  // ---- anúncios rejeitados na Meta, agrupados por campanha ----
  const group = (rows, source) => {
    const by = new Map();
    for (const r of rows) {
      if (!inWindow(r.rejected_at)) continue;
      const k = `${r.account_id}|${r.campaign_id}`; let g = by.get(k);
      if (!g) { g = { kind: 'ads', source, account_id: String(r.account_id), campaign_id: String(r.campaign_id), count: 0, first: r.rejected_at, at: r.rejected_at, reasons: new Map(), domains: new Map(), names: [], text: '' }; by.set(k, g); }
      g.count++; if (r.rejected_at < g.first) g.first = r.rejected_at; if (r.rejected_at > g.at) g.at = r.rejected_at;
      for (const x of r.reasons || []) g.reasons.set(x, (g.reasons.get(x) || 0) + 1);
      if (r.domain) g.domains.set(r.domain, (g.domains.get(r.domain) || 0) + 1);
      if (g.names.length < 8 && r.name) g.names.push(r.name); if (!g.text && r.text) g.text = String(r.text).slice(0, 220);
    }
    return [...by.values()];
  };
  const metaRows = store.all("SELECT account_id, campaign_id, name, domain, reasons, reason_text, rejected_at FROM meta_ad_review WHERE status = 'DISAPPROVED' AND rejected_at >= ?", since)
    .map((r) => ({ ...r, reasons: json(r.reasons, []), text: r.reason_text }));
  for (const g of group(metaRows, 'meta')) {
    const acc = accountOf(g.account_id); if (acc.historical) continue;
    const c = store.get('SELECT name FROM da_campaigns WHERE id = ?', g.campaign_id);
    events.push({ ...g, account: acc.name, bm: acc.bm, campaign: (c && c.name) || `Campanha ${g.campaign_id}`, reason: top(g.reasons), domain: top(g.domains), reasons: undefined, domains: undefined });
  }
  let nbRows = [];
  try { nbRows = store.all("SELECT a.account_id, a.campaign_id, a.name, a.domain, a.status_txt, a.rejected_at, c.name AS campaign FROM nb_ads a LEFT JOIN nb_campaigns c ON c.id = a.campaign_id WHERE a.audit_status = 'REJECTED' AND a.rejected_at >= ?", since); } catch { /* sem NewsBreak */ }
  const nbNames = new Map(nbRows.map((r) => [String(r.campaign_id), r.campaign]));
  for (const g of group(nbRows.map((r) => ({ ...r, reasons: [], text: r.status_txt })), 'newsbreak'))
    events.push({ ...g, account: 'NewsBreak', bm: '', campaign: nbNames.get(g.campaign_id) || `Campanha ${g.campaign_id}`, reason: g.text ? g.text.slice(0, 80) : '', domain: top(g.domains), reasons: undefined, domains: undefined });

  events.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const acc = events.filter((e) => e.kind === 'account'); const ads = events.filter((e) => e.kind === 'ads');
  const snap = (k) => { const s = store.snapshot(k); return s && s.value ? s.value.at || s.updated_at : null; };
  return { days: n, from, to: today, timezone: tz,
    summary: { disabled: new Set(acc.filter((e) => e.type === 'disabled').map((e) => e.account_id)).size, payment: new Set(acc.filter((e) => e.type === 'payment').map((e) => e.account_id)).size,
      restored: new Set(acc.filter((e) => e.type === 'restored').map((e) => e.account_id)).size, ads_rejected: ads.reduce((s, e) => s + e.count, 0), ads_campaigns: ads.length, ads_accounts: new Set(ads.map((e) => e.account_id)).size },
    checked: { accounts_at: snap('meta_accounts.last_sync'), ads_at: snap('ad_review.last_sync'), accounts_every_min: 5, ads_every_min: 15 },
    events: events.slice(0, 200), more: Math.max(0, events.length - 200) };
}

module.exports = { feed };
