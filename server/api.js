'use strict';
// Rotas da API do painel (/api/...).
const fs = require('node:fs');
const crypto = require('node:crypto');
const config = require('./config');
const store = require('./db');
const metrics = require('./metrics');
const expenses = require('./expenses');
const fx = require('./fx');
const sync = require('./sync');
const redtrack = require('./integrations/redtrack');
const directads = require('./integrations/directads');
const hwhub = require('./integrations/hwhub');
const vturb = require('./integrations/vturb');
const vsl = require('./vsl');
const insights = require('./insights');
const push = require('./push');
const notify = require('./notify');
const guard = require('./guard');
const alerts = require('./alerts');
const analysis = require('./analysis');
const actions = require('./actions');
const live = require('./live');
const pageLive = require('./page-live');
const meta = require('./integrations/meta');
const metaAccounts = require('./meta-account-health');
const accountDirectory = require('./account-directory');
const accountScope = require('./account-scope');
const accountLimits = require('./account-limits');
const metaControls = require('./meta-controls');
const metaBulk = require('./meta-bulk');
const campaignPause = require('./campaign-pause');
const { Router, readJson, send } = require('./http');
const { HttpError, isDate, dateInTz, addDays, diffDays, toCsv, redact, numBr } = require('./util');

const router = new Router();
const panelTz = require('./timezone');
const today = () => dateInTz(new Date(), panelTz.current());

function rangeOf(q) {
  const t = today();
  const from = isDate(q.from) ? q.from : t;
  const to = isDate(q.to) ? q.to : from;
  if (from > to) throw new HttpError(400, 'Período inválido: a data inicial é depois da final.');
  if (diffDays(from, to) > 800) throw new HttpError(400, 'Período longo demais (máximo de 800 dias).');
  const currency = q.currency === 'BRL' || q.currency === 'USD' ? q.currency : store.getSetting('general.currency');
  return { from, to, currency };
}
const FILTER_KEYS = ['offer_id', 'campaign_id', 'source_id', 'rt_campaign_id', 'rt_adgroup_id', 'rt_ad_id', 'rt_campaign_ids', 'rt_adgroup_ids', 'accounts', 'bid_kind', 'product', 'account', 'strategy', 'structure', 'geo', 'creative_type', 'launched', 'phase', 'page', 'bid_tag', 'targeting', 'angle', 'creative', 'studio_creative', 'studio_format', 'studio_angle', 'studio_avatar', 'q'];
const filtersOf = (q) => Object.fromEntries(FILTER_KEYS.filter((k) => q[k]).map((k) => [k, q[k]]));

const mask = (v) => (!v ? '' : v.length <= 10 ? '•'.repeat(v.length) : `${v.slice(0, 4)}…${v.slice(-4)}`);
const SECRET_KEYS = ['redtrack.api_key', 'directads.api_key', 'vturb.api_key', 'meta.tokens', 'newsbreak.token', 'openai.api_key', 'assemblyai.api_key', 'gethookd.api_token'];
const SETTING_KEYS = ['redtrack.tz_changes', 'spend.source', 'general.timezone', 'general.currency', 'general.fx_manual', 'sync.interval_minutes', 'sync.backfill_days', 'sync.enabled',
  'redtrack.transport', 'redtrack.ic_type', 'redtrack.payinfo_type', 'fees.ad_spend_pct', 'fees.revenue_pct', 'fees.tax_pct', 'fees.tax_base',
  'alerts.roas_min', 'alerts.min_spend', 'expenses.categories', 'hwhub.release_days', 'notify.enabled', 'notify.kinds', 'notify.title', 'notify.body', 'decisions.target_roas', 'decisions.confidence',
  'hwhub.release_business_days', 'hwhub.release_rule_since', 'hwhub.timezone', 'hwhub.br_holidays', 'hwhub.holidays', 'hwhub.payout_weekdays', 'hwhub.auto_postback', 'live.test_countries',
  'ui.skin', 'naming.since', 'products.aliases', 'guard.enabled', 'guard.nosale.mode', 'guard.nosale.adsets', 'guard.dayloss.mode', 'guard.dayloss.limit', 'guard.tracking.mode', 'guard.tracking.stall_sales'];

// ---- estado geral ---------------------------------------------------------------
router.get('/api/status', () => {
  const s = store.allSettings();
  return {
    version: config.VERSION, public: !!config.PUBLIC_HOST, today: today(), timezone: panelTz.current(), currency: s['general.currency'],
    // fuso configurado na conta do RedTrack (só informativo: a tela de lá continua nele até você trocar por lá)
    redtrack_timezone: store.getSetting('redtrack.account_timezone') || ((store.snapshot('redtrack.account') || {}).value || {}).timezone || null,
    integrations: {
      redtrack: { configured: redtrack.configured(), mcp: s['redtrack.mcp_state'], transport: s['redtrack.transport'], ...redtrack.status(), account: (store.snapshot('redtrack.account') || {}).value || null },
      directads: { configured: directads.configured() },
      vturb: { configured: vturb.configured(), last_sync: (store.snapshot('vturb.last_sync') || {}).value || null },
      hwhub: { last_sync: (store.snapshot('hwhub.last_sync') || {}).value || null, last_event: (store.snapshot('hwhub.last_event') || {}).value || null },
    },
    spend: require('./spend').info(), can_restart: process.env.CONTROLE_RESTART === '1', sync: sync.state(), fx: fx.info(), has_data: !!store.get('SELECT 1 AS x FROM rt_daily LIMIT 1'), data_since: (store.get('SELECT MIN(date) AS d FROM rt_daily') || {}).d || null,
    auth: { enabled: !!store.getSecret('auth.password_hash') },
    ui: { skin: s['ui.skin'] || 'aurora' }, alerts_active: alerts.count(),
  };
});

// Alertas excluídos não aparecem nas telas; ocultos continuam na aba Alertas.
router.get('/api/alerts', () => alerts.list());
router.get('/api/alerts/history', () => ({ enabled: !!store.getSetting('guard.enabled'), log: alerts.history() }));
router.post('/api/alerts/delete', ({ body }) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Informe um alerta válido.');
  const source = body.source === undefined ? 'alert' : body.source;
  if (!['alert', 'guard'].includes(source) || !['string', 'number'].includes(typeof body.id)) throw new HttpError(400, 'Informe um alerta válido.');
  if (!alerts.remove(String(body.id), source)) throw new HttpError(404, 'Este alerta não existe mais.');
  return { ok: true };
});
router.post('/api/alerts/dismiss', ({ body }) => { if (body.all) alerts.dismissAll(); else if (!alerts.dismiss(String(body.id || ''))) throw new HttpError(404, 'Este alerta não existe mais.'); return { ok: true, alerts: alerts.list({ fresh: true }) }; });
router.post('/api/alerts/restore', ({ body }) => { if (body.all) alerts.restoreAll(); else alerts.restore(String(body.id || '')); return { ok: true, alerts: alerts.list({ fresh: true }) }; });

// Raio-x de uma ou várias campanhas do Meta.
router.get('/api/campaigns/analysis', ({ query }) => {
  const ids = String(query.ids || '').split(',').map((x) => x.trim()).filter((x) => /^[\w:.-]{3,60}$/.test(x)).slice(0, 12);
  if (!ids.length) throw new HttpError(400, 'Informe as campanhas a analisar.');
  return analysis.campaigns({ ...rangeOf(query), ids });
});

// ---- números ----------------------------------------------------------------------
router.get('/api/overview', ({ query }) => ({ ...metrics.overview({ ...rangeOf(query), filters: filtersOf(query) }), today: today() }));
router.get('/api/live', ({ query }) => metrics.live(rangeOf(query).currency));
router.get('/api/page-live', ({ query }) => pageLive.snapshot(query));
router.get('/api/backredirect', ({ query }) => require('./backredirect').snapshot(query));
router.get('/api/page-live/config', () => pageLive.configuration());
router.put('/api/page-live/config', ({ body }) => pageLive.configure(body));
// Saúde das páginas: diagnóstico do dia, mapa de calor e conferência pelo servidor. Só leitura.
router.get('/api/page-health', ({ query }) => require('./page-health').report(query));
router.get('/api/page-health/heatmap', ({ query }) => require('./page-health').heatmap(query));
router.get('/api/page-health/frame', ({ query }) => require('./page-health').frame(query));
router.post('/api/page-health/check', async () => require('./page-check').run({ force: true }));
// Tela "Ao vivo": com ela aberta, busca as conversões de hoje no RedTrack (no máximo 1x por minuto) e monta as sessões.
router.get('/api/aovivo', async ({ query }) => {
  const date = isDate(query.date) ? query.date : today();
  if (date === today()) {
    let timer;
    await Promise.race([live.pull({ date }), new Promise((r) => { timer = setTimeout(r, 8000); if (timer.unref) timer.unref(); })]);
    clearTimeout(timer);
  }
  const st = live.pullState();
  return { ...live.feed({ date }), pull: { at: st.at, error: st.error, every_s: Math.round(live.PULL_EVERY_MS / 1000) } };
});
router.get('/api/intraday', ({ query }) => metrics.intraday({ date: isDate(query.date) ? query.date : null, step: Number(query.step) || 60, currency: rangeOf(query).currency }));
router.get('/api/breakdown', ({ query }) => {
  if (query.dim && !metrics.DIMS[query.dim]) throw new HttpError(400, `Dimensão desconhecida: ${query.dim}`);
  return metrics.breakdown({ ...rangeOf(query), dim: query.dim || 'meta_campaign', filters: filtersOf(query) });
});
router.get('/api/campaigns/active-accounts', () => metrics.activeByAccount());
router.get('/api/series', ({ query }) => {
  const r = rangeOf(query);
  const series = metrics.dailySeries(r.from, r.to, r.currency, filtersOf(query));
  return { ...r, series, totals: metrics.totalsOf(series) };
});
router.get('/api/filters', () => ({
  offers: store.all("SELECT id, title FROM rt_entities WHERE kind = 'offer' ORDER BY title"),
  campaigns: store.all("SELECT id, title FROM rt_entities WHERE kind = 'campaign' ORDER BY title"),
  sources: store.all("SELECT id, title FROM rt_entities WHERE kind = 'source' ORDER BY title"),
}));
router.get('/api/newsbreak', ({ query }) => require('./newsbreak').snapshot({ ...rangeOf(query), campaign: query.campaign || 'primehoney', dim: query.dim || 'campaign' }));

