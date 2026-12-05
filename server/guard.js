'use strict';
// Gatilhos de segurança: depois de cada sincronização o painel confere três coisas e, conforme o modo de cada regra,
// só avisa no celular ou pausa no Meta (pelo DirectAds) e avisa.
//   1. Sem venda ........ campanha/conjunto ativo que já gastou o bastante para provar prejuízo (o "Cortar" de Decisões)
//   2. Prejuízo do dia .. o dia passou do limite de prejuízo definido
//   3. Tracking quebrado  cliques não chegam ao RedTrack, página não abre, checkout não registra ou as vendas pararam
// Travas: nada é avaliado com dados velhos; o gasto das últimas 2 h não conta contra a campanha (a venda ainda pode
// chegar); quem o gatilho pausou e você reativou fica intocado por 24 h; e pausas em massa pela regra 1 viram só aviso.
const store = require('./db');
const metrics = require('./metrics');
const insights = require('./insights');
const directads = require('./integrations/directads');
const hwhub = require('./integrations/hwhub');
const notify = require('./notify');
const panelTz = require('./timezone');
const { dateInTz, addDays, safeDiv, redact } = require('./util');

const MODES = { off: 'Desligado', alert: 'Só avisar', act: 'Pausar sozinho' };
const RULES = { nosale: 'Sem venda', dayloss: 'Prejuízo do dia', tracking: 'Tracking quebrado' };
const GRACE_MIN = 120;   // gasto das últimas 2 h ainda não teve tempo de virar venda (VSL longa + checkout)
const SNOOZE_H = 24;     // pausado pelo gatilho e reativado por você: o gatilho não mexe de novo por 24 h
const REALERT_H = 24;    // o mesmo aviso não se repete antes disso
const MIN = 60000; const HOUR = 3600000;

const money = (v) => `US$ ${Math.round(v || 0).toLocaleString('pt-BR')}`;
const dec = (v) => (v || 0).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const iso = (ms) => new Date(ms).toISOString();

function settings() {
  const s = store.allSettings();
  const mode = (k, d) => (Object.prototype.hasOwnProperty.call(MODES, s[k]) ? s[k] : d);
  const limit = Math.max(0, Number(s['guard.dayloss.limit']) || 0);
  return {
    enabled: s['guard.enabled'] !== false,
    nosale: { mode: mode('guard.nosale.mode', 'alert'), adsets: s['guard.nosale.adsets'] !== false },
    // sem limite definido a regra não tem como disparar: conta como desligada
    dayloss: { mode: limit > 0 ? mode('guard.dayloss.mode', 'off') : 'off', limit },
    tracking: { mode: mode('guard.tracking.mode', 'alert'), stall_sales: Math.min(20, Math.max(3, Number(s['guard.tracking.stall_sales']) || 5)) },
  };
}

/** Há quanto tempo cada plataforma foi lida com sucesso. Regra nenhuma roda em cima de dado velho. */
function freshness(now) {
  const interval = Math.max(5, Number(store.getSetting('sync.interval_minutes')) || 15);
  const limit = Math.max(40, interval * 2.5);
  const out = { limit_minutes: limit };
  for (const name of ['redtrack', 'directads', 'vturb']) {
    const r = store.get("SELECT MAX(finished_at) AS t FROM sync_log WHERE integration = ? AND status IN ('ok', 'partial')", name);
    const minutes = r && r.t ? Math.max(0, (now - Date.parse(r.t)) / MIN) : null;
    out[name] = { at: (r && r.t) || null, minutes, fresh: minutes !== null && minutes <= limit };
  }
  return out;
}

/** Vendas do H&W por campanha e por conjunto (pelo clique; sem clique, pelo nome da campanha): segunda opinião sobre o RedTrack. */
function hwSales(from, to, nameToId) {
  const byCampaign = new Map(); const byAdset = new Map();
  const add = (map, k, net) => { if (!k) return; const g = map.get(k) || { n: 0, net: 0 }; g.n += 1; g.net += net || 0; map.set(k, g); };
  for (const o of store.all(`SELECT o.utm_campaign, o.net, c.rt_campaign_id AS cid, c.rt_adgroup_id AS aid FROM hw_orders o LEFT JOIN rt_clicks c ON c.id = o.clickid AND o.clickid != ''
                             WHERE o.is_test = 0 AND o.status = 'PAID' AND o.date >= ? AND o.date <= ?`, from, to)) {
    add(byCampaign, o.cid || nameToId.get(String(o.utm_campaign || '').trim()), o.net);
    add(byAdset, o.aid, o.net);
  }
  return { byCampaign, byAdset };
}

