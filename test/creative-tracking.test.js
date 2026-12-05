'use strict';
// Rastreio de criativos: o vínculo entre o criativo do Estúdio e os anúncios é o código da imagem na Meta, não o nome.
// Cenário: a mesma imagem roda com nomes de anúncio diferentes em várias contas, e o mesmo nome é usado em
// imagens diferentes. Simulador da Meta (anúncios e biblioteca de imagens), banco temporário.
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const http = require('node:http'); const crypto = require('node:crypto');

const token = 'fake-tracking-token-xxxxxxxxxxxxxxxxxxxx';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082', 'hex');
const pic = (n) => Buffer.concat([PNG, Buffer.alloc(600), Buffer.from(`imagem-${n}`)]);
const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
const H1 = md5(pic(1)); const H2 = md5(pic(2)); const H3 = md5(pic(3)); const H4 = 'f'.repeat(32);
const DAY = '2026-11-20';
let store; let review; let tr; let studio; let metrics; let server; let app; let base; let dir; let origin; let mcpToken; const calls = [];
const j = async (method, p, body) => { const res = await fetch(base + p, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined }); const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; } return { status: res.status, data, type: res.headers.get('content-type') }; };
const cents = (v) => Math.round(v * 100) / 100;

// anúncios na Meta: conta, id, campanha, nome e o jeito como a imagem vem no criativo
const ADS = [
  { account: '1', id: '1001', campaign_id: '501', name: 'AD03', creative: { image_hash: H1 } },
  { account: '1', id: '1002', campaign_id: '501', name: 'limpa_AD03', creative: { object_story_spec: { link_data: { link: 'https://x.com/a', image_hash: H1 } } } },
  { account: '1', id: '1003', campaign_id: '502', name: 'AD03', creative: { image_hash: H2 } },
  { account: '1', id: '1004', campaign_id: '501', name: 'AD09', creative: { asset_feed_spec: { images: [{ hash: H3 }, { hash: H1 }] } } },
  { account: '2', id: '2001', campaign_id: '601', name: 'limpa_AD03', creative: { image_hash: H1.toUpperCase() } },
  { account: '2', id: '2002', campaign_id: '601', name: 'VIDEO01', creative: { video_id: '77' } },
  { account: '2', id: '2003', campaign_id: '601', name: 'AD40', creative: { image_hash: H4 } },
];

