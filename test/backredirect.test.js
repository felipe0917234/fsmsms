'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
let dir, store, pages, recovery, site;
const origin = 'https://loja-exemplo.com', start = Date.parse('2026-10-14T18:00:00Z');
const click = 'test-click-123456';
const signal = (extra = {}) => ({ id: 'a'.repeat(32), seq: 1, page: origin + '/ph-bk/', clickid: click, elapsed_ms: 0, visible: true, ...extra });
const checkout = (extra = {}) => ({ n: 1, clickid: click, target: 'https://trk.loja-exemplo.com/click/3?private=omit', elapsed_ms: 1000, ...extra });
const conversion = (extra = {}) => ({ id: 'sale', is_purchase: 1, clickid: click, conv_time: new Date(start + 10000).toISOString(), date: '2026-10-14', payout: 120, ...extra });
test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-backredirect-'));
  process.env.DATA_DIR = dir; process.env.NO_SCHEDULER = '1';
  store = require('../server/db'); pages = require('../server/page-live'); recovery = require('../server/backredirect');
  site = pages.configure({ origins: [origin] }).site;
});
test.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
test.beforeEach(() => { for (const table of ['page_checkouts', 'page_visits', 'rt_conversions']) store.run('DELETE FROM ' + table); });
function entry(extra = {}) { pages.receive(site, origin, signal(extra), '', start); }
function exit(extra = {}, at = start + 1000) { pages.receive(site, origin, signal({ seq: 2, elapsed_ms: 1000, checkouts: [checkout()], ...extra }), '', at); }

test('CogniClear reconhece a saída da VSL e da recuperação sem aceitar kits de outro produto', () => {
  for (const [path, expected, id] of [['/c0gn1/', 'page', 'c'.repeat(32)], ['/cogni-bk/', 'backredirect', 'd'.repeat(32)]]) {
    const page = origin + path, key = 'dtc1_' + id + '_1';
    entry({ id, page });
    exit({ id, page, checkouts: [checkout({ target: 'https://trk.loja-exemplo.com/click?clickid=' + click, checkout_key: key })] });
    const result = recovery.decorate(conversion({ checkout_key: key, checkout_key_status: 'valid' }));
    assert.equal(result.checkout_origin, expected); assert.equal(result.checkout_page, page);
    assert.equal(result.checkout_kit, 'Kit selecionado no checkout');
    exit({ id, page, seq: 3, checkouts: [checkout({ n: 2 })] });
  }
  assert.equal(store.get('SELECT COUNT(*) n FROM page_checkouts').n, 2);
  const snap = recovery.snapshot({ date: '2026-10-14' }, start + 20000);
  assert.equal(snap.kpis.entries, 1); assert.equal(snap.kpis.checkout_visits, 1); assert.equal(snap.sessions.length, 1);
  assert.equal(recovery.kind(origin + '/c0gn1-wrong'), '');
});
test('entrada sem clique, compra anterior e clique errado nunca atribuem venda ao backredirect', () => {
  entry(); store.upsert('rt_conversions', [conversion()]);
  assert.equal(recovery.snapshot({ date: '2026-10-14' }, start + 20000).kpis.sales, 0);
  exit();
  assert.equal(recovery.evidence(conversion({ clickid: 'other-click-1234' })), null);
  assert.equal(recovery.evidence(conversion({ conv_time: new Date(start).toISOString() })), null);
  assert.equal(recovery.evidence(conversion({ dup: 'true' })), null);
  assert.equal(recovery.evidence(conversion({ is_purchase: 0 })), null);
  assert.equal(recovery.evidence(conversion({ conv_time: new Date(start + 8 * 86400000).toISOString() })), null);
});
test('venda exige mesmo clique; deduplica sinais e preserva evidência após a retenção da visita', () => {
  entry({ from_page: origin + '/pr1m3ml02/?email=private' }); exit();
  exit(); exit({ seq: 3, elapsed_ms: 15000 }, start + 15000);
  assert.equal(store.get('SELECT COUNT(*) n FROM page_checkouts').n, 1);
  const evidence = recovery.evidence(conversion());
  assert.equal(evidence.kind, 'backredirect'); assert.equal(evidence.kit, '6 potes');
  assert.equal(evidence.from_page, origin + '/pr1m3ml02/'); assert.ok(!JSON.stringify(evidence).includes('private'));
  store.upsert('rt_conversions', [conversion()]);
  const data = recovery.snapshot({ date: '2026-10-14' }, start + 20000);
  assert.equal(data.kpis.entries, 1); assert.equal(data.kpis.checkout_visits, 1); assert.equal(data.kpis.sales, 1); assert.equal(data.kpis.commission, 120);
  assert.equal(data.sessions[0].purchases, 1);
  store.run('DELETE FROM page_visits'); assert.equal(recovery.decorate(conversion()).checkout_origin, 'backredirect');
});
test('última saída antes da compra vence; saída futura não altera a origem histórica', () => {
  entry(); exit();
  const vsl = { id: 'b'.repeat(32), page: origin + '/pr1m3/' };
  pages.receive(site, origin, signal(vsl), '', start + 2000);
  pages.receive(site, origin, signal({ ...vsl, seq: 2, elapsed_ms: 1000, checkouts: [checkout()] }), '', start + 3000);
  assert.equal(recovery.decorate(conversion()).checkout_origin, 'page');
  exit({ seq: 3, elapsed_ms: 20000, checkouts: [checkout({ n: 2, elapsed_ms: 20000 })] }, start + 20000);
  assert.equal(recovery.decorate(conversion()).checkout_origin, 'page');
  assert.equal(recovery.decorate(conversion({ conv_time: new Date(start + 30000).toISOString() })).checkout_origin, 'backredirect');
});
test('sinal atrasado mantém a hora do clique, inclusive fora de ordem; campos inválidos são ignorados', () => {
  entry(); pages.receive(site, origin, signal({ seq: 3, elapsed_ms: 2000 }), '', start + 2000);
  exit({ elapsed_ms: 2000 }, start + 2000);
  assert.equal(store.get('SELECT at FROM page_checkouts').at, start + 1000);
  exit({ seq: 4, checkouts: [checkout({ n: 2, target: 'https://evil.test/click/3' }), checkout({ n: 3, clickid: 'wrong-click-1234' }), checkout({ n: 4, elapsed_ms: 2000 })] });
  assert.equal(store.get('SELECT COUNT(*) n FROM page_checkouts').n, 1);
  assert.equal(recovery.fromPage('https://elsewhere.test/path?secret=1', origin), '');
  assert.equal(recovery.kind(origin + '/unrelated'), '');
});
test('dia da compra e dia da entrada seguem o fuso, sem limitar vendas às 100 linhas exibidas', () => {
  entry(); exit();
  for (let i = 0; i < 105; i++) store.upsert('rt_conversions', [conversion({ id: 's' + i })]);
  const data = recovery.snapshot({ date: '2026-10-14' }, start + 20000);
  assert.equal(data.kpis.sales, 105); assert.equal(data.sales.length, 100);
  assert.equal(recovery.snapshot({ date: '2026-10-13' }, start + 20000).kpis.entries, 0);
});
test('saídas de páginas distintas com horário empatado deixam a origem não identificada', () => {
  entry(); exit();
  const other = { id: 'b'.repeat(32), page: origin + '/pr1m3/' };
  pages.receive(site, origin, signal(other), '', start);
  exit({ ...other });
  assert.equal(recovery.evidence(conversion()), null);
});

