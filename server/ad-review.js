'use strict';
// Anúncios rejeitados e com problema de veiculação, lidos da Meta (somente GET).
//
// Motivação: quando um domínio é marcado, a Meta pode rejeitar muitos anúncios de uma vez, em todas as contas, e as
// campanhas continuam "ativas" no cadastro mesmo com todos os anúncios rejeitados.
//
// O que a Meta informa por anúncio: situação (effective_status), motivo da rejeição (ad_review_feedback), problemas
// de veiculação (issues_info) e o link de destino do criativo. A marcação do domínio em si não vem pela API; ela
// aparece pela concentração de rejeições nos anúncios daquele domínio.
const store = require('./db');
const meta = require('./integrations/meta');
const panelTz = require('./timezone');
const { dateInTz, addDays } = require('./util');

const STATE = 'ad_review.last_sync';
const EVERY = 15 * 60000;       // rejeição pede resposta rápida: leitura a cada 15 minutos
const FRESH = 6 * 3600000;      // leitura mais velha que isso não muda o status de campanha
const DELIVERABLE = new Set(['ACTIVE', 'PENDING_REVIEW', 'IN_PROCESS', 'PREAPPROVED']);
const PAUSED = new Set(['PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED']);
const clean = (v, n) => meta.safeError(String(v ?? '')).replace(/\s+/g, ' ').trim().slice(0, n);
const json = (v, d) => { try { const x = JSON.parse(v || ''); return x ?? d; } catch { return d; } };

// O link de destino muda de lugar conforme o tipo de anúncio: no criativo simples fica em link_url ou em
// object_story_spec.link_data.link; nos anúncios com várias opções de mídia e texto
// fica em asset_feed_spec.link_urls[].website_url; nos anúncios de catálogo (os de vídeo)
// fica em object_story_spec.template_data.link; no vídeo simples, no botão de video_data.
function hostOf(creative) {
  const c = creative || {}; const spec = c.object_story_spec || {};
  const feed = c.asset_feed_spec && Array.isArray(c.asset_feed_spec.link_urls) ? c.asset_feed_spec.link_urls.map((l) => l && l.website_url).find(Boolean) : null;
  const cta = spec.video_data && spec.video_data.call_to_action && spec.video_data.call_to_action.value;
  const link = c.link_url || (spec.link_data && spec.link_data.link) || feed || (spec.template_data && spec.template_data.link) || (cta && cta.link);
  if (!link) return '';
  try { return new URL(String(link)).host.toLowerCase().slice(0, 120); } catch { return ''; }
}

/** Conjuntos da conta com o status próprio (ligado/pausado) e o efetivo. Leitura à parte: falha aqui não atrapalha a dos anúncios. */
async function readAdsets(account, token) {
  const out = []; const seen = new Set(); let after;
  for (let page = 0; page < 40; page++) {
    const r = await meta.graph('GET', `act_${account.id}/adsets`, { token, timeout: 60000, params: { limit: 500, ...(after ? { after } : {}), fields: 'id,name,status,effective_status,campaign_id' } });
    if (!Array.isArray(r.data)) throw new Error('Meta: lista de conjuntos inválida.');
    for (const x of r.data) { const id = String(x.id || ''); if (/^\d+$/.test(id)) out.push({ id, campaign_id: String(x.campaign_id || ''), name: clean(x.name, 160), status: clean(x.status, 40), effective: clean(x.effective_status, 40) }); }
    if (!r.paging || !r.paging.next) return out;
    after = r.paging.cursors && r.paging.cursors.after;
    if (typeof after !== 'string' || !after || seen.has(after)) throw new Error('Meta: paginação incompleta na lista de conjuntos.');
    seen.add(after);
  }
  throw new Error('Meta: lista de conjuntos excedeu o limite de páginas.');
}

