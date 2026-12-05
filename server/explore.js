'use strict';
// Explorador: recortes ao vivo do RedTrack, com o GASTO vindo da Meta.
//
// O RedTrack recebe o gasto total de cada campanha e o reparte pela quantidade de cliques, como se o clique custasse
// igual em todo país, posicionamento ou horário. Aqui, com a fonte de gasto do painel na Meta:
//  1. o total de cada campanha é sempre o gasto oficial dela no período (o mesmo da aba Campanhas);
//  2. quando a Meta informa a divisão do recorte (país, posicionamento, região, hora do dia, dia), o gasto segue essa
//     divisão; a primeira dimensão do recorte que a Meta informa é a que manda;
//  3. nos recortes que a Meta não informa (aparelho, sistema, navegador, operadora, cidade...), o gasto oficial da
//     campanha é repartido dentro dela pela proporção do RedTrack.
// Volumes (cliques, checkouts, compras, comissão) continuam sendo os do RedTrack.
const store = require('./db');
const redtrack = require('./integrations/redtrack');
const reports = require('./integrations/meta-reports');
const panelTz = require('./timezone');

const NO_CLICK = '(sem clique no RedTrack)';
const nest = (rows) => { const out = new Map(); for (const r of rows) { if (!(r.spend > 0)) continue; if (!out.has(r.campaign_id)) out.set(r.campaign_id, new Map()); out.get(r.campaign_id).set(r.k, r.spend); } return out; };
const hourly = (from, to) => nest(store.all('SELECT campaign_id, hour k, SUM(spend) spend FROM meta_spend_hourly WHERE panel_tz = ? AND date >= ? AND date <= ? GROUP BY campaign_id, hour', panelTz.current(), from, to));
const daily = (from, to) => nest(store.all('SELECT campaign_id, date k, SUM(spend) spend FROM meta_spend_hourly WHERE panel_tz = ? AND date >= ? AND date <= ? GROUP BY campaign_id, date', panelTz.current(), from, to));
const text = (v) => String(v ?? '').trim().toLowerCase();
// Dimensões do Explorador que a Meta informa: de onde vem a divisão e como comparar o rótulo dela com o do RedTrack.
const SPLITS = {
  country: { name: 'country', get: reports.byCampaign, norm: (v) => String(v ?? '').trim().toUpperCase() },
  rt_placement: { name: 'placement', get: (f, t) => reports.breakdown('placement', f, t), norm: text },
  sub7: { name: 'placement', get: (f, t) => reports.breakdown('placement', f, t), norm: text },
  region: { name: 'region', get: (f, t) => reports.breakdown('region', f, t), norm: text },
  hour_of_day: { name: 'hour', get: hourly, norm: (v) => String(Number(v)), label: (k) => Number(k) },
  date: { name: 'date', get: daily, norm: (v) => String(v ?? '').slice(0, 10) },
};