const EXPLORE_DIMS = {
  country: 'País', sub7: 'Posicionamento (sub7)', device: 'Dispositivo', os: 'Sistema', browser: 'Navegador', hour_of_day: 'Hora do dia',
  day_of_week: 'Dia da semana', landing: 'Página (landing)', region: 'Estado/Região', city: 'Cidade', connection_type: 'Conexão', isp: 'Operadora',
  device_brand: 'Marca do aparelho', language: 'Idioma', rt_placement: 'Posicionamento', sub8: 'Origem (sub8)', referrer_domain: 'Domínio de origem',
  campaign: 'Campanha RedTrack', offer: 'Oferta', source: 'Fonte de tráfego', rt_campaign: 'Campanha (Meta)', rt_adgroup: 'Conjunto', rt_ad: 'Anúncio', date: 'Dia',
};
router.get('/api/explore/dims', () => EXPLORE_DIMS);
router.get('/api/explore', async ({ query }) => {
  const r = rangeOf(query);
  const group = String(query.group || 'country').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 2);
  for (const g of group) if (!EXPLORE_DIMS[g]) throw new HttpError(400, `Dimensão não permitida: ${g}`);
  const filters = {};
  for (const k of ['campaign_id', 'offer_id', 'source_id', 'rt_campaign_id']) if (query[k]) filters[k] = query[k];
  const res = await require('./explore').explore({ from: r.from, to: r.to, group, filters });
  const rate = r.currency === 'BRL' ? fx.rate(r.to) : 1;
  const rows = res.rows.map((x) => metrics.derive({ ...x, spend: x.cost * rate, revenue: x.revenue * rate, label: group.map((g) => (x[g] === '' || x[g] === undefined ? '(vazio)' : x[g])).join(' · ') }));
  rows.sort((a, b) => b.spend - a.spend || b.clicks - a.clicks);
  // O total usa os volumes do recorte na moeda exibida, nunca a média dos custos ou percentuais por país.
  const sums = { spend: 0, revenue: 0, clicks: 0, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 };
  for (const row of rows) for (const key of Object.keys(sums)) sums[key] += row[key];
  return { ...r, group, rows, total: metrics.derive(sums), cached: res.cached, at: new Date(res.at).toISOString(), cost_source: res.cost_source, cost_split: res.cost_split || null, cost_note: res.cost_note || null, fx_note: r.currency === 'BRL' ? `Convertido pela cotação de ${r.to}.` : null };
});

router.get('/api/conversions', ({ query }) => {
  const r = rangeOf(query);
  const view=require('./order-ledger').eventView(r.from,r.to);
  const where = ['date >= ?', 'date <= ?']; const params = [r.from, r.to];
  if (query.type === 'purchase') where.push('is_purchase = 1');
  else if (query.type && query.type !== 'all') { where.push('type = ?'); params.push(query.type); }
  if (query.q) { where.push('(rt_campaign LIKE ? OR rt_ad LIKE ? OR offer LIKE ? OR country LIKE ? OR clickid LIKE ? OR rt_adgroup LIKE ? OR panel_order LIKE ?)'); const q = `%${query.q}%`; params.push(q, q, q, q, q, q,q); }
  const per = Math.min(500, Math.max(10, Math.round(Number(query.per)) || 100)); const page = Math.max(1, Math.round(Number(query.page)) || 1);
  const rate = (d) => (r.currency === 'BRL' ? fx.rate(d) : 1);
  const byDay = store.all(`SELECT date, COUNT(*) AS n, SUM(payout) AS payout FROM ${view.sql} WHERE ${where.join(' AND ')} GROUP BY date`, ...view.params, ...params);
  const rows = store.all(`SELECT * FROM ${view.sql} WHERE ${where.join(' AND ')} ORDER BY conv_time DESC,id LIMIT ? OFFSET ?`, ...view.params, ...params, per, (page - 1) * per);
  const types = store.all(`SELECT type, COUNT(*) AS n FROM ${view.sql} WHERE date >= ? AND date <= ? GROUP BY type ORDER BY n DESC`, ...view.params,r.from, r.to);
  const total = { n: byDay.reduce((a, d) => a + d.n, 0), payout: byDay.reduce((a, d) => a + (d.payout || 0) * rate(d.date), 0) }; // cada dia na cotação do dia
  return { ...r, page, per, total: total.n, payout: total.payout, types, rows: rows.map((c) => ({ ...require('./backredirect').decorate(c), payout: c.payout * rate(c.date) })) };
});

router.get('/api/reconcile', ({ query }) => { const r = rangeOf(query); return metrics.reconcile(r); });

// ---- contas de anúncio (DirectAds) ---------------------------------------------------
const billing = require('./meta-billing');
router.get('/api/accounts/billing', ({ query }) => {
  const list = billing.list(query), scopes = accountScope.byMetaId();
  // A cobertura parcial das cobranças separa contas em operação das históricas (mesma organização da lista de contas).
  for (const a of list.accounts) { const s = scopes.get(a.account_id); a.scope = s ? s.scope : 'operation'; a.watched = accountScope.watched(s); }
  return { ...list, running: sync.state().meta_billing.running };
});
router.post('/api/accounts/billing/sync', ({ body }) => {
  if (!meta.configured()) throw new HttpError(409, 'Conecte a API da Meta em Configurações.');
  billing.queue(body);
  sync.runJob('meta_billing').catch(() => {});
  return { started: true };
});
router.get('/api/accounts', ({ query }) => {
  const r = rangeOf(query);
  const health = new Map(metaAccounts.current().map(a => [a.account_id,a]));
  const latestCharges = billing.latestCharges();
  const now = new Date();
  const groups = accountDirectory.groups();
  const perf = metrics.accountPerformance(r, groups);
  const scopeList = accountScope.directory(), scopes = new Map(scopeList.map(s => [s.key, s]));
  const limits = accountLimits.all();
  const bms = new Map(store.all("SELECT account_id, business_name FROM meta_account_funding WHERE business_name != ''").map((r) => [r.account_id, r.business_name]));
  const accounts = groups.map((aliases) => {
    const a = aliases[0], ids = aliases.map(x => x.id), org = scopes.get(accountDirectory.keyOf(a));
    let d; try { d = dateInTz(now, a.timezone || 'UTC'); } catch { d = today(); }
    const s = accountDirectory.dailySpend(ids, d, addDays(d, -1));
    const camp = store.get(`SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) AS active, SUM(CASE WHEN status = 'ACTIVE' THEN daily_budget ELSE 0 END) AS budget FROM da_campaigns WHERE account_id IN (${ids.map(() => '?').join(',')})`, ...ids);
    const p = perf.get(a.id);
    const official = store.getSetting('spend.source') === 'meta';
    const md = official ? store.get('SELECT daily_spend FROM meta_spend_checks WHERE account_id=? AND date=?', String(a.fb_id).replace(/^act_/, ''), d) : null;
    const my = official ? store.get('SELECT daily_spend FROM meta_spend_checks WHERE account_id=? AND date=?', String(a.fb_id).replace(/^act_/, ''), addDays(d, -1)) : null;
    const st = md ? md.daily_spend : s.get(d) || 0; const sy = my ? my.daily_spend : s.get(addDays(d, -1)) || 0;
    return { ...a, bm: bms.get(meta.accountId(a.fb_id)) || a.business || '', health: health.get(meta.accountId(a.fb_id)) || null, last_charge: latestCharges.get(meta.accountId(a.fb_id)) || null,
      // Organização interna do painel (não é status da Meta): em operação por padrão; histórica só por decisão registrada.
      organization: { key: org.key, scope: org.scope, set_at: org.set_at, origin: org.origin, note: org.note, returning: org.returning },
      // Limite diário informado no painel (a Meta não o entrega pela API) e quanto já foi usado hoje, no fuso da conta.
      limit: accountLimits.usageOf(limits.get(org.key), st),
      local_date: d, spend_today: st, spend_yesterday: sy, spend_source: md ? 'meta' : 'directads',
      spend_today_usd: fx.toUsd(st, a.currency || 'USD', d), spend_yesterday_usd: fx.toUsd(sy, a.currency || 'USD', addDays(d, -1)),
      campaigns_total: camp.total || 0, campaigns_active: camp.active || 0, active_budget: camp.budget || 0,
      perf: p ? { spend: p.spend, revenue: p.revenue, profit: p.profit, roas: p.roas, purchases: p.purchases } : null };
  });
  accounts.sort((a, b) => b.listed - a.listed || b.amount_spent - a.amount_spent || a.id.localeCompare(b.id));
  const orphan = store.all('SELECT account_id, SUM(spend) AS spend FROM da_account_daily WHERE account_id NOT IN (SELECT id FROM da_accounts) GROUP BY account_id HAVING SUM(spend) > 0');
  return {
    ...r, accounts, orphan, listed_registrations: groups.flat().filter(a => a.listed).length,
    organization: accountScope.counts(scopeList),
    health: { ...metaAccounts.info(), running: sync.state().meta_accounts.running }, health_history: metaAccounts.history(),
    dashboard: store.snapshot('directads.dashboard'), plan: store.snapshot('directads.plan'), tokens: store.snapshot('directads.tokens'),
    configured: directads.configured() || metaAccounts.configured(),
  };
});