async function readAccount(account, token) {
  const out = []; const seen = new Set(); let after;
  for (let page = 0; page < 60; page++) {
    const r = await meta.graph('GET', `act_${account.id}/ads`, { token, timeout: 60000, params: { limit: 200, ...(after ? { after } : {}),
      fields: 'id,name,status,effective_status,campaign_id,adset_id,updated_time,ad_review_feedback,issues_info,creative{link_url,image_hash,object_story_spec{link_data{link,image_hash},template_data{link},video_data{call_to_action}},asset_feed_spec{link_urls,images}}' } });
    if (!Array.isArray(r.data)) throw new Error('Meta: lista de anúncios inválida. Última leitura preservada.');
    for (const ad of r.data) {
      const id = String(ad.id || ''); const campaign = String(ad.campaign_id || '');
      if (!/^\d+$/.test(id) || !/^\d+$/.test(campaign) || typeof ad.effective_status !== 'string') throw new Error('Meta: anúncio inválido na lista. Última leitura preservada.');
      const fb = ad.ad_review_feedback && ad.ad_review_feedback.global && typeof ad.ad_review_feedback.global === 'object' ? ad.ad_review_feedback.global : {};
      const reasons = Object.keys(fb).map((k) => clean(k, 80)).filter(Boolean);
      const issues = (Array.isArray(ad.issues_info) ? ad.issues_info : []).slice(0, 6).map((i) => ({ level: clean(i.level, 20), code: Number(i.error_code) || null, summary: clean(i.error_summary, 160), message: clean(i.error_message, 300) }));
      const time = Date.parse(ad.updated_time || '');
      out.push({ ad_id: id, campaign_id: campaign, adset_id: String(ad.adset_id || ''), name: clean(ad.name, 160), status: ad.effective_status.slice(0, 40), own: typeof ad.status === 'string' ? ad.status.slice(0, 40) : '', domain: hostOf(ad.creative), hashes: require('./creative-tracking').hashesOf(ad.creative),
        reasons, reason_text: reasons.length ? clean(fb[Object.keys(fb)[0]], 400) : '', issues, updated_time: Number.isFinite(time) ? new Date(time).toISOString() : null });
    }
    if (!r.paging || !r.paging.next) return out;
    after = r.paging.cursors && r.paging.cursors.after;
    // Não segue URLs de paginação (podem conter tokens): reutiliza o endpoint e o cabeçalho.
    if (typeof after !== 'string' || !after || seen.has(after)) throw new Error('Meta: paginação incompleta na lista de anúncios. Última leitura preservada.');
    seen.add(after);
  }
  throw new Error('Meta: lista de anúncios excedeu o limite de páginas.');
}

