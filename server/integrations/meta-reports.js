'use strict';
// Relatórios da Meta além do gasto por hora (somente GET), os mesmos do Gerenciador de Anúncios:
//  - país, posicionamento e região: quanto cada campanha gastou em cada um (Detalhamento › Por veiculação);
//  - entrega por anúncio: impressões, cliques, cliques no link e visualizações da página, por dia.
//
// Motivação: o RedTrack reparte o custo pela quantidade de cliques, como se o clique custasse igual em todo país;
// com o gasto por país informado pela Meta o resultado de cada país pode se inverter.
//
// A Meta entrega esses detalhamentos por DIA da conta (não cruza com hora). Aqui fica guardada a divisão de cada
// campanha em cada dia da conta; quem usa (server/explore.js) aplica a divisão ao gasto oficial da campanha no
// período do painel. O detalhamento por aparelho (impression_device) vem vazio pela API e não é coletado.
const store = require('../db');
const meta = require('./meta');
const metaSpend = require('./meta-spend');
const { addDays, dateInTz } = require('../util');

const STATE = 'meta_country.last_sync';
const CHUNK = 7;                // dias por pedido
const EVERY = 30 * 60000;      // essas divisões mudam devagar: uma leitura a cada 30 minutos basta
const dateOK = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const int = (v) => Math.max(0, Math.round(Number(v) || 0));
const bad = (what) => new Error(`Meta: linha inválida no relatório ${what}. Última leitura preservada.`);

/** Nome do posicionamento como o RedTrack recebe do anúncio (macro {{placement}} da Meta). */
function placementLabel(platform, position, device) {
  const p = String(platform || '').toLowerCase(); const pos = String(position || '').toLowerCase(); const dev = String(device || '').toLowerCase();
  if (p === 'facebook') {
    if (pos === 'feed') return dev === 'desktop' ? 'Facebook_Desktop_Feed' : 'Facebook_Mobile_Feed';
    return { facebook_reels: 'Facebook_Mobile_Reels', facebook_stories: 'Facebook_Stories', marketplace: 'Facebook_Marketplace', facebook_profile_feed: 'Facebook_Profile_Feed',
      instream_video: 'Facebook_Instream_Video', facebook_notification: 'Facebook_Notification', right_hand_column: 'Facebook_Right_Column', video_feeds: 'Facebook_Video_Feeds' }[pos] || 'Others';
  }
  if (p === 'instagram') {
    return { feed: 'Instagram_Feed', instagram_reels: 'Instagram_Reels', instagram_stories: 'Instagram_Stories', instagram_explore: 'Instagram_Explore',
      instagram_explore_grid_home: 'Instagram_Explore_Grid_Home', instagram_profile_feed: 'Instagram_Profile_Feed' }[pos] || 'Others';
  }
  return 'Others';
}

// Cada relatório: como pedir, como ler uma linha e onde gravar. `first` = dias da primeira leitura de uma conta.
const REPORTS = {
  country: { first: 35, params: { level: 'campaign', breakdowns: 'country', fields: 'campaign_id,spend,impressions,inline_link_clicks' },
    key: (r) => String(r.country || '').trim().toUpperCase().slice(0, 12) || '??' },
  placement: { first: 35, params: { level: 'campaign', breakdowns: 'publisher_platform,platform_position,device_platform', fields: 'campaign_id,spend,impressions,inline_link_clicks' },
    key: (r) => placementLabel(r.publisher_platform, r.platform_position, r.device_platform) },
  region: { first: 14, params: { level: 'campaign', breakdowns: 'region', fields: 'campaign_id,spend,impressions,inline_link_clicks' },
    key: (r) => String(r.region || '').trim().slice(0, 80) || 'Unknown' },
  delivery: { first: 35, params: { level: 'ad', fields: 'campaign_id,adset_id,ad_id,spend,impressions,clicks,inline_link_clicks,actions' } },
};

