'use strict';
// Página de venda exibida dentro de outro endereço (o endereço do anúncio mostra a VSL sem redirecionar):
// o coletor aceita o domínio do anúncio, guarda a visita na página original e mantém a origem do checkout.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
let dir, store, pages, recovery, server, base, site;
const home = 'https://loja-exemplo.com', ad = 'https://www.anuncio.test', start = Date.parse('2026-11-18T19:40:00Z');
const click = 'click-rota-nova-1234';
const shown = ad + '/ph-01/', vsl = home + '/pr1m3ml02/';
const signal = (extra = {}) => ({ id: 'a'.repeat(32), seq: 1, page: shown + '?fbclid=private', clickid: click, shows: vsl, elapsed_ms: 0, visible: true, ...extra });
test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-rotas-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0' });
  store = require('../server/db'); pages = require('../server/page-live'); recovery = require('../server/backredirect');
  site = pages.configure({ origins: [home] }).site;
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { await new Promise((r) => server.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
test.beforeEach(() => {
  for (const table of ['page_checkouts', 'page_visits', 'rt_conversions', 'meta_ad_review']) store.run('DELETE FROM ' + table);
  store.run("INSERT INTO meta_ad_review(ad_id, account_id, campaign_id, status, domain, checked_at) VALUES ('ad1', 'act1', 'c1', 'ACTIVE', 'www.anuncio.test', '2026-11-18T19:00:00Z')");
  store.setSetting('page_live.aliases', {});
  pages._resetCache();
});

test('domínio de destino dos anúncios é aceito sozinho; os demais continuam recusados', async () => {
  const post = (origin, body = signal()) => fetch(base + '/collect/page/' + site, { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: origin }, body: JSON.stringify(body) });
  assert.equal(pages.allow(site, ad), true); assert.equal(pages.allow(site, 'https://outro.test'), false); assert.equal(pages.allow(site, ''), false);
  assert.equal((await post('https://outro.test')).status, 403);
  assert.equal((await post('https://anuncio.test')).status, 403, 'o domínio precisa ser exatamente o do anúncio');
  const ok = await post(ad); assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), ad);
  assert.deepEqual(await ok.json(), { ok: true, page: vsl });
  assert.equal((await post(ad, signal({ id: 'b'.repeat(32), page: 'https://outro.test/ph-01/' }))).status, 400, 'a página precisa ser do domínio que enviou');
  const cfg = pages.configuration();
  assert.deepEqual(cfg.auto_origins, [ad]); assert.deepEqual(cfg.origins, [home]);
  assert.equal(cfg.seen[0].shown, shown); assert.equal(cfg.seen[0].page, vsl);
  store.run('DELETE FROM meta_ad_review'); pages._resetCache();
  assert.equal(pages.allow(site, ad), false, 'sem anúncio apontando para o domínio, ele deixa de ser aceito');
});

test('visita exibida em outro endereço fica na página original, com saída para o checkout e venda ligadas', () => {
  const id = 'a'.repeat(32), key = 'dtc1_' + id + '_1';
  assert.deepEqual(pages.receive(site, ad, signal(), 'Mozilla iPhone Mobile Safari', start), { ok: true, page: vsl });
  pages.receive(site, ad, signal({ seq: 2, elapsed_ms: 90000, visible_ms: 80000, checkouts: [{ n: 1, clickid: click, target: 'https://trk.loja-exemplo.com/click/2?sub12=x', elapsed_ms: 89000, checkout_key: key }] }), '', start + 90000);
  const row = store.get('SELECT * FROM page_visits');
  assert.equal(row.page, vsl); assert.equal(row.shown, shown); assert.ok(!JSON.stringify(row).includes('private'));
  const out = store.get('SELECT * FROM page_checkouts');
  assert.equal(out.page, vsl); assert.equal(out.shown, shown); assert.equal(out.kind, 'page'); assert.equal(out.kit, '3 potes');
  const sale = { id: 'venda-1', is_purchase: 1, clickid: 'outro-id-do-checkout', checkout_key: key, checkout_key_status: 'valid', conv_time: new Date(start + 3600000).toISOString(), date: '2026-11-18', payout: 240 };
  const origin = recovery.decorate(sale);
  assert.equal(origin.checkout_origin, 'page'); assert.equal(origin.checkout_page, vsl); assert.equal(origin.checkout_shown, shown);
  store.upsert('rt_conversions', [sale]);
  // Outra visita, direto no endereço original, no mesmo dia.
  pages.receive(site, home, { id: 'c'.repeat(32), seq: 1, page: vsl, elapsed_ms: 0, visible: true }, '', start + 1000);
  const snap = pages.snapshot({ date: '2026-11-18', scope: 'day' }, start + 100000);
  assert.equal(snap.sessions.find((s) => s.id === id).shown, shown);
  assert.deepEqual(snap.pages, [vsl], 'o filtro de páginas mostra a página original, não o endereço do anúncio');
  const via = snap.routes.find((r) => r.shown === shown), direct = snap.routes.find((r) => r.shown === '');
  assert.equal(via.page, vsl); assert.equal(via.visits, 1); assert.equal(via.stayed, 1); assert.equal(via.exits, 1); assert.equal(via.sales, 1); assert.equal(via.commission, 240);
  assert.equal(direct.visits, 1); assert.equal(direct.exits, 0); assert.equal(direct.sales, 0);
  assert.equal(pages.snapshot({ date: '2026-11-18', scope: 'day', q: 'anuncio.test' }, start + 100000).total, 1, 'a busca encontra pelo domínio exibido');
  // Mesmo identificador vindo de outro endereço é recusado.
  assert.throws(() => pages.receive(site, ad, signal({ seq: 3, page: ad + '/outra/' }), '', start + 95000), /outra página/);
});