// Hoje nas contas: mudanças de status e anúncios rejeitados no dia (linha do tempo). Só leitura.
router.get('/api/accounts/today', ({ query }) => require('./accounts-today').feed({ days: query.days }));
// Verificar agora: relê o status das contas e a revisão dos anúncios na Meta (GET), sem esperar a próxima rodada.
router.post('/api/accounts/today/check', async () => {
  if (!meta.configured()) throw new HttpError(409, 'Conecte a API da Meta em Configurações.');
  const review = require('./ad-review');
  const [acc, ads] = await Promise.allSettled([sync.runJob('meta_accounts'), review.sync({ force: true }).then(async (r) => { if (r && !r.skipped) await review.check(); return r; })]);
  return { ok: true, accounts: acc.status === 'fulfilled', ads: ads.status === 'fulfilled', feed: require('./accounts-today').feed({}) };
});
// Move a conta entre "em operação" e "históricas". Só muda a exibição e os avisos do painel: nada é enviado à Meta.
router.post('/api/accounts/organization', ({ body }) => {
  const result = accountScope.set(body && body.key, body && body.scope, { origin: 'painel', note: body && body.note });
  alerts.list({ fresh: true });
  return { ...result, organization: accountScope.counts() };
});
router.get('/api/accounts/organization/log', ({ query }) => ({ log: accountScope.log(query.limit) }));
// Padrão de nomes: regras, conferência do que está em uso e gerador. Tudo leitura; nada é renomeado na Meta.
router.get('/api/naming', () => require('./naming-audit').report());
router.post('/api/naming/build', ({ body }) => require('./naming').build(body || {}));
router.post('/api/naming/check', ({ body }) => {
  const naming = require('./naming'); const name = String((body && body.name) || '').slice(0, 300);
  const kind = body && body.kind;
  if (kind === 'adset') return naming.checkAdset(name);
  if (kind === 'creative') return naming.checkCreative(name);
  if (kind === 'account') return naming.RE.account.test(name.trim()) ? { ok: true, issues: [] } : { ok: false, issues: ['Conta: use CA e o número, como CA07. O código de cada conta fica na planilha de Organização.'] };
  const r = naming.checkCampaign(name);
  return { ok: r.ok, issues: r.issues, parts: r.parts };
});
// Limite diário de gasto de uma conta: valor informado pelo usuário, guardado só no painel. Vazio remove.
router.post('/api/accounts/limit', ({ body }) => {
  const result = accountLimits.set(body && body.key, body ? body.daily_limit : null, { origin: 'painel', note: body && body.note });
  alerts.list({ fresh: true });
  return result;
});

