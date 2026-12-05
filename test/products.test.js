'use strict';
// Produto que não depende de digitação perfeita no nome da campanha, e conjuntos/anúncios sem clique na lista.
// Cenário: campanha com o nome do produto digitado errado cai num produto à parte e mostra só parte dos
// conjuntos, porque os outros têm gasto na Meta e nenhum clique no RedTrack.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
let store, metrics, products, dir;
const DAY = '2026-10-14';
const C1 = '9001', C2 = '9002', C3 = '9003';
const cents = (v) => Math.round(v * 100) / 100;

test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-products-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1' });
  store = require('../server/db'); metrics = require('../server/metrics'); products = require('../server/products');
  const now = new Date().toISOString();
  store.upsert('rt_entities', [
    { kind: 'source', id: 'src', title: 'Facebook', extra: JSON.stringify({ alias: 'facebook' }), updated_at: now },
    { kind: 'campaign', id: 'rtc', title: 'Campanha Neurotamine - Meta', extra: '{}', updated_at: now },
    { kind: 'offer', id: 'n6', title: 'Neurotamine - Rede Everflow - DigiStore24 - 6 BOTTLES', extra: '{}', updated_at: now },
    { kind: 'offer', id: 'p6', title: 'PrimeHoney 6 potes - VSL Buygoods', extra: '{}', updated_at: now },
    { kind: 'offer', id: 'cc', title: 'CogniClear - Checkout Novo', extra: '{}', updated_at: now },
    { kind: 'offer', id: 'nr', title: 'NeuroRecall 2 potes - VSL JVZoo', extra: '{}', updated_at: now },
  ]);
  store.upsert('rt_names', [
    { kind: 'campaign', id: C1, name: '[Neurotamine][USA][1-5-3][CC][AD01-03-05][27/11]CA01', parent_id: '', updated_at: now },
    { kind: 'campaign', id: C2, name: '[Neurotomine][USA][1-10-1][BIDCAP][VALIDADOS][01/12]CA33', parent_id: '', updated_at: now },
    { kind: 'campaign', id: C3, name: '[primehoney][USA][1-1-3][BIDCAP][AD01][21/11]CA07', parent_id: '', updated_at: now },
    ...[1, 2, 3].map((i) => ({ kind: 'adgroup', id: `s${i}`, name: '[USA][50-65 ][H M]', parent_id: C2, updated_at: now })),
    ...[1, 2, 3].map((i) => ({ kind: 'ad', id: `a${i}`, name: `AD0${i}`, parent_id: `s${i}`, updated_at: now })),
  ]);
  const daily = (id, offer, clicks, cost, revenue, purchases) => store.run('INSERT OR REPLACE INTO rt_daily (date, source_id, campaign_id, offer_id, rt_campaign_id, clicks, cost, revenue, purchases, ic) VALUES (?,?,?,?,?,?,?,?,?,?)', DAY, 'src', 'rtc', offer, id, clicks, cost, revenue, purchases, 0);
  daily(C1, 'n6', 100, 100, 245, 1); daily(C2, 'n6', 14, 12, 0, 0); daily(C3, 'p6', 50, 40, 240, 1);
  // tráfego sem campanha de anúncio: o produto vem da oferta
  store.run('INSERT OR REPLACE INTO rt_daily (date, source_id, campaign_id, offer_id, rt_campaign_id, clicks, cost, revenue, purchases, ic) VALUES (?,?,?,?,?,?,?,?,?,?)', DAY, 'src', 'rtc', 'p6', '', 5, 0, 0, 0, 0);
  const ad = (i, clicks, cost) => store.run('INSERT OR REPLACE INTO rt_ad_daily (date, rt_campaign_id, rt_adgroup_id, rt_ad_id, clicks, cost, revenue, purchases, ic) VALUES (?,?,?,?,?,?,?,?,?)', DAY, C2, `s${i}`, `a${i}`, clicks, cost, 0, 0, 0);
  ad(1, 10, 7); ad(2, 3, 3); ad(3, 1, 2);
  // a Meta lista 11 conjuntos na campanha: 10 ligados com entrega (3 com clique no RedTrack) e 1 pausado, sem entrega
  const spend = { 1: 6.47, 2: 1.28, 3: 0.27, 4: 0.42, 5: 0.18, 6: 0.07, 7: 0.92, 8: 2.41, 9: 0.49, 10: 0.06 };
  for (let i = 1; i <= 11; i++) {
    store.run('INSERT OR REPLACE INTO meta_adsets (adset_id, account_id, campaign_id, name, status, effective_status, checked_at) VALUES (?,?,?,?,?,?,?)', `s${i}`, '1', C2, '[USA][50-65+][H+M]', i === 11 ? 'PAUSED' : 'ACTIVE', i === 11 ? 'PAUSED' : 'ACTIVE', now);
    store.run('INSERT OR REPLACE INTO meta_ad_review (ad_id, account_id, campaign_id, adset_id, name, status, own_status, checked_at) VALUES (?,?,?,?,?,?,?,?)', `a${i}`, '1', C2, `s${i}`, `AD${String(i).padStart(2, '0')}`, i === 11 ? 'ADSET_PAUSED' : 'ACTIVE', 'ACTIVE', now);
    if (spend[i]) store.run('INSERT OR REPLACE INTO meta_delivery_daily (account_id, campaign_id, adset_id, ad_id, date, spend, impressions, clicks, link_clicks, lpv, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)', '1', C2, `s${i}`, `a${i}`, DAY, spend[i], 10, 1, 1, 1, now);
  }
  products.reset();
});
test.after(() => { try { store.close(); } catch { /* já fechado */ } fs.rmSync(dir, { recursive: true, force: true }); });

