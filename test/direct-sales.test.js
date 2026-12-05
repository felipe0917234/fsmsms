'use strict';
// Vendas fora do H&W (ofertas da Everflow): notificação a partir da compra no RedTrack e página nova no Ao vivo.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let store; let direct; let dir; let seq = 0;
const now = Date.now(); const iso = (ms) => new Date(now - ms).toISOString();
function conv(over = {}) {
  const row = { id: `c${++seq}`, conv_time: iso(60000), date: '2026-11-27', type: 'Purchase', is_purchase: 1, payout: 245, status: 'approved',
    offer: 'Neurotamine - Rede Everflow - DigiStore24 - 6 BOTTLES', network: 'Everflow', rt_campaign: '[Neurotamine][USA][1-1-3]CA07', clickid: `clk${seq}`, ...over };
  store.upsert('rt_conversions', [row]); return row;
}
const queued = () => store.all("SELECT key, kind, message FROM push_queue WHERE key LIKE 'sale:rt:%' ORDER BY key");

test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-direct-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0' });
  store = require('../server/db');
  direct = require('../server/direct-sales');
  store.setSetting('notify.enabled', true);
});
test.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('compra da Everflow no RedTrack vira notificação de venda, uma vez só', () => {
  const a = conv();
  conv({ network: 'H&W Hub', offer: 'PrimeHoney 6 potes - VSL Buygoods' }); // venda do H&W: quem avisa é o H&W
  conv({ type: 'InitiateCheckout', is_purchase: 0, payout: 0 });             // checkout não é venda
  conv({ dup: 'x' });                                                        // compra repetida
  conv({ status: 'rejected' });
  conv({ conv_time: iso(72 * 3600000) });                                    // antiga: não avisa
  assert.equal(direct.notifyNew({ now }), 1);
  const q = queued(); assert.equal(q.length, 1); assert.equal(q[0].key, `sale:rt:${a.id}`); assert.equal(q[0].kind, 'sale');
  const msg = JSON.parse(q[0].message); assert.match(msg.body + msg.title, /245/);
  assert.equal(direct.notifyNew({ now }), 0, 'não repete');
  assert.equal(queued().length, 1);
});

test('venda que também chegou pelo H&W não avisa de novo; notificações desligadas não enfileiram', () => {
  const b = conv({ clickid: 'clk_hw' });
  store.upsert('hw_orders', [{ id: 'o1', order_number: 'o1', status: 'PAID', paid_at: iso(60000), date: '2026-11-27', product: 'X', net: 245, clickid: 'clk_hw' }]);
  assert.equal(direct.notifyNew({ now }), 0);
  assert.ok(!queued().some((r) => r.key === `sale:rt:${b.id}`));
  conv(); store.setSetting('notify.enabled', false);
  assert.equal(direct.notifyNew({ now }), 0);
  store.setSetting('notify.enabled', true);
  assert.equal(direct.notifyNew({ now }), 1);
});

test('total do dia soma as vendas diretas; a leitura de minuto em minuto só roda com tráfego nessas ofertas', async () => {
  const t = direct.dayTotals('2026-11-27'); assert.equal(t.count, 4); assert.equal(t.net, 4 * 245);
  assert.equal(direct.active(now), true);
  let pulls = 0; const out = await direct.tick({ pull: async () => { pulls++; } });
  assert.equal(pulls, 1); assert.equal(out.read, true);
  store.setSetting('direct_sales.networks', []);
  assert.equal(direct.active(now), false); assert.deepEqual(await direct.tick({ pull: async () => { pulls++; } }), { skipped: 'sem fontes' }); assert.equal(pulls, 1);
  store.setSetting('direct_sales.networks', ['Outra rede']);
  assert.equal(direct.active(now), false, 'sem clique nem conversão dessa rede');
  store.upsert('rt_entities', [{ kind: 'offer', id: 'of_x', title: 'Oferta X', extra: JSON.stringify({ network: 'Outra rede' }) }]);
  store.upsert('rt_daily', [{ date: new Date(now).toISOString().slice(0, 10), campaign_id: 'c', offer_id: 'of_x', source_id: 's', rt_campaign_id: 'r', clicks: 3 }]);
  assert.equal(direct.active(now), true, 'clique numa oferta dessa rede');
});