/** Parte dos cliques de hoje que aconteceu depois de `sinceIso`, por campanha ou conjunto (para descontar o gasto recente). */
function recentShares(col, today, sinceIso) {
  const m = new Map();
  for (const r of store.all(`SELECT ${col} AS k, COUNT(*) AS n, SUM(CASE WHEN t >= ? THEN 1 ELSE 0 END) AS recent FROM rt_clicks WHERE date = ? GROUP BY k`, sinceIso, today)) if (r.k && r.n) m.set(String(r.k), r.recent / r.n);
  return m;
}

/** Tudo o que os gatilhos enxergam agora. Não altera nada: é o que a tela mostra em "se rodasse agora". */
function evaluate(now = Date.now()) {
  const cfg = settings();
  const tz = panelTz.current(); const today = dateInTz(new Date(now), tz); const from = addDays(today, -6);
  const fresh = freshness(now);
  const out = { at: iso(now), today, timezone: tz, fresh, findings: [], notes: [], day: null, active: 0 };

  const todayCamps = metrics.breakdown({ from: today, to: today, dim: 'meta_campaign' }).rows;
  const active = todayCamps.filter((r) => r.meta && r.meta.status === 'ACTIVE' && r.spend > 0 && r.rt_campaign_id && !String(r.rt_campaign_id).startsWith('none:'))
    .map((r) => ({ level: 'campaign', id: String(r.rt_campaign_id), name: r.label, account_id: r.meta.account_id, product: r.product, spend_today: r.spend, untracked: !!r.untracked }));
  const activeById = new Map(active.map((a) => [a.id, a]));
  out.active = active.length;

  // Prejuízo de hoje (aparece na tela mesmo com a regra desligada).
  const tot = metrics.breakdown({ from: today, to: today, dim: 'date' }).total;
  const hwDay = hwhub.dayTotals(today);
  const fee = insights.economics(1);
  const revenue = Math.max(tot.revenue || 0, hwDay.net || 0);
  const loss = fee.cost(tot.spend || 0) - revenue * fee.netPerSale;
  out.day = { spend: tot.spend || 0, revenue, loss, limit: cfg.dayloss.limit };

  if (store.getSetting('spend.source') === 'meta') {
    const official = require('./meta-spend').info(from, today);
    const activeAccounts = new Set(active.map(a => a.account_id));
    const missing = official.accounts.filter(a => activeAccounts.has(a.da_id) && (!a.complete || a.stale || a.error));
    const known = new Set(official.accounts.filter(a => a.complete && !a.stale && !a.error).map(a => a.da_id));
    if (missing.length || [...activeAccounts].some(id => !known.has(id))) {
      out.notes.push('Gastos oficiais Meta incompletos ou desatualizados nas contas ativas. Os gatilhos aguardam cobertura antes de avaliar ou agir.');
      return out;
    }
  }

  // Dados velhos: nada é julgado (gasto novo com venda velha pareceria prejuízo). Se durar, vira aviso.
  if (!fresh.redtrack.fresh || !fresh.directads.fresh) {
    const stale = ['redtrack', 'directads'].filter((k) => !fresh[k].fresh);
    const label = stale.map((k) => (k === 'redtrack' ? 'RedTrack' : 'DirectAds')).join(' e ');
    const worst = Math.max(...stale.map((k) => (fresh[k].minutes === null ? 1e6 : fresh[k].minutes)));
    out.notes.push(`Sem leitura recente de ${label}: os gatilhos esperam a próxima sincronização para avaliar.`);
    if (worst >= 90 && active.length) {
      out.findings.push({ rule: 'tracking', kind: 'blind', key: 'tracking|blind', title: `O painel está sem ler ${label}`,
        detail: `A última leitura boa foi há ${worst >= 1e5 ? 'muito tempo' : `${Math.round(worst)} min`}. Enquanto isso os gatilhos não conseguem avaliar nada — veja a tela Sincronização.`, targets: [], numbers: { minutes: worst >= 1e5 ? null : Math.round(worst) } });
    }
    return out;
  }

  const sinceGrace = iso(now - GRACE_MIN * MIN);
  const shareCamp = recentShares('rt_campaign_id', today, sinceGrace);

  // ---- 1. sem venda ----
  if (cfg.nosale.mode !== 'off') {
    const flagged = new Set();
    for (const product of [...new Set(active.map((a) => a.product))]) {
      const filters = product ? { product } : {};
      const ref = metrics.breakdown({ from: addDays(today, -29), to: today, dim: 'date', filters }).total;
      if (!ref.purchases) { out.notes.push(`${product || 'Produto sem nome'}: ainda sem nenhuma venda registrada — sem o valor da comissão não há como julgar as campanhas dele.`); continue; }
      const eco = insights.economics(ref.revenue / ref.purchases);
      const rows = metrics.breakdown({ from, to: today, dim: 'meta_campaign', filters }).rows;
      const hw = hwSales(from, today, new Map(rows.map((r) => [String(r.label).trim(), String(r.rt_campaign_id)])));
      for (const r of rows) {
        const a = activeById.get(String(r.rt_campaign_id));
        if (!a || r.untracked) continue; // sem tracking não há como atribuir venda: isso é assunto da regra 3
        const h = hw.byCampaign.get(a.id);
        const purchases = Math.max(r.purchases || 0, h ? h.n : 0); const rev = Math.max(r.revenue || 0, h ? h.net : 0);
        const recent = a.spend_today * (shareCamp.get(a.id) || 0);
        const j = insights.judge({ spend: Math.max(0, r.spend - recent), purchases, revenue: rev }, eco);
        if (j.verdict !== 'cortar') continue;
        flagged.add(a.id);
        out.findings.push({ rule: 'nosale', kind: 'campaign', key: `nosale|campaign|${a.id}`, title: `${r.label}: ${money(r.spend)} gastos, ${purchases} venda(s)`,
          detail: `Em 7 dias gastou ${money(r.spend)} e vendeu ${purchases} — para empatar precisava de ${dec(j.need)}. A chance de ser só azar é de ${Math.max(1, Math.round(j.p_low * 100))}%. (O gasto das últimas 2 h não entrou na conta.)`,
          targets: [a], numbers: { spend: r.spend, purchases, need: j.need, p_low: j.p_low, spend_today: a.spend_today } });
      }
      if (!cfg.nosale.adsets) continue;
      const sets = new Map(store.all("SELECT id, status, account_id, campaign_id FROM da_adsets").map((x) => [x.id, x]));
      if (!sets.size) continue;
      const shareSet = recentShares('rt_adgroup_id', today, sinceGrace);
      const todaySets = new Map(metrics.breakdown({ from: today, to: today, dim: 'adset', filters }).rows.map((r) => [String(r.key), r.spend]));
      for (const r of metrics.breakdown({ from, to: today, dim: 'adset', filters }).rows) {
        const id = String(r.key || ''); const s = sets.get(id); const camp = activeById.get(String(r.rt_campaign_id || ''));
        const spentToday = todaySets.get(id) || 0;
        if (!s || s.status !== 'ACTIVE' || !camp || flagged.has(camp.id) || !(spentToday > 0)) continue;
        const h = hw.byAdset.get(id);
        const purchases = Math.max(r.purchases || 0, h ? h.n : 0); const rev = Math.max(r.revenue || 0, h ? h.net : 0);
        const j = insights.judge({ spend: Math.max(0, r.spend - spentToday * (shareSet.get(id) || 0)), purchases, revenue: rev }, eco);
        if (j.verdict !== 'cortar') continue;
        out.findings.push({ rule: 'nosale', kind: 'adset', key: `nosale|adset|${id}`, title: `Conjunto ${r.label}: ${money(r.spend)} gastos, ${purchases} venda(s)`,
          detail: `Na campanha ${camp.name}. Em 7 dias gastou ${money(r.spend)} e vendeu ${purchases} — para empatar precisava de ${dec(j.need)}.`,
          targets: [{ level: 'adset', id, name: r.label, account_id: s.account_id || camp.account_id, campaign_id: camp.id, campaign_name: camp.name, spend_today: spentToday }],
          numbers: { spend: r.spend, purchases, need: j.need, p_low: j.p_low, spend_today: spentToday } });
      }
    }
  }

  // ---- 2. prejuízo do dia ----
  if (cfg.dayloss.mode !== 'off' && cfg.dayloss.limit > 0 && loss >= cfg.dayloss.limit) {
    out.findings.push({ rule: 'dayloss', kind: 'dayloss', key: `dayloss|${today}`, title: `Prejuízo de hoje passou de ${money(cfg.dayloss.limit)}`,
      detail: `Hoje: ${money(tot.spend)} gastos e ${money(revenue)} de comissão — prejuízo de ${money(loss)}, acima do limite de ${money(cfg.dayloss.limit)}.`,
      targets: active, numbers: { spend: tot.spend, revenue, loss, limit: cfg.dayloss.limit } });
  }

  // ---- 3. tracking quebrado ----
  if (cfg.tracking.mode !== 'off' && active.length) {
    const hasLog = !!store.get('SELECT 1 AS x FROM rt_clicks WHERE date >= ? LIMIT 1', addDays(today, -1));
    const clicksFresh = hasLog && fresh.vturb.fresh; // o registro de cliques é lido junto com o VTurb
    // (a) o Meta conta cliques, mas eles não chegam ao RedTrack
    if (clicksFresh) {
      const cur = sample(today);
      const prev = store.get('SELECT * FROM guard_samples WHERE date = ? AND at <= ? AND at >= ? ORDER BY at DESC LIMIT 1', today, iso(now - 45 * MIN), iso(now - 150 * MIN));
      if (prev) {
        const dMeta = cur.meta_clicks - prev.meta_clicks; const dRt = cur.rt_clicks - prev.rt_clicks; const mins = Math.round((now - Date.parse(prev.at)) / MIN);
        if (dMeta >= 60 && dRt < dMeta * 0.3) {
          out.findings.push({ rule: 'tracking', kind: 'tracker', key: 'tracking|tracker', title: 'Os cliques do Meta não estão chegando ao RedTrack',
            detail: `Nos últimos ${mins} min o Meta contou ${dMeta} cliques e o RedTrack registrou ${Math.max(0, dRt)}. O link de tracking ou o domínio de redirecionamento pode estar fora do ar: você paga o clique e ele se perde.`,
            targets: active, numbers: { meta_clicks: dMeta, rt_clicks: Math.max(0, dRt), minutes: mins } });
        }
      }
      // (b) a página da VSL não abre: os cliques chegam ao RedTrack, mas quase ninguém aparece no VTurb
      const feeding = store.all('SELECT DISTINCT c.rt_campaign_id AS id FROM vt_clicks v JOIN rt_clicks c ON c.id = v.clickid WHERE v.date >= ? AND c.rt_campaign_id != \'\'', addDays(today, -2)).map((r) => String(r.id));
      const vslTargets = active.filter((a) => feeding.includes(a.id));
      if (feeding.length) {
        const marks = feeding.map(() => '?').join(',');
        const w = store.get(`SELECT COUNT(*) AS n, SUM(CASE WHEN EXISTS (SELECT 1 FROM vt_clicks v WHERE v.clickid = c.id) THEN 1 ELSE 0 END) AS m FROM rt_clicks c WHERE c.t >= ? AND c.t < ? AND c.rt_campaign_id IN (${marks})`, iso(now - 75 * MIN), iso(now - 15 * MIN), ...feeding);
        if (w && w.n >= 40 && (w.m || 0) / w.n < 0.3) {
          out.findings.push({ rule: 'tracking', kind: 'page', key: 'tracking|page', title: 'A página da VSL não está abrindo',
            detail: `Na última hora o RedTrack mandou ${w.n} cliques para a página e o VTurb só viu ${w.m || 0} (${Math.round(((w.m || 0) / w.n) * 100)}%; o normal passa de 80%). Abra a página no celular agora: pode estar fora do ar, lenta demais ou com o vídeo quebrado.`,
            targets: vslTargets, numbers: { clicks: w.n, visits: w.m || 0 } });
        }
        // (c) o botão é clicado, mas nenhum checkout é registrado
        const icType = (store.getSetting('redtrack.conversion_types') || {})[store.getSetting('redtrack.ic_type')] || 'InitiateCheckout';
        const clickers = store.get('SELECT COUNT(DISTINCT c.id) AS n FROM rt_clicks c JOIN vt_clicks v ON v.clickid = c.id WHERE v.clicked > 0 AND c.t >= ? AND c.t < ?', iso(now - 6 * HOUR), iso(now - 45 * MIN)).n || 0;
        const conv = store.get('SELECT COUNT(*) AS n FROM rt_conversions WHERE conv_time >= ? AND (type = ? OR is_purchase = 1)', iso(now - 6 * HOUR), icType).n || 0;
        const hwRecent = store.get("SELECT COUNT(*) AS n FROM hw_orders WHERE is_test = 0 AND status = 'PAID' AND paid_at >= ?", iso(now - 6 * HOUR)).n || 0;
        if (clickers >= 12 && conv === 0 && hwRecent === 0) {
          out.findings.push({ rule: 'tracking', kind: 'checkout', key: 'tracking|checkout', title: 'Clicam no botão, mas nenhum checkout é registrado',
            detail: `Nas últimas 6 h, ${clickers} pessoas clicaram no botão da VSL e nenhum início de checkout nem venda apareceu. O link do botão ou o checkout pode estar quebrado. Faça um teste de compra agora.`,
            targets: vslTargets, numbers: { clickers, checkouts: 0 } });
        }
      }
    }
    // (d) as vendas pararam: gasto de várias vendas desde a última venda, em toda a operação
    if (hasLog) {
      const hwLast = (store.get("SELECT MAX(paid_at) AS t FROM hw_orders WHERE is_test = 0 AND status = 'PAID'") || {}).t;
      const rtLast = (store.get('SELECT MAX(conv_time) AS t FROM rt_conversions WHERE is_purchase = 1') || {}).t;
      const last = Math.max(Date.parse(hwLast || '') || 0, Date.parse(rtLast || '') || 0);
      const ref = metrics.breakdown({ from: addDays(today, -29), to: today, dim: 'date' });
      if (last && ref.total.purchases >= 10) {
        const eco = insights.economics(ref.total.revenue / ref.total.purchases);
        const d0 = [dateInTz(new Date(last), tz), addDays(today, -3)].sort().pop(); // no máximo 3 dias para trás
        const spendByDay = new Map(ref.rows.map((r) => [r.key, r.spend]));
        const share = new Map(store.all('SELECT date, COUNT(*) AS n, SUM(CASE WHEN t > ? THEN 1 ELSE 0 END) AS after FROM rt_clicks WHERE date >= ? GROUP BY date', iso(last), d0).map((r) => [r.date, r.n ? r.after / r.n : 0]));
        let since = 0;
        for (let d = d0; d <= today; d = addDays(d, 1)) since += (spendByDay.get(d) || 0) * (share.has(d) ? share.get(d) : (d > dateInTz(new Date(last), tz) ? 1 : 0));
        // o gasto das últimas 2 h ainda pode virar venda
        const todayAll = store.get('SELECT COUNT(*) AS n, SUM(CASE WHEN t >= ? THEN 1 ELSE 0 END) AS recent FROM rt_clicks WHERE date = ?', sinceGrace, today);
        since = Math.max(0, since - (tot.spend || 0) * (todayAll && todayAll.n ? todayAll.recent / todayAll.n : 0));
        const need = safeDiv(eco.cost(since), eco.netPerSale) || 0;
        const hours = (now - last) / HOUR;
        out.stall = { since_spend: since, need, hours, limit: cfg.tracking.stall_sales };
        if (need >= cfg.tracking.stall_sales) {
          out.findings.push({ rule: 'tracking', kind: 'stall', key: 'tracking|stall', title: `Nenhuma venda há ${dec(hours)} h, com ${money(since)} gastos`,
            detail: `Desde a última venda (há ${dec(hours)} h) foram gastos ${money(since)}, o equivalente a ${dec(need)} vendas, e nada entrou — nem no RedTrack nem no H&W. No ritmo normal isso quase nunca acontece: confira a oferta no H&W, o checkout e a página.`,
            targets: active, numbers: { spend: since, need, hours } });
        }
      }
    }
  }
  return out;
}

