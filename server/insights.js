'use strict';
// Decisões: lê os números do painel e diz, com a conta na mão, o que escalar, o que manter e o que cortar.
//
// A régua é uma só e é honesta com a estatística: cada venda paga um valor conhecido (a comissão). Com o gasto de
// uma campanha dá para saber quantas vendas ela PRECISARIA ter feito para empatar. Comparando com as vendas que
// ela fez, calculamos a chance de aquele resultado ser só sorte (ou azar) de uma campanha que na verdade empata
// (distribuição de Poisson). Só há veredito quando essa chance é pequena; o resto fica como "ainda não dá para dizer".
const store = require('./db');
const metrics = require('./metrics');
const vsl = require('./vsl');
const panelTz = require('./timezone');
const redtrack = require('./integrations/redtrack');
const { dateInTz, addDays, safeDiv } = require('./util');

// ---- estatística ---------------------------------------------------------------------------------
/** P(X <= k) para X ~ Poisson(lambda). */
function poissonCdf(k, lambda) {
  if (k < 0) return 0;
  if (!(lambda > 0)) return 1;
  if (lambda > 400) { // aproximação normal (com correção de continuidade) para volumes grandes
    const z = (k + 0.5 - lambda) / Math.sqrt(lambda);
    return 0.5 * (1 + erf(z / Math.SQRT2));
  }
  let term = Math.exp(-lambda); let sum = term;
  for (let i = 1; i <= k; i++) { term *= lambda / i; sum += term; }
  return Math.min(1, sum);
}
function erf(x) { // Abramowitz-Stegun 7.1.26
  const s = x < 0 ? -1 : 1; const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a));
}
/** Quantas "vendas necessárias para empatar" fazem k vendas virarem prejuízo comprovado (P(X<=k) = conf). */
function lambdaForCut(k, conf) {
  let lo = 0; let hi = Math.max(10, k * 4 + 20);
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (poissonCdf(k, mid) > conf) lo = mid; else hi = mid; }
  return hi;
}

// ---- economia da oferta ----------------------------------------------------------------------------
function economics(payout) {
  const s = store.allSettings();
  const adFee = (Number(s['fees.ad_spend_pct']) || 0) / 100;
  const revFee = (Number(s['fees.revenue_pct']) || 0) / 100;
  const taxRev = s['fees.tax_base'] === 'revenue' ? (Number(s['fees.tax_pct']) || 0) / 100 : 0;
  const netPerSale = payout * Math.max(0.01, 1 - revFee - taxRev);
  return {
    payout, netPerSale, adFee,
    cost: (spend) => spend * (1 + adFee),
    breakeven_cpa: netPerSale / (1 + adFee),
    target_roas: Math.max(1, Number(s['decisions.target_roas']) || 1.3),
    conf: Math.min(0.3, Math.max(0.01, Number(s['decisions.confidence']) || 0.1)),
  };
}

const LABEL = {
  escalar: 'Escalar', lucrativo: 'Manter (lucro)', promissor: 'Promissor', empate: 'No zero a zero', observar: 'Observar',
  atencao: 'Atenção', cortar: 'Cortar', novo: 'Pouco gasto',
};

/** O veredito de uma linha (campanha, criativo, conta, hora, país…). */
function judge(row, eco) {
  const spend = row.spend || 0; const k = row.purchases || 0; const revenue = row.revenue || 0;
  const need = eco.netPerSale > 0 ? eco.cost(spend) / eco.netPerSale : 0; // vendas para empatar
  const pLow = poissonCdf(k, need);          // chance de vender tão pouco (ou menos) se a linha só empatasse
  const pHigh = 1 - poissonCdf(k - 1, need); // chance de vender tanto (ou mais) se a linha só empatasse
  const roas = safeDiv(revenue, spend);
  let verdict;
  if (spend < eco.breakeven_cpa * 0.5) verdict = 'novo';
  else if (pLow <= eco.conf) verdict = 'cortar';
  else if (pHigh <= eco.conf && k >= 3) verdict = roas >= eco.target_roas ? 'escalar' : 'lucrativo';
  else if (need >= 6) verdict = 'empate';
  else if (roas !== null && roas >= eco.target_roas && k >= 2) verdict = 'promissor';
  else if (roas !== null && roas < 1 && pLow <= 0.3) verdict = 'atencao';
  else verdict = 'observar';
  const out = { verdict, verdict_label: LABEL[verdict], need, p_low: pLow, p_high: pHigh, roas, cpa: safeDiv(spend, k), profit: revenue - spend };
  // Para quem ainda não foi cortado: quanto mais pode gastar sem vender antes de o prejuízo ficar comprovado.
  if (verdict !== 'cortar' && verdict !== 'escalar' && verdict !== 'lucrativo') {
    const cutSpend = (lambdaForCut(k, eco.conf) * eco.netPerSale) / (1 + eco.adFee);
    out.cut_after = Math.max(0, cutSpend - spend);
  }
  return out;
}
const pick = (r) => ({ label: r.label, spend: r.spend, revenue: r.revenue, purchases: r.purchases, clicks: r.clicks, ic: r.ic, lp_clicks: r.lp_clicks });
const money = (v) => `US$ ${Math.round(v).toLocaleString('pt-BR')}`;
/** "US$ 100" ou "US$ 90 a US$ 100" quando os conjuntos da campanha têm lances diferentes. */
const bidTxt = (c) => (c.bid_min && c.bid_max && c.bid_min !== c.bid_max ? `${money(c.bid_min)} a ${money(c.bid_max)}` : money(c.bid_max || c.bid_min || 0));
const pctTxt = (p) => (p < 0.01 ? 'menos de 1%' : `${Math.round(p * 100)}%`);
const x2 = (v) => (v === null || v === undefined ? '—' : `${v.toFixed(2).replace('.', ',')}x`);

