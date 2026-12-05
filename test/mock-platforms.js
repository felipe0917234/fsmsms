'use strict';
// Simulador das plataformas (RedTrack REST + MCP, DirectAds MCP) com o MESMO formato das respostas reais.
// Usado nos testes automáticos e no modo demonstração (npm run demo).
const http = require('node:http');

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const pad = (n) => String(n).padStart(2, '0');
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

const tzFmt = new Map();
/** Data (AAAA-MM-DD) de um instante em um fuso. */
const dateIn = (tz, ms) => { if (!tzFmt.has(tz)) tzFmt.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })); return tzFmt.get(tz).format(new Date(ms)); };
/** Instante (ms) do começo de uma hora do "dia do RedTrack" (São Paulo, UTC-3). */
const spHour = (date, hour) => Date.parse(`${date}T${pad(hour)}:00:00-03:00`);

// nowHour = última hora de hoje (São Paulo) que já tem cliques; o custo do RedTrack chega com atraso (as 2 últimas horas vêm zeradas).
function buildWorld({ today = '2026-10-06', days = 30, seed = 7, nowHour = 3 } = {}) {
  const rand = rng(seed);
  const sources = [
    { id: 'src_meta', title: 'Meta - [P]Jonas Almeida', alias: 'facebook', currency: 'USD', status: 'active', cost_level: 'adset' },
    { id: 'src_nb', title: 'Newsbreak', alias: 'newsbreak', currency: 'USD', status: 'active', cost_level: 'adset' },
    { id: 'src_org', title: 'Organic — LeafTide', alias: 'organic', currency: 'USD', status: 'active', cost_level: '' },
  ];
  const offers = [
    { id: 'off_memo', title: 'MemoFlow - VSL', payout: 120 }, { id: 'off_cardio', title: 'CardioFlush - VSL ', payout: 110 },
    { id: 'off_slim', title: 'SlimSoda - VSL - Meta', payout: 90 }, { id: 'off_leaf', title: 'LeafTide — CAPSULA', payout: 100 },
  ].map((o) => ({ ...o, status: 1, network_title: 'H&W Affiliate', program_id: 'net_hw', payment: { amount: 0 } }));
  const campaigns = [
    { id: 'cmp_memo', title: 'Campanha MemoFlow - Meta', source_id: 'src_meta', offer: 'off_memo' },
    { id: 'cmp_cardio', title: 'Campanha CardioFlush - Meta', source_id: 'src_meta', offer: 'off_cardio' },
    { id: 'cmp_slim', title: 'Campanha SlimSoda - Meta', source_id: 'src_meta', offer: 'off_slim' },
    { id: 'cmp_slim_nb', title: 'Campanha SlimSoda - Newsbreak', source_id: 'src_nb', offer: 'off_slim' },
    { id: 'cmp_leaf_org', title: 'LeafTide — Organic', source_id: 'src_org', offer: 'off_leaf' },
  ].map((c) => ({ ...c, status: 1, source_title: sources.find((s) => s.id === c.source_id).title, cost_model: 'CPC', created_at: '2026-09-12T01:18:15.796Z' }));
  const accounts = [
    { id: 'acc-lunar', fb: 'act_1441025031249642', name: 'CA01 - BM Lunar 07', business: 'Lunar 07', tz: 'America/Los_Angeles' },
    { id: 'acc-amanda', fb: 'act_1770195878656327', name: 'CA01 - BM Adriana Matos 1', business: 'Adriana Matos 1', tz: 'America/Los_Angeles' },
    { id: 'acc-fernanda', fb: 'act_1621823843142647', name: 'CA01 - BM Fabiana Costa 1', business: 'Fabiana Costa 1', tz: 'America/Los_Angeles' },
    { id: 'acc-joao', fb: 'act_1669504551423640', name: 'CA 01 - BM Jorge Luis Rocha Lima', business: 'Jorge Luis Rocha Lima', tz: 'America/New_York' },
    { id: 'acc-idle', fb: 'act_1165610655583383', name: 'CA02 - BM Adriana Matos 1', business: 'Adriana Matos 1', tz: 'America/Los_Angeles' },
  ];
  // Campanhas do Meta: [produto][estratégia][estrutura][criativo]conta
  const metaDefs = [
    ['cmp_memo', 'MemoFlow', 'BIDCAP', '1-50-1', 'AD05img', 'acc-lunar', 1.9, 18], ['cmp_memo', 'MemoFlow', 'BIDCAP', '1-50-1', 'AD09img', 'acc-lunar', 0.7, 4],
    ['cmp_memo', 'MemoFlow', 'CBO', '1-10-10', '', 'acc-amanda', 1.5, 12], ['cmp_memo', 'MemoFlow', 'BIDCAP', '1-10-10', '', 'acc-joao', 1.25, 26],
    ['cmp_memo', 'MemoFlow', 'BIDCAP', '1-50-1', 'AD03img', 'acc-fernanda', 0.4, 3], ['cmp_cardio', 'CardioFlush', 'CBO', '1-10-10', '', 'acc-joao', 0.85, 20],
    ['cmp_slim', 'SlimSoda', 'CBO', '1-5-5', '', 'acc-amanda', 1.1, 28],
  ];
  const meta = metaDefs.map(([camp, prod, strat, struct, creative, acc, power, age], i) => {
    const account = accounts.find((a) => a.id === acc);
    const id = String(120223192201310000 + i * 1111);
    const name = `[${prod}][${strat}][${struct}]${creative ? `[${creative}]` : ''}${account.name}`;
    const nAds = creative ? 1 : 3 + (i % 3);
    const adsets = Array.from({ length: nAds }, (_, k) => {
      const ad = creative || `AD${pad(k + 1)}`;
      return { id: `${id}${pad(k)}1`, name: `[${ad}]`, ad: { id: `${id}${pad(k)}2`, name: ad }, w: 0.4 + rand() * 1.2, q: 0.5 + rand() * 1.1 };
    });
    return { id, name, camp, account, power, age, adsets, status: power < 0.5 ? 'PAUSED' : 'ACTIVE', budget: 100 + Math.round(rand() * 400), strat };
  });
  const countries = [['US', 0.5], ['GB', 0.15], ['AU', 0.12], ['IE', 0.08], ['CA', 0.15]];
  const placements = [['Facebook_Mobile_Feed', 0.45], ['Instagram_Reels', 0.25], ['Instagram_Stories', 0.15], ['Facebook_Reels', 0.15]];
  const pick = (list) => { let r = rand(); for (const [v, w] of list) { if ((r -= w) <= 0) return v; } return list[0][0]; };

  // Fatos por (data, hora, anúncio)
  const facts = []; const conversions = [];
  let convSeq = 1;
  const start = addDays(today, -(days - 1));
  for (let d = 0; d < days; d++) {
    const date = addDays(start, d);
    const isToday = date === today;
    for (const m of meta) {
      if (days - d > m.age) continue; // campanha ainda não existia
      const camp = campaigns.find((c) => c.id === m.camp); const offer = offers.find((o) => o.id === camp.offer);
      for (const as of m.adsets) {
        for (let hour = 0; hour < 24; hour++) {
          if (isToday && hour > nowHour) continue; // "agora" = nowHour de hoje
          const clicks = Math.round((2 + rand() * 9) * as.w * (m.status === 'PAUSED' && days - d < 3 ? 0.1 : 1));
          if (!clicks) continue;
          const cpc = 0.32 + rand() * 0.3;
          // trueCost = o que o Meta cobrou de verdade (é o que o DirectAds mostra).
          // cost = o que o RedTrack tem: as 2 últimas horas de hoje ainda não chegaram, e de vez em quando ele registra uma hora a menor.
          const trueCost = clicks * cpc;
          const cost = isToday && hour >= nowHour - 1 ? 0 : ((hour + d) % 7 === 3 ? trueCost * 0.78 : trueCost);
          const lpClicks = Math.round(clicks * (0.02 + rand() * 0.03) * as.q * 1.4);
          let ic = 0; let pay = 0; let pur = 0;
          for (let k = 0; k < clicks; k++) {
            if (rand() < 0.03 * as.q * m.power) { ic++; if (rand() < 0.3) { pay++; if (rand() < 0.75 * Math.min(1.2, m.power)) pur++; } }
          }
          const row = { date, hour, campaign_id: camp.id, offer_id: offer.id, source_id: camp.source_id, rt_campaign_id: m.id, rt_campaign: m.name,
            rt_adgroup_id: as.id, rt_adgroup: as.name, rt_ad_id: as.ad.id, rt_ad: as.ad.name, clicks, unique_clicks: Math.round(clicks * 0.83), lp_views: Math.round(clicks * 0.1),
            lp_clicks: lpClicks, convtype1: ic, convtype2: pay, conversions: pur, cost, trueCost, t: spHour(date, hour), revenue: pur * offer.payout, country: pick(countries), sub7: pick(placements) };
          facts.push(row);
          const mk = (type, n) => { for (let k = 0; k < n; k++) {
            const mm = pad(Math.floor(rand() * 60)); const id = `conv${String(convSeq++).padStart(6, '0')}`;
            conversions.push({ id, t: Date.parse(`${date}T${pad(hour)}:${mm}:19-03:00`), conv_time: `${date}T${pad(hour)}:${mm}:19-03:00`, track_time: `${date}T${pad(hour)}:${mm}:02-03:00`, created_at: `${date}T${pad(hour)}:${mm}:19Z`,
              type, default_type: type === 'Purchase' ? 1 : 0, status: 'other', payout: type === 'Purchase' ? offer.payout : 0, cost: 0,
              campaign_id: camp.id, campaign: camp.title, offer_id: offer.id, offer: offer.title, source_id: camp.source_id, source: camp.source_title, network: 'H&W Affiliate',
              landing: 'MemoFlow — loja-exemplo.com/m3m0fl', rt_campaign_id: m.id, rt_campaign: m.name, rt_adgroup_id: as.id, rt_adgroup: as.name, rt_ad_id: as.ad.id, rt_ad: as.ad.name,
              rt_placement: row.sub7, country: row.country, region: 'X', city: 'Y', device: 'DevicePhone', device_fullname: 'Apple iPhone 16', os: 'iOS', browser: 'Instagram', clickid: `click_${id}` });
          } };
          mk('InitiateCheckout', ic); mk('AddPaymentInfo', pay); mk('Purchase', pur);
        }
      }
    }
    // Tráfego orgânico (sem campanha de anúncio, sem custo)
    if (!isToday) facts.push({ date, hour: 12, campaign_id: 'cmp_leaf_org', offer_id: 'off_leaf', source_id: 'src_org', rt_campaign_id: '', rt_campaign: '', rt_adgroup_id: '', rt_adgroup: '',
      rt_ad_id: '', rt_ad: '', clicks: 5, unique_clicks: 5, lp_views: 1, lp_clicks: 0, convtype1: 0, convtype2: 0, conversions: 0, cost: 0, trueCost: 0, t: spHour(date, 12), revenue: 0, country: 'US', sub7: '' });
  }
  conversions.sort((a, b) => (a.conv_time < b.conv_time ? 1 : -1));
  // Campanha que gasta no Meta e não manda nenhum clique para o RedTrack (link de tracking quebrado): só o DirectAds enxerga.
  const ghost = { id: '120223192201399999', name: '[NervoCalm][CBO][1-5-5]CA01 - BM Lunar 07', account: accounts[0], perHour: 1.75, from: spHour(addDays(today, -1), 9), status: 'ACTIVE', budget: 50, strat: 'CBO' };
  return { today, nowHour, sources, offers, campaigns, accounts, meta, ghost, facts, conversions };
}