async function read(account, token, name, from, to) {
  const def = REPORTS[name];
  const rows = await metaSpend.pages(`act_${account.id}/insights`, token, { ...def.params, time_increment: 1, time_range: JSON.stringify({ since: from, until: to }) });
  const base = (r) => {
    const id = String(r.campaign_id || ''); const date = String(r.date_start || ''); const spend = Number(r.spend || 0);
    if (!/^\d+$/.test(id) || !dateOK(date) || date < from || date > to || !Number.isFinite(spend) || spend < 0) throw bad(name);
    return { campaign_id: id, date, spend, impressions: int(r.impressions), link_clicks: int(r.inline_link_clicks) };
  };
  if (name === 'delivery') {
    return rows.map((r) => {
      const b = base(r); const adset = String(r.adset_id || ''); const ad = String(r.ad_id || '');
      if (!/^\d+$/.test(adset) || !/^\d+$/.test(ad)) throw bad(name);
      const lpv = (Array.isArray(r.actions) ? r.actions : []).find((a) => a && a.action_type === 'landing_page_view');
      return { ...b, adset_id: adset, ad_id: ad, clicks: int(r.clicks), lpv: int(lpv && lpv.value) };
    });
  }
  // Vários posicionamentos da Meta podem cair no mesmo nome (ex.: feed no app e no navegador): soma por nome.
  const sum = new Map();
  for (const r of rows) {
    const b = base(r); const key = def.key(r); const k = `${b.campaign_id}|${b.date}|${key}`;
    const acc = sum.get(k); if (acc) { acc.spend += b.spend; acc.impressions += b.impressions; acc.link_clicks += b.link_clicks; } else sum.set(k, { ...b, key });
  }
  return [...sum.values()];
}

function save(account, name, from, to, data, now) {
  let n = 0;
  store.tx(() => {
    if (name === 'country') {
      store.run('DELETE FROM meta_spend_country WHERE account_id = ? AND date >= ? AND date <= ?', account.id, from, to);
      for (const r of data) if (r.spend > 0 || r.impressions > 0) { n++;
        store.run('INSERT OR REPLACE INTO meta_spend_country (account_id, campaign_id, date, country, spend, impressions, clicks, updated_at) VALUES (?,?,?,?,?,?,?,?)', account.id, r.campaign_id, r.date, r.key, r.spend, r.impressions, r.link_clicks, now); }
    } else if (name === 'delivery') {
      store.run('DELETE FROM meta_delivery_daily WHERE account_id = ? AND date >= ? AND date <= ?', account.id, from, to);
      for (const r of data) if (r.spend > 0 || r.impressions > 0) { n++;
        store.run('INSERT OR REPLACE INTO meta_delivery_daily (account_id, campaign_id, adset_id, ad_id, date, spend, impressions, clicks, link_clicks, lpv, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
          account.id, r.campaign_id, r.adset_id, r.ad_id, r.date, r.spend, r.impressions, r.clicks, r.link_clicks, r.lpv, now); }
    } else {
      store.run('DELETE FROM meta_spend_breakdown WHERE account_id = ? AND kind = ? AND date >= ? AND date <= ?', account.id, name, from, to);
      for (const r of data) if (r.spend > 0 || r.impressions > 0) { n++;
        store.run('INSERT OR REPLACE INTO meta_spend_breakdown (account_id, campaign_id, date, kind, key, spend, impressions, clicks, updated_at) VALUES (?,?,?,?,?,?,?,?,?)', account.id, r.campaign_id, r.date, name, r.key, r.spend, r.impressions, r.link_clicks, now); }
    }
  });
  return n;
}
const known = (account, name) => !!(name === 'country' ? store.get('SELECT 1 x FROM meta_spend_country WHERE account_id = ? LIMIT 1', account.id)
  : name === 'delivery' ? store.get('SELECT 1 x FROM meta_delivery_daily WHERE account_id = ? LIMIT 1', account.id)
    : store.get('SELECT 1 x FROM meta_spend_breakdown WHERE account_id = ? AND kind = ? LIMIT 1', account.id, name));