async function explore({ from, to, group, filters = {} }) {
  const plain = async () => ({ ...(await redtrack.explore({ from, to, group, filters })), cost_source: 'redtrack' });
  if (store.getSetting('spend.source') !== 'meta') return plain();
  // Gasto oficial de cada campanha no período do painel, com os mesmos filtros (oferta, fonte, campanha).
  const official = new Map();
  try { for (const r of require('./metrics').breakdown({ from, to, dim: 'meta_campaign', filters }).rows) if (r.rt_campaign_id) official.set(String(r.rt_campaign_id), r.spend); }
  catch (e) { console.error(`[explorador] gasto oficial por campanha indisponível: ${e.message}`); }
  // A primeira dimensão do recorte com divisão gravada da Meta manda.
  let dim = null, split = null, def = null;
  for (const g of group) { const d = SPLITS[g]; if (!d) continue; const data = d.get(from, to); if (data.size) { dim = g; split = data; def = d; break; } }
  if (!split && !official.size) return plain();

  // Mesmo recorte, aberto também por campanha da Meta, para acertar o gasto campanha a campanha.
  const fine = [...new Set([...group, 'rt_campaign_id'])];
  const res = await redtrack.explore({ from, to, group: fine, filters });
  const byId = new Map();
  for (const r of res.rows) { const id = String(r.rt_campaign_id || ''); if (!byId.has(id)) byId.set(id, []); byId.get(id).push({ ...r }); }
  // Campanha com gasto oficial e nenhum clique no RedTrack no recorte: entra mesmo assim, para o total fechar.
  for (const [id, spend] of official) if (spend > 0.005 && !byId.has(id)) byId.set(id, []);

  const blank = (id, values) => ({ ...Object.fromEntries(fine.map((g) => [g, g === 'rt_campaign_id' ? id : g in values ? values[g] : NO_CLICK])), cost: 0, revenue: 0, clicks: 0, lp_clicks: 0, ic: 0, payinfo: 0, purchases: 0 });
  // Reparte `target` entre as linhas na proporção do custo do RedTrack; sem custo, pelos cliques; sem cliques, em partes iguais.
  const spread = (rows, target) => {
    const base = rows.reduce((a, r) => a + (r.cost || 0), 0); const clicks = rows.reduce((a, r) => a + (r.clicks || 0), 0);
    for (const r of rows) r.cost = target * (base > 0 ? (r.cost || 0) / base : clicks > 0 ? (r.clicks || 0) / clicks : 1 / rows.length);
  };
  const out = []; let bySplit = 0, byCampaign = 0, fallback = 0;
  for (const [id, rows] of byId) {
    const shares = split ? split.get(id) : null; const total = shares ? [...shares.values()].reduce((a, b) => a + b, 0) : 0;
    const spend = official.has(id) ? official.get(id) : total > 0 ? total : null;
    if (spend === null) { for (const r of rows) { fallback += r.cost || 0; out.push(r); } continue; } // campanha sem leitura da Meta
    if (!(total > 0)) {
      // Sem divisão da Meta para este recorte: gasto oficial da campanha, repartido pela proporção do RedTrack.
      if (!rows.length) { if (spend > 0.005) out.push({ ...blank(id, {}), cost: spend }); }
      else { spread(rows, spend); out.push(...rows); }
      byCampaign += spend; continue;
    }
    bySplit += spend;
    const labels = new Map(); for (const [k] of shares) labels.set(def.norm(k), k);
    const keys = new Set([...labels.keys(), ...rows.map((r) => def.norm(r[dim]))]);
    for (const k of keys) {
      const target = spend * ((shares.get(labels.get(k)) || 0) / total);
      const mine = rows.filter((r) => def.norm(r[dim]) === k);
      // A Meta gastou num recorte de onde o RedTrack não registrou clique: o gasto aparece mesmo assim.
      if (!mine.length) { if (target > 0.005) out.push({ ...blank(id, { [dim]: def.label ? def.label(labels.get(k)) : labels.get(k) }), cost: target }); continue; }
      spread(mine, target); out.push(...mine);
    }
  }
  // Volta ao recorte pedido (soma as campanhas).
  const merged = new Map(); const dims = new Set(fine);
  for (const r of out) {
    const key = group.map((g) => (SPLITS[g] && g === dim ? def.norm(r[g]) : r[g] ?? '')).join('\u0001');
    let acc = merged.get(key);
    // As dimensões do recorte são rótulos (hora do dia pode vir como número): só as métricas são somadas.
    if (!acc) { acc = {}; for (const [k, v] of Object.entries(r)) { if (group.includes(k)) acc[k] = v; else if (!dims.has(k)) acc[k] = typeof v === 'number' ? 0 : v; } merged.set(key, acc); }
    for (const [k, v] of Object.entries(r)) if (typeof v === 'number' && !dims.has(k)) acc[k] = (acc[k] || 0) + v;
  }
  return { rows: [...merged.values()], cached: res.cached, at: res.at, cost_source: 'meta', cost_split: split ? def.name : 'campaign',
    cost_note: { split_spend: bySplit, campaign_spend: byCampaign, redtrack_spend: fallback, read_at: (reports.status() || {}).at || null } };
}

module.exports = { explore, NO_CLICK, SPLITS };