// Organização da contingência: planilhas de contas, cartões, BMs, perfis, páginas e domínios. Fica tudo no painel;
// a única chamada externa é a leitura (GET) do cartão e da BM dona de cada conta na Meta.
const org = require('./org');
router.get('/api/org', () => org.report());
router.post('/api/org/account', ({ body }) => ({ account: org.setAccount(body && body.key, (body && body.patch) || {}) }));
router.post('/api/org/asset', ({ body }) => ({ asset: org.saveAsset(body && body.kind, (body && body.row) || {}) }));
router.post('/api/org/asset/delete', ({ body }) => org.removeAsset(body && body.id));
router.post('/api/org/numbering', () => org.applyNumbering());
router.post('/api/org/sync', async () => {
  if (!meta.configured()) throw new HttpError(409, 'Conecte a API da Meta em Configurações.');
  const r = await org.syncFunding({ force: true });
  return { ...r, ok: true, read: r.ok };
});
router.get('/api/org/export', ({ query }) => {
  const sheet = String(query.sheet || 'accounts'); const rows = org.exportRows(sheet);
  return { __raw: toCsv(rows, rows[0] ? Object.keys(rows[0]) : ['Planilha vazia']), headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="organizacao_${sheet.replace(/[^a-z]/g, '')}_${today()}.csv"` } };
});

// Biblioteca de criativos (ficha por código-base) e cruzamento de duas dimensões do relatório.
router.get('/api/creatives', ({ query }) => { const r = rangeOf(query); return require('./creative-library').report({ from: r.from, to: r.to, filters: filtersOf(query) }); });
router.post('/api/creatives', ({ body }) => ({ creative: require('./creative-library').save(body && body.code, (body && body.patch) || {}) }));
router.post('/api/creatives/delete', ({ body }) => require('./creative-library').remove(body && body.code));
router.get('/api/cross', ({ query }) => {
  const r = rangeOf(query); const rows = String(query.rows || 'creative'); const cols = String(query.cols || 'structure');
  if (!metrics.DIMS[rows] || !metrics.DIMS[cols] || rows === cols) throw new HttpError(400, 'Escolha duas dimensões diferentes para cruzar.');
  const b = metrics.crossBreakdown({ ...r, dims: [rows, cols], filters: filtersOf(query) });
  return { ...r, rows, cols, total: b.total, spend_source: b.spend_source,
    cells: b.rows.map((x) => ({ row: x.parts[0], col: x.parts[1], spend: x.spend, revenue: x.revenue, profit: x.profit, roas: x.roas, purchases: x.purchases, cpa: x.cpa, clicks: x.clicks, ic: x.ic })) };
});

// Estúdio de criativos: pesquisa, ângulos, prompts e imagens (API da OpenAI). Não cria nem altera anúncio.
const studio = require('./creative-studio');
const video = require('./validated-video');
router.get('/api/studio', ({ query }) => studio.state(query.product));
router.post('/api/studio/config', ({ body }) => studio.saveConfig(body));
router.post('/api/studio/product', ({ body }) => ({ product: studio.saveProduct(body) }));
router.post('/api/studio/product/ref', ({ body }) => ({ product: studio.saveRef(body.code, body.image || '') }));
router.get('/api/studio/product/:code/ref', ({ params }) => { const r = studio.refFile(params.code); return { __raw: r.data, headers: { 'Content-Type': r.type, 'Cache-Control': 'private, no-cache' } }; });
router.post('/api/studio/research', async ({ body }) => studio.research(body.code));
router.post('/api/studio/avatar', ({ body }) => ({ avatar: studio.saveAvatar(body) }));
router.post('/api/studio/avatar/delete', ({ body }) => studio.removeAvatar(body.id));
router.post('/api/studio/angle', ({ body }) => ({ angle: studio.saveAngle(body) }));
router.post('/api/studio/angle/delete', ({ body }) => studio.removeAngle(body.id));
router.post('/api/studio/angles/generate', async ({ body }) => studio.generateAngles(body.avatar_id, body.count, { validated: body.use_validated !== false }));
router.post('/api/studio/prompts', async ({ body }) => studio.buildPrompts({ ...body, validated: body.use_validated !== false }));
router.post('/api/studio/generate', ({ body }) => studio.enqueue({ items: body.items, size: body.size, quality: body.quality, origin: 'painel' }));
// Instruções da IA: o papel de cada etapa e o guia de cada formato. As regras de conteúdo vêm só para leitura.
router.post('/api/studio/format', ({ body }) => ({ format: studio.saveFormat(body) }));
router.post('/api/studio/format/delete', ({ body }) => studio.removeFormat(body.key));
router.post('/api/studio/formats/invent', async ({ body }) => studio.inventFormats(body));
router.post('/api/studio/formats/from', async ({ body }) => studio.formatFrom(body));
router.get('/api/studio/instructions', () => studio.instructions());
router.post('/api/studio/instructions', ({ body }) => studio.saveInstructions(body));
// Criativos validados: envio, leitura pela IA, variações e uso como referência.
router.get('/api/studio/validated', ({ query }) => studio.validated(query.product));
router.post('/api/studio/validated', ({ body }) => ({ validated: studio.saveValidated(body) }));
router.get('/api/studio/validated/:id/file', ({ params }) => { const f = studio.validatedFile(params.id); return { __raw: f.data, headers: { 'Content-Type': f.type, 'Cache-Control': 'private, max-age=86400' } }; });
router.post('/api/studio/validated/video', ({ body }) => ({ validated: video.begin(body) }));
router.post('/api/studio/validated/:id/chunk', ({ params, query, body }) => video.chunk(params.id, query.offset, body), { raw: video.CHUNK_LIMIT });
router.post('/api/studio/validated/:id/finish', ({ params, body }) => ({ validated: video.finish(params.id, body) }));
router.get('/api/studio/validated/:id/video', ({ params, query }) => { const f = video.media(params.id); return { __file: f.file, type: f.type, headers: query.download ? { 'Content-Disposition': `attachment; filename="${f.name}"` } : {} }; });
router.post('/api/studio/validated/:id/analyze', async ({ params }) => ({ validated: await studio.analyzeValidated(params.id) }));
router.post('/api/studio/validated/:id/delete', ({ params }) => studio.removeValidated(params.id));
router.post('/api/studio/variations', async ({ body }) => studio.variationPrompts(body));
// textos principais (primary text): validados, variações e textos novos para um criativo
const ptexts = require('./primary-texts');
router.get('/api/studio/texts', ({ query }) => ptexts.list(query.product));
router.post('/api/studio/texts', ({ body }) => ({ text: ptexts.save({ ...body, origin: 'painel' }) }));
router.post('/api/studio/texts/bulk', ({ body }) => ptexts.saveMany({ product: body.product, items: body.items, validated: body.validated, origin: body.origin === 'ia' ? 'ia' : 'painel' }));
router.post('/api/studio/texts/variations', async ({ body }) => ptexts.variations(body));
router.post('/api/studio/texts/write', async ({ body }) => ptexts.forCreative(body));
router.post('/api/studio/texts/:id/delete', ({ params }) => ptexts.remove(params.id));
// resultado de cada texto principal que rodou na Meta (lido dos anúncios; só leitura)
router.get('/api/studio/texts/results', ({ query }) => require('./text-tracking').report(trackPeriod(query)));
router.post('/api/studio/texts/results/sync', async () => require('./text-tracking').sync({ force: true }));
// Transcrição de áudio e vídeo pela AssemblyAI: o arquivo chega em pedaços, o painel repassa e acompanha até o texto ficar pronto.
const transcribe = require('./transcribe');
router.get('/api/studio/transcripts', ({ query }) => transcribe.list(query.product));
router.post('/api/studio/transcripts', ({ body }) => ({ transcript: transcribe.create(body) }));
router.post('/api/studio/transcripts/config', ({ body }) => transcribe.saveConfig(body));
router.get('/api/studio/transcripts/:id', ({ params }) => ({ transcript: transcribe.get(params.id) }));
router.get('/api/studio/transcripts/:id/file', ({ params }) => { const f = transcribe.file(params.id); return { __raw: f.data, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${f.name}"`, 'Cache-Control': 'private, no-cache' } }; });
router.post('/api/studio/transcripts/:id/chunk', ({ params, query, body }) => transcribe.chunk(params.id, query.offset, body), { raw: transcribe.CHUNK_LIMIT });
router.post('/api/studio/transcripts/:id/finish', ({ params }) => ({ transcript: transcribe.finish(params.id) }));
router.post('/api/studio/transcripts/:id/rename', ({ params, body }) => ({ transcript: transcribe.rename(params.id, body.name) }));
router.post('/api/studio/transcripts/:id/context', ({ params, body }) => transcribe.toContext(params.id, body.mode));
router.post('/api/studio/transcripts/:id/delete', ({ params }) => transcribe.remove(params.id));
// Pesquisa de mercado: busca na biblioteca de anúncios do GetHookd e arquivo de referências (swipe file) do Estúdio.
const market = require('./market-research');
const picOut = (f) => ({ __raw: f.data, headers: { 'Content-Type': f.type, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
router.get('/api/studio/market', ({ query }) => market.state(query.product));
router.post('/api/studio/market/search', async ({ body }) => market.search(body));
router.get('/api/studio/market/ad/:id/image', async ({ params }) => picOut(await market.adImage(params.id)));
router.post('/api/studio/market/swipe', async ({ body }) => ({ swipe: await market.saveSwipe(body) }));
router.get('/api/studio/market/swipe/:id/file', ({ params }) => picOut(market.swipeFile(params.id)));
router.post('/api/studio/market/swipe/:id', ({ params, body }) => ({ swipe: market.updateSwipe(params.id, body) }));
router.post('/api/studio/market/swipe/:id/analyze', async ({ params }) => ({ swipe: await market.analyzeSwipe(params.id) }));
router.post('/api/studio/market/swipe/:id/delete', ({ params }) => market.removeSwipe(params.id));
router.get('/api/studio/images', ({ query }) => studio.images(query));
router.get('/api/studio/images/:id/file', ({ params, query }) => { const f = studio.file(params.id);
  return { __raw: f.data, headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400', ...(query.download ? { 'Content-Disposition': `attachment; filename="${f.name}"` } : {}) } }; });
router.post('/api/studio/images/:id/rate', ({ params, body }) => studio.rate(params.id, body.rating));
router.post('/api/studio/images/:id/retry', ({ params }) => studio.retry(params.id));
router.post('/api/studio/images/:id/again', ({ params, body }) => studio.again(params.id, body.prompt));
router.post('/api/studio/images/:id/promote', ({ params }) => studio.promote(params.id));
router.post('/api/studio/images/:id/delete', ({ params }) => studio.removeImage(params.id));
// Rastreio de criativos: resultado de cada criativo pelos anúncios ligados a ele (pela imagem da Meta ou pelo nome).
const tracking = require('./creative-tracking');
const trackPeriod = (q) => ({ from: q.from, to: q.to, days: Math.max(0, Math.round(Number(q.days)) || 0) });
router.get('/api/studio/results', ({ query }) => tracking.report(trackPeriod(query)));
router.get('/api/studio/results/creative', ({ query }) => tracking.detail({ ref: query.ref, ...trackPeriod(query) }));
router.get('/api/studio/results/image/:hash', ({ params }) => picOut(tracking.imageFile(params.hash)));
router.post('/api/studio/results/link', ({ body }) => tracking.link({ creative: body.creative, hash: body.hash, name: body.name, product: body.product }));
router.post('/api/studio/results/unlink', ({ body }) => tracking.unlink({ hash: body.hash, name: body.name, product: body.product }));
router.post('/api/studio/results/ignore', ({ body }) => tracking.ignore({ hash: body.hash, on: body.on }));
router.post('/api/studio/results/adopt', ({ body }) => tracking.adopt(body));
router.post('/api/studio/results/sync', async () => { const review = require('./ad-review'); const r = await review.sync({ force: true }); const t = await tracking.sync({ force: true }); return { ads: r && r.ads, accounts: r && r.ok, images: t.saved, pending: t.pending, auto_linked: t.auto_linked, errors: [...((r && r.errors) || []), ...(t.errors || [])].slice(0, 5) }; });
router.get('/api/studio/learnings', ({ query }) => studio.learnings(query.product, Math.min(90, Math.max(7, Math.round(Number(query.days)) || 30))));

router.post('/api/actions/campaign-pause/preview', ({ body }) => campaignPause.preview(body));
router.post('/api/actions/campaign-pause/apply', ({ body }) => campaignPause.apply(body));
router.get('/api/actions/campaign-pause/jobs/:id', ({ params }) => campaignPause.read(params.id));

router.post('/api/actions/campaign-status', async ({ body }) => {
  const { account_id: accountId, ids, action } = body;
  if (!accountId || !Array.isArray(ids) || !ids.length || !['pause', 'activate'].includes(action)) throw new HttpError(400, 'Informe conta, campanhas e a ação (pause/activate).');
  if (ids.length > 50) throw new HttpError(400, 'Máximo de 50 campanhas por vez.');
  let data;
  const before=new Map(ids.map(String).map(id=>[id,store.get('SELECT id,name,status FROM da_campaigns WHERE account_id=? AND id=?',String(accountId),id) ||
    require('./meta-catalog').campaigns(id).find(c => c.account_id === String(accountId))]));
  const logged=(id,result,via)=>{
    if(result==='ok') { try { actions.remember('campaign',id,action==='pause'?'PAUSED':'ACTIVE'); } catch { /* a leitura da Meta acerta depois */ } }
    const c=before.get(id); if(!c || result!=='ok') return;
    actions.log({level:'campaign',id,name:c.name,account_id:String(accountId),campaign_id:id},
      {origin:'painel',kind:'status',before:c.status,after:action==='pause'?'PAUSED':'ACTIVE',result,reason:via==='meta'?'direto na Meta (DirectAds indisponível)':null});
  };
  try { data = await directads.setCampaignStatus(String(accountId), ids.map(String), action); }
  catch (e) { if (e && e.failed) { for(const id of e.done||[]) logged(String(id),'ok',e.via); throw new HttpError(502, e.message); } throw e; }
  for(const row of campaignPause.outcome(data,ids.map(String))) logged(row.id,row.result,data&&data.via);
  return { ok: true, data };
});

// Pausar e ativar conjuntos e anúncios (e campanhas) pelo Gerenciador: mesmo caminho do conector, com registro e desfazer.
router.post('/api/actions/status', async ({ body }) => {
  const level = { campaign: 'campaign', adset: 'adset', ad: 'ad' }[body && body.level]; const action = body && body.action;
  const ids = [...new Set((Array.isArray(body && body.ids) ? body.ids : []).map((x) => String(x).trim()).filter(Boolean))];
  if (!level || !ids.length || !['pause', 'activate'].includes(action)) throw new HttpError(400, 'Informe o nível (campaign, adset ou ad), os ids e a ação (pause ou activate).');
  if (ids.length > 100) throw new HttpError(400, 'Máximo de 100 por vez.');
  const size = actions.limits().targets; const results = [];
  for (let i = 0; i < ids.length; i += size) { const r = await actions.setStatus({ level, ids: ids.slice(i, i + size), action, origin: 'painel', confirmAll: body.confirm_all === true }); results.push(...r.resultados); }
  const ok = results.filter((r) => r.ok).length;
  return { ok: ok === results.length, done: ok, failed: results.length - ok, direct: results.some((r) => r.ok && r.obs), results: results.map((r) => ({ id: r.id, name: r.nome, ok: r.ok, error: r.erro, action_id: r.acao_id })) };
});

// Anúncios rejeitados e com problema de veiculação, lidos da Meta (somente leitura).
router.get('/api/ad-review', ({ query }) => {
  // Junta a blacklist de domínios (cadastro seu, na Organização) ao que a Meta informa.
  const r = require('./ad-review').report({ limit: query.limit }); const list = org.blacklist();
  for (const d of r.domains) d.blocked = !!org.blockedMatch(d.domain, list);
  let newsbreak = null; try { newsbreak = require('./integrations/newsbreak-ads').report(); } catch (e) { newsbreak = { configured: true, error: e.message }; }
  return { ...r, blacklist: list, newsbreak };
});
// Blacklist de domínios: marcação sua, guardada só no painel. Nada é enviado à Meta.
router.post('/api/domains/block', ({ body }) => { const r = org.blockDomain(body || {}); alerts.list({ fresh: true }); return { domain: r, blacklist: org.blacklist() }; });
router.post('/api/domains/unblock', ({ body }) => { const r = org.unblockDomain(body && body.id); alerts.list({ fresh: true }); return { domain: r, blacklist: org.blacklist() }; });
router.get('/api/ad-review/campaign/:id', ({ params }) => { if (!/^\d+$/.test(String(params.id))) throw new HttpError(400, 'Campanha inválida.'); return { id: params.id, ads: require('./ad-review').campaignAds(params.id) }; });
router.post('/api/ad-review/sync', async () => { const review = require('./ad-review'); const r = await review.sync({ force: true }); if (r && !r.skipped) await review.check(); return { ok: true, ...r }; });

// Duplicar campanhas pelo DirectAds (cópia sempre pausada, na mesma conta).
router.post('/api/actions/campaign-duplicate', ({ body }) => require('./campaign-duplicate').run({ ids: body.ids, copies: body.copies, request_id: body.request_id, confirm_extra: body.confirm_extra === true, origin: 'painel' }));
router.get('/api/actions/campaign-duplicate/progress/:id', ({ params }) => require('./campaign-duplicate').progress(params.id));

// Regras do Gerenciador de campanhas: ativar ou pausar por horário ou por resultado.
router.get('/api/rules', () => { const rules = require('./campaign-rules'); return { ...rules.list(), campaigns: rules.candidates() }; });
router.post('/api/rules', ({ body }) => require('./campaign-rules').save(body, { origin: 'painel' }));
router.post('/api/rules/:id/toggle', ({ params, body }) => require('./campaign-rules').toggle(params.id, body.enabled === true));
router.delete('/api/rules/:id', ({ params }) => require('./campaign-rules').remove(params.id));

// Pausa agendada: campanha ativa em conta bloqueada na Meta, pausada pelo painel quando a conta for liberada.
router.post('/api/actions/pause-when-open', ({ body }) => {
  const pending = require('./pause-pending');
  const id = String((body && body.id) || '').trim();
  if (!/^\d+$/.test(id)) throw new HttpError(400, 'Informe a campanha.');
  if (body.cancel) return pending.cancel(id);
  return { ok: true, pending: pending.schedule(id, { origin: 'painel' }) };
});

// ---- gatilhos de segurança ------------------------------------------------------------
router.get('/api/guard', () => guard.status());
router.post('/api/guard/run', async () => ({ ok: true, ...(await guard.run()) }));
router.post('/api/guard/reactivate', async ({ body }) => {
  const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200) : [];
  if (!ids.length) throw new HttpError(400, 'Informe o que reativar.');
  return guard.reactivate(ids);
});

// ---- despesas, metas, anotações -------------------------------------------------------
router.get('/api/expenses', ({ query }) => {
  const all = expenses.list();
  const r = isDate(query.from) && isDate(query.to) ? rangeOf(query) : null;
  let period = null;
  if (r) {
    const days = expenses.byDay(r.from, r.to);
    let total = 0; const cats = {};
    for (const [d, v] of days) {
      const rate = r.currency === 'BRL' ? fx.rate(d) : 1;
      total += v.total * rate;
      for (const [k, x] of Object.entries(v.byCategory)) cats[k] = (cats[k] || 0) + x * rate;
    }
    period = { ...r, total, byCategory: cats };
  }
  return { expenses: all, categories: store.getSetting('expenses.categories'), period };
});
router.post('/api/expenses', ({ body }) => expenses.create(body));
router.put('/api/expenses/:id', ({ params, body }) => expenses.update(Number(params.id), body));
router.delete('/api/expenses/:id', ({ params }) => { expenses.remove(Number(params.id)); return { ok: true }; });

router.get('/api/goals', () => {
  const month = today().slice(0, 7);
  return { month, current: metrics.goalStatus(month), goals: store.all('SELECT * FROM goals ORDER BY month DESC') };
});
router.put('/api/goals/:month', ({ params, body }) => {
  if (!/^\d{4}-\d{2}$/.test(params.month)) throw new HttpError(400, 'Mês inválido (use AAAA-MM).');
  const v = (k) => (body[k] === '' || body[k] === null || body[k] === undefined ? null : numBr(body[k]));
  const vals = [v('profit_target'), v('revenue_target'), v('spend_limit')];
  if (vals.some((x) => x !== null && (!Number.isFinite(x) || x < 0))) throw new HttpError(400, 'Metas precisam ser números positivos.');
  if (vals.every((x) => x === null)) { store.run('DELETE FROM goals WHERE month = ?', params.month); return { ok: true, removed: true }; }
  const currency = body.currency === 'BRL' ? 'BRL' : 'USD';
  store.run('INSERT OR REPLACE INTO goals (month, profit_target, revenue_target, spend_limit, currency) VALUES (?, ?, ?, ?, ?)', params.month, ...vals, currency);
  return store.get('SELECT * FROM goals WHERE month = ?', params.month);
});

// ---- financeiro --------------------------------------------------------------------------
router.get('/api/finance/pnl', ({ query }) => {
  const year = /^\d{4}$/.test(query.year || '') ? Number(query.year) : Number(today().slice(0, 4));
  return metrics.pnl({ year, currency: rangeOf(query).currency });
});
router.get('/api/finance/cashflow', ({ query }) => metrics.cashflow({ currency: rangeOf(query).currency }));

// ---- H&W Hub ---------------------------------------------------------------------------------
router.get('/api/hwhub', ({ query, req }) => {
  const r = rangeOf(query);
  const attrib = new Map(store.all('SELECT a.* FROM hw_attrib a JOIN hw_orders o ON o.id = a.order_id WHERE o.date >= ? AND o.date <= ?', r.from, r.to).map((a) => [a.order_id, a]));
  const orders = store.all('SELECT * FROM hw_orders WHERE date >= ? AND date <= ? ORDER BY created_at DESC LIMIT 1000', r.from, r.to).map((o) => ({ ...o, attrib: attrib.get(o.id) || null }));
  const summary = store.all('SELECT status, COUNT(*) AS n, SUM(net) AS net FROM hw_orders WHERE is_test = 0 AND date >= ? AND date <= ? GROUP BY status', r.from, r.to);
  const path = `/hooks/hwhub/${hwhub.webhookToken()}`;
  const origin = config.PUBLIC_HOST ? `https://${config.PUBLIC_HOST}` : `http://${req.headers.host || `localhost:${config.PORT}`}`;
  return { ...r, orders, summary, last_sync: (store.snapshot('hwhub.last_sync') || {}).value || null, balance: store.snapshot('hwhub.balance'),
    finance_freshness: hwhub.financeStatus(),
    total_orders: (store.get('SELECT COUNT(*) AS n FROM hw_orders') || {}).n || 0, webhook_path: path, webhook_url: origin + path, public: !!config.PUBLIC_HOST,
    last_event: (store.snapshot('hwhub.last_event') || {}).value || null, auto_postback: store.getSetting('hwhub.auto_postback') !== false,
    relay: require('./hw-relay').status(),
    events: store.all('SELECT id, received_at, source, event, kind, order_id, result FROM hw_events ORDER BY id DESC LIMIT 15'),
    failed: require('./hw-failed').report(r),
    compare: metrics.hwCompare(r) };
});
// Everflow: vendas e checkouts das ofertas fora do H&W. Só leitura.
router.get('/api/sip', ({ query }) => require('./direct-sales').report(rangeOf(query)));
// Aviso direto da Everflow: endereços para colar lá e os últimos avisos recebidos.
router.get('/api/explodely', ({ req }) => { const origin = config.PUBLIC_HOST ? `https://${config.PUBLIC_HOST}` : `http://${req.headers.host || `localhost:${config.PORT}`}`; const x = require('./explodely'); return { url: x.postbackUrl(origin), sales: x.recent(30), revenue: x.countsRevenue() }; });
router.get('/api/everflow', ({ req }) => { const origin = config.PUBLIC_HOST ? `https://${config.PUBLIC_HOST}` : `http://${req.headers.host || `localhost:${config.PORT}`}`; const d = require('./direct-sales'); return { urls: d.postbackUrls(origin), events: d.recent(30), networks: d.networks() }; });
// Pagamentos que falharam no checkout (aviso ORDER_FAILED do H&W). Só leitura.
router.get('/api/hw-failed', ({ query }) => require('./hw-failed').report(rangeOf(query)));
router.get('/api/hwhub/events/:id', ({ params }) => {
  const e = store.get('SELECT * FROM hw_events WHERE id = ?', Number(params.id));
  if (!e) throw new HttpError(404, 'Evento não encontrado.');
  let payload = e.payload; try { payload = JSON.parse(e.payload); } catch { /* mostra como texto */ }
  return { ...e, payload };
});
router.post('/api/hwhub/ingest', ({ body }) => hwhub.ingest(body));

// ---- VSL (VTurb) e decisões -----------------------------------------------------------------------------
router.get('/api/vsl', ({ query }) => { const r = rangeOf(query); return vsl.overview({ from: r.from, to: r.to, playerId: query.player || '' }); });
router.get('/api/vsl/compare', async ({ query }) => { const r = rangeOf(query); return vsl.compare({ from: r.from, to: r.to, ids: String(query.ids || '') }); });
router.get('/api/vsl/retention', async ({ query }) => { const r = rangeOf(query); return vturb.retention(String(query.player || ''), r.from, r.to); });
router.get('/api/vsl/field', async ({ query }) => { const r = rangeOf(query); return vturb.byField(String(query.player || ''), r.from, r.to, String(query.field || 'country')); });
router.get('/api/vsl/live', async ({ query }) => vturb.live(String(query.player || ''), Math.min(240, Math.max(5, Math.round(Number(query.minutes)) || 30))));
router.put('/api/vsl/players/:id', ({ params, body }) => {
  if (!vturb.player(params.id)) throw new HttpError(404, 'Vídeo não encontrado.');
  const product = String(body.product || '').trim().slice(0, 80);
  store.run('UPDATE vt_players SET product = ?, product_manual = ? WHERE id = ?', product, product ? 1 : 0, params.id);
  return { ok: true };
});
// Conferência: a resposta do VTurb como veio (só leitura; caminhos da Analytics API).
// MCP da VTurb: login OAuth feito pelo usuário no navegador; o painel só usa as ferramentas de leitura.
router.get('/api/vturb-mcp', async () => {
  const vm = require('./integrations/vturb-mcp'); const st = vm.status();
  if (!st.connected) return st;
  try { const tools = await vm.tools(); return { ...st, tools: tools.map((t) => ({ name: t.name, description: String(t.description || '').slice(0, 200), read: t.read })) }; }
  catch (e) { return { ...vm.status(), tools: [], tools_error: redact(e.message || String(e)).slice(0, 200) }; }
});
router.post('/api/vturb-mcp/connect', async ({ req }) => {
  const origin = config.PUBLIC_HOST ? `https://${config.PUBLIC_HOST}` : `http://${req.headers.host || `localhost:${config.PORT}`}`;
  return require('./integrations/vturb-mcp').begin(origin);
});
router.post('/api/vturb-mcp/disconnect', () => require('./integrations/vturb-mcp').disconnect());
router.post('/api/vturb-mcp/company', async ({ body }) => require('./integrations/vturb-mcp').pickCompany(String(body.id || '')));

router.post('/api/vturb/raw', async ({ body }) => ({ response: await vturb.raw(body.method, body.path, body.payload) }));
router.get('/api/decisions', async ({ query }) => insights.decisions({ product: query.product || '', days: query.days, cuts: query.cuts !== '0' }));

// ---- notificações no celular (Web Push) -----------------------------------------------------------------
router.get('/api/push', () => ({
  public_key: push.vapid().publicKey, devices: push.devices(), recent: notify.recent(15), queue: require('./push-queue').status(),
  settings: Object.fromEntries(['notify.enabled', 'notify.kinds', 'notify.title', 'notify.body'].map((k) => [k, store.getSetting(k)])),
  defaults: { title: store.DEFAULTS['notify.title'], body: store.DEFAULTS['notify.body'] }, vars: notify.VARS, kinds: notify.KINDS,
  receiving: (store.snapshot('hwhub.last_event') || {}).value || null,
  relay: require('./hw-relay').status(),
}));
router.post('/api/push/subscribe', ({ body, req }) => push.subscribe(body.subscription, req.headers['user-agent']));
router.post('/api/push/unsubscribe', ({ body }) => push.unsubscribe({ endpoint: body.endpoint, id: body.id }));
router.post('/api/push/test', async () => {
  if (!push.devices().length) throw new HttpError(400, 'Nenhum aparelho cadastrado ainda. Ative as notificações neste aparelho primeiro.');
  const results = await notify.test();
  return { ok: results.some((r) => r.ok), results };
});

// ---- sincronização -----------------------------------------------------------------------------
router.post('/api/sync', async ({ body }) => {
  const opts = {};
  if (body.full) opts.full = true;
  if (isDate(body.from) && isDate(body.to)) { opts.from = body.from; opts.to = body.to; }
  const wait = body.wait !== false;
  if (body.job && !sync.JOBS[body.job]) throw new HttpError(400, `Sincronização desconhecida: ${body.job}`);
  const jobs = body.job ? [body.job] : sync.allJobs();
  const p = body.job ? sync.runJob(body.job, ['redtrack', 'meta_spend'].includes(body.job) ? opts : {}).then((r) => [r]) : sync.runAll(opts);
  // Sem esperar: devolve quais rotinas começaram; a tela acompanha por /api/sync/state.
  if (!wait) { p.catch(() => {}); return { started: true, jobs }; }
  return { results: await p };
});
router.get('/api/sync/state', () => sync.progress());
router.get('/api/sync/log', ({ query }) => ({ state: sync.state(), log: store.all('SELECT * FROM sync_log ORDER BY id DESC LIMIT ?', Math.min(500, Math.max(1, Math.round(Number(query.limit)) || 100))) }));

// ---- MCP (console) -------------------------------------------------------------------------------
const mcpServers = () => ({
  redtrack: { label: 'RedTrack', url: config.REDTRACK_MCP, configured: redtrack.configured(), client: () => redtrack.mcp(), state: store.getSetting('redtrack.mcp_state') },
  directads: { label: 'DirectAds', url: config.DIRECTADS_MCP, configured: directads.configured(), client: () => directads.mcp() },
});
router.get('/api/mcp/servers', () => {
  const s = mcpServers();
  return {
    servers: Object.entries(s).map(([id, v]) => ({ id, label: v.label, url: v.url, configured: v.configured, state: v.state || null })),
    own: { url: `http://localhost:${config.PORT}/mcp`, token: ownMcpToken(), stdio: require('node:path').join(config.ROOT, 'mcp-stdio.js'),
      public_url: config.PUBLIC_HOST ? `https://${config.PUBLIC_HOST}/mcp` : null,
      connector_url: config.PUBLIC_HOST ? `https://${config.PUBLIC_HOST}/mcp?token=${ownMcpToken()}` : null,
      tools: require('./mcp/server').TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, readOnly: t.readOnly, destructive: !!t.destructive })) },
  };
});
router.get('/api/mcp/:server/tools', async ({ params }) => {
  const s = mcpServers()[params.server];
  if (!s) throw new HttpError(404, 'Servidor MCP desconhecido.');
  if (!s.configured) throw new HttpError(400, `${s.label}: cadastre a chave em Configurações para listar as ferramentas.`);
  const client = s.client();
  const tools = await client.listTools();
  return { server: params.server, serverInfo: client.serverInfo, instructions: client.instructions, tools };
});
router.post('/api/mcp/:server/call', async ({ params, body }) => {
  const s = mcpServers()[params.server];
  if (!s) throw new HttpError(404, 'Servidor MCP desconhecido.');
  if (!s.configured) throw new HttpError(400, `${s.label}: cadastre a chave em Configurações.`);
  if (!body.tool) throw new HttpError(400, 'Informe a ferramenta.');
  const client = s.client();
  const tools = await client.listTools();
  const tool = tools.find((t) => t.name === body.tool);
  if (!tool) throw new HttpError(404, `Ferramenta "${body.tool}" não existe em ${s.label}.`);
  const readOnly = !!(tool.annotations && tool.annotations.readOnlyHint) || /^(get|list|search|check)/i.test(tool.name);
  if (!readOnly && body.confirm !== true) throw new HttpError(409, 'Esta ferramenta altera dados reais (campanhas, orçamento etc.). Confirme para executar.', { needs_confirm: true });
  const started = Date.now();
  const raw = await client.callToolRaw(body.tool, body.arguments || {});
  const text = (raw.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  let data = raw.structuredContent ?? null;
  if (data === null) { try { data = JSON.parse(text); } catch { data = null; } }
  return { isError: !!raw.isError, ms: Date.now() - started, data, text: data === null ? text : undefined };
});

// Troca o token do MCP/conector (o endereço antigo para de funcionar na hora).
router.post('/api/mcp/token/rotate', () => { store.setSecret('mcp_server.token', crypto.randomBytes(24).toString('base64url')); return { ok: true }; });

// ---- ações no Meta (pelo Claude ou pelo painel), com histórico e desfazer --------------------------
router.get('/api/actions', ({ query }) => ({ actions: actions.recent(query.limit || 100), limits: actions.limits() }));
router.post('/api/actions/:id/undo', async ({ params }) => actions.undo(Number(params.id), { origin: 'painel' }));
router.get('/api/meta/campaigns/:id', ({ params }) => metaControls.inspect(params.id));
router.post('/api/meta/preview', ({ body }) => metaControls.preview(body));
router.post('/api/meta/apply', ({ body }) => metaControls.apply(body));
router.post('/api/meta/bulk-bid/preview', ({ body }) => metaBulk.preview(body));
router.post('/api/meta/bulk-bid/apply', ({ body }) => metaBulk.apply(body));
router.get('/api/meta/bulk-bid/jobs/:id', ({ params }) => metaBulk.read(params.id));
router.post('/api/meta/bulk-bid/many/preview', ({ body }) => metaBulk.previewMany(body));
router.post('/api/meta/bulk-bid/many/apply', ({ body }) => metaBulk.applyMany(body));
router.get('/api/meta/bulk-bid/many/jobs/:id', ({ params }) => { const j = metaBulk.readMany(params.id); return { ...j, campaigns: j.campaigns.map(({ fingerprints, ...c }) => c) }; });

function ownMcpToken() {
  let t = store.getSecret('mcp_server.token');
  if (!t) { t = crypto.randomBytes(24).toString('base64url'); store.setSecret('mcp_server.token', t); }
  return t;
}

// ---- configurações ---------------------------------------------------------------------------------
router.get('/api/settings', () => ({
  settings: Object.fromEntries(Object.entries(store.allSettings()).filter(([k]) => SETTING_KEYS.includes(k) || k === 'redtrack.conversion_types' || k === 'redtrack.mcp_state')),
  secrets: Object.fromEntries(SECRET_KEYS.map((k) => [k, { set: !!store.getSecret(k), preview: k === 'meta.tokens' ? 'oculto' : mask(store.getSecret(k)) }])),
  fx: fx.info(), auth: { enabled: !!store.getSecret('auth.password_hash') },
  paths: { data: config.DATA_DIR, port: config.PORT },
}));
router.put('/api/settings', ({ body }) => {
  const s = body.settings || {};
  const sourceBefore = store.getSetting('spend.source');
  const tzBefore = panelTz.current();
  const changesBefore = JSON.stringify(store.getSetting('redtrack.tz_changes') || []);
  for (const [k, v] of Object.entries(s)) {
    if (!SETTING_KEYS.includes(k)) throw new HttpError(400, `Configuração desconhecida: ${k}`);
    let val = v;
    if (['sync.interval_minutes', 'sync.backfill_days', 'fees.ad_spend_pct', 'fees.revenue_pct', 'fees.tax_pct', 'alerts.roas_min', 'alerts.min_spend', 'hwhub.release_days'].includes(k)) {
      val = numBr(v);
      if (!Number.isFinite(val) || val < 0) throw new HttpError(400, `Valor inválido para ${k}.`);
      if (k === 'sync.interval_minutes' && (val < 5 || val > 1440)) throw new HttpError(400, 'O intervalo de sincronização vai de 5 minutos (mínimo, limite das plataformas) a 1440 (um dia).');
      if (k === 'sync.backfill_days' && (val < 1 || val > 730)) throw new HttpError(400, 'Dias de histórico: de 1 a 730.');
      if (k.startsWith('fees.') && val > 100) throw new HttpError(400, 'Percentual não pode passar de 100.');
    }
    if (k === 'general.fx_manual') { val = v === '' || v === null ? null : numBr(v); if (val !== null && !(val >= 1 && val <= 50)) throw new HttpError(400, 'Cotação do dólar fora do esperado. Use vírgula para os centavos, por exemplo 5,41.'); }
    if (k === 'general.currency' && !['USD', 'BRL'].includes(val)) throw new HttpError(400, 'Moeda deve ser USD ou BRL.');
    if (k === 'general.timezone') { try { dateInTz(new Date(), val); } catch { throw new HttpError(400, 'Fuso horário inválido.'); } }
    if (k === 'redtrack.transport' && !['auto', 'mcp', 'rest'].includes(val)) throw new HttpError(400, 'Transporte inválido.');
    if (k === 'live.test_countries') {
      // países cujos checkouts contam como seus testes na tela Ao vivo (padrão: BR). Ex.: ["BR"] ou "BR, PT".
      val = (Array.isArray(v) ? v : String(v || '').split(/[,\s]+/)).map((c) => String(c).trim().toUpperCase()).filter(Boolean);
      if (val.length > 10 || val.some((c) => !/^[A-Z]{2}$/.test(c))) throw new HttpError(400, 'Países de teste: use códigos de 2 letras, ex.: BR.');
    }
    if (k === 'redtrack.tz_changes') {
      // Trocas de fuso da conta do RedTrack (o painel detecta sozinho; aqui dá para corrigir/registrar à mão).
      if (!Array.isArray(val) || val.length > 20) throw new HttpError(400, 'Lista de trocas de fuso inválida.');
      val = val.map((c) => {
        if (!c || !isDate(c.date) || !Number.isInteger(c.hour) || c.hour < 0 || c.hour > 23) throw new HttpError(400, 'Troca de fuso inválida: informe date (AAAA-MM-DD) e hour (0-23).');
        try { dateInTz(new Date(), c.from); } catch { throw new HttpError(400, 'Troca de fuso inválida: fuso antigo desconhecido.'); }
        return { date: c.date, hour: c.hour, from: c.from, ...(c.detected_at ? { detected_at: String(c.detected_at) } : {}) };
      });
    }
    if (k === 'spend.source' && !['meta', 'directads', 'redtrack'].includes(val)) throw new HttpError(400, 'Fonte do gasto inválida.');
    if (k === 'products.aliases') {
      // junção manual de produtos: { "nome escrito na campanha": "produto certo" }
      if (!val || typeof val !== 'object' || Array.isArray(val) || Object.keys(val).length > 60) throw new HttpError(400, 'Junção de produtos inválida.');
      val = Object.fromEntries(Object.entries(val).map(([a, b]) => [String(a).trim().slice(0, 80), String(b || '').trim().slice(0, 80)]).filter(([a, b]) => a && b));
    }
    if (k === 'fees.tax_base' && !['profit', 'revenue'].includes(val)) throw new HttpError(400, 'Base do imposto inválida.');
    if (k === 'expenses.categories') { if (!Array.isArray(val)) throw new HttpError(400, 'Categorias inválidas.'); val = [...new Set(val.map((x) => String(x).trim()).filter(Boolean))].slice(0, 40); }
    if (k === 'decisions.target_roas') { val = numBr(v); if (!(val >= 1 && val <= 10)) throw new HttpError(400, 'A meta de ROAS vai de 1 a 10 (ex.: 1,3).'); }
    if (k === 'decisions.confidence') { val = numBr(v); if (!(val >= 0.01 && val <= 0.3)) throw new HttpError(400, 'A margem de acaso vai de 0,01 a 0,30.'); }
    if (k === 'hwhub.release_business_days') { val = numBr(v); if (!(Number.isInteger(val) && val >= 0 && val <= 60)) throw new HttpError(400, 'Dias úteis para liberar: um número inteiro de 0 a 60.'); }
    if (k === 'hwhub.release_rule_since' && !isDate(val)) throw new HttpError(400, 'Data da regra inválida (AAAA-MM-DD).');
    if (k === 'hwhub.timezone') { try { dateInTz(new Date(), val); } catch { throw new HttpError(400, 'Fuso do H&W inválido.'); } }
    if (k === 'hwhub.br_holidays' || k === 'hwhub.auto_postback') val = !!val;
    if (k === 'hwhub.holidays') { if (!Array.isArray(val) || val.length > 200 || !val.every(isDate)) throw new HttpError(400, 'Feriados: lista de datas AAAA-MM-DD.'); val = [...new Set(val)].sort(); }
    if (k === 'hwhub.payout_weekdays') { if (!Array.isArray(val) || !val.length || !val.every((x) => Number.isInteger(x) && x >= 0 && x <= 6)) throw new HttpError(400, 'Escolha ao menos um dia de pagamento.'); val = [...new Set(val)].sort(); }
    if (k === 'ui.skin' && !['aurora', 'studio', 'carbono', 'brasa', 'ciano'].includes(val)) throw new HttpError(400, 'Visual desconhecido.');
    if (k === 'sync.enabled' || k === 'notify.enabled' || k === 'guard.enabled' || k === 'guard.nosale.adsets') val = !!val;
    if (['guard.nosale.mode', 'guard.dayloss.mode', 'guard.tracking.mode'].includes(k) && !Object.prototype.hasOwnProperty.call(guard.MODES, val)) throw new HttpError(400, 'Modo do gatilho inválido.');
    if (k === 'guard.dayloss.limit') { val = v === '' || v === null ? 0 : numBr(v); if (!(val >= 0 && val <= 1000000)) throw new HttpError(400, 'Limite de prejuízo inválido. Informe um valor em dólares, por exemplo 300.'); }
    if (k === 'guard.tracking.stall_sales') { val = numBr(v); if (!(val >= 3 && val <= 20)) throw new HttpError(400, 'Use de 3 a 20 vendas.'); }
    if (k === 'notify.title' || k === 'notify.body') { val = String(val === null || val === undefined ? '' : val).slice(0, k === 'notify.title' ? 120 : 400); if (!val.trim()) throw new HttpError(400, 'O texto da notificação não pode ficar vazio.'); }
    if (k === 'notify.kinds') { const o = val && typeof val === 'object' ? val : {}; val = Object.fromEntries(Object.keys(notify.KINDS).map((kind) => [kind, o[kind] !== false])); }
    store.setSetting(k, val);
    if (k === 'products.aliases') require('./products').reset();
  }
  for (const [k, v] of Object.entries(body.secrets || {})) {
    if (!SECRET_KEYS.includes(k)) throw new HttpError(400, `Chave desconhecida: ${k}`);
    if (k === 'meta.tokens' && v) {
      const list = String(v).trim().split(/[\s,;]+/);
      if (list.length > 10 || list.some((t) => t.length <= 20 || t.length > 4096 || !/^[\w.|~+/=-]+$/.test(t))) throw new HttpError(400, 'Cole somente o token de acesso; até 10 tokens separados por vírgula. Não cole URLs.');
    }
    if (k === 'newsbreak.token' && v && (String(v).trim().length < 16 || String(v).trim().length > 4096 || !/^[\w.|~+/=-]+$/.test(String(v).trim()))) throw new HttpError(400, 'Cole somente a chave de acesso do NewsBreak (sem espaços nem endereços).');
    if (k === 'openai.api_key' && v && (String(v).trim().length < 20 || String(v).trim().length > 400 || !/^[\w-]+$/.test(String(v).trim()))) throw new HttpError(400, 'Cole somente a chave da API da OpenAI (começa com sk-), sem espaços.');
    if (k === 'assemblyai.api_key' && v && (String(v).trim().length < 20 || String(v).trim().length > 200 || !/^[\w-]+$/.test(String(v).trim()))) throw new HttpError(400, 'Cole somente a chave da API da AssemblyAI, sem espaços.');
    if (k === 'gethookd.api_token' && v && (String(v).trim().length < 16 || String(v).trim().length > 400 || !/^[\w.|~+/=-]+$/.test(String(v).trim()))) throw new HttpError(400, 'Cole somente o token da API do GetHookd, sem espaços.');
    store.setSecret(k, typeof v === 'string' ? v.trim() : v);
    if (k === 'redtrack.api_key') store.setSetting('redtrack.mcp_state', null);
  }
  fx.invalidate();
  sync.schedule();
  if ('spend.source' in s && s['spend.source'] !== sourceBefore) require('./spend').rebuild({ full: true });
  // Fuso trocado: os dados gravados por dia são refeitos no novo fuso (recarga completa do RedTrack, em segundo plano).
  // Registro de troca de fuso do RedTrack alterado: os dias já gravados precisam ser relidos com a regra nova.
  if (JSON.stringify(store.getSetting('redtrack.tz_changes') || []) !== changesBefore) { store.setSetting('redtrack.backfill_pending', true); sync.runJob('redtrack', { full: true }).catch(() => {}); }
  const tzChanged = panelTz.current() !== tzBefore;
  if (tzChanged) { sync.runJob('redtrack', { full: true }).catch(() => {}); sync.runJob('directads').catch(() => {}); }
  return { ok: true, timezone_changed: tzChanged };
});
router.post('/api/integrations/:name/test', async ({ params }) => {
  try {
    if (params.name === 'redtrack') return await redtrack.test();
    if (params.name === 'directads') return await directads.test();
    if (params.name === 'meta') return await meta.test();
    if (params.name === 'openai') return await require('./creative-studio').test();
    if (params.name === 'assemblyai') return await require('./transcribe').test();
    if (params.name === 'gethookd') return await require('./market-research').test();
    if (params.name === 'newsbreak') return await require('./integrations/newsbreak-spend').test();
    if (params.name === 'vturb') { const r = await vturb.test(); sync.runJob('vturb', { full: true }).catch(() => {}); return r; }
  } catch (e) { return { ok: false, message: redact(e.message) }; }
  throw new HttpError(404, 'Integração desconhecida.');
});

// ---- senha de acesso (opcional) -------------------------------------------------------------------------
const hashPassword = (pw, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
function checkPassword(pw) {
  const stored = store.getSecret('auth.password_hash');
  if (!stored) return true;
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(String(pw || ''), salt, 32);
  const real = Buffer.from(hash, 'hex');
  return test.length === real.length && crypto.timingSafeEqual(test, real);
}
router.post('/api/auth/password', ({ body }) => {
  if (store.getSecret('auth.password_hash') && !checkPassword(body.current)) throw new HttpError(403, 'Senha atual incorreta.');
  // Publicado na internet, a senha é a única proteção: não pode ser removida nem ser curta.
  if (!body.password && config.PUBLIC_HOST) throw new HttpError(400, 'O painel está publicado na internet e precisa de senha. Você pode trocá-la, mas não remover.');
  if (!body.password) { store.setSecret('auth.password_hash', ''); store.run('DELETE FROM sessions'); return { ok: true, enabled: false }; }
  const minLen = config.PUBLIC_HOST ? 10 : 6;
  if (String(body.password).length < minLen) throw new HttpError(400, `A senha precisa ter pelo menos ${minLen} caracteres.`);
  store.setSecret('auth.password_hash', hashPassword(String(body.password)));
  store.run('DELETE FROM sessions');
  return { ok: true, enabled: true, session: newSession() };
});
function newSession() {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  store.run('INSERT INTO sessions (token, created_at, expires_at) VALUES (?, ?, ?)', token, now.toISOString(), new Date(now.getTime() + 90 * 86400000).toISOString());
  return token;
}
function validSession(token) {
  if (!token) return false;
  const s = store.get('SELECT * FROM sessions WHERE token = ?', token);
  return !!s && s.expires_at > new Date().toISOString();
}
const loginAttempts = [];
router.post('/api/login', ({ body }) => {
  const now = Date.now();
  while (loginAttempts.length && now - loginAttempts[0] > 10 * 60 * 1000) loginAttempts.shift();
  if (loginAttempts.length >= 10) throw new HttpError(429, 'Muitas tentativas. Aguarde 10 minutos.');
  if (!checkPassword(body.password)) { loginAttempts.push(now); throw new HttpError(403, 'Senha incorreta.'); }
  return { ok: true, session: newSession() };
}, { public: true });
router.post('/api/logout', ({ cookies }) => { if (cookies.sid) store.run('DELETE FROM sessions WHERE token = ?', cookies.sid); return { ok: true, clear_session: true }; });

// ---- exportações ---------------------------------------------------------------------------------------------
router.get('/api/export', ({ query }) => {
  const r = rangeOf(query);
  const r2 = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);
  let rows; let name; let cols;
  if (query.what === 'conversions') {
    const view=require('./order-ledger').eventView(r.from,r.to);
    rows = store.all(`SELECT panel_order, ledger_source, conv_time, type, status, payout, offer, campaign, rt_campaign, rt_adgroup, rt_ad, placement, country, region, city, device, os, browser, clickid FROM ${view.sql} WHERE date >= ? AND date <= ? ORDER BY conv_time DESC,id`, ...view.params,r.from, r.to);
    name = 'conversoes';
  } else if (query.what === 'expenses') {
    rows = expenses.list().map((e) => ({ data: e.date, categoria: e.category, descricao: e.description, valor: e.amount, moeda: e.currency, recorrencia: e.recurrence, ate: e.recur_until || '', rateio: e.spread ? 'sim' : 'não', ativa: e.active ? 'sim' : 'não' }));
    name = 'despesas';
  } else if (query.what === 'daily') {
    rows = metrics.dailySeries(r.from, r.to, r.currency).map((d) => ({ data: d.date, gasto_ads: r2(d.spend), receita: r2(d.revenue), custo_redtrack: r2(d.rt_cost), lucro_bruto: r2(d.gross_profit), taxa_ads: r2(d.ad_fee), taxa_receita: r2(d.revenue_fee), despesas: r2(d.expenses), imposto: r2(d.tax), lucro_liquido: r2(d.net_profit), cliques: d.clicks, checkouts: d.ic, checkout_qualificado: d.payinfo, compras: d.purchases, cotacao_usd_brl: r2(d.fx) }));
    name = `diario_${r.currency}`;
  } else if (query.what === 'hwhub') {
    rows = store.all('SELECT order_number, status, type, date, paid_at, product, net, currency, clickid, utm_campaign, utm_content FROM hw_orders WHERE date >= ? AND date <= ? ORDER BY created_at DESC', r.from, r.to);
    name = 'pedidos_hw';
  } else {
    const dim = metrics.DIMS[query.dim] ? query.dim : 'meta_campaign';
    const b = metrics.breakdown({ ...r, dim, filters: filtersOf(query) });
    cols = ['nome', 'gasto', 'receita', 'lucro', 'roas', 'cliques', 'cpc', 'checkouts', 'checkout_qualificado', 'compras', 'cpa', 'conversao'];
    rows = b.rows.map((x) => ({ nome: x.label, gasto: r2(x.spend), custo_redtrack: r2(x.rt_cost), receita: r2(x.revenue), lucro: r2(x.profit), roas: r2(x.roas), cliques: x.clicks, cpc: r2(x.cpc), checkouts: x.ic, checkout_qualificado: x.payinfo, compras: x.purchases, cpa: r2(x.cpa), conversao: x.cr === null ? '' : Math.round(x.cr * 10000) / 100 }));
    name = `${dim}_${r.currency}`;
  }
  return { __raw: toCsv(rows, cols), headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}_${r.from}_${r.to}.csv"` } };
});
// Reinício: o Iniciar.bat sobe o painel de novo quando o processo sai com o código 75.
// Reinício pelo painel: o Iniciar.bat / iniciar.sh sobe o servidor de novo quando ele sai com o código 75.
router.post('/api/admin/restart', () => {
  if (process.env.CONTROLE_RESTART !== '1') throw new HttpError(409, 'Este painel não foi aberto pelo Iniciar — feche a janela dele e abra o Iniciar de novo para reiniciar.');
  setTimeout(() => process.exit(75), 400).unref();
  return { ok: true, restarting: true };
});
/**
 * Corrige o horário das conversões usando um backup do banco feito ANTES de uma troca de fuso na conta do RedTrack.
 * (Depois da troca o RedTrack devolve as conversões antigas com o rótulo do fuso novo; no backup elas estão com o
 * horário certo.) Só lê arquivos da pasta data/backups; nada além de conv_time/track_time/date é alterado.
 */
router.post('/api/admin/conversion-times-from-backup', ({ body }) => {
  const path = require('node:path');
  const name = path.basename(String(body.file || ''));
  if (!/^[\w.\- ]+\.db$/.test(name)) throw new HttpError(400, 'Informe o nome de um arquivo .db da pasta data/backups.');
  const file = path.join(config.DATA_DIR, 'backups', name);
  if (!fs.existsSync(file)) throw new HttpError(404, 'Backup não encontrado em data/backups.');
  const { DatabaseSync } = require('node:sqlite');
  const bk = new DatabaseSync(file, { readOnly: true });
  let rows;
  try { rows = bk.prepare('SELECT id, conv_time, track_time FROM rt_conversions').all(); } finally { bk.close(); }
  const tz = panelTz.current();
  const instant = (text) => { const t = String(text || ''); if (!/(Z|[+-]\d{2}:?\d{2})$/.test(t)) return null; const d = new Date(t); return Number.isNaN(d.getTime()) ? null : d; };
  let fixed = 0; let same = 0;
  store.tx(() => {
    for (const r of rows) {
      const at = instant(r.conv_time); if (!at) continue;
      const cur = store.get('SELECT conv_time FROM rt_conversions WHERE id = ?', r.id); if (!cur) continue;
      if (Math.abs(Date.parse(cur.conv_time) - at.getTime()) < 1000) { same++; continue; }
      const tracked = instant(r.track_time);
      store.run('UPDATE rt_conversions SET conv_time = ?, track_time = COALESCE(?, track_time), date = ? WHERE id = ?', at.toISOString(), tracked ? tracked.toISOString() : null, dateInTz(at, tz), r.id);
      fixed++;
    }
  });
  return { ok: true, in_backup: rows.length, fixed, already_right: same };
});
router.get('/api/backup', () => ({
  __raw: fs.readFileSync(config.DB_FILE),
  headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="controle-backup-${today()}.db"` },
}));

module.exports = { router, validSession, ownMcpToken, readJson, send };