/** Gasto REAL (Meta) de uma campanha em um dia da conta de anúncio (fuso da conta), até o instante `now`. */
function metaSpend(w, campaignId, accDate, tz, now) {
  if (w.ghost && campaignId === w.ghost.id) {
    let s = 0;
    for (let t = w.ghost.from; t + 3600000 <= now; t += 3600000) if (dateIn(tz, t) === accDate) s += w.ghost.perHour;
    return s;
  }
  let s = 0;
  for (const f of w.facts) if (f.rt_campaign_id === campaignId && f.t <= now && dateIn(tz, f.t) === accDate) s += f.trueCost;
  return s;
}
const accountCampaigns = (w, acc) => [...w.meta.filter((m) => m.account === acc), ...(w.ghost && w.ghost.account === acc ? [w.ghost] : [])];
const accountSpend = (w, acc, accDate, now) => accountCampaigns(w, acc).reduce((s, c) => s + metaSpend(w, c.id, accDate, acc.tz, now), 0);

const TITLE = (w, kind, id) => { const e = (kind === 'campaign' ? w.campaigns : kind === 'offer' ? w.offers : w.sources).find((x) => x.id === id); return e ? e.title : ''; };
const SUMS = ['clicks', 'unique_clicks', 'lp_views', 'lp_clicks', 'convtype1', 'convtype2', 'conversions', 'cost', 'revenue'];