/** Foto do dia até agora: gasto, cliques contados pelo Meta e cliques registrados no RedTrack. */
function sample(today) {
  const da = store.get('SELECT COALESCE(SUM(spend), 0) AS spend, COALESCE(SUM(link_clicks), 0) AS clicks FROM da_campaign_daily WHERE date = ?', today);
  const rt = store.get('SELECT COUNT(*) AS n FROM rt_clicks WHERE date = ?', today);
  return { spend: da.spend || 0, meta_clicks: da.clicks || 0, rt_clicks: rt.n || 0 };
}

// ---- ação -------------------------------------------------------------------------------------------
/** Pausa (ou reativa) alvos no Meta pelo DirectAds. Devolve, para cada alvo, se deu certo. */
async function setStatus(targets, action) {
  const results = [];
  const groups = new Map();
  for (const t of targets) {
    const k = t.level === 'adset' ? `adset|${t.account_id}|${t.campaign_id || ''}` : `campaign|${t.account_id}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  for (const [k, list] of groups) {
    const [level, accountId, campaignId] = k.split('|');
    for (let i = 0; i < list.length; i += 50) {
      const part = list.slice(i, i + 50);
      try {
        if (!accountId || accountId === 'undefined' || accountId === 'null') throw new Error('conta de anúncio desconhecida');
        if (level === 'adset') await directads.setAdsetStatus(accountId, campaignId, part.map((t) => t.id), action);
        else await directads.setCampaignStatus(accountId, part.map((t) => t.id), action);
        for (const t of part) results.push({ target: t, ok: true });
      } catch (e) {
        // lote recusado em parte: quem o Meta aceitou conta como feito; os demais levam o motivo de cada um
        const failed = e && e.failed instanceof Map ? e.failed : null;
        for (const t of part) {
          if (failed && !failed.has(String(t.id))) results.push({ target: t, ok: true });
          else results.push({ target: t, ok: false, error: redact((failed && failed.get(String(t.id))) || e.message || String(e)).slice(0, 400) });
        }
      }
    }
  }
  return results;
}

function log(f, mode, result, t = null, error = null, at = iso(Date.now())) {
  store.run(`INSERT INTO guard_log (at, rule, kind, mode, title, detail, level, target_id, target_name, account_id, campaign_id, result, error, numbers)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, at, f.rule, f.kind, mode, f.title, f.detail, t ? t.level : null, t ? t.id : null, t ? t.name : null,
  t ? t.account_id || null : null, t ? t.campaign_id || null : null, result, error, JSON.stringify(f.numbers || {}));
}