let running = null; let cache = null;
/** Lê os anúncios das contas com leitura oficial de gasto. Falha de uma conta preserva a leitura anterior dela. */
async function sync(opts = {}) {
  if (running) return running;
  if (!meta.configured()) return { skipped: true, message: 'Meta: token não cadastrado.' };
  const last = store.snapshot(STATE)?.value;
  if (!opts.force && last && Date.now() - Date.parse(last.at) < EVERY) return { skipped: true, message: 'Leitura ainda recente.' };
  running = (async () => {
    const accounts = store.all('SELECT id, name FROM meta_spend_accounts WHERE error IS NULL AND succeeded_at IS NOT NULL');
    const errors = []; const setErrors = []; let ok = 0, ads = 0, adsets = 0;
    for (const a of accounts) {
      try {
        let data, failure, used;
        for (const token of meta.tokens()) { try { data = await readAccount(a, token); used = token; break; } catch (e) { failure = e; } }
        if (!data) throw failure || new Error('Meta: nenhum token disponível.');
        const before = new Map(store.all('SELECT ad_id, status, rejected_at FROM meta_ad_review WHERE account_id = ?', a.id).map((r) => [r.ad_id, r]));
        const now = new Date().toISOString();
        store.tx(() => {
          store.run('DELETE FROM meta_ad_review WHERE account_id = ?', a.id);
          for (const r of data) {
            // Hora da rejeição: a primeira vez que o painel viu o anúncio rejeitado. Na primeira leitura de um anúncio
            // já rejeitado vale a última atualização dele na Meta, que é o melhor sinal disponível.
            const old = before.get(r.ad_id);
            const rejected = r.status !== 'DISAPPROVED' ? null : old && old.status === 'DISAPPROVED' && old.rejected_at ? old.rejected_at : old ? now : r.updated_time || now;
            store.run('INSERT OR REPLACE INTO meta_ad_review (ad_id, account_id, campaign_id, adset_id, name, status, own_status, domain, reasons, reason_text, issues, updated_time, rejected_at, checked_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
              r.ad_id, a.id, r.campaign_id, r.adset_id, r.name, r.status, r.own || '', r.domain, JSON.stringify(r.reasons), r.reason_text, JSON.stringify(r.issues), r.updated_time, rejected, now);
          }
        });
        // imagem de cada anúncio (código da Meta), para o rastreio de criativos; falha aqui não atrapalha a leitura das rejeições
        try { require('./creative-tracking').recordAds(a.id, data); } catch (e) { console.error('[rastreio de criativos]', meta.safeError(e.message)); }
        // conjuntos da conta (status ligado/pausado de cada um), para o Gerenciador; falha aqui preserva a leitura anterior deles
        try { const sets = await readAdsets(a, used); const at = new Date().toISOString();
          store.tx(() => { store.run('DELETE FROM meta_adsets WHERE account_id = ?', a.id); for (const x of sets) store.run('INSERT OR REPLACE INTO meta_adsets (adset_id, account_id, campaign_id, name, status, effective_status, checked_at) VALUES (?,?,?,?,?,?,?)', x.id, a.id, x.campaign_id, x.name, x.status, x.effective, at); });
          adsets += sets.length; } catch (e) { setErrors.push(`${a.name}: ${meta.safeError(e.message).slice(0, 160)}`); }
        ok++; ads += data.length;
      } catch (e) { errors.push(`${a.name}: ${meta.safeError(e.message).slice(0, 200)}`); }
    }
    cache = null;
    const result = { at: new Date().toISOString(), accounts: accounts.length, ok, ads, adsets, errors: errors.slice(0, 20), adset_errors: setErrors.slice(0, 10) };
    store.snapshot(STATE, result);
    return result;
  })();
  try { return await running; } finally { running = null; }
}

const top = (map) => { let best = null; for (const [k, n] of map) if (!best || n > best[1]) best = [k, n]; return best ? best[0] : null; };
/** Situação dos anúncios de cada campanha: Map(campanha -> contagens, motivo e domínio mais comuns). */
function byCampaign(now = Date.now()) {
  if (cache && now - cache.at < 10000) return cache.map;
  const map = new Map();
  for (const r of store.all('SELECT campaign_id, account_id, status, domain, reasons, rejected_at, checked_at FROM meta_ad_review')) {
    let c = map.get(r.campaign_id);
    if (!c) { c = { account_id: r.account_id, total: 0, rejected: 0, issues: 0, active: 0, deliverable: 0, paused: 0, reasons: new Map(), domains: new Map(), last_rejected_at: null, checked_at: r.checked_at }; map.set(r.campaign_id, c); }
    c.total++;
    if (r.status === 'DISAPPROVED') { c.rejected++; for (const k of json(r.reasons, [])) c.reasons.set(k, (c.reasons.get(k) || 0) + 1); if (r.domain) c.domains.set(r.domain, (c.domains.get(r.domain) || 0) + 1); if (r.rejected_at && (!c.last_rejected_at || r.rejected_at > c.last_rejected_at)) c.last_rejected_at = r.rejected_at; }
    else if (r.status === 'WITH_ISSUES') c.issues++;
    if (r.status === 'ACTIVE') c.active++;
    if (DELIVERABLE.has(r.status)) c.deliverable++;
    if (PAUSED.has(r.status)) c.paused++;
    if (r.checked_at < c.checked_at) c.checked_at = r.checked_at;
  }
  for (const c of map.values()) { c.reason = top(c.reasons); c.domain = top(c.domains); }
  cache = { at: now, map };
  return map;
}