test('página do Neurotamine é reconhecida no Ao vivo, com os dois kits na ordem dos botões', () => {
  const back = require('../server/backredirect');
  assert.equal(back.kind('https://loja-exemplo.com/n3ur0t4m1n3/'), 'page');
  assert.equal(back.kind('https://loja-exemplo.com/n3ur0t4m1n3ml02/'), 'page', 'a segunda VSL do split também');
  assert.equal(back.kind('https://loja-exemplo.com/n3ur0t4m1n3ml03/'), '');
  assert.equal(back.kind('https://loja-exemplo.com/outra/'), '');
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'page-live.js'), 'utf8');
  assert.equal(script.split('|n3ur0t4m1n3|n3ur0t4m1n3ml02)').length - 1, 2);
  const visit = { id: 'a'.repeat(32), site: 's', page: 'https://loja-exemplo.com/n3ur0t4m1n3/', from_page: '', clickid: 'clickid_neuro_1', first_at: now - 5000, shown: '' };
  back.record(visit, { elapsed_ms: 4000, checkouts: [
    { n: 1, clickid: 'clickid_neuro_1', target: 'https://trk.loja-exemplo.com/click/1', elapsed_ms: 3000, checkout_key: '' },
    { n: 2, clickid: 'clickid_neuro_1', target: 'https://trk.loja-exemplo.com/click/2', elapsed_ms: 3500, checkout_key: '' },
    { n: 3, clickid: 'clickid_neuro_1', target: 'https://trk.loja-exemplo.com/click/3', elapsed_ms: 3600, checkout_key: '' },
  ] }, now);
  assert.deepEqual(store.all('SELECT n, kit FROM page_checkouts WHERE visit_id = ? ORDER BY n', visit.id).map((r) => `${r.n}:${r.kit}`), ['1:6 potes', '2:3 potes']);
  const ml02 = { ...visit, id: 'b'.repeat(32), page: 'https://loja-exemplo.com/n3ur0t4m1n3ml02/', clickid: 'clickid_neuro_2', shown: 'https://anuncio-exemplo.site/' };
  back.record(ml02, { elapsed_ms: 4000, checkouts: [{ n: 1, clickid: 'clickid_neuro_2', target: 'https://trk.loja-exemplo.com/click/2', elapsed_ms: 3000, checkout_key: '' }] }, now);
  assert.deepEqual(store.all('SELECT kit, shown FROM page_checkouts WHERE visit_id = ?', ml02.id), [{ kit: '3 potes', shown: 'https://anuncio-exemplo.site/' }]);
});

test('Ao vivo soma as vendas fora do H&W às vendas do H&W, sem contar duas vezes', () => {
  const live = require('../server/live');
  const day = '2026-11-20'; const at = (h) => `${day}T${h}:00.000Z`;
  store.setSetting('direct_sales.networks', ['Everflow']);
  store.upsert('hw_orders', [{ id: 'hwA', order_number: 'hwA', status: 'PAID', paid_at: at('18:00'), created_at: at('18:00'), date: day, product: 'PrimeHoney HT', net: 240, clickid: 'clkLiveHW' }]);
  store.upsert('rt_conversions', [
    { id: 'lvP1', conv_time: at('18:00'), date: day, type: 'Purchase', is_purchase: 1, payout: 240, offer: 'PrimeHoney 6 potes', network: 'H&W Hub', clickid: 'clkLiveHW', country: 'US', rt_campaign: 'c1' },
    { id: 'lvP2', conv_time: at('20:30'), date: day, type: 'Purchase', is_purchase: 1, payout: 245, offer: 'Neurotamine - 6 BOTTLES', network: 'Everflow', clickid: 'clkLiveEF', country: 'US', rt_campaign: 'c2' },
    { id: 'lvI2', conv_time: at('20:10'), date: day, type: 'InitiateCheckout', is_purchase: 0, payout: 0, offer: 'Neurotamine - 6 BOTTLES', network: 'Everflow', clickid: 'clkLiveEF', country: 'US', rt_campaign: 'c2' },
  ]);
  const f = live.feed({ date: day });
  assert.equal(f.kpis.sales, 2); assert.equal(f.kpis.sales_direct, 1); assert.equal(f.kpis.revenue, 485);
  assert.equal(f.kpis.last_sale_at, at('20:30'));
  assert.ok(!f.warnings.some((w) => w.clickid === 'clkLiveEF'), 'venda da Everflow não é aviso de compra sem pedido da H&W');
});