/** Pausado pelo gatilho nas últimas 24 h e ativo de novo: você reativou — o gatilho respeita. */
function snoozed(id, now) {
  return !!store.get("SELECT 1 AS x FROM guard_log WHERE target_id = ? AND result = 'paused' AND at >= ? LIMIT 1", id, iso(now - SNOOZE_H * HOUR));
}

let busy = false;
/** Avalia e age conforme o modo de cada regra. Chamado depois de cada sincronização. */
async function run({ now = Date.now() } = {}) {
  const cfg = settings();
  if (!cfg.enabled) return { skipped: true, reason: 'Gatilhos desligados.' };
  if (busy) return { skipped: true, reason: 'Já há uma avaliação em andamento.' };
  busy = true;
  try {
    const ev = evaluate(now);
    const nowIso = iso(now);
    // amostra do dia (para a regra "cliques não chegam ao RedTrack")
    if (ev.fresh.redtrack.fresh && ev.fresh.directads.fresh) {
      const s = sample(ev.today);
      store.run('INSERT OR REPLACE INTO guard_samples (at, date, spend, meta_clicks, rt_clicks) VALUES (?, ?, ?, ?, ?)', nowIso, ev.today, s.spend, s.meta_clicks, s.rt_clicks);
      store.run('DELETE FROM guard_samples WHERE at < ?', iso(now - 72 * HOUR));
    }
    // Trava contra pausa em massa pela regra 1: metade ou mais das campanhas ativas "provando prejuízo" de uma vez
    // é mais provável ser dado errado (tracking, sincronização) do que realidade.
    const nosaleCamps = ev.findings.filter((f) => f.rule === 'nosale' && f.kind === 'campaign').length;
    const massive = nosaleCamps >= 4 && nosaleCamps > ev.active * 0.5;
    const paused = []; const alerted = []; const failed = [];
    for (const f of ev.findings) {
      const mode = cfg[f.rule].mode;
      if (mode === 'off') continue;
      const st = store.get('SELECT * FROM guard_state WHERE key = ?', f.key);
      const continuous = st && st.last_at && now - Date.parse(st.last_at) <= 45 * MIN; // já estava assim na avaliação anterior
      const firstAt = continuous ? st.first_at : nowIso;
      const targets = f.targets.filter((t) => !snoozed(t.id, now));
      let act = mode === 'act' && targets.length > 0;
      let why = '';
      // Regra 3 só age se o problema se confirmar em duas avaliações seguidas (protege contra atraso das plataformas).
      if (act && f.rule === 'tracking' && !(continuous && now - Date.parse(firstAt) >= 8 * MIN)) { act = false; why = 'Vou confirmar na próxima avaliação antes de pausar.'; }
      if (act && f.rule === 'nosale' && massive) { act = false; why = `${nosaleCamps} campanhas apontadas de uma vez: não pausei nada sozinho, confira os dados antes.`; }
      // Uma tentativa de pausa que falhou só se repete depois de 1 h.
      if (act && st && st.acted_at && now - Date.parse(st.acted_at) < HOUR) act = false;
      let alertedAt = st ? st.alerted_at : null; let actedAt = st ? st.acted_at : null;
      if (act) {
        actedAt = nowIso;
        const results = await setStatus(targets, 'pause');
        for (const r of results) {
          log(f, 'act', r.ok ? 'paused' : 'failed', r.target, r.ok ? null : r.error, nowIso);
          (r.ok ? paused : failed).push({ f, t: r.target, error: r.error });
        }
      } else if ((targets.length || !f.targets.length) && (!alertedAt || now - Date.parse(alertedAt) >= REALERT_H * HOUR)) {
        alertedAt = nowIso;
        log({ ...f, detail: why ? `${f.detail} ${why}` : f.detail }, mode, 'alerted', f.targets.length === 1 ? f.targets[0] : null, null, nowIso);
        alerted.push({ f, why });
      }
      store.run('INSERT OR REPLACE INTO guard_state (key, first_at, last_at, alerted_at, acted_at) VALUES (?, ?, ?, ?, ?)', f.key, firstAt, nowIso, alertedAt, actedAt);
    }
    store.run('DELETE FROM guard_state WHERE last_at < ?', iso(now - 72 * HOUR));
    store.run('DELETE FROM guard_log WHERE id <= (SELECT MAX(id) FROM guard_log) - 2000');

    // ---- aviso no celular: um por avaliação, resumindo ----
    const sends = [];
    if (paused.length) {
      const camps = paused.filter((p) => p.t.level === 'campaign').length; const sets = paused.length - camps;
      const what = [camps ? `${camps} campanha${camps > 1 ? 's' : ''}` : null, sets ? `${sets} conjunto${sets > 1 ? 's' : ''}` : null].filter(Boolean).join(' e ');
      const first = paused[0].f;
      const end = sets === 0 ? (camps > 1 ? 'as' : 'a') : (paused.length > 1 ? 'os' : 'o');
      sends.push({ title: `Gatilho: ${what} pausad${end}`, body: `${first.title}${new Set(paused.map((p) => p.f.key)).size > 1 ? ' — e mais. Veja em Gatilhos.' : '. Para desfazer, abra Gatilhos.'}` });
    }
    if (failed.length) sends.push({ title: 'Gatilho: não consegui pausar', body: `${failed[0].f.title}. Motivo: ${failed[0].error}`.slice(0, 300) });
    if (alerted.length) {
      const first = alerted[0];
      sends.push({ title: `Gatilho (aviso): ${RULES[first.f.rule]}`, body: `${first.f.title}${alerted.length > 1 ? ` — e mais ${alerted.length - 1} aviso(s)` : ''}.${first.why ? ` ${first.why}` : ''}`.slice(0, 300) });
    }
    for (const m of sends) { try { await notify.deliver('guard', { ...m, url: '/#/gatilhos', tag: `gatilho-${now}-${sends.indexOf(m)}` }); } catch (e) { console.error(`[gatilhos] aviso não enviado: ${e.message}`); } }

    const summary = { at: nowIso, findings: ev.findings.length, paused: paused.length, failed: failed.length, alerted: alerted.length, notes: ev.notes };
    store.snapshot('guard.last_run', summary);
    return summary;
  } finally { busy = false; }
}