let running = null;
/** Lê os relatórios das contas que já têm leitura oficial de gasto. `from`/`to` (dias) forçam um período. */
async function sync(opts = {}) {
  if (running) return running;
  if (!meta.configured()) return { skipped: true, message: 'Meta: token não cadastrado.' };
  const last = store.snapshot(STATE)?.value;
  if (!opts.force && !opts.from && last && Date.now() - Date.parse(last.at) < EVERY) return { skipped: true, message: 'Leitura ainda recente.' };
  running = (async () => {
    const accounts = store.all('SELECT id, name, timezone FROM meta_spend_accounts WHERE error IS NULL AND succeeded_at IS NOT NULL AND timezone IS NOT NULL');
    const names = opts.only ? [].concat(opts.only).filter((n) => REPORTS[n]) : Object.keys(REPORTS);
    const errors = []; const per = Object.fromEntries(names.map((n) => [n, { ok: 0, rows: 0 }])); let ok = 0, rows = 0;
    for (const a of accounts) {
      const today = dateInTz(new Date(), a.timezone); let allOk = true;
      for (const name of names) {
        try {
          const from = opts.from || addDays(today, known(a, name) ? -2 : -REPORTS[name].first); const to = opts.to && opts.to < today ? opts.to : today;
          if (!dateOK(from) || from > to) continue;
          // Em pedaços de 7 dias: o relatório por anúncio de 35 dias de uma conta grande estoura na Meta ("erro inesperado").
          // Só grava depois de todos os pedaços chegarem, para não ficar com buraco no meio do período.
          let data, failure;
          for (const token of meta.tokens()) {
            try { data = []; for (let start = from; start <= to; start = addDays(start, CHUNK)) data.push(...await read(a, token, name, start, addDays(start, CHUNK - 1) < to ? addDays(start, CHUNK - 1) : to)); break; }
            catch (e) { failure = e; data = null; }
          }
          if (!data) throw failure || new Error('Meta: nenhum token disponível.');
          const n = save(a, name, from, to, data, new Date().toISOString());
          per[name].ok++; per[name].rows += n; rows += n;
        } catch (e) { allOk = false; errors.push(`${a.name} (${name}): ${meta.safeError(e.message).slice(0, 200)}`); }
      }
      if (allOk) ok++;
    }
    const result = { at: new Date().toISOString(), accounts: accounts.length, ok, rows, reports: per, errors: errors.slice(0, 20) };
    store.snapshot(STATE, result);
    return result;
  })();
  try { return await running; } finally { running = null; }
}

const nest = (rows) => { const out = new Map(); for (const r of rows) { if (!(r.spend > 0)) continue; if (!out.has(r.campaign_id)) out.set(r.campaign_id, new Map()); out.get(r.campaign_id).set(r.k, r.spend); } return out; };
/** Gasto por país de cada campanha somando os dias [from, to] da conta: Map(campanha -> Map(país -> gasto)). */
const byCampaign = (from, to) => nest(store.all('SELECT campaign_id, country k, SUM(spend) spend FROM meta_spend_country WHERE date >= ? AND date <= ? GROUP BY campaign_id, country', from, to));
/** O mesmo para posicionamento ("placement") ou região ("region"). */
const breakdown = (kind, from, to) => nest(store.all('SELECT campaign_id, key k, SUM(spend) spend FROM meta_spend_breakdown WHERE kind = ? AND date >= ? AND date <= ? GROUP BY campaign_id, key', kind, from, to));

const ZERO = () => ({ spend: 0, impressions: 0, clicks: 0, link_clicks: 0, lpv: 0 });
const add = (a, r) => { a.spend += r.spend || 0; a.impressions += r.impressions || 0; a.clicks += r.clicks || 0; a.link_clicks += r.link_clicks || 0; a.lpv += r.lpv || 0; return a; };
/** Entrega dentro da Meta no período (dias da conta), por campanha, conjunto, anúncio e campanha/dia. */
function delivery(from, to) {
  const out = { byCampaign: new Map(), byAdset: new Map(), byAd: new Map(), byCampaignDate: new Map() };
  const put = (map, key, r) => { if (!map.has(key)) map.set(key, ZERO()); add(map.get(key), r); };
  for (const r of store.all(`SELECT campaign_id, adset_id, ad_id, date, SUM(spend) spend, SUM(impressions) impressions, SUM(clicks) clicks, SUM(link_clicks) link_clicks, SUM(lpv) lpv
    FROM meta_delivery_daily WHERE date >= ? AND date <= ? GROUP BY campaign_id, adset_id, ad_id, date`, from, to)) {
    put(out.byCampaign, r.campaign_id, r); put(out.byAdset, r.adset_id, r); put(out.byAd, r.ad_id, r); put(out.byCampaignDate, `${r.campaign_id}|${r.date}`, r);
  }
  return out;
}
/** Taxas calculadas só com números da Meta (gasto, impressões e cliques da mesma leitura). */
function rates(f) {
  if (!f || !(f.impressions > 0 || f.spend > 0)) return null;
  const div = (a, b) => (b > 0 ? a / b : null);
  return { ...f, cpm: div(f.spend * 1000, f.impressions), ctr: div(f.link_clicks, f.impressions), ctr_all: div(f.clicks, f.impressions), cpc: div(f.spend, f.link_clicks), cpc_all: div(f.spend, f.clicks),
    cost_per_lpv: div(f.spend, f.lpv), connect: div(f.lpv, f.link_clicks) };
}

const status = () => store.snapshot(STATE)?.value || null;

module.exports = { sync, byCampaign, breakdown, delivery, rates, add, ZERO, placementLabel, status, REPORTS };