const hourFmt = new Map(); const localCache = new Map();
/** Dia e hora de um instante no fuso pedido (o RedTrack real aceita o parâmetro `timezone` nos relatórios). */
function localOf(tz, ms) {
  const k = `${tz}|${ms}`;
  let v = localCache.get(k);
  if (!v) {
    if (!hourFmt.has(tz)) hourFmt.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }));
    const p = Object.fromEntries(hourFmt.get(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    v = { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24 }; localCache.set(k, v);
  }
  return v;
}
const ACCOUNT_TZ = 'America/Sao_Paulo'; // fuso configurado na conta do RedTrack simulada

// Como o RedTrack real: cada evento é gravado com a hora "de parede" do fuso que a conta tinha naquele momento.
//   w.accountTz = fuso atual da conta;  w.tzChange = { at: instante da troca, from: fuso antigo } (opcional).
// Depois de uma troca, o que entrou antes continua nos dias/horas do fuso antigo, e as conversões antigas saem com
// o rótulo do fuso novo mas os mesmos números de hora.
const regimeTz = (w, ms) => (w.tzChange && ms < w.tzChange.at ? w.tzChange.from : (w.accountTz || ACCOUNT_TZ));
const wallOf = (w, ms) => localOf(regimeTz(w, ms), ms);
const wallFmt = new Map();
function wallString(tz, ms) {
  if (!wallFmt.has(tz)) wallFmt.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }));
  const p = Object.fromEntries(wallFmt.get(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${pad(Number(p.hour) % 24)}:${p.minute}:${p.second}`;
}
function offsetLabel(tz, ms) {
  const name = (new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(new Date(ms)).find((x) => x.type === 'timeZoneName') || {}).value || 'GMT';
  return name === 'GMT' ? '+00:00' : name.replace('GMT', '');
}
/** Conversões como a API devolve agora: hora de parede do regime em que entraram + rótulo do fuso atual. */
function conversionsView(w, now) {
  if (!w.accountTz && !w.tzChange) return w.conversions;
  const label = offsetLabel(w.accountTz || ACCOUNT_TZ, now);
  return w.conversions.map((c) => ({ ...c, conv_time: wallString(regimeTz(w, c.t), c.t) + label, track_time: wallString(regimeTz(w, c.t - 17000), c.t - 17000) + label }));
}

function report(w, q) {
  const group = String(q.group || 'date').split(',').filter(Boolean);
  if (group.length > 5) return { status: 400, body: { error: 'too many group fields' } };
  const from = q.date_from; const to = q.date_to;
  // O RedTrack real não re-agrupa dia/hora pelo parâmetro `timezone`: vale sempre a hora de parede gravada.
  const plain = !w.accountTz && !w.tzChange;
  const map = new Map();
  for (const fact of w.facts) {
    // dia e hora do clique como foram gravados (os fatos são gerados em São Paulo, o fuso original da conta)
    const f = plain ? fact : { ...fact, ...wallOf(w, fact.t) };
    if (f.date < from || f.date > to) continue;
    if (q.campaign_id && !String(q.campaign_id).split(',').includes(f.campaign_id)) continue;
    if (q.rt_campaign_id && !String(q.rt_campaign_id).split(',').includes(f.rt_campaign_id)) continue;
    const dims = {};
    for (const g of group) {
      if (g === 'date') dims.date = f.date;
      else if (g === 'hour_of_day') dims.hour_of_day = f.hour;
      else if (g === 'campaign') { dims.campaign = TITLE(w, 'campaign', f.campaign_id); dims.campaign_id = f.campaign_id; }
      else if (g === 'offer') { dims.offer = TITLE(w, 'offer', f.offer_id); dims.offer_id = f.offer_id; }
      else if (g === 'source') { dims.source = TITLE(w, 'source', f.source_id); dims.source_id = f.source_id; dims.source_alias = (w.sources.find((s) => s.id === f.source_id) || {}).alias; }
      else if (g in f) dims[g] = f[g];
      else return { status: 400, body: { error: `unknown group field ${g}` } };
    }
    const key = group.map((g) => dims[g]).join('\u0001');
    let row = map.get(key);
    if (!row) { row = { ...dims }; for (const s of SUMS) row[s] = 0; map.set(key, row); }
    for (const s of SUMS) row[s] += f[s];
  }
  const items = [...map.values()].map((r) => ({ ...r, cost: Math.round(r.cost * 10000) / 10000, total_conversions: r.convtype1 + r.convtype2 + r.conversions, profit: r.revenue - r.cost, impressions: 0 }));
  if (q.total === 'true') return { status: 200, body: { items, total: {} } };
  return { status: 200, body: items };
}

// ---- VTurb simulado: os números da VSL saem dos mesmos cliques do "mundo" (cada clique no anúncio vira visita, play…) ----
const VT_PLAYERS = [
  { id: '11111111-aaaa-4bbb-8ccc-000000000001', name: 'VSL MemoFlow - m3m0fl', pitch_time: 1380, duration: 2400, created_at: '2026-09-10T12:00:00.000Z', camp: 'cmp_memo' },
  { id: '11111111-aaaa-4bbb-8ccc-000000000002', name: 'CardioFlush VSL cf01', pitch_time: 1500, duration: 2700, created_at: '2026-09-01T12:00:00.000Z', camp: 'cmp_cardio' },
  { id: '11111111-aaaa-4bbb-8ccc-000000000003', name: 'Teste antigo', pitch_time: 600, duration: 900, created_at: '2026-06-01T12:00:00.000Z', camp: null },
];
/** Quanto do tráfego de um anúncio assiste até o pitch (fixo por anúncio: uns trazem gente melhor que outros). */
const vtQuality = (ad) => { let h = 0; for (const c of String(ad)) h = (h * 31 + c.charCodeAt(0)) % 997; return 0.14 + (h % 20) / 100; };
function vtCounts(f) {
  const visitors = Math.round(f.clicks * 0.82); const players = Math.round(visitors * 0.7);
  const over = Math.max(f.lp_clicks, Math.round(players * vtQuality(f.rt_ad)));
  return { total_viewed: Math.round(visitors * 1.1), total_viewed_session_uniq: visitors, total_viewed_device_uniq: visitors, total_started: Math.round(players * 1.05), total_started_session_uniq: players, total_started_device_uniq: players,
    total_finished: Math.round(over * 0.3), total_finished_session_uniq: Math.round(over * 0.3), total_finished_device_uniq: Math.round(over * 0.3),
    total_clicked: f.lp_clicks, total_clicked_session_uniq: f.lp_clicks, total_clicked_device_uniq: f.lp_clicks, total_over_pitch: over, total_under_pitch: Math.max(0, players - over),
    total_conversions: 0, total_amount_usd: 0, total_amount_brl: 0, total_amount_eur: 0 };
}
/** Um registro por clique do "mundo" (id estável), do mais novo para o mais antigo. */
function clickList(w) {
  if (!w._clicks) {
    const out = [];
    w.facts.forEach((f, fi) => { if (!f.rt_campaign_id) return; for (let k = 0; k < f.clicks; k++) out.push({ id: `ck${fi.toString(36)}x${k.toString(36)}aaaa`, t: f.t + k * 1000, f, k }); });
    out.sort((a, b) => b.t - a.t);
    w._clicks = out;
  }
  return w._clicks;
}
const VT_KEYS = { utm_id: (f) => f.rt_campaign_id, utm_content: (f) => f.rt_ad, utm_term: (f) => f.rt_adgroup, utm_campaign: (f) => f.rt_campaign, utm_source: () => 'facebook' };
function vtAggregate(w, player, a, now, keyOf) {
  const tz = a.timezone || 'UTC'; const from = String(a.start_date || '').slice(0, 10); const to = String(a.end_date || '9999-12-31').slice(0, 10);
  const map = new Map();
  for (const f of w.facts) {
    if (f.campaign_id !== player.camp || f.t > now) continue;
    const date = localOf(tz, f.t).date;
    if (date < from || date > to) continue;
    for (const [k, extra] of keyOf(f, date)) {
      let g = map.get(k);
      if (!g) { g = { ...extra }; map.set(k, g); }
      const c = vtCounts(f);
      for (const [m, v] of Object.entries(c)) g[m] = (g[m] || 0) + v;
    }
  }
  return [...map.values()].map((g) => ({ ...g, engagement_rate: 31.5, over_pitch_rate: g.total_started_device_uniq ? Math.round((g.total_over_pitch / g.total_started_device_uniq) * 100) : 0,
    play_rate: g.total_viewed_device_uniq ? (g.total_started_device_uniq / g.total_viewed_device_uniq) * 100 : 0, overall_conversion_rate: 0 }));
}
function vturbReply(w, path, a, now) {
  const ok = (body) => ({ status: 200, body });
  if (path === '/players/list') return ok(VT_PLAYERS.map(({ camp, ...p }) => p));
  if (path === '/quota/usage') return ok({ quotas: [{ interval_seconds: 60, queries: { used: 3, limit: 60, remaining: 57 } }, { interval_seconds: 86400, queries: { used: 120, limit: 20000, remaining: 19880 } }] });
  if (path === '/events/total_by_company_players') {
    return ok(VT_PLAYERS.filter((p) => p.camp).map((p) => { const t = vtAggregate(w, p, { ...a, timezone: 'UTC' }, now, () => [['x', {}]])[0]; return { player_id: p.id, event: 'viewed', total: t ? t.total_viewed : 0, total_uniq_sessions: t ? t.total_viewed_session_uniq : 0, total_uniq_device: t ? t.total_viewed_device_uniq : 0 }; }));
  }
  const player = VT_PLAYERS.find((p) => p.id === a.player_id);
  if (!player) return { status: 400, body: { error: 'player_id is required' } };
  if (path === '/sessions/live_users') return ok([{ domain: 'loja-exemplo.com', live_users: 17 }]);
  if (!a.start_date) return { status: 400, body: { error: 'start_date is required' } };
  if (path === '/sessions/stats_by_day') {
    const rows = vtAggregate(w, player, a, now, (f, date) => [[date, { date_key: date }]]).sort((x, y) => (x.date_key < y.date_key ? -1 : 1));
    // Como a API real: vem junto uma linha zerada do dia anterior ao início do período.
    const prev = addDays(String(a.start_date).slice(0, 10), -1);
    return ok([{ date_key: prev, total_viewed: 0, total_viewed_device_uniq: 0, total_started: 0, total_started_device_uniq: 0, total_clicked: 0, total_over_pitch: 0, total_under_pitch: 3, engagement_rate: 1.2 }, ...rows]);
  }
  if (path === '/traffic_origin/stats_by_day') {
    if (!a.video_duration) return { status: 400, body: { error: 'video_duration is required' } };
    const keys = Array.isArray(a.query_keys) && a.query_keys.length ? a.query_keys : ['utm_source'];
    if (keys.some((k) => !VT_KEYS[k])) return ok([]);
    // Como a API real: o período é filtrado no fuso pedido, mas o "date_key" de cada linha sai em UTC.
    return ok(vtAggregate(w, player, a, now, (f) => { const utc = localOf('UTC', f.t).date; return keys.map((k) => [`${utc}|${k}|${VT_KEYS[k](f)}`, { date_key: utc, query_key: k, grouped_field: VT_KEYS[k](f) }]); }));
  }
  if (path === '/traffic_origin/stats' && a.query_key === 'rtkcid') {
    // Uma linha por click ID do RedTrack: o que aquele clique fez no vídeo.
    const tz = a.timezone || 'UTC'; const from = String(a.start_date).slice(0, 10); const to = String(a.end_date).slice(0, 10);
    const out = [];
    w.facts.forEach((f, fi) => {
      if (f.campaign_id !== player.camp || f.t > now) return;
      const date = localOf(tz, f.t).date;
      if (date < from || date > to) return;
      const c = vtCounts(f);
      for (let k = 0; k < c.total_viewed_device_uniq; k++) {
        const started = k < c.total_started_device_uniq; const over = k < c.total_over_pitch; const clicked = k < c.total_clicked_device_uniq;
        out.push({ grouped_field: `ck${fi.toString(36)}x${k.toString(36)}aaaa`, query_key: 'rtkcid', total_viewed: 1, total_viewed_session_uniq: 1, total_viewed_device_uniq: 1,
          total_started: started ? 1 : 0, total_started_session_uniq: started ? 1 : 0, total_started_device_uniq: started ? 1 : 0, total_finished: 0, total_clicked: clicked ? 1 : 0, total_clicked_device_uniq: clicked ? 1 : 0,
          total_over_pitch: over ? 1 : 0, total_under_pitch: started && !over ? 1 : 0, engagement_rate: over ? 100 : started ? 12 + (k % 3) * 12 : 0, total_conversions: over && k === 0 ? 1 : 0, total_amount_usd: over && k === 0 ? 12000 : 0, play_rate: started ? 100 : 0 });
      }
    });
    return ok(out);
  }
  if (path === '/sessions/stats_by_field') {
    if (a.field !== 'country') return ok([{ grouped_field: 'mobile', ...vtAggregate(w, player, a, now, () => [['x', {}]])[0] }]);
    return ok(vtAggregate(w, player, a, now, (f) => [[f.country, { grouped_field: f.country, field: 'country', player_id: player.id }]]));
  }
  if (path === '/times/user_engagement') {
    const t = vtAggregate(w, player, a, now, () => [['x', {}]])[0]; const n = t ? t.total_started_device_uniq : 0;
    // Como a API real: quantas pessoas PARARAM de assistir em cada trecho (não quantas ainda assistiam).
    const grouped = []; for (let sec = 0; sec <= player.duration; sec += 30) grouped.push({ timed: sec, total_users: Math.round(n * (Math.exp(-sec / 700) - Math.exp(-(sec + 30) / 700))) + (sec + 30 > player.duration ? Math.round(n * 0.06) : 0) });
    return ok({ average_watched_time: 512, engagement_rate: 21, grouped_timed: grouped });
  }
  if (path === '/clicks/total_by_company_timed') return ok([{ timed: player.pitch_time + 20, total_users: 40 }, { timed: player.pitch_time + 95, total_users: 25 }, { timed: player.pitch_time + 400, total_users: 9 }]);
  return { status: 404, body: { error: 'not found' } };
}

function mcpReply(res, id, result) {
  // RedTrack responde em SSE; DirectAds em JSON puro. O simulador devolve SSE para exercitar os dois caminhos do cliente.
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Mcp-Session-Id': 'sess-1' });
  res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\n\n`);
}
const text = (obj, isError = false) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj) }], isError });