test.before(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost'); calls.push({ path: u.pathname, auth: req.headers.authorization, method: req.method, query: String(u.searchParams) });
    const send = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (u.pathname.startsWith('/img/')) { const n = u.pathname.slice(5, 6); if (n === '9') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>'); } res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(pic(n)); }
    const parts = u.pathname.split('/'); const id = (parts[2] || '').replace('act_', '');
    if (parts[3] === 'ads') return send({ data: ADS.filter((a) => a.account === id).map(({ account, ...a }) => ({ ...a, effective_status: a.id === '1002' ? 'DISAPPROVED' : 'ACTIVE', adset_id: '9' + a.campaign_id, updated_time: '2026-11-16T13:00:00-0800' })) });
    if (parts[3] === 'adimages') return send({ data: id === '1' ? [{ hash: H1, name: 'limpa_AD03_105', width: 600, height: 600, created_time: '2026-11-03T10:00:00-0800', url: `${origin}/img/1.png` }, { hash: H2, name: 'AD03', width: 600, height: 600, url: `${origin}/img/2.png` }, { hash: H3, name: 'AD09', url: `${origin}/img/3.png` }, { hash: 'e'.repeat(32), name: 'nunca usada', url: `${origin}/img/1.png` }]
      : [{ hash: H1, name: 'AD03', url: `${origin}/img/1.png` }, { hash: H4, name: 'AD40', url: `${origin}/img/9.txt` }] });
    return send({ error: { message: 'rota desconhecida' } }, 404);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); origin = `http://127.0.0.1:${server.address().port}`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-tracking-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', PUBLIC_HOST: '', META_GRAPH: origin, META_IMAGES_ALLOW_LOCAL: '1' });
  store = require('../server/db'); review = require('../server/ad-review'); tr = require('../server/creative-tracking'); studio = require('../server/creative-studio'); metrics = require('../server/metrics');
  store.setSecret('meta.tokens', token); store.setSetting('spend.source', 'redtrack');
  const now = new Date().toISOString();
  for (const id of ['1', '2']) { store.run('INSERT INTO meta_spend_accounts (id, da_id, name, timezone, currency, attempted_at, succeeded_at) VALUES (?,?,?,?,?,?,?)', id, 'da' + id, 'CA0' + id, 'America/Los_Angeles', 'USD', now, now); store.upsert('da_accounts', [{ id: 'da' + id, fb_id: 'act_' + id, name: 'CA0' + id, currency: 'USD', listed: 1 }]); }
  store.upsert('rt_entities', [{ kind: 'source', id: 'src', title: 'Facebook', extra: JSON.stringify({ alias: 'facebook' }), updated_at: now }, { kind: 'campaign', id: 'rtc', title: 'Meta', extra: '{}', updated_at: now }, { kind: 'offer', id: 'of', title: 'PrimeHoney - 6 potes', extra: '{}', updated_at: now }]);
  // campanhas: 501 e 601 PrimeHoney (contas 1 e 2), 502 CogniClear, 701 PrimeHoney numa conta antiga sem leitura na Meta
  const camps = [['501', 'da1', '[PrimeHoney][USA][1-10-3][BIDCAP][IMG][03/11]CA01'], ['502', 'da1', '[CogniClear][CA][1-1-3][BIDCAP][IMG][09/11]CA01'], ['601', 'da2', '[PrimeHoney][USA][1-1-3][BIDCAP][IMG][19/11]CA02'], ['701', '', '[PrimeHoney][USA][1-5-x][BIDCAP][IMG][10/10]FC-CA01'], ['702', '', '[CogniClear][USA][1-5-x][BIDCAP][IMG][10/10]FC-CA01']];
  // anúncios com tráfego: [campanha, anúncio, nome, custo, comissão]
  const ads = [['501', '1001', 'AD03', 100, 240], ['501', '1002', 'limpa_AD03', 60, 0], ['501', '1004', 'AD09', 40, 0], ['502', '1003', 'AD03', 50, 120], ['601', '2001', 'limpa_AD03', 80, 240], ['601', '2002', 'VIDEO01', 30, 0], ['601', '2003', 'AD40', 20, 0], ['701', '9001', 'AD08', 70, 240], ['702', '9002', 'AD08', 25, 0]];
  for (const [id, acc, name] of camps) {
    if (acc) store.upsert('da_campaigns', [{ id, account_id: acc, fb_account_id: 'act_' + acc.slice(2), name, status: 'ACTIVE', created_time: '2026-11-03T10:00:00-0800', updated_at: now }]);
    store.upsert('rt_names', [{ kind: 'campaign', id, name, parent_id: '', updated_at: now }]);
    const mine = ads.filter((a) => a[0] === id); const cost = mine.reduce((s, a) => s + a[3], 0); const rev = mine.reduce((s, a) => s + a[4], 0);
    store.run('INSERT INTO rt_daily (date, source_id, campaign_id, offer_id, rt_campaign_id, clicks, cost, revenue, purchases, ic) VALUES (?,?,?,?,?,?,?,?,?,?)', DAY, 'src', 'rtc', 'of', id, cost, cost, rev, rev / 240, 4);
  }
  for (const [camp, id, name, cost, rev] of ads) {
    store.upsert('rt_names', [{ kind: 'adgroup', id: 's' + camp, name: 'Conjunto', parent_id: camp, updated_at: now }, { kind: 'ad', id, name, parent_id: 's' + camp, updated_at: now }]);
    store.run('INSERT INTO rt_ad_daily (date, rt_campaign_id, rt_adgroup_id, rt_ad_id, clicks, cost, revenue, purchases, ic) VALUES (?,?,?,?,?,?,?,?,?)', DAY, camp, 's' + camp, id, cost, cost, rev, rev / 240, 2);
  }
  studio.saveProduct({ code: 'PH', name: 'PrimeHoney', context: '' });
  app = require('../server/index').server; await new Promise((r) => app.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${app.address().port}`;
  mcpToken = require('../server/api').ownMcpToken();
});
test.after(async () => { await new Promise((r) => app.close(r)); await new Promise((r) => server.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const period = { from: DAY, to: DAY };
const upload = (name, n, extra = {}) => studio.saveValidated({ product: 'PH', name, image: `data:image/png;base64,${pic(n).toString('base64')}`, ...extra });

test('a imagem do anúncio é lida de qualquer um dos três lugares do criativo', () => {
  assert.deepEqual(tr.hashesOf({ image_hash: H1 }), [H1]);
  assert.deepEqual(tr.hashesOf({ object_story_spec: { link_data: { image_hash: H2 } } }), [H2]);
  assert.deepEqual(tr.hashesOf({ image_hash: H1, object_story_spec: { link_data: { image_hash: H1 } }, asset_feed_spec: { images: [{ hash: H3 }, { hash: 'curto' }, null] } }), [H1, H3]);
  assert.deepEqual(tr.hashesOf({ video_id: '1' }), []); assert.deepEqual(tr.hashesOf(null), []);
});

test('leitura: grava a imagem de cada anúncio, baixa uma cópia da biblioteca da conta e não apaga o que já conhece', async () => {
  const r = await review.sync({ force: true }); assert.equal(r.ok, 2); assert.deepEqual(r.errors, []);
  assert.match(calls.find((c) => /act_1\/ads/.test(c.path)).query, /image_hash/);
  const got = store.all('SELECT ad_id, hash, pos, account_id FROM meta_ad_images ORDER BY ad_id, pos');
  assert.deepEqual(got.map((x) => `${x.ad_id}:${x.hash === H1 ? 'H1' : x.hash === H2 ? 'H2' : x.hash === H3 ? 'H3' : 'H4'}:${x.pos}`), ['1001:H1:0', '1002:H1:0', '1003:H2:0', '1004:H3:0', '1004:H1:1', '2001:H1:0', '2003:H4:0']);
  const s = await tr.sync({ force: true });
  assert.equal(s.saved, 3, 'H1, H2 e H3'); assert.equal(s.same_bytes, 3); assert.equal(s.pending, 1, 'H4 não tem imagem que dê para guardar'); assert.deepEqual(s.errors, []);
  assert.ok(calls.filter((c) => !c.path.startsWith('/img/')).every((c) => c.method === 'GET' && c.auth === `Bearer ${token}` && !c.query.includes(token)));
  assert.equal(store.get('SELECT name FROM meta_images WHERE hash = ?', H1).name, 'limpa_AD03_105');
  assert.equal(store.get('SELECT COUNT(*) n FROM meta_images WHERE hash = ?', 'e'.repeat(32)).n, 0, 'imagem da biblioteca que nunca foi a anúncio não é guardada');
  const f = tr.imageFile(H1); assert.equal(f.type, 'image/png'); assert.ok(f.data.equals(pic(1)));
  assert.throws(() => tr.imageFile(H4), /ainda não tem/); assert.throws(() => tr.imageFile('../x'), /inválida/);
  assert.equal((await tr.sync()).skipped, true, 'no máximo a cada 30 minutos');
  store.run("DELETE FROM meta_ad_review WHERE ad_id = '1001'");
  assert.equal(tr.recordAds('1', [{ ad_id: '1002', hashes: [H1] }]), 1);
  assert.equal(store.get("SELECT COUNT(*) n FROM meta_ad_images WHERE ad_id = '1001'").n, 1, 'anúncio que sumiu da conta continua com a imagem conhecida');
});

test('sem vínculo: o que rodou aparece agrupado pela imagem, não pelo nome', () => {
  upload('PH-IMG03-V1', 5, { format: 'old_book', angle: 'Removido da internet', avatar: 'Filha que cuida do pai' });
  const r = tr.report(period);
  assert.equal(r.creatives.length, 1); assert.equal(r.creatives[0].perf, null); assert.equal(r.linked.spend, 0);
  const h1 = r.unlinked.find((u) => u.hash === H1);
  assert.equal(cents(h1.spend), 240, 'AD03 e limpa_AD03 em duas contas são a mesma imagem'); assert.equal(h1.ads, 3); assert.equal(h1.accounts, 2); assert.equal(h1.purchases, 2); assert.deepEqual(h1.names.sort(), ['AD03', 'limpa_AD03']); assert.equal(h1.has_image, true); assert.equal(h1.file_name, 'limpa_AD03_105');
  const h2 = r.unlinked.find((u) => u.hash === H2); assert.equal(cents(h2.spend), 50, 'o mesmo nome AD03 em outra imagem fica separado'); assert.equal(h2.product, 'CogniClear');
  assert.equal(r.unlinked.find((u) => u.hash === H3).ads, 1, 'anúncio com duas imagens fica na primeira enquanto nenhuma está vinculada');
  const names = r.unlinked.filter((u) => u.kind === 'name').map((u) => `${u.product}|${u.name}|${cents(u.spend)}`).sort();
  assert.deepEqual(names, ['CogniClear|AD08|25', 'PrimeHoney|AD08|70', 'PrimeHoney|VIDEO01|30'], 'sem imagem conhecida agrupa por produto e nome');
  assert.equal(cents(r.total.spend), 475);
});

test('vínculo pela imagem soma todo anúncio com ela, com qualquer nome e em qualquer conta', () => {
  const c = tr.creatives()[0];
  assert.throws(() => tr.link({ creative: 'v:999', hash: H1 }), /não encontrado/); assert.throws(() => tr.link({ creative: c.ref, hash: 'a'.repeat(32) }), /Nenhum anúncio/); assert.throws(() => tr.link({ creative: c.ref }), /Informe/);
  assert.equal(tr.link({ creative: c.ref, hash: H1 }).kind, 'hash');
  const r = tr.report(period); const x = r.creatives[0];
  assert.equal(cents(x.perf.spend), 280, '1001 + 1002 + 2001 + 1004 (a segunda imagem do 1004 é esta)'); assert.equal(cents(x.perf.revenue), 480); assert.equal(x.perf.purchases, 2); assert.equal(x.ads, 4); assert.equal(x.accounts, 2); assert.equal(x.campaigns, 2);
  assert.deepEqual(x.ad_names.sort(), ['AD03', 'AD09', 'limpa_AD03']); assert.equal(x.rejected, 1); assert.equal(x.in_meta, 3); assert.equal(x.first, DAY);
  assert.equal(x.links[0].hash, H1); assert.equal(x.links[0].has_image, true);
  assert.ok(!r.unlinked.some((u) => u.hash === H1 || u.hash === H3)); assert.ok(r.unlinked.some((u) => u.hash === H2), 'AD03 do CogniClear não entra');
  assert.equal(cents(r.linked.spend), 280); assert.equal(Math.round(r.linked.share * 1000), Math.round(280 / 475 * 1000));
  assert.deepEqual(r.by_format.map((f) => `${f.label}|${cents(f.spend)}`), ['Livro antigo|280']); assert.equal(r.by_angle[0].label, 'Removido da internet'); assert.equal(r.by_avatar[0].label, 'Filha que cuida do pai');
  const b = metrics.breakdown({ ...period, dim: 'studio_creative' });
  assert.equal(cents(b.total.spend), 475, 'o total não muda'); assert.equal(cents(b.rows.find((y) => y.label === 'PH-IMG03-V1').spend), 280); assert.equal(cents(b.rows.find((y) => y.label === '(sem criativo vinculado)').spend), 195);
  assert.equal(cents(metrics.crossBreakdown({ ...period, dims: ['studio_creative', 'account'] }).rows.find((y) => y.label === 'PH-IMG03-V1 · CA02').spend), 80);
  assert.equal(cents(metrics.crossBreakdown({ ...period, dims: ['meta_campaign'], filters: { studio_creative: 'PH-IMG03-V1' } }).total.spend), 280);
  // miniatura no Gerenciador: a do criativo ligado; sem criativo, a cópia da imagem da Meta
  const ads = metrics.breakdown({ ...period, dim: 'ad' }).rows; const linked = ads.filter((y) => y.thumb && y.thumb.url === c.url);
  assert.ok(linked.length >= 3, 'anúncios da imagem vinculada mostram o criativo'); assert.equal(linked[0].thumb.kind, 'image'); assert.equal(linked[0].thumb.name, 'PH-IMG03-V1');
  assert.ok(ads.some((y) => y.thumb && y.thumb.url === `/api/studio/results/image/${H2}`) || ads.some((y) => !y.thumb), 'sem criativo: imagem da Meta ou nada');
  assert.ok(metrics.breakdown({ ...period, dim: 'creative' }).rows.some((y) => y.thumb && y.thumb.url === c.url)); assert.ok(!metrics.breakdown({ ...period, dim: 'meta_campaign' }).rows.some((y) => y.thumb));
});

test('vínculo pelo nome só vale sem imagem conhecida e dentro do produto', () => {
  const c = tr.creatives()[0];
  const other = upload('PH-IMG08-V1', 6);
  tr.link({ creative: `v:${other.id}`, name: 'AD08', product: 'PrimeHoney' });
  tr.link({ creative: `v:${other.id}`, name: 'ad03', product: 'CogniClear' }); // nome de um anúncio que tem imagem: não muda nada
  const r = tr.report(period); const x = r.creatives.find((y) => y.name === 'PH-IMG08-V1');
  assert.equal(cents(x.perf.spend), 70, 'só o AD08 do PrimeHoney'); assert.deepEqual(x.links.map((l) => l.kind), ['name', 'name']);
  assert.ok(r.unlinked.some((u) => u.kind === 'name' && u.product === 'CogniClear' && u.name === 'AD08')); assert.ok(r.unlinked.some((u) => u.hash === H2));
  assert.equal(tr.unlink({ name: 'AD03', product: 'CogniClear' }).removed, true); assert.equal(tr.unlink({ name: 'AD03', product: 'CogniClear' }).removed, false);
  tr.link({ creative: `v:${other.id}`, hash: H1 }); assert.equal(cents(tr.report(period).creatives.find((y) => y.name === 'PH-IMG08-V1').perf.spend), 350, 'trocar o vínculo de uma imagem é permitido');
  tr.link({ creative: c.ref, hash: H1 });
});

test('arquivo igual ao que está no anúncio liga sozinho; imagem que roda sem criativo vira criativo; apagar leva os vínculos', async () => {
  const same = upload('PH-IMG09-V1', 3);
  assert.equal(tr.autoLink(), 1); assert.equal(tr.autoLink(), 0);
  const x = tr.report(period).creatives.find((y) => y.name === 'PH-IMG09-V1'); assert.equal(x.links[0].origin, 'auto'); assert.equal(cents(x.perf.spend), 40, 'o anúncio de duas imagens fica com a primeira vinculada');
  assert.equal(cents(tr.report(period).creatives.find((y) => y.name === 'PH-IMG03-V1').perf.spend), 240);
  const a = tr.adopt({ hash: H2, product: 'PH', name: 'PH-IMG20-V1', format: 'chalkboard', angle: 'Receita' });
  assert.equal(a.name, 'PH-IMG20-V1'); const y = tr.report(period).creatives.find((z) => z.name === 'PH-IMG20-V1'); assert.equal(cents(y.perf.spend), 50); assert.equal(y.format_label, 'Lousa'); assert.deepEqual(y.products.map((p) => p.product), ['CogniClear']);
  assert.throws(() => tr.adopt({ hash: H4, product: 'PH', name: 'x' }), /ainda não tem/);
  // imagem de apoio: a que acompanha vários anúncios deixa de identificar criativo; o anúncio passa a valer pela outra imagem
  tr.ignore({ hash: H3 }); let rp = tr.report(period);
  assert.equal(cents(rp.creatives.find((z) => z.name === 'PH-IMG03-V1').perf.spend), 280); assert.equal(rp.creatives.find((z) => z.name === 'PH-IMG09-V1').perf, null); assert.deepEqual(rp.ignored.map((g) => g.hash), [H3]);
  assert.equal(tr.autoLink(), 0, 'imagem de apoio não é ligada sozinha de novo');
  tr.ignore({ hash: H3, on: false }); assert.equal(tr.autoLink(), 1); rp = tr.report(period); assert.equal(cents(rp.creatives.find((z) => z.name === 'PH-IMG09-V1').perf.spend), 40); assert.equal(rp.ignored.length, 0);
  const d = tr.detail({ ref: tr.creatives().find((z) => z.name === 'PH-IMG03-V1').ref, ...period });
  assert.deepEqual(d.by_account.map((r) => `${r.label}|${cents(r.spend)}`).sort(), ['CA01|160', 'CA02|80']); assert.deepEqual(d.by_ad_name.map((r) => r.label).sort(), ['AD03', 'limpa_AD03']); assert.equal(d.by_day.length, 1);
  studio.removeValidated(same.id);
  assert.equal(store.get("SELECT COUNT(*) n FROM studio_links WHERE creative = ?", `v:${same.id}`).n, 0); assert.equal(cents(tr.report(period).creatives.find((z) => z.name === 'PH-IMG03-V1').perf.spend), 280, 'o anúncio de duas imagens volta para a outra imagem vinculada');
});

test('rotas e conector: resultado, imagem, vincular e detalhe', async () => {
  const r = await j('GET', `/api/studio/results?from=${DAY}&to=${DAY}`); assert.equal(r.status, 200); assert.equal(cents(r.data.total.spend), 475); assert.ok(r.data.creatives.length >= 3);
  const img = await j('GET', `/api/studio/results/image/${H1}`); assert.equal(img.status, 200); assert.equal(img.type, 'image/png');
  assert.equal((await j('GET', '/api/studio/results/image/zzz')).status, 400);
  const ref = r.data.creatives.find((c) => c.name === 'PH-IMG08-V1').ref;
  assert.equal((await j('POST', '/api/studio/results/link', { creative: ref, hash: H3 })).status, 200);
  assert.equal((await j('POST', '/api/studio/results/link', { creative: ref, hash: 'nada' })).status, 400);
  assert.equal((await j('GET', `/api/studio/results/creative?ref=${encodeURIComponent(ref)}&days=0`)).data.name, 'PH-IMG08-V1');
  assert.equal((await j('POST', '/api/studio/results/unlink', { hash: H3 })).data.removed, true);
  const call = async (name, args) => { const x = await j('POST', `/mcp?token=${encodeURIComponent(mcpToken)}`, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }); const c = x.data.result; return { isError: c.isError, content: c.content, data: (() => { try { return JSON.parse(c.content[0].text); } catch { return c.content[0].text; } })() }; };
  const t = await call('criativos_resultado', { de: DAY, ate: DAY });
  assert.equal(t.data.total.gasto, 475); assert.equal(t.data.criativos.find((c) => c.nome === 'PH-IMG03-V1').gasto, 280); assert.ok(t.data.sem_vinculo.some((u) => u.tipo === 'nome' && u.nomes_de_anuncio.includes('VIDEO01')));
  const pict = await call('criativos_resultado', { imagem: H1 }); assert.ok(pict.content.some((c) => c.type === 'image'));
  const v = await call('criativos_vincular', { vincular: [{ criativo: ref, nome: 'VIDEO01', produto: 'PrimeHoney' }] }); assert.equal(v.data.vinculados[0].por, 'nome');
  assert.ok(!(await call('desempenho', { de: DAY, ate: DAY, dimensao: 'studio_format' })).isError);
  assert.ok(!(await call('consulta_sql', { sql: 'SELECT COUNT(*) n FROM studio_links' })).isError);
});