test('produto: erro de digitação, maiúsculas e espaços caem no produto conhecido; o que não parece com nenhum fica como está', () => {
  assert.deepEqual(products.list(), ['CogniClear', 'NeuroRecall', 'Neurotamine', 'PrimeHoney']);
  assert.equal(products.canonical('Neurotomine'), 'Neurotamine');
  assert.equal(products.canonical('Neurotamin'), 'Neurotamine');
  assert.equal(products.canonical('Nuerotamine'), 'Neurotamine', 'duas letras trocadas de lugar');
  assert.equal(products.canonical('primehoney'), 'PrimeHoney');
  assert.equal(products.canonical('Prime Honey'), 'PrimeHoney');
  assert.equal(products.canonical('PrimeHoney'), 'PrimeHoney');
  assert.equal(products.canonical('CogniCler'), 'CogniClear');
  // nomes que não são erro de digitação de um produto conhecido não são mexidos
  for (const name of ['NewsBreak', 'Aquecimento', 'MemoFlow', 'Neuro', 'PH', '']) assert.equal(products.canonical(name), name);
  // produto conhecido nunca é trocado por outro parecido
  assert.equal(products.canonical('NeuroRecall'), 'NeuroRecall');
  // oferta: o kit e o resto do título saem
  assert.equal(products.ofOffer('PrimeHoney 6 potes - VSL Buygoods'), 'PrimeHoney');
  assert.equal(products.ofOffer('Neurotamine - Rede Everflow - DigiStore24 - 3 BOTTLES'), 'Neurotamine');
  assert.equal(products.ofOffer(''), '');
});

test('produto: junção manual (products.aliases) vale antes de tudo e some ao ser retirada', () => {
  store.setSetting('products.aliases', { NewsBreak: 'PrimeHoney', Neuro: 'Neurotamine' }); products.reset();
  assert.equal(products.canonical('NewsBreak'), 'PrimeHoney'); assert.equal(products.canonical('neuro'), 'Neurotamine');
  store.setSetting('products.aliases', {}); products.reset();
  assert.equal(products.canonical('NewsBreak'), 'NewsBreak');
});

test('relatório por produto: a campanha com o nome digitado errado soma no produto certo', () => {
  const rows = metrics.breakdown({ from: DAY, to: DAY, dim: 'product' }).rows;
  const by = Object.fromEntries(rows.map((r) => [r.label, r]));
  assert.deepEqual(Object.keys(by).sort(), ['Neurotamine', 'PrimeHoney']);
  assert.equal(cents(by.Neurotamine.spend), 112); assert.equal(by.Neurotamine.purchases, 1);
  // "[primehoney]" e o tráfego sem campanha (produto lido da oferta "PrimeHoney 6 potes - ...") ficam juntos
  assert.equal(cents(by.PrimeHoney.spend), 40); assert.equal(by.PrimeHoney.clicks, 55);
  // o filtro por produto acha a campanha do nome errado, e a campanha sai com o produto certo
  const camp = metrics.breakdown({ from: DAY, to: DAY, dim: 'meta_campaign', filters: { product: 'Neurotamine' } }).rows;
  assert.deepEqual(camp.map((r) => r.rt_campaign_id).sort(), [C1, C2]);
  assert.equal(camp.find((r) => r.rt_campaign_id === C2).product, 'Neurotamine');
});