function whyText(j, r, eco) {
  const need = j.need.toFixed(1).replace('.', ',');
  const base = `${money(r.spend)} gastos, ${r.purchases} venda(s) — para empatar precisava de ${need}`;
  if (j.verdict === 'cortar') return `${base}. Se só empatasse, a chance de ter vendido tão pouco seria de ${pctTxt(j.p_low)}: é prejuízo, não azar.`;
  if (j.verdict === 'escalar') return `${base}. ROAS ${x2(j.roas)}, CPA ${money(j.cpa)} (empate em ${money(eco.breakeven_cpa)}). A chance de isso ser sorte é de ${pctTxt(j.p_high)}.`;
  if (j.verdict === 'lucrativo') return `${base}. Dá lucro de forma consistente (ROAS ${x2(j.roas)}), mas abaixo da meta de ${x2(eco.target_roas)}.`;
  if (j.verdict === 'empate') return `${base}. Já gastou bastante e continua perto do zero a zero (ROAS ${x2(j.roas)}): não paga a escala.`;
  if (j.verdict === 'promissor') return `${base}. ROAS ${x2(j.roas)}, mas com poucas vendas ainda pode ser sorte (${pctTxt(j.p_high)}).`;
  if (j.verdict === 'atencao') return `${base}. No prejuízo (ROAS ${x2(j.roas)}); se gastar mais ${money(j.cut_after)} sem vender, corte.`;
  if (j.verdict === 'novo') return `${money(r.spend)} gastos: pouco para julgar (uma venda custa até ${money(eco.breakeven_cpa)} para empatar).`;
  return `${base}. Ainda não dá para dizer se é bom ou ruim${j.cut_after !== undefined ? `; se gastar mais ${money(j.cut_after)} sem vender, corte` : ''}.`;
}

// ---- análise ---------------------------------------------------------------------------------------
async function exploreSafe(from, to, group, filters) {
  try {
    const res = await Promise.race([require('./explore').explore({ from, to, group: [group], filters }), new Promise((_, rej) => setTimeout(() => rej(new Error('tempo')), 25000).unref())]);
    return res.rows.map((r) => ({ label: r[group] === '' || r[group] === undefined ? '(vazio)' : String(r[group]), clicks: r.clicks, purchases: r.purchases, revenue: r.revenue, cost: r.cost, ic: r.ic }));
  } catch { return null; }
}