/** Rejeitados e com problema por conjunto (para a aba Conjuntos do Gerenciador): contagem, motivo mais comum e o texto da política. */
function byAdset() {
  const map = new Map();
  for (const r of store.all("SELECT adset_id, status, reasons, reason_text, issues FROM meta_ad_review WHERE adset_id <> ''")) {
    let c = map.get(r.adset_id);
    if (!c) { c = { total: 0, rejected: 0, issues: 0, active: 0, reasons: new Map(), text: '', issue: '' }; map.set(r.adset_id, c); }
    c.total++;
    if (r.status === 'DISAPPROVED') { c.rejected++; for (const k of json(r.reasons, [])) c.reasons.set(k, (c.reasons.get(k) || 0) + 1); if (!c.text && r.reason_text) c.text = r.reason_text; }
    else if (r.status === 'WITH_ISSUES') { c.issues++; if (!c.issue) { const i = json(r.issues, [])[0]; if (i) c.issue = i.summary || i.message || ''; } }
    if (r.status === 'ACTIVE') c.active++;
  }
  const out = new Map();
  for (const [id, c] of map) if (c.rejected || c.issues) out.set(id, { total: c.total, rejected: c.rejected, issues: c.issues, active: c.active, reason: top(c.reasons), text: c.text || undefined, issue: c.issue || undefined });
  return out;
}
/** Motivo de cada anúncio rejeitado ou com problema (para a aba Anúncios do Gerenciador). */
function adNotes() {
  const out = new Map();
  for (const r of store.all("SELECT ad_id, status, reasons, reason_text, issues, rejected_at FROM meta_ad_review WHERE status IN ('DISAPPROVED', 'WITH_ISSUES')")) {
    const reasons = json(r.reasons, []); const i = json(r.issues, [])[0];
    out.set(r.ad_id, { kind: r.status === 'DISAPPROVED' ? 'rejected' : 'issue', reason: reasons.join(', ') || (i ? i.summary : '') || null, text: r.reason_text || (i ? i.message : '') || undefined, rejected_at: r.rejected_at || undefined });
  }
  return out;
}

/** Campanha ativa sem nenhum anúncio veiculando, com os anúncios rejeitados: sai das ativas no painel. */
const dead = (c, r) => !!r && c.status === 'ACTIVE' && r.deliverable === 0 && r.rejected > 0 && r.rejected + r.issues >= r.total - r.paused;
function decorate(c, r, now = Date.now()) {
  if (!r) return c;
  const ads = { total: r.total, rejected: r.rejected, issues: r.issues, active: r.active, reason: r.reason, domain: r.domain };
  const fresh = now - Date.parse(r.checked_at || '') <= FRESH;
  if (!fresh || !dead(c, r)) return { ...c, ads };
  return { ...c, ads, status: 'ADS_REJECTED', meta_status: 'ACTIVE', status_source: 'ads', status_checked_at: r.checked_at,
    status_reason: `Consta ativa na Meta, mas nenhum anúncio está veiculando: ${r.rejected} de ${r.total} rejeitados${r.reason ? ` (${r.reason})` : ''}${r.issues ? ` e ${r.issues} com problema de veiculação` : ''}.` };
}