test('aba Conjuntos: aparecem todos os conjuntos que a Meta lista, os sem clique com o gasto real, e o total não muda', () => {
  const b = metrics.breakdown({ from: DAY, to: DAY, dim: 'adset', filters: { rt_campaign_id: C2 } });
  assert.equal(b.rows.length, 11);
  assert.equal(cents(b.total.spend), 12, 'o gasto da campanha é o mesmo de antes');
  const by = Object.fromEntries(b.rows.map((r) => [r.key, r]));
  // sem clique: gasto real da Meta, zero cliques, nome e status lidos da Meta
  assert.equal(by.s8.spend, 2.41); assert.equal(by.s8.clicks, 0); assert.equal(by.s8.label, '[USA][50-65+][H+M]');
  assert.equal(by.s8.adset_status, 'ACTIVE'); assert.equal(by.s8.adset_effective, 'ACTIVE'); assert.equal(by.s8.rt_campaign_id, C2);
  assert.equal(by.s4.spend, 0.42); assert.equal(by.s10.spend, 0.06);
  // só listado (pausado, sem entrega): entra zerado, com o status para poder ativar
  assert.equal(by.s11.spend, 0); assert.equal(by.s11.adset_status, 'PAUSED');
  // os três com clique repartem o que sobra (12 − 4,55 dos sem clique), na proporção do custo do RedTrack
  const clicked = cents(by.s1.spend + by.s2.spend + by.s3.spend); assert.equal(clicked, 7.45);
  assert.ok(by.s1.spend > by.s2.spend && by.s2.spend > by.s3.spend);
  assert.equal(by.s1.clicks, 10);
});

test('aba Anúncios e criativos: anúncio sem clique entra com o nome da Meta; o que é só listado não entra nos criativos', () => {
  const ads = metrics.breakdown({ from: DAY, to: DAY, dim: 'ad', filters: { rt_campaign_id: C2 } });
  assert.equal(ads.rows.length, 11); assert.equal(cents(ads.total.spend), 12);
  const a8 = ads.rows.find((r) => r.key === 'a8');
  assert.equal(a8.label, 'AD08'); assert.equal(a8.spend, 2.41); assert.equal(a8.ad_status, 'ACTIVE'); assert.equal(a8.rt_adgroup_id, 's8');
  const a11 = ads.rows.find((r) => r.key === 'a11'); assert.equal(a11.spend, 0); assert.equal(a11.ad_effective, 'ADSET_PAUSED');
  // seleção de conjuntos (filtro das abas de dentro) também acha o anúncio sem clique
  assert.deepEqual(metrics.breakdown({ from: DAY, to: DAY, dim: 'ad', filters: { rt_adgroup_ids: 's8,s11' } }).rows.map((r) => r.key).sort(), ['a11', 'a8']);
  const cr = metrics.breakdown({ from: DAY, to: DAY, dim: 'creative_version', filters: { rt_campaign_id: C2 } });
  assert.equal(cents(cr.total.spend), 12);
  assert.ok(cr.rows.some((r) => r.label === 'AD08' && r.spend === 2.41));
  assert.ok(!cr.rows.some((r) => r.label === 'AD11'), 'anúncio sem entrega e sem clique não vira linha de criativo');
});

test('campanha sem nenhum clique no RedTrack: o gasto vai para os anúncios que a Meta entregou, não para "sem tracking"', () => {
  const now = new Date().toISOString(); const D2 = '2026-10-13';
  store.run('INSERT OR REPLACE INTO rt_daily (date, source_id, campaign_id, offer_id, rt_campaign_id, clicks, cost, revenue, purchases, ic) VALUES (?,?,?,?,?,?,?,?,?,?)', D2, 'src', 'rtc', 'n6', C2, 0, 5, 0, 0, 0);
  for (const [i, v] of [[4, 1], [5, 3]]) store.run('INSERT OR REPLACE INTO meta_delivery_daily (account_id, campaign_id, adset_id, ad_id, date, spend, impressions, clicks, link_clicks, lpv, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)', '1', C2, `s${i}`, `a${i}`, D2, v, 10, 0, 0, 0, now);
  const b = metrics.breakdown({ from: D2, to: D2, dim: 'creative_version', filters: { rt_campaign_id: C2 } });
  assert.equal(cents(b.total.spend), 5);
  assert.deepEqual(b.rows.map((r) => [r.label, r.spend]), [['AD05', 3.75], ['AD04', 1.25]]);
});