async function decisions({ product: wanted, days: wantedDays, cuts: withCuts = true } = {}) {
  const tz = panelTz.current();
  const today = dateInTz(new Date(), tz);
  const days = [3, 7, 14, 30].includes(Number(wantedDays)) ? Number(wantedDays) : 7;
  const from = addDays(today, -(days - 1)); const to = today;

  // Produto em análise: o pedido, ou o que mais gastou no período.
  const products = metrics.breakdown({ from: addDays(today, -29), to, dim: 'product' }).rows.filter((r) => r.spend > 0 || r.purchases > 0);
  const inWindow = metrics.breakdown({ from, to, dim: 'product' }).rows;
  const product = (wanted && products.find((p) => p.label === wanted) ? wanted : null) || (inWindow.slice().sort((a, b) => b.spend - a.spend)[0] || {}).label || (products[0] || {}).label || '';
  const filters = product ? { product } : {};
  const base = { product, products: products.map((p) => p.label), days, from, to, today, timezone: tz };
  const ref = metrics.breakdown({ from: addDays(today, -29), to, dim: 'date', filters }).total;
  if (!ref.purchases) return { ...base, ready: false, reason: ref.spend > 0 ? 'Este produto ainda não teve nenhuma venda registrada: sem o valor da comissão não há como calcular o ponto de empate.' : 'Sem gasto nem vendas nos últimos 30 dias.' };
  const eco = economics(ref.revenue / ref.purchases);

  const daily = metrics.breakdown({ from: addDays(today, -Math.max(days, 7) + 1), to, dim: 'date', filters }).rows;
  const total = metrics.breakdown({ from, to, dim: 'date', filters }).total;
  const recent = { from: addDays(today, -1), to }; // hoje + ontem: o que está rodando agora
  const actions = [];
  const add = (a) => actions.push(a);

  // ---- criativos (somando todas as campanhas em que rodam) ----
  const liveCreatives = new Map(metrics.breakdown({ ...recent, dim: 'creative', filters }).rows.map((r) => [r.label, r.spend]));
  const creatives = metrics.breakdown({ from, to, dim: 'creative', filters }).rows.filter((r) => r.spend > 0 || r.purchases > 0).map((r) => {
    const j = judge(r, eco);
    return { ...pick(r), ...j, running: (liveCreatives.get(r.label) || 0) > 0, spend_recent: liveCreatives.get(r.label) || 0, why: whyText(j, r, eco) };
  });

  // ---- campanhas ----
  const todayRows = new Map(metrics.breakdown({ from: today, to: today, dim: 'meta_campaign', filters }).rows.map((r) => [r.rt_campaign_id, r]));
  const campaigns = metrics.breakdown({ from, to, dim: 'meta_campaign', filters }).rows.filter((r) => r.spend > 0 || r.purchases > 0).map((r) => {
    const j = judge(r, eco); const m = r.meta || null; const t = todayRows.get(r.rt_campaign_id);
    const budget = m && m.daily_budget ? m.daily_budget : null;
    const used = budget && m.budget_remaining !== null && m.budget_remaining !== undefined ? Math.max(0, Math.min(1, 1 - m.budget_remaining / budget)) : null;
    return { ...pick(r), ...j, id: r.rt_campaign_id, account: r.account, creative: r.creative_tag || '', structure: r.structure, strategy: r.strategy,
      status: m ? m.status : null, active: m ? m.status === 'ACTIVE' : null, daily_budget: budget, budget_used: used, bid_strategy: m ? m.bid_strategy : null,
      bid_min: m && m.bid_min ? m.bid_min : null, bid_max: m && m.bid_max ? m.bid_max : null, bid_sets: m && m.bid_sets ? m.bid_sets : 0,
      spend_today: t ? t.spend : 0, purchases_today: t ? t.purchases : 0, why: whyText(j, r, eco) };
  });

  // ---- contas de anúncio ----
  const accounts = metrics.breakdown({ from, to, dim: 'account', filters }).rows.filter((r) => r.spend > 0).map((r) => { const j = judge(r, eco); return { ...pick(r), ...j, share: safeDiv(r.spend, total.spend), why: whyText(j, r, eco) }; });

  // ---- conjuntos (os que mais gastam) ----
  const adsets = metrics.breakdown({ from, to, dim: 'adset', filters }).rows.filter((r) => r.spend > 0).slice(0, 60).map((r) => { const j = judge(r, eco); return { ...pick(r), ...j, id: r.rt_adgroup_id, campaign_id: r.rt_campaign_id, campaign: r.meta_campaign, bid: r.bid ?? null, status: r.adset_status || null, why: whyText(j, r, eco) }; });

  // ---- ações: cortar ----
  for (const c of creatives.filter((x) => x.verdict === 'cortar' && x.running)) {
    const where = campaigns.filter((k) => k.active !== false && (k.creative === c.label || k.label.includes(`[${c.label}]`))).map((k) => k.label);
    add({ kind: 'cut', level: 'Criativo', title: `Pause o criativo ${c.label}`, why: c.why, impact: Math.max(0, c.spend - c.revenue) / days, where: where.slice(0, 8),
      numbers: { spend: c.spend, purchases: c.purchases, roas: c.roas, cpa: c.cpa } });
  }
  const cutCreatives = new Set(creatives.filter((x) => x.verdict === 'cortar').map((x) => x.label));
  for (const c of campaigns.filter((x) => x.verdict === 'cortar' && x.active !== false && !(x.creative && cutCreatives.has(x.creative)))) {
    add({ kind: 'cut', level: 'Campanha', title: `Pause a campanha ${c.label}`, why: c.bid_max && c.bid_max > eco.breakeven_cpa * 0.6 ? `${c.why} Se preferir não pausar: o lance dela está em ${bidTxt(c)}; baixe para perto de ${money(eco.breakeven_cpa / eco.target_roas * 0.8)} e ela só compra o tráfego mais barato.` : c.why, impact: Math.max(0, c.spend - c.revenue) / days, numbers: { spend: c.spend, purchases: c.purchases, roas: c.roas, cpa: c.cpa } });
  }
  for (const a of accounts.filter((x) => x.verdict === 'cortar')) {
    const still = campaigns.filter((k) => k.account === a.label && k.active && k.verdict !== 'escalar' && k.verdict !== 'lucrativo');
    if (still.length) add({ kind: 'cut', level: 'Conta', title: `A conta ${a.label} só dá prejuízo`, why: `${a.why} ${still.length} campanha(s) ainda ativa(s) nela.`, impact: Math.max(0, a.spend - a.revenue) / days, numbers: { spend: a.spend, purchases: a.purchases, roas: a.roas, cpa: a.cpa } });
  }

  // ---- ações: escalar ----
  for (const c of creatives.filter((x) => x.verdict === 'escalar' && x.running)) {
    const share = safeDiv(c.spend, total.spend) || 0;
    add({ kind: 'scale', level: 'Criativo', title: `Coloque mais verba no criativo ${c.label}`, impact: Math.max(0, c.revenue - c.spend) / days,
      why: `${c.why} Hoje ele recebe ${Math.round(share * 100)}% do gasto. Duplique-o em campanhas novas (uma por conta), teste variações dele (mesmo gancho, outra abertura) e tire verba dos criativos em "Cortar".`,
      numbers: { spend: c.spend, purchases: c.purchases, roas: c.roas, cpa: c.cpa } });
  }
  for (const c of campaigns.filter((x) => x.verdict === 'escalar' && x.active)) {
    let how = 'Aumente o orçamento em 20–30% por dia, sem reiniciar o aprendizado.';
    const capped = /BID_CAP|COST_CAP/.test(c.bid_strategy || '');
    const bidNow = c.bid_max ? ` O lance hoje é ${bidTxt(c)}${c.cpa ? ` e o CPA real ${money(c.cpa)}` : ''}.` : '';
    const bidUp = c.bid_max ? `suba o lance para ${money(c.bid_max * 1.05)}–${money(c.bid_max * 1.1)} (5–10% por vez)` : 'suba o lance em 5–10% por vez';
    if (capped && c.budget_used !== null && c.budget_used < 0.7) how = `Ela usa só ${Math.round(c.budget_used * 100)}% do orçamento de ${money(c.daily_budget)}: quem limita é o lance (bid cap), não o orçamento.${bidNow} Para dar volume, ${bidUp}, ou duplique a campanha em outra conta com o mesmo lance.`;
    else if (capped && c.budget_used !== null && c.budget_used >= 0.9) how = `O orçamento de ${money(c.daily_budget)} já está quase todo usado hoje: aumente 20–30%.${bidNow} Mantenha o lance: é ele que segura o CPA enquanto o orçamento sobe.`;
    else if (c.budget_used !== null && c.budget_used >= 0.9) how = `O orçamento de ${money(c.daily_budget)} já está quase todo usado hoje: aumente 20–30%.`;
    add({ kind: 'scale', level: 'Campanha', title: `Escale a campanha ${c.label}`, why: `${c.why} ${how}`, impact: Math.max(0, c.revenue - c.spend) / days, numbers: { spend: c.spend, purchases: c.purchases, roas: c.roas, cpa: c.cpa } });
  }

  // Lance acima do que uma venda paga: o Meta fica autorizado a comprar conversões no prejuízo.
  for (const c of campaigns.filter((x) => x.active && x.bid_max && /BID_CAP|COST_CAP/.test(x.bid_strategy || '') && x.bid_max > eco.breakeven_cpa && x.verdict !== 'cortar')) {
    add({ kind: 'watch', level: 'Lance', title: `${c.label}: lance acima do ponto de empate`, impact: 0,
      why: `O lance está em ${bidTxt(c)} e uma venda só se paga até ${money(eco.breakeven_cpa)} de custo. Com bid cap o CPA médio costuma ficar abaixo do lance, mas você está autorizando o Meta a pagar mais do que a venda rende. Para a meta de ROAS ${x2(eco.target_roas)}, o CPA alvo é ${money(eco.breakeven_cpa / eco.target_roas)}.` });
  }

  // ---- horas do dia (hora em que a venda aconteceu x gasto daquela hora) ----
  const campIds = [...new Set(campaigns.map((c) => c.id).filter(Boolean))];
  let hours = [];
  if (campIds.length) {
    const marks = campIds.map(() => '?').join(',');
    const raw = store.all(`SELECT hour, SUM(clicks) AS clicks, SUM(ic) AS ic, SUM(purchases) AS purchases, SUM(revenue) AS revenue, SUM(cost) AS cost
                           FROM rt_hourly WHERE date >= ? AND date <= ? AND rt_campaign_id IN (${marks}) GROUP BY hour ORDER BY hour`, from, to, ...campIds);
    const costSum = raw.reduce((a, r) => a + r.cost, 0);
    const scale = costSum > 0 ? total.spend / costSum : 1; // o custo por hora vem do RedTrack; o total é ajustado ao gasto real
    hours = raw.map((r) => { const row = { label: `${String(r.hour).padStart(2, '0')}h`, hour: r.hour, spend: r.cost * scale, revenue: r.revenue, purchases: r.purchases, clicks: r.clicks, ic: r.ic }; return { ...row, ...judge(row, eco) }; });
    // Blocos de horas seguidas no prejuízo: juntas elas têm volume para um veredito.
    const blocks = []; let cur = null;
    for (const h of hours) {
      const bad = h.roas === null ? h.spend > 0 : h.roas < 1;
      if (bad) { if (cur && cur.to === h.hour - 1) { cur.to = h.hour; cur.rows.push(h); } else { cur = { from: h.hour, to: h.hour, rows: [h] }; blocks.push(cur); } }
    }
    for (const b of blocks) {
      const sum = b.rows.reduce((a, h) => ({ spend: a.spend + h.spend, revenue: a.revenue + h.revenue, purchases: a.purchases + h.purchases }), { spend: 0, revenue: 0, purchases: 0 });
      const j = judge(sum, eco);
      if (j.verdict === 'cortar' && b.rows.length >= 2) {
        add({ kind: 'cut', level: 'Horário', title: `Das ${String(b.from).padStart(2, '0')}h às ${String((b.to + 1) % 24).padStart(2, '0')}h (${tzShort(tz)}) o tráfego não paga`, impact: Math.max(0, sum.spend - sum.revenue) / days,
          why: `${whyText(j, sum, eco)} Nesse intervalo, reduza o lance/orçamento ou pause por regra automática. Confira antes se as vendas dessas visitas não estão caindo em horas seguintes (a VSL é longa).`,
          numbers: { spend: sum.spend, purchases: sum.purchases, roas: j.roas, cpa: j.cpa } });
      }
    }
  }

  // ---- país, posicionamento e sistema (custo do RedTrack, ajustado ao gasto real) ----
  const rtCampaigns = [...new Set(store.all(`SELECT DISTINCT campaign_id FROM rt_daily WHERE date >= ? AND date <= ? AND rt_campaign_id IN (${campIds.map(() => '?').join(',') || "''"})`, from, to, ...campIds).map((r) => r.campaign_id))];
  const exFilters = rtCampaigns.length === 1 ? { campaign_id: rtCampaigns[0] } : {};
  const cuts = {};
  const wantCuts = [['country', 'País', ['country']], ['placement', 'Posicionamento', ['rt_placement', 'sub7']], ['os', 'Sistema', ['os']]];
  await Promise.all((withCuts ? wantCuts : []).map(async ([name, label, groups]) => {
    let rows = null;
    for (const g of groups) { rows = await exploreSafe(from, to, g, exFilters); if (rows && rows.length) break; }
    if (!rows || !rows.length) return;
    const costSum = rows.reduce((a, r) => a + r.cost, 0);
    const scale = costSum > 0 && rtCampaigns.length === 1 ? total.spend / costSum : 1;
    cuts[name] = { label, rows: rows.filter((r) => r.cost > 0 || r.purchases > 0).map((r) => { const row = { label: r.label, spend: r.cost * scale, revenue: r.revenue, purchases: r.purchases, clicks: r.clicks, ic: r.ic }; const j = judge(row, eco); return { ...row, ...j, why: whyText(j, row, eco) }; }).sort((a, b) => b.spend - a.spend).slice(0, 25) };
    for (const r of cuts[name].rows) {
      if (r.verdict === 'cortar') add({ kind: 'cut', level: label, title: `${label} ${r.label}: tire do público`, why: r.why, impact: Math.max(0, r.spend - r.revenue) / days, numbers: { spend: r.spend, purchases: r.purchases, roas: r.roas, cpa: r.cpa } });
    }
    // Só vale destacar um recorte quando ele é claramente melhor que o conjunto (não apenas "também dá lucro").
    const best = cuts[name].rows.filter((r) => r.verdict === 'escalar' && total.roas && r.roas >= total.roas * 1.25 && r.spend < total.spend * 0.8).sort((a, b) => b.roas - a.roas)[0];
    if (best) add({ kind: 'scale', level: label, title: `${label} ${best.label}: seu melhor tráfego`, why: `${best.why} O conjunto todo faz ${x2(total.roas)}. Vale uma campanha só para ${best.label}, com mais verba.`, impact: Math.max(0, best.revenue - best.spend) / days, numbers: { spend: best.spend, purchases: best.purchases, roas: best.roas, cpa: best.cpa } });
  }));

  // ---- quem segura a margem: muito gasto rendendo menos que o resto ----
  const drag = (level, rows, what) => {
    for (const r of rows) {
      const share = safeDiv(r.spend, total.spend) || 0;
      if (share < 0.15 || share > 0.85 || !['empate', 'atencao', 'observar'].includes(r.verdict) || r.roas === null) continue;
      const rest = safeDiv(total.revenue - r.revenue, total.spend - r.spend);
      if (rest === null || total.roas === null || r.roas > total.roas * 0.92 || rest - total.roas < 0.03) continue;
      add({ kind: 'watch', level, title: `${what} ${r.label} segura a margem: ${Math.round(share * 100)}% do gasto com ROAS ${x2(r.roas)}`, impact: Math.max(0, r.spend * (rest - r.roas)) / days,
        why: `${money(r.spend)} gastos para ${r.purchases} venda(s) (CPA ${r.purchases ? money(r.spend / r.purchases) : '—'}). Sem ${r.label}, o resto da operação faz ROAS ${x2(rest)} em vez de ${x2(total.roas)}. Ainda não é prejuízo comprovado, mas é onde a verba rende menos: baixe o lance/verba ali e leve para o que está em "Escalar".`,
        numbers: { spend: r.spend, purchases: r.purchases, roas: r.roas, cpa: safeDiv(r.spend, r.purchases) } });
    }
  };
  drag('Criativo', creatives.filter((c) => c.running), 'O criativo');
  for (const [name, c] of Object.entries(cuts)) drag(c.label, c.rows, name === 'country' ? 'O país' : name === 'os' ? 'O sistema' : 'O posicionamento');

  // ---- margem x escala ----
  const lastDays = daily.slice(-4);
  if (lastDays.length >= 3) {
    const a = lastDays[lastDays.length - 3]; const b = lastDays[lastDays.length - 2]; // dois últimos dias fechados (hoje ainda está em aberto)
    if (a.spend > 0 && b.spend > a.spend * 1.3 && a.purchases >= 3 && b.purchases >= 3 && b.cpa > a.cpa * 1.08) {
      const extra = b.spend - a.spend; const extraSales = b.purchases - a.purchases;
      const marginal = extraSales > 0 ? extra / extraSales : null;
      add({ kind: 'watch', level: 'Escala', title: 'O CPA está subindo junto com o gasto', impact: 0,
        why: `De ${a.key.slice(8)}/${a.key.slice(5, 7)} para ${b.key.slice(8)}/${b.key.slice(5, 7)} o gasto foi de ${money(a.spend)} para ${money(b.spend)} e o CPA de ${money(a.cpa)} para ${money(b.cpa)}.${marginal ? ` Cada venda a mais custou ${money(marginal)} — ${marginal >= eco.breakeven_cpa ? 'acima' : 'abaixo'} do empate de ${money(eco.breakeven_cpa)}.` : ''} Suba a verba em degraus de 20–30% e só nos criativos em "Escalar"; o que entra de verba nova nos demais vem com CPA pior.` });
    }
  }

  // ---- concentração (risco de bloqueio) ----
  const topAcc = accounts.slice().sort((a, b) => b.spend - a.spend)[0];
  if (topAcc && topAcc.share > 0.5 && accounts.length > 1) add({ kind: 'watch', level: 'Risco', title: `${Math.round(topAcc.share * 100)}% do gasto está numa conta só`, impact: 0, why: `${topAcc.label} concentra a operação. Se ela cair, o dia para. Distribua os criativos vencedores por mais contas e BMs.` });

  // ---- tracking ----
  const hw = metrics.hwCompare({ from, to });
  if (hw.has_hw && hw.totals.hw_count > 0 && hw.totals.diff_count > 0) {
    const lost = hw.rows.filter((r) => r.diff_count !== null && r.diff_count > 0).reduce((a, r) => a + r.diff_count, 0);
    if (lost > 0) add({ kind: 'fix', level: 'Tracking', title: `${lost} venda(s) do H&W não chegaram ao RedTrack`, impact: 0,
      why: `No período o H&W registrou mais vendas que o tracker. Essas vendas não aparecem em nenhuma campanha: os CPAs acima estão um pouco piores do que a realidade, e o Meta não recebeu esses eventos para otimizar. Veja quais foram em Vendas › Conciliação.` });
  }

  // ---- funil ----
  const funnel = { clicks: total.clicks, lp_clicks: total.lp_clicks, ic: total.ic, payinfo: total.payinfo, purchases: total.purchases,
    click_to_ic: safeDiv(total.ic, total.clicks), ic_to_pay: safeDiv(total.payinfo, total.ic), pay_to_purchase: safeDiv(total.purchases, total.payinfo), ic_to_purchase: safeDiv(total.purchases, total.ic) };
  if (total.ic >= 50 && funnel.ic_to_pay !== null && funnel.ic_to_pay < 0.4) {
    add({ kind: 'fix', level: 'Checkout', title: `${Math.round((1 - funnel.ic_to_pay) * 100)}% abandonam o checkout antes de pôr o cartão`, impact: 0,
      why: `De ${total.ic} checkouts iniciados, só ${total.payinfo} chegaram aos dados de pagamento e ${total.purchases} compraram. É o maior vazamento depois do clique no botão. O checkout é da plataforma, mas dá para agir no que vem antes: deixar preço, frete e garantia claros no fim da VSL e na página, e pedir ao gerente da oferta a taxa de aprovação do checkout.` });
  }

  // ---- VSL (VTurb) ----
  const v = product ? vsl.productTotals(product, from, to) : null;
  let vslBlock = null;
  if (v) {
    vslBlock = { visitors: v.visitors, players: v.players, over_pitch: v.over_pitch, clickers: v.clickers, play_rate: v.play_rate, pitch_rate: v.pitch_rate, click_rate: v.click_rate, pitch_click_rate: v.pitch_click_rate,
      arrive_rate: safeDiv(v.visitors, total.clicks), click_to_ic: safeDiv(total.ic, v.clickers), cost_per_pitch: safeDiv(total.spend, v.over_pitch), sale_per_pitch: safeDiv(total.purchases, v.over_pitch) };
    if (vslBlock.arrive_rate !== null && total.clicks >= 300 && vslBlock.arrive_rate < 0.7) {
      add({ kind: 'fix', level: 'Página', title: `${Math.round((1 - vslBlock.arrive_rate) * 100)}% dos cliques não chegam a abrir a página`, impact: total.spend * (1 - vslBlock.arrive_rate) / days,
        why: `O RedTrack contou ${total.clicks} cliques e o VTurb viu ${v.visitors} pessoas na página. Você paga por todos. Causas comuns: página lenta no celular, redirecionamentos, clique acidental (Audience Network/Reels). Meça a velocidade da página e compare por posicionamento.` });
    }
    if (v.visitors >= 300 && v.play_rate !== null && v.play_rate < 0.5) {
      add({ kind: 'fix', level: 'VSL', title: `Só ${Math.round(v.play_rate * 100)}% de quem abre a página dá play`, impact: 0, why: `De ${v.visitors} visitantes, ${v.players} começaram o vídeo. Teste autoplay (com a capa "clique para ouvir"), uma headline mais direta acima do vídeo e a página sem nada competindo com o player.` });
    }
    const org = vsl.origins(v.player_ids, from, to, product);
    // Depois da VSL: públicos que chegam à oferta mas compram bem menos (ou bem mais) que o restante.
    if (org.source === 'clickid') {
      const dims = { country: ['País', 'o país'], os: ['Sistema', 'o sistema'], device: ['Aparelho', 'o aparelho'], placement: ['Posicionamento', 'o posicionamento'] };
      for (const [dim, [label]] of Object.entries(dims)) {
        const rowsD = org[dim] || [];
        const pitchAll = rowsD.reduce((a, r) => a + r.over_pitch, 0); const salesAll = rowsD.reduce((a, r) => a + (r.purchases || 0), 0);
        for (const r of rowsD) {
          if (r.over_pitch < 40 || !r.sale_vs) continue;
          const rest = safeDiv(salesAll - r.purchases, pitchAll - r.over_pitch);
          const mine = safeDiv(r.purchases, r.over_pitch);
          const pp = (x) => `${((x || 0) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
          if (r.sale_vs === 'abaixo') {
            add({ kind: 'fix', level: label, title: `${r.label}: chegam à oferta, mas compram pouco`, impact: 0,
              why: `${r.over_pitch} pessoas de ${r.label} assistiram até o pitch e ${r.purchases} compraram (${pp(mine)}). No restante do tráfego, ${pp(rest)} de quem chega ao pitch compra. O anúncio e a VSL funcionam para esse público${r.pitch_vs === 'acima' ? ' (ele até assiste mais que a média)' : ''}; a perda está depois do botão: preço e moeda, frete, prazo de entrega ou forma de pagamento no checkout. Faça o checkout como um comprador de ${r.label} e, enquanto não resolver, pague menos por esse tráfego (lance menor).` });
          } else {
            add({ kind: 'scale', level: label, title: `${r.label}: quem chega à oferta compra mais`, impact: 0,
              why: `${r.over_pitch} pessoas de ${r.label} assistiram até o pitch e ${r.purchases} compraram (${pp(mine)}), contra ${pp(rest)} no restante. Cada pessoa desse público que você leva até o pitch vale mais: dá para pagar um lance maior por ele.` });
          }
        }
      }
      vslBlock.coverage = org.coverage;
      // O começo da VSL: quantos de quem dá play continuam depois dos primeiros minutos.
      const cr = org.creative || [];
      const playersAll = cr.reduce((a, r) => a + (r.players || 0), 0); const stayedAll = cr.reduce((a, r) => a + (r.stayed || 0), 0);
      if (org.stay_at && playersAll >= 300) {
        const mmss = (sec) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
        vslBlock.stay_at = org.stay_at; vslBlock.stay_rate = safeDiv(stayedAll, playersAll);
        if (vslBlock.stay_rate < 0.5) {
          add({ kind: 'fix', level: 'VSL', title: `${Math.round((1 - vslBlock.stay_rate) * 100)}% de quem dá play sai antes de ${mmss(org.stay_at)}`, impact: 0,
            why: `De ${playersAll} pessoas que começaram o vídeo, só ${stayedAll} continuavam depois de ${mmss(org.stay_at)}${org.duration ? ` (o vídeo tem ${Math.round(org.duration / 60)} min)` : ''}. É a maior perda da página e acontece antes de qualquer argumento de venda. Teste um começo novo: repita na primeira frase a promessa do anúncio que mais vende, mostre logo o que a pessoa vai descobrir e corte a introdução. Cada ponto a mais aqui vira mais gente no pitch sem gastar mais em anúncio — a aba "Por anúncio" da tela VSL mostra quais anúncios trazem quem fica.` });
        }
        for (const r of cr) {
          const mine = creatives.find((c) => c.label.toLowerCase() === r.label.toLowerCase());
          if (r.players < 100 || !mine || !mine.running || r.pitch_vs) continue; // quando o pitch já acusa, o aviso sai mais abaixo
          if (r.stay_vs === 'abaixo' && !['cortar', 'escalar', 'lucrativo'].includes(mine.verdict)) {
            add({ kind: 'watch', level: 'Criativo', title: `${r.label}: o começo da VSL não segura quem vem dele`, impact: 0,
              why: `Só ${Math.round((r.stay_rate || 0) * 100)}% de quem dá play vindo desse anúncio passa de ${mmss(org.stay_at)}, contra ${Math.round(vslBlock.stay_rate * 100)}% na média. O anúncio promete uma coisa e o início do vídeo entrega outra — ou ele atrai curiosos. ${mine.why}` });
          }
        }
      }
    }
    vslBlock.creatives = (org.creative || []).filter((r) => r.players >= 40).slice(0, 30);
    for (const r of vslBlock.creatives) {
      const mine = creatives.find((c) => c.label.toLowerCase() === r.label.toLowerCase());
      if (r.pitch_vs === 'abaixo' && mine && mine.running && !['cortar', 'escalar', 'lucrativo'].includes(mine.verdict)) {
        add({ kind: 'watch', level: 'Criativo', title: `${r.label} traz gente que não assiste a VSL`, impact: 0,
          why: `Só ${Math.round((r.pitch_rate || 0) * 100)}% de quem dá play vindo desse anúncio chega ao pitch, contra ${Math.round((v.pitch_rate || 0) * 100)}% na média. É um sinal antecipado de CPA ruim, antes de as vendas confirmarem: ${mine.why}` });
      }
      if (r.pitch_vs === 'acima' && mine && mine.running && ['novo', 'observar', 'promissor'].includes(mine.verdict)) {
        add({ kind: 'scale', level: 'Criativo', title: `${r.label}: público que assiste até a oferta`, impact: 0,
          why: `${Math.round((r.pitch_rate || 0) * 100)}% de quem dá play vindo desse anúncio chega ao pitch (média ${Math.round((v.pitch_rate || 0) * 100)}%). Ainda tem poucas vendas para um veredito, mas o sinal é bom: dê mais verba para ele provar.` });
      }
    }
  }

  const order = { cut: 0, scale: 1, fix: 2, watch: 3 };
  actions.sort((a, b) => order[a.kind] - order[b.kind] || b.impact - a.impact);
  // No máximo 4 pontos por tipo e nível (as tabelas abaixo trazem a lista inteira): a tela é para agir, não para ler tudo.
  const seen = new Map();
  const top = actions.filter((a) => { const k = `${a.kind}|${a.level}`; const n = (seen.get(k) || 0) + 1; seen.set(k, n); return n <= 4; });
  const hidden = actions.length - top.length;
  const count = (list, vv) => list.filter((x) => x.verdict === vv).length;
  const wasted = creatives.filter((c) => c.verdict === 'cortar').reduce((a, c) => a + Math.max(0, c.spend - c.revenue), 0);
  return {
    ...base, ready: true,
    economics: { payout: eco.payout, net_per_sale: eco.netPerSale, breakeven_cpa: eco.breakeven_cpa, target_roas: eco.target_roas, target_cpa: eco.breakeven_cpa / eco.target_roas, confidence: eco.conf },
    total: { spend: total.spend, revenue: total.revenue, profit: total.profit, roas: total.roas, cpa: total.cpa, purchases: total.purchases, clicks: total.clicks, margin: safeDiv(total.profit, total.revenue) },
    daily: daily.map((d) => ({ date: d.key, spend: d.spend, revenue: d.revenue, profit: d.profit, purchases: d.purchases, cpa: d.cpa, roas: d.roas })),
    summary: { creatives: { escalar: count(creatives, 'escalar'), cortar: count(creatives, 'cortar'), total: creatives.length }, campaigns: { escalar: count(campaigns, 'escalar'), cortar: count(campaigns, 'cortar'), total: campaigns.length }, wasted },
    actions: top, actions_hidden: hidden, creatives, campaigns, adsets, accounts, hours, cuts, funnel, vsl: vslBlock,
    tracking: hw.has_hw ? { hw: hw.totals.hw_count, rt: hw.totals.rt_count, diff: hw.totals.diff_count } : null, cuts_loaded: !!withCuts,
  };
}

function tzShort(tz) {
  try { return (new Intl.DateTimeFormat('pt-BR', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName') || {}).value || tz; } catch { return tz; }
}

module.exports = { decisions, judge, economics, poissonCdf, lambdaForCut, whyText, LABEL };