const share = (n, d) => (d > 0 ? n / d : null);
function report({ limit = 300 } = {}) {
  const tz = panelTz.current(); const today = dateInTz(new Date(), tz);
  const rows = store.all('SELECT * FROM meta_ad_review');
  const names = new Map(store.all('SELECT c.id, c.name, a.name account FROM da_campaigns c LEFT JOIN da_accounts a ON a.id = c.account_id').map((c) => [c.id, c]));
  // Nome da conta: o apelido do painel (DirectAds) quando existe; senão o nome que a Meta devolveu.
  const accountNames = new Map(store.all('SELECT id, name FROM meta_spend_accounts').map((a) => [a.id, a.name]));
  for (const a of store.all("SELECT fb_id, name FROM da_accounts WHERE fb_id != '' AND name != '' ORDER BY listed")) accountNames.set(meta.accountId(a.fb_id), a.name);
  const health = new Map(store.all('SELECT account_id, account_status, disable_reason, error FROM meta_account_health').map((h) => [h.account_id, h]));
  const classify = require('./meta-account-health').classify;
  const campaigns = require('./metrics').daCampaigns();
  const summary = { ads: rows.length, rejected: 0, rejected_today: 0, rejected_24h: 0, issues: 0, active: 0, campaigns_dead: 0, campaigns_with_rejection: 0 };
  const domains = new Map(), accounts = new Map(), reasons = new Map(), days = new Map(), issueKinds = new Map();
  const bucket = (map, key, init) => { if (!map.has(key)) map.set(key, init()); return map.get(key); };
  const counts = () => ({ total: 0, rejected: 0, issues: 0, active: 0 });
  const since = Date.now() - 24 * 3600000;
  for (const r of rows) {
    const d = bucket(domains, r.domain || '(sem link legível)', counts); const a = bucket(accounts, r.account_id, counts);
    d.total++; a.total++;
    if (r.status === 'DISAPPROVED') {
      summary.rejected++; d.rejected++; a.rejected++;
      for (const k of json(r.reasons, [])) reasons.set(k, (reasons.get(k) || 0) + 1);
      if (r.rejected_at) { const day = dateInTz(new Date(r.rejected_at), tz); days.set(day, (days.get(day) || 0) + 1); if (day === today) summary.rejected_today++; if (Date.parse(r.rejected_at) >= since) summary.rejected_24h++; }
    } else if (r.status === 'WITH_ISSUES') { summary.issues++; d.issues++; a.issues++; for (const i of json(r.issues, [])) { const k = i.summary || `código ${i.code}`; issueKinds.set(k, (issueKinds.get(k) || 0) + 1); } }
    if (r.status === 'ACTIVE') { summary.active++; d.active++; a.active++; }
  }
  const list = [];
  for (const [id, r] of byCampaign()) {
    if (!(r.rejected > 0 || r.issues > 0)) continue;
    const c = campaigns.get(id); const n = names.get(id);
    const status = c ? c.status : null;
    if (status === 'ADS_REJECTED') summary.campaigns_dead++;
    if (r.rejected > 0) summary.campaigns_with_rejection++;
    list.push({ id, name: (n && n.name) || id, account: (n && n.account) || accountNames.get(r.account_id) || '', status, running: ['ACTIVE', 'ADS_REJECTED', 'ACCOUNT_BLOCKED'].includes(status),
      total: r.total, rejected: r.rejected, issues: r.issues, active: r.active, reason: r.reason, domain: r.domain, last_rejected_at: r.last_rejected_at });
  }
  list.sort((x, y) => Number(y.running) - Number(x.running) || y.rejected - x.rejected || y.issues - x.issues);
  const sorted = (map, n) => [...map].sort((x, y) => y[1] - x[1]).slice(0, n).map(([label, count]) => ({ label, count }));
  const from = addDays(today, -13);
  return { read: store.snapshot(STATE)?.value || null, today, summary,
    domains: [...domains].map(([domain, v]) => ({ domain, ...v, rejection_rate: share(v.rejected, v.total) })).sort((x, y) => y.rejected - x.rejected || y.total - x.total).slice(0, 30),
    accounts: [...accounts].map(([id, v]) => { const h = health.get(id); return { id, name: accountNames.get(id) || id, ...v, account_status: h && !h.error ? classify(h).status_label : null, blocked: !!(h && !h.error && classify(h).blocked) }; }).sort((x, y) => y.rejected - x.rejected || y.issues - x.issues),
    reasons: sorted(reasons, 12), issue_kinds: sorted(issueKinds, 12),
    days: [...days].filter(([d]) => d >= from).sort().map(([date, count]) => ({ date, count })),
    campaigns: list.slice(0, Math.max(1, Math.min(1000, Number(limit) || 300))), campaigns_total: list.length };
}

/** Anúncios rejeitados ou com problema de uma campanha, com o motivo que a Meta informa. */
function campaignAds(id) {
  return store.all("SELECT ad_id, name, status, domain, reasons, reason_text, issues, updated_time, rejected_at FROM meta_ad_review WHERE campaign_id = ? AND status IN ('DISAPPROVED', 'WITH_ISSUES') ORDER BY status, name LIMIT 200", String(id))
    .map((r) => ({ ...r, reasons: json(r.reasons, []), issues: json(r.issues, []) }));
}