test('sem pista válida a visita fica com o próprio endereço; a pista que chega depois corrige', () => {
  for (const hint of [undefined, '', 'https://loja-exemplo.com/outra/', 'https://falso.test/pr1m3ml02/', 'nada', 42]) {
    store.run('DELETE FROM page_visits');
    assert.deepEqual(pages.receive(site, ad, signal({ shows: hint }), '', start), { ok: true });
    const row = store.get('SELECT * FROM page_visits');
    assert.equal(row.page, shown); assert.equal(row.shown, '');
  }
  // Sem página original conhecida não há saída para o checkout registrada.
  pages.receive(site, ad, signal({ seq: 2, shows: '', elapsed_ms: 5000, checkouts: [{ n: 1, clickid: click, target: 'https://trk.loja-exemplo.com/click/1', elapsed_ms: 4000 }] }), '', start + 5000);
  assert.equal(store.get('SELECT COUNT(*) n FROM page_checkouts').n, 0);
  pages.receive(site, ad, signal({ seq: 3, elapsed_ms: 20000 }), '', start + 20000);
  const row = store.get('SELECT * FROM page_visits');
  assert.equal(row.page, vsl); assert.equal(row.shown, shown); assert.equal(store.get('SELECT COUNT(*) n FROM page_visits').n, 1);
  // Depois de reconhecida, a página não muda mais nesta visita.
  pages.receive(site, ad, signal({ seq: 4, shows: home + '/c0gn1/', elapsed_ms: 30000 }), '', start + 30000);
  assert.equal(store.get('SELECT page FROM page_visits').page, vsl);
});

test('no domínio original a pista é ignorada', () => {
  pages.receive(site, home, { id: 'd'.repeat(32), seq: 1, page: home + '/pagina-nova/', shows: home + '/cogni-bk/', elapsed_ms: 0, visible: true }, '', start);
  const row = store.get('SELECT * FROM page_visits');
  assert.equal(row.page, home + '/pagina-nova/'); assert.equal(row.shown, '');
  pages.receive(site, home, { id: 'e'.repeat(32), seq: 1, page: home + '/c0gn1/', shows: home + '/cogni-bk/', elapsed_ms: 0, visible: true }, '', start);
  assert.equal(store.get("SELECT page, shown FROM page_visits WHERE id = ?", 'e'.repeat(32)).page, home + '/c0gn1/');
});

test('endereço informado à mão vale sem pista e só aceita páginas de venda conhecidas', () => {
  assert.throws(() => pages.configure({ origins: [home], aliases: { [shown]: 'https://outro.test/pagina/' } }), /páginas de venda conhecidas/);
  assert.throws(() => pages.configure({ origins: [home], aliases: { 'http://sem-https.test/x/': vsl } }), /inválido/);
  assert.throws(() => pages.configure({ origins: [home], aliases: [] }), /100 endereços/);
  const cfg = pages.configure({ origins: [home], aliases: { [ad + '/ph-01']: home + '/pr1m3ml02' } });
  assert.deepEqual(cfg.aliases, { [shown]: vsl });
  assert.deepEqual(pages.receive(site, ad, signal({ shows: '' }), '', start), { ok: true, page: vsl });
  assert.equal(store.get('SELECT shown FROM page_visits').shown, shown);
  // Salvar só os domínios não apaga os endereços informados.
  assert.deepEqual(pages.configure({ origins: [home] }).aliases, { [shown]: vsl });
  assert.equal(pages.canonical(ad + '/ph-02/', ''), '');
});

test('recuperação aberta a partir da página exibida em outro domínio sabe de qual página veio', () => {
  pages.receive(site, ad, signal(), '', start);
  // O navegador só informa o domínio de origem; from_page de outro domínio não é aceito como veio.
  const bk = { id: 'f'.repeat(32), seq: 1, page: home + '/ph-bk/', clickid: click, referrer: ad + '/', from_page: '', elapsed_ms: 0, visible: true };
  pages.receive(site, home, bk, '', start + 60000);
  assert.equal(store.get('SELECT from_page FROM page_visits WHERE id = ?', bk.id).from_page, vsl);
  // Outro clique, mesmo domínio de origem: não inventa a página anterior.
  const other = { ...bk, id: 'g'.repeat(32), clickid: 'clique-sem-visita-123' };
  pages.receive(site, home, other, '', start + 61000);
  assert.equal(store.get('SELECT from_page FROM page_visits WHERE id = ?', other.id).from_page, '');
  const snap = recovery.snapshot({ date: '2026-11-18' }, start + 62000);
  assert.equal(snap.kpis.entries, 2); assert.equal(snap.sessions.find((s) => s.id === bk.id).from_page, vsl);
});

test('endereço já reconhecido vale para as visitas seguintes que chegam sem pista', () => {
  pages.receive(site, ad, signal(), '', start);
  // Aba aberta com o script antigo: mesmo endereço, sem pista.
  const old = signal({ id: 'b'.repeat(32), shows: undefined, clickid: 'clique-aba-antiga-12' });
  assert.deepEqual(pages.receive(site, ad, old, '', start + 1000), { ok: true, page: vsl });
  assert.equal(store.get('SELECT page, shown FROM page_visits WHERE id = ?', old.id).shown, shown);
  // Outro endereço do mesmo domínio continua sem página até alguém informar.
  const other = signal({ id: 'c'.repeat(32), page: ad + '/cc-01/', shows: '' });
  assert.deepEqual(pages.receive(site, ad, other, '', start + 2000), { ok: true });
  // Depois de reiniciar, o que já foi reconhecido é relido das visitas guardadas.
  pages._resetCache();
  assert.equal(pages.canonical(shown, ''), vsl); assert.equal(pages.canonical(ad + '/cc-01/', ''), '');
});