/** Reativa o que o gatilho pausou (linhas do histórico). */
async function reactivate(ids) {
  const rows = ids.map((id) => store.get("SELECT * FROM guard_log WHERE id = ? AND result = 'paused' AND undone_at IS NULL", Number(id))).filter(Boolean);
  if (!rows.length) return { ok: 0, failed: 0, results: [] };
  const targets = rows.map((r) => ({ level: r.level, id: r.target_id, name: r.target_name, account_id: r.account_id, campaign_id: r.campaign_id, log_id: r.id }));
  const results = await setStatus(targets, 'activate');
  const nowIso = iso(Date.now());
  for (const r of results) if (r.ok) store.run("UPDATE guard_log SET undone_at = ? WHERE target_id = ? AND result = 'paused' AND undone_at IS NULL", nowIso, r.target.id);
  return { ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results: results.map((r) => ({ id: r.target.id, name: r.target.name, ok: r.ok, error: r.error || null })) };
}

/** Tudo o que a tela Gatilhos mostra. */
function status() {
  const cfg = settings(); const now = Date.now();
  let preview;
  try { preview = evaluate(now); } catch (e) { preview = { at: iso(now), findings: [], notes: [`Não consegui avaliar agora: ${redact(e.message)}`], fresh: freshness(now), day: null, active: 0 }; }
  for (const f of preview.findings) {
    const mode = cfg[f.rule].mode;
    const targets = f.targets.filter((t) => !snoozed(t.id, now));
    f.snoozed = f.targets.length - targets.length;
    f.would = !cfg.enabled || mode === 'off' ? 'nada' : mode === 'act' && targets.length ? 'pausar' : 'avisar';
    f.targets = f.targets.slice(0, 60).map((t) => ({ level: t.level, id: t.id, name: t.name, campaign_name: t.campaign_name || null, spend_today: t.spend_today || 0 }));
  }
  const rawModes = { nosale: store.getSetting('guard.nosale.mode'), dayloss: store.getSetting('guard.dayloss.mode'), tracking: store.getSetting('guard.tracking.mode') };
  // A régua em números, para a tela explicar quando cada regra dispara.
  let hint = null;
  try {
    const today = dateInTz(new Date(now), panelTz.current());
    const ref = metrics.breakdown({ from: addDays(today, -29), to: today, dim: 'date' }).total;
    if (ref.purchases) {
      const eco = insights.economics(ref.revenue / ref.purchases);
      const cut = (k) => (insights.lambdaForCut(k, eco.conf) * eco.netPerSale) / (1 + eco.adFee);
      hint = { payout: eco.payout, breakeven_cpa: eco.breakeven_cpa, cut_0: cut(0), cut_1: cut(1), cut_2: cut(2), stall_spend: (cfg.tracking.stall_sales * eco.netPerSale) / (1 + eco.adFee) };
    }
  } catch { hint = null; }
  return {
    hint,
    config: { ...cfg, dayloss: { ...cfg.dayloss, chosen_mode: rawModes.dayloss } }, modes: MODES, rules: RULES, preview,
    last_run: (store.snapshot('guard.last_run') || {}).value || null,
    log: store.all('SELECT * FROM guard_log ORDER BY id DESC LIMIT 150').map((r) => { let numbers = {}; try { numbers = JSON.parse(r.numbers || '{}'); } catch { /* */ } return { ...r, numbers }; }),
    constants: { grace_minutes: GRACE_MIN, snooze_hours: SNOOZE_H },
  };
}

module.exports = { run, evaluate, status, reactivate, settings, MODES, RULES };