function start({ port = 0, rtMcpEnabled = false, daWritable = false, world = buildWorld(), rtKey = 'rt_test_key', daKey = 'dca_test_key', vtKey = 'vt_test_key' } = {}) {
  const state = { calls: [], rtMcpEnabled, daWritable, world, paused: new Set(), reportTimezones: new Set() };
  const nowMs = () => state.now || Date.now();
  const todayIn = (tz) => dateIn(tz, nowMs());

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'); const q = Object.fromEntries(url.searchParams);
    const chunks = []; for await (const c of req) chunks.push(c);
    const rawBody = chunks.length ? Buffer.concat(chunks).toString() : '';
    let body = {}; if (rawBody) { try { body = JSON.parse(rawBody); } catch { body = {}; } }
    const json = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const w = state.world;

    // ---------------- VTurb Analytics API ----------------
    if (url.pathname.startsWith('/vt/')) {
      state.calls.push(`VT ${url.pathname}`);
      if (req.headers['x-api-token'] !== vtKey || req.headers['x-api-version'] !== 'v1') return json(401, { error: 'Unauthorized', message: 'Missing proper X-Api-Token or X-Api-Version' });
      if (state.vtLimited) return json(429, { error: 'quota exceeded', code: 429 });
      const r = vturbReply(w, url.pathname.slice(3), req.method === 'GET' ? q : body, nowMs());
      return json(r.status, r.body);
    }

    // ---------------- RedTrack REST ----------------
    if (url.pathname.startsWith('/rt/')) {
      state.calls.push(`REST ${url.pathname}`);
      if (q.api_key !== rtKey) return json(401, { error: 'API token required' });
      const p = url.pathname.slice(3);
      if (p === '/auth') return json(200, { email: 'pessoa@example.com', currency: 'USD', timezone: w.accountTz || ACCOUNT_TZ, plan_id: 'builder', clicks_left: 1993535, api_key: 'x',
        conversion_types: { default_type: 'Purchase', type1: 'InitiateCheckout', type2: 'AddPaymentInfo', type3: '' } });
      if (p === '/campaigns') return json(200, w.campaigns);
      if (p === '/offers') return json(200, w.offers);
      if (p === '/sources') return json(200, w.sources);
      if (p === '/networks') return json(200, [{ id: 'net_hw', title: 'H&W Affiliate' }]);
      if (p === '/landings') return json(200, [{ id: 'lp1', title: 'MemoFlow — loja-exemplo.com/m3m0fl', url: 'https://loja-exemplo.com/m3m0fl' }]);
      if (p === '/report') {
        if (q.timezone) state.reportTimezones.add(q.timezone);
        if (state.report200Error) return json(200, { error: 'Too many requests. Please try again later.' });
        if (state.reportEmpty) return json(200, []);
        const r = report(w, q);
        if (r.status !== 200 || !Array.isArray(r.body)) return json(r.status, r.body);
        // Igual à API real: no máximo `per` (<= 1000, ou o teto do teste) linhas por página.
        const per = Math.min(Number(q.per) || 1000, state.maxPer || 1000); const page = Math.max(1, Number(q.page) || 1);
        return json(200, r.body.slice((page - 1) * per, page * per));
      }
      if (p === '/tracks') {
        // Registro de cliques, do mais novo para o mais antigo (como a API real).
        const all = clickList(w).filter((c) => c.t <= nowMs() && c.f.date >= q.date_from && c.f.date <= q.date_to);
        const per = Math.min(10000, Number(q.per) || 100); const page = Math.max(1, Number(q.page) || 1);
        return json(200, { total: all.length, items: all.slice((page - 1) * per, page * per).map((c) => ({
          id: c.id, created_at: new Date(c.t).toISOString(), track_time: new Date(c.t).toISOString(), campaign_id: c.f.campaign_id, campaign: TITLE(w, 'campaign', c.f.campaign_id), type: 'Click',
          rt_campaign_id: c.f.rt_campaign_id, rt_adgroup_id: c.f.rt_adgroup_id, rt_ad_id: c.f.rt_ad_id, rt_campaign: c.f.rt_campaign, rt_adgroup: c.f.rt_adgroup, rt_ad: c.f.rt_ad,
          rt_placement: c.f.sub7, country: c.f.country, os: c.k % 3 ? 'iOS' : 'Android', device: c.k % 4 ? 'DevicePhone' : 'DeviceTablet', browser: 'Facebook', ip: '203.0.113.9', user_agent: 'x' })) });
      }
      if (p === '/conversions') {
        const all = conversionsView(w, nowMs()).filter((c) => c.conv_time.slice(0, 10) >= q.date_from && c.conv_time.slice(0, 10) <= q.date_to);
        const per = Math.min(10000, Number(q.per) || 100, state.maxPer || 10000); const page = Math.max(1, Number(q.page) || 1);
        return json(200, { items: all.slice((page - 1) * per, page * per), total: all.length });
      }
      return json(404, { error: 'not found' });
    }

    // ---------------- RedTrack MCP ----------------
    if (url.pathname === '/rt-mcp') {
      state.calls.push(`RTMCP ${body.method}${body.params && body.params.name ? ':' + body.params.name : ''}`);
      if (q.api_key !== rtKey) return json(401, { message: 'unauthorized' });
      if (body.method === 'initialize') return mcpReply(res, body.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'redtrack.io', version: '1.0.0' }, instructions: 'Redtrack.io MCP server' });
      if (body.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
      if (body.method === 'tools/list') return mcpReply(res, body.id, { tools: ['getAnalyticsReport', 'getCampaigns', 'getOffers', 'getSources', 'getNetworks', 'getLandings', 'getConversions', 'updateIntegrationCampaignStatus']
        .map((name) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })) });
      if (body.method === 'tools/call') {
        if (!state.rtMcpEnabled) return mcpReply(res, body.id, text('MCP access is not enabled for your plan. Please contact RedTrack support to enable it.', true));
        const a = body.params.arguments || {}; const n = body.params.name;
        if (n === 'getAnalyticsReport') return mcpReply(res, body.id, text(report(w, { ...a, group: a.group.join(',') }).body));
        if (n === 'getCampaigns') return mcpReply(res, body.id, text(w.campaigns));
        if (n === 'getOffers') return mcpReply(res, body.id, text(w.offers));
        if (n === 'getSources') return mcpReply(res, body.id, text(w.sources));
        if (n === 'getNetworks') return mcpReply(res, body.id, text([{ id: 'net_hw', title: 'H&W Affiliate' }]));
        if (n === 'getLandings') return mcpReply(res, body.id, text([]));
        if (n === 'getConversions') {
          const all = conversionsView(w, nowMs()).filter((c) => c.conv_time.slice(0, 10) >= a.date_from && c.conv_time.slice(0, 10) <= a.date_to);
          const per = a.per || 100; const page = a.page || 1;
          return mcpReply(res, body.id, text({ items: all.slice((page - 1) * per, page * per), total: all.length }));
        }
        return mcpReply(res, body.id, text('unknown tool', true));
      }
      return json(200, { jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } });
    }

    // ---------------- DirectAds MCP ----------------
    if (url.pathname === '/da-mcp') {
      state.calls.push(`DAMCP ${body.method}${body.params && body.params.name ? ':' + body.params.name : ''}`);
      if (req.headers.authorization !== `Bearer ${daKey}`) return json(401, { message: 'API key ausente.', error: 'Unauthorized', statusCode: 401 });
      const reply = (result) => json(200, { jsonrpc: '2.0', id: body.id, result });
      if (body.method === 'initialize') return reply({ protocolVersion: '2025-06-18', capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'directads', version: '1.0.0' }, instructions: 'Ferramentas para operar campanhas Meta Ads via DirectAds.' });
      if (body.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
      const TOOLS = [['list_ad_accounts', true], ['get_daily_spend', true], ['list_campaigns', true], ['list_adsets', true], ['get_dashboard_stats', true], ['get_plan_usage', true], ['get_token_health', true], ['pause_campaign', false], ['activate_campaign', false], ['pause_adset', false], ['activate_adset', false],
        ['pause_ad', false], ['activate_ad', false], ['update_campaign_budget', false], ['update_adset_budget', false], ['duplicate_campaign', false], ['get_bulk_duplicate_progress', true]];
      if (body.method === 'tools/list') return reply({ tools: TOOLS.map(([name, ro]) => ({ name, description: `Tool ${name}`, inputSchema: { type: 'object', properties: name === 'list_campaigns' ? { adAccountId: { type: 'string' }, datePreset: { type: 'string' } } : {} }, annotations: ro ? { readOnlyHint: true } : { destructiveHint: true } })) });
      if (body.method === 'tools/call') {
        const n = body.params.name; const a = body.params.arguments || {};
        const ok = (data) => reply(text({ requestId: 'req-1', data }));
        if (state.args) state.args.push({ tool: n, ...a });
        if (state.onCall) state.onCall(n, a);
        if (state.daLimit) return reply(text({ requestId: 'req-limit', error: state.daLimit, code: 'FORBIDDEN', reasonCode: 'RATE_LIMITED', retryable: false }, true));
        if (n === 'list_campaigns' && state.daBroken && state.daBroken.has(a.adAccountId)) return reply(text({ requestId: 'req-int', error: 'Erro interno ao executar a operação. Tente novamente em instantes; se persistir, contate o suporte.', code: 'INTERNAL_ERROR', reasonCode: 'INTERNAL_ERROR', retryable: true }, true));
        // O Meta fecha o dia no fuso de cada conta de anúncio — não no fuso do RedTrack.
        // state.dailyLag (ms): o resumo por conta é uma foto antiga (o DirectAds real atualiza de tempos em tempos).
        const spendOf = (acc, date) => accountCampaigns(w, acc).reduce((s, c) => s + metaSpend(w, c.id, date, acc.tz, nowMs() - (state.dailyLag || 0)), 0);
        if (n === 'list_ad_accounts') return ok(w.accounts.map((acc) => ({ id: acc.id, facebookAdAccountId: acc.fb, name: acc.name, nickname: null, effectiveNickname: null, currency: 'USD', timezone: acc.tz,
          accountStatus: 'ACTIVE', isEnabled: true, businessName: acc.business, spendCap: 0, amountSpent: Math.round(w.facts.filter((f) => (w.meta.find((m) => m.id === f.rt_campaign_id) || {}).account === acc).reduce((s, f) => s + f.trueCost, 0) * 100) / 100,
          balance: 21.7, hasPaymentMethod: true, paymentMethodState: 'PRESENT', lastSyncAt: '2026-10-06T03:03:14.426Z', isArchived: false, parentAccount: { id: 'p1', name: 'Jonas Almeida' } })));
        if (n === 'get_daily_spend') { const out = {}; for (const acc of w.accounts) { const d = todayIn(acc.tz); out[acc.id] = { spendToday: Math.round(spendOf(acc, d) * 100) / 100, spendYesterday: Math.round(spendOf(acc, addDays(d, -1)) * 100) / 100 }; } out['acc-unknown'] = { spendToday: 0, spendYesterday: 0 }; return ok(out); }
        if (n === 'list_campaigns') {
          const acc = w.accounts.find((x) => x.id === a.adAccountId); if (!acc) return reply(text('Conta não encontrada', true));
          const d0 = todayIn(acc.tz); const date = a.datePreset === 'yesterday' ? addDays(d0, -1) : d0;
          const items = accountCampaigns(w, acc).map((m) => {
            const inDay = (x) => { const ad = dateIn(acc.tz, x.t); return a.datePreset === 'last_7d' ? ad > addDays(d0, -7) && ad <= d0 : ad === date; };
            const f = w.facts.filter((x) => x.rt_campaign_id === m.id && x.t <= nowMs() && inDay(x));
            const spend = a.datePreset === 'last_7d' ? f.reduce((s, x) => s + x.trueCost, 0) : metaSpend(w, m.id, date, acc.tz, nowMs());
            const clicks = f.reduce((s, x) => s + x.clicks, 0);
            return { id: m.id, name: m.name, status: state.paused.has(m.id) ? 'PAUSED' : m.status, objective: 'OUTCOME_SALES', dailyBudget: m.budget, lifetimeBudget: null, budgetRemaining: Math.max(0, m.budget - spend),
              startTime: '2026-10-05T20:01:00-0700', createdTime: '2026-10-05T19:07:50-0700', updatedTime: '2026-10-05T19:16:46-0700', bidStrategy: m.strat === 'BIDCAP' ? 'LOWEST_COST_WITH_BID_CAP' : 'LOWEST_COST_WITHOUT_CAP',
              insights: { spend: Math.round(spend * 100) / 100, impressions: clicks * 9, clicks: Math.round(clicks * 1.4), reach: clicks * 7, inlineLinkClicks: clicks,
                actions: [{ actionType: 'link_click', value: clicks }, { actionType: 'landing_page_view', value: Math.round(clicks * 0.7) }, { actionType: 'omni_purchase', value: f.reduce((s, x) => s + x.conversions, 0) }, { actionType: 'initiate_checkout', value: f.reduce((s, x) => s + x.convtype1, 0) }] },
              adAccountId: acc.fb, adAccountName: acc.name, currency: 'USD' };
          });
          return ok({ items });
        }
        if (n === 'list_adsets') {
          const acc = w.accounts.find((x) => x.id === a.adAccountId); if (!acc) return reply(text('Conta não encontrada', true));
          const m = accountCampaigns(w, acc).find((x) => x.id === a.campaignId); if (!m) return ok({ items: [] });
          const sets = new Map(); for (const f of w.facts) if (f.rt_campaign_id === m.id && f.rt_adgroup_id) sets.set(f.rt_adgroup_id, f.rt_adgroup);
          // Lance no conjunto, na moeda da conta (como o DirectAds real: bidAmount 100 = US$ 100). O primeiro conjunto tem um lance menor.
          return ok({ items: [...sets.entries()].map(([id, name], i) => ({ id, name, status: state.paused.has(id) ? 'PAUSED' : 'ACTIVE', campaignId: m.id, dailyBudget: null, lifetimeBudget: null, budgetRemaining: 0, billingEvent: 'IMPRESSIONS', optimizationGoal: 'OFFSITE_CONVERSIONS',
            bidAmount: m.strat === 'BIDCAP' ? (i === 0 && sets.size > 1 ? 90 : 100) : null, roasAverageFloor: null, adAccountId: acc.fb, adAccountName: acc.name, currency: 'USD' })) });
        }
        if (n === 'get_dashboard_stats') return ok({ accounts: { total: 23, enabled: 23, withIssues: 12 }, productivity: { campaignsToday: 1, campaignsThisWeek: 13, campaignsThisMonth: 16, adsCreatedToday: 237, adsCreatedThisWeek: 2299 }, performance: { successRate: 100, totalProcessed: 2429, totalSuccess: 2429, totalFailed: 0 }, alerts: { accountsWithPaymentIssues: 12, recentFailedJobs: 0 }, pages: { total: 9, totalSlots: 2250, usedSlots: 148 } });
        if (n === 'get_plan_usage') return ok({ hasSubscription: true, subscription: { status: 'ACTIVE', plan: 'Pro', currentPeriodEnd: '2026-10-18T00:06:19.000Z' }, usage: { adsCreated: 1148, limit: 5000, remaining: 3852, percentUsed: 23 } });
        if (n === 'get_token_health') return ok({ total: 1, valid: 1, expired: 0, invalid: 0, apps: [{ name: 'DirectADS', accountName: 'Jonas Almeida', presentation: { status: 'HEALTHY' } }] });
        if (n === 'update_campaign_budget' || n === 'update_adset_budget') {
          if (!state.daWritable) return reply(text('Permissão negada: esta API key é somente leitura.', true));
          const target = n === 'update_adset_budget' ? a.adSetId : a.campaignId;
          // Como o DirectAds real: sem confirmToken só devolve a prévia; com o token da prévia, aplica.
          if (!a.confirmToken) return ok({ preview: { target, newDailyBudgetCents: a.dailyBudgetCents }, confirmToken: `ct-${target}-${a.dailyBudgetCents}`, message: 'Prévia: repita com o confirmToken para aplicar.' });
          if (a.confirmToken !== `ct-${target}-${a.dailyBudgetCents}`) return reply(text('confirmToken inválido', true));
          state.budgets = state.budgets || new Map(); state.budgets.set(target, a.dailyBudgetCents);
          return ok({ success: true, target, dailyBudgetCents: a.dailyBudgetCents });
        }
        if (['pause_campaign', 'activate_campaign', 'pause_adset', 'activate_adset', 'pause_ad', 'activate_ad'].includes(n)) {
          if (!state.daWritable) return reply(text('Permissão negada: esta API key é somente leitura.', true));
          // formato real do DirectAds: "ok" com o detalhe em summary/errors (o Meta pode recusar parte do lote)
          const locked = state.lockedIds || new Set(); const errors = [];
          for (const id of a.ids) { if (locked.has(id)) { errors.push(`Campaign ${id}: A conta de anúncios não pode ser editada`); continue; } (n.startsWith('pause') ? state.paused.add(id) : state.paused.delete(id)); }
          return ok({ summary: { total: a.ids.length, success: a.ids.length - errors.length, failed: errors.length }, errors });
        }
        if (n === 'duplicate_campaign') {
          // state.daDuplicate: 'quota' (prévia até confirmar), 'pending' (fila), 'error', 'down' (sem resposta). Mesma chave = mesma cópia.
          if (!state.daWritable) return reply(text('Permissão negada: esta API key é somente leitura.', true));
          state.duplicates = state.duplicates || new Map();
          if (state.daDuplicate === 'down') { res.destroy(); return undefined; }
          if (state.daDuplicate === 'error') return reply(text('A Meta recusou a duplicação: limite de campanhas da conta', true));
          if (state.daDuplicate === 'quota' && !a.confirmExtraCharge) return ok({ preview: { adsToCreate: 30, extraChargeCents: 450, message: 'Esta duplicação cria 30 anúncios e passa da cota do período: custo extra de US$ 4,50.' } });
          if (state.daDuplicate === 'pending') return ok({ pending: true, bulkDuplicateId: 'bulk-1' });
          if (!state.duplicates.has(a.idempotencyKey)) state.duplicates.set(a.idempotencyKey, String(990000000000 + state.duplicates.size + 1));
          return ok({ success: true, status: 'PAUSED', sourceCampaignId: a.campaignId, newCampaignId: state.duplicates.get(a.idempotencyKey), adsCreated: 30 });
        }
        if (n === 'get_bulk_duplicate_progress') return ok({ status: 'RUNNING', total: 1, completed: 0, failed: 0, items: [] });
        return reply(text('tool desconhecida', true));
      }
      return json(200, { jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } });
    }

    // ---------------- Meta Graph API (lance dos conjuntos) ----------------
    if (url.pathname.startsWith('/graph/')) {
      state.calls.push(`GRAPH ${req.method} ${url.pathname}`);
      const auth = String(req.headers.authorization || '');
      const tok = auth.replace(/^Bearer\s+/, '');
      const err = (code, message) => json(400, { error: { message, type: 'OAuthException', code } });
      if (!(state.metaTokens || [state.metaToken]).filter(Boolean).includes(tok)) return err(190, 'Invalid OAuth access token.');
      if (url.searchParams.has('access_token')) return err(100, 'token não deveria ir na URL');
      const parts = url.pathname.split('/').filter(Boolean); // graph, vXX, objeto, [edge]
      const obj = parts[2]; const edge = parts[3];
      const w = state.world;
      if (obj === 'me' && !edge) return json(200, { id: '100', name: 'Usuário do sistema' });
      if (obj === 'me' && edge === 'permissions') return json(200, { data: [{ permission: 'ads_management', status: (state.metaReadOnly || []).includes(tok) ? 'declined' : 'granted' }] });
      if (obj === 'me' && edge === 'adaccounts') return json(200, { data: w.accounts.map((acc) => ({ id: acc.fb, name: acc.name })) });
      if (obj.startsWith('act_')) { const acc = w.accounts.find((x) => x.fb.replace(/^act_/, '') === obj.replace(/^act_/, '')); return acc && !(state.metaDenied || new Set()).has(acc.fb) ? json(200, { id: acc.fb, name: acc.name, currency: 'USD', account_status: 1, user_tasks: ['ADVERTISE'], ...(state.metaAccountOverride || {}) }) : err(100, 'Unsupported get request.'); }
      state.metaBids = state.metaBids || new Map();
      state.metaBudgets = state.metaBudgets || new Map();
      state.metaStatus = state.metaStatus || new Map();
      // state.metaAds (opcional): id do anúncio -> { campaign, adset }.
      const adOf = (state.metaAds && state.metaAds.get(obj)) || null;
      const campaign = [...w.meta, w.ghost].filter(Boolean).find((c) => c.id === obj || (c.adsets || []).some((s) => s.id === obj) || (adOf && c.id === adOf.campaign));
      if (!campaign) return err(100, 'Objeto desconhecido');
      const isCampaign = obj === campaign.id;
      const rowOf = (id, isCamp) => ({ id, name: isCamp ? campaign.name : `Conjunto ${id}`, account_id: campaign.account.fb.replace(/^act_/, ''),
        ...(isCamp ? {} : { campaign_id: campaign.id }), ...(adOf && id === obj ? { adset_id: adOf.adset } : {}), status: state.metaStatus.get(id) || 'ACTIVE', daily_budget: state.metaBudgets.get(id) ?? (isCamp ? campaign.budget * 100 : 0), lifetime_budget: 0,
        bid_amount: state.metaBids.get(id) ?? 10000, bid_strategy: campaign.strat === 'BIDCAP' ? 'LOWEST_COST_WITH_BID_CAP' : 'LOWEST_COST_WITHOUT_CAP', ...(state.metaObjects?.get(id) || {}) });
      if (req.method === 'GET' && edge === 'adsets') {
        const start = Number(url.searchParams.get('after') || 0); const count = state.metaPageSize || 100;
        const all = (campaign.adsets || []).map((s) => rowOf(s.id, false));
        return json(200, { data: all.slice(start, start + count), ...(start + count < all.length ? { paging: { next: 'https://example.invalid/never-follow', cursors: { after: String(start + count) } } } : {}) });
      }
      if (req.method === 'GET') {
        if (state.metaReadError) return err(100, state.metaReadError);
        return json(200, rowOf(obj, isCampaign));
      }
      if (req.method === 'POST') {
        const form = new URLSearchParams(rawBody || '');
        if (state.metaBeforeWrite) await state.metaBeforeWrite(obj);
        if (state.metaWriteError) return err(100, state.metaWriteError);
        if (form.has('status')) {
          if (!['PAUSED', 'ACTIVE'].includes(form.get('status'))) return err(100, 'status inválido');
          if ((state.lockedIds || new Set()).has(obj)) return err(100, 'A conta de anúncios não pode ser editada');
          state.metaWrites = state.metaWrites || []; state.metaWrites.push({ id: obj, fields: Object.fromEntries(form) });
          if (!state.metaStatusIgnored) state.metaStatus.set(obj, form.get('status'));
          return json(200, state.metaPostResponse || { success: true });
        }
        if (!form.has('bid_amount') && !form.has('daily_budget')) return err(100, 'nada para mudar');
        if (form.has('bid_amount')) state.metaBids.set(obj, Number(form.get('bid_amount')));
        if (form.has('daily_budget')) state.metaBudgets.set(obj, Number(form.get('daily_budget')));
        state.metaWrites = state.metaWrites || []; state.metaWrites.push({ id: obj, fields: Object.fromEntries(form) });
        if (state.metaAfterWrite) state.metaAfterWrite(obj);
        return json(200, state.metaPostResponse || { success: true });
      }
    }

    // ---------------- câmbio ----------------
    if (url.pathname.startsWith('/fx/')) {
      const mm = /\/fx\/(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})/.exec(url.pathname);
      const rates = {};
      if (mm) for (let d = mm[1], i = 0; d <= mm[2]; d = addDays(d, 1), i++) rates[d] = { BRL: Math.round((5.35 + Math.sin(i / 3) * 0.08) * 10000) / 10000 };
      return json(200, { base: 'USD', rates });
    }
    return json(404, { error: 'not found' });
  });

  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => {
    const p = server.address().port; const base = `http://127.0.0.1:${p}`;
    resolve({ server, state, port: p, env: { REDTRACK_API: `${base}/rt`, REDTRACK_MCP: `${base}/rt-mcp`, DIRECTADS_MCP: `${base}/da-mcp`, VTURB_API: `${base}/vt`, FX_API: `${base}/fx`, META_GRAPH: `${base}/graph`, VT_REFILL_MS: '1', VT_BURST: '500', VT_RETRY_MS: '5', RT_CLICKS_PER: '5000' }, rtKey, daKey, vtKey, close: () => new Promise((r) => server.close(r)) });
  }));
}

module.exports = { start, buildWorld, report, metaSpend, accountSpend, dateIn, spHour, localOf };