/** Rejeições em massa nas últimas 24 horas, comparadas com a média diária dos 7 dias anteriores. */
function spike(now = Date.now()) {
  const day = 24 * 3600000;
  const recent = store.all("SELECT domain, reasons, campaign_id FROM meta_ad_review WHERE status = 'DISAPPROVED' AND rejected_at >= ?", new Date(now - day).toISOString());
  const before = store.get("SELECT COUNT(*) n FROM meta_ad_review WHERE status = 'DISAPPROVED' AND rejected_at >= ? AND rejected_at < ?", new Date(now - 8 * day).toISOString(), new Date(now - day).toISOString()).n / 7;
  if (recent.length < 30 || recent.length < 3 * Math.max(before, 5)) return null;
  const domains = new Map(), reasons = new Map(), campaigns = new Set();
  for (const r of recent) { campaigns.add(r.campaign_id); domains.set(r.domain || '(sem link legível)', (domains.get(r.domain || '(sem link legível)') || 0) + 1); for (const k of json(r.reasons, [])) reasons.set(k, (reasons.get(k) || 0) + 1); }
  const d = top(domains), k = top(reasons);
  return { count: recent.length, usual: Math.round(before), campaigns: campaigns.size, domain: d, domain_share: share(domains.get(d) || 0, recent.length), reason: k, reason_share: share(reasons.get(k) || 0, recent.length) };
}

function alerts(now = Date.now()) {
  const out = []; const pct = (v) => `${Math.round((v || 0) * 100)}%`;
  const s = spike(now);
  if (s) out.push({ id: `ad_reject_spike_${dateInTz(new Date(now), panelTz.current())}`, level: 'danger', title: `Rejeições em massa: ${s.count} anúncios em 24 horas`,
    detail: `A Meta rejeitou ${s.count} anúncios de ${s.campaigns} campanhas nas últimas 24 horas (o normal é cerca de ${s.usual} por dia).${s.reason ? ` Motivo mais comum: ${s.reason} (${pct(s.reason_share)}).` : ''}${s.domain ? ` Domínio mais atingido: ${s.domain} (${pct(s.domain_share)}).` : ''}`, link: '#/rejeicoes' });
  let deadCount = 0;
  try { for (const c of require('./metrics').daCampaigns().values()) if (c.status === 'ADS_REJECTED') deadCount++; } catch { deadCount = 0; }
  if (deadCount) out.push({ id: 'ads_rejected_campaigns', level: 'warn', title: `${deadCount} campanha${deadCount > 1 ? 's' : ''} ativa${deadCount > 1 ? 's' : ''} sem nenhum anúncio veiculando`,
    detail: 'Todos os anúncios dessas campanhas foram rejeitados ou estão com problema na Meta. Elas constam ativas no Gerenciador, mas não entregam.', link: '#/rejeicoes' });
  return out;
}

/** Aviso no celular quando as rejeições disparam: uma vez por dia do painel. */
async function check(now = Date.now()) {
  const s = spike(now); if (!s) return { notified: false };
  const day = dateInTz(new Date(now), panelTz.current());
  const state = store.snapshot('ad_review.state')?.value || {};
  if (state.spike_day === day) return { notified: false };
  store.snapshot('ad_review.state', { ...state, spike_day: day, at: new Date(now).toISOString() });
  if (!store.getSetting('notify.enabled')) return { notified: false };
  try {
    await require('./notify').deliver('alert', { title: `Rejeições em massa: ${s.count} anúncios`, tag: `ad-reject-${day}`, url: '/#/rejeicoes',
      body: `A Meta rejeitou ${s.count} anúncios de ${s.campaigns} campanhas em 24 horas.${s.reason ? ` Motivo: ${s.reason}.` : ''}${s.domain ? ` Domínio mais atingido: ${s.domain}.` : ''}` });
    return { notified: true };
  } catch { console.error('[rejeições] aviso no celular não enviado'); return { notified: false }; }
}

const status = () => store.snapshot(STATE)?.value || null;

module.exports = { sync, byCampaign, decorate, report, campaignAds, spike, alerts, check, status, hostOf, byAdset, adNotes };