test('listicle: IC, pagamento e compra com outro clickid vinculam a saída exata, mesmo após voltar à VSL', () => {
  const key = 'dtc1_' + 'a'.repeat(32) + '_1';
  entry({ from_page: origin + '/pr1m3ml02/' }); exit({ checkouts: [checkout({ checkout_key: key })] });
  const vsl = { id: 'b'.repeat(32), page: origin + '/pr1m3/' };
  pages.receive(site, origin, signal(vsl), '', start + 2000);
  exit({ ...vsl, checkouts: [checkout({ checkout_key: 'dtc1_' + vsl.id + '_1' })] }, start + 3000);
  const sale = conversion({ clickid: 'listicle-new-id-123', checkout_key: key, checkout_key_status: 'valid', country: 'US', rt_campaign: 'Campanha real' });
  const ic = { ...sale, id: 'ic', is_purchase: 0, type: 'InitiateCheckout', conv_time: new Date(start + 1500).toISOString() };
  store.upsert('rt_conversions', [ic]);
  let snap = recovery.snapshot({ date: '2026-10-14' }, start + 20000);
  assert.equal(snap.sessions[0].checkout, 'Entrou no checkout'); assert.equal(snap.kpis.sales, 0);
  assert.equal(recovery.evidence(ic), null); assert.equal(recovery.evidence(ic, false).visit_id, 'a'.repeat(32));
  store.upsert('rt_conversions', [{ ...sale, id: 'pay', is_purchase: 0, type: 'AddPaymentInfo' }]);
  snap = recovery.snapshot({ date: '2026-10-14' }, start + 20000); assert.equal(snap.sessions[0].checkout, 'Adicionou Pagamento');
  store.upsert('rt_conversions', [sale]);
  assert.equal(recovery.decorate(sale).checkout_origin, 'backredirect'); assert.equal(recovery.decorate(sale).checkout_method, 'checkout_key');
  snap = recovery.snapshot({ date: '2026-10-14' }, start + 20000); assert.equal(snap.kpis.sales, 1); assert.equal(snap.sessions[0].purchases, 1);
  const pv = pages.snapshot({ date: '2026-10-14', scope: 'day' }, start + 20000);
  assert.equal(pv.sessions.find(s => s.id === 'a'.repeat(32)).checkout, 'Venda registrada');
  assert.equal(pv.sessions.find(s => s.id === vsl.id).checkout, 'Clicou para checkout · sem evento vinculado');
  const live = require('../server/live').feed({ date: '2026-10-14', now: start + 20000 });
  assert.equal(live.sessions.find(s => s.id === sale.clickid).checkout_origin, 'backredirect');
  assert.ok(live.sessions.find(s => s.id === sale.clickid).events.every(e => e.checkout_origin === 'backredirect'));
  store.run('DELETE FROM page_visits'); assert.equal(recovery.decorate(sale).checkout_origin, 'backredirect');
});

test('checkout marcado pelo botão da página: mesmo clique, sem referência, colado no horário da saída', () => {
  const key = 'dtc1_' + 'a'.repeat(32) + '_1';
  entry({ page: origin + '/pr1m3ml02/' }); exit({ page: origin + '/pr1m3ml02/', checkouts: [checkout({ checkout_key: key })] }); // saída gravada em start + 1000
  const ic = conversion({ id: 'ic-botao', is_purchase: 0, type: 'InitiateCheckout', checkout_key: '', checkout_key_status: 'missing', conv_time: new Date(start + 1000).toISOString() });
  const e = recovery.evidence(ic, false);
  assert.equal(e.visit_id, 'a'.repeat(32)); assert.equal(e.method, 'button');
  const d = recovery.decorate(ic, false);
  assert.equal(d.checkout_origin, 'page'); assert.equal(d.checkout_page, origin + '/pr1m3ml02/'); assert.equal(d.checkout_method, 'button');
  // um segundo antes ou depois ainda casa (o RedTrack arredonda para o segundo)
  assert.equal(recovery.evidence({ ...ic, conv_time: new Date(start + 2500).toISOString() }, false).method, 'button');
  assert.equal(recovery.evidence({ ...ic, conv_time: new Date(start - 1500).toISOString() }, false).method, 'button');
  // longe do horário da saída, outro clique ou compra não casam por este caminho
  assert.equal(recovery.evidence({ ...ic, conv_time: new Date(start + 60000).toISOString() }, false), null);
  assert.equal(recovery.evidence({ ...ic, clickid: 'outro-clique-123456' }, false), null);
  assert.equal(recovery.evidence({ ...ic, is_purchase: 1, type: 'Purchase' }), null, 'compra sem referência continua sem origem');
  // na tela Ao vivo a sessão do clique da página passa a mostrar a origem
  store.upsert('rt_conversions', [{ ...ic, country: 'US', rt_campaign: 'Campanha real', date: '2026-10-14' }]);
  const live = require('../server/live').feed({ date: '2026-10-14', now: start + 20000 });
  const s = live.sessions.find((x) => x.id === click);
  assert.equal(s.checkout_origin, 'page'); assert.equal(s.checkout_status, 'identified');
});

test('chave não é inferida por horário/campanha e não aceita outra visita, evento ou compra incompatível', () => {
  const key = 'dtc1_' + 'a'.repeat(32) + '_1'; entry();
  exit({ checkouts: [checkout({ checkout_key: 'dtc1_' + 'b'.repeat(32) + '_1' }), checkout({ n: 2, checkout_key: key })] });
  assert.equal(store.get('SELECT COUNT(*) n FROM page_checkouts').n, 0);
  exit({ checkouts: [checkout({ checkout_key: key })] });
  const sale = conversion({ checkout_key: key, checkout_key_status: 'valid', clickid: 'listicle-new-id-123' });
  for (const extra of [{ dup: 'true' }, { status: 'rejected' }, { checkout_key: key + 'x' }, { checkout_key: key.replace('_1', '_2') }, { conv_time: new Date(start - 10000).toISOString() }, { conv_time: new Date(start + 8 * 86400000).toISOString() }]) assert.equal(recovery.evidence({ ...sale, ...extra }), null);
  assert.equal(recovery.evidence(conversion({ checkout_key_status: 'invalid' })), null);
  assert.equal(recovery.evidence(conversion()), null, 'sem a referência não usa uma saída nova como fallback');
  assert.equal(recovery.evidence(sale).visit_id, 'a'.repeat(32));
});
