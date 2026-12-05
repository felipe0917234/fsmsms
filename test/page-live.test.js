'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let dir, store, pages, server, base, site;
const origin = 'https://example.test';
const start = Date.parse('2026-10-13T18:00:00Z');
const signal = (extra = {}) => ({ id: 'a'.repeat(32), seq: 1, page: origin + '/vsl?email=private#secret', elapsed_ms: 0, visible_ms: 0, active_ms: 0, visible: true, active: true, ...extra });
test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-page-live-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0' });
  store = require('../server/db'); pages = require('../server/page-live');
  site = pages.configure({ origins: [origin] }).site;
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { await new Promise((r) => server.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
test.beforeEach(() => { store.run('DELETE FROM page_visits'); });

test('duração cumulativa, perdas, duplicação, ordem e visibilidade não inventam tempo', () => {
  pages.receive(site, origin, signal(), 'Mozilla Chrome/120', start);
  pages.receive(site, origin, signal({ seq: 3, elapsed_ms: 30000, visible_ms: 20000, active_ms: 10000, visible: false }), '', start + 30000);
  pages.receive(site, origin, signal({ seq: 2, elapsed_ms: 15000, visible_ms: 15000, active_ms: 15000 }), '', start + 31000);
  pages.receive(site, origin, signal({ seq: 3, elapsed_ms: 30000, visible_ms: 20000, active_ms: 10000 }), '', start + 32000);
  let row = store.get('SELECT * FROM page_visits');
  assert.equal(row.elapsed_ms, 30000); assert.equal(row.visible_ms, 20000); assert.equal(row.active_ms, 10000);
  assert.equal(row.last_at, start + 30000); assert.equal(row.visible, 0);
  assert.equal(pages.snapshot({ scope: 'online' }, start + 30001).sessions[0].status, 'hidden');
  pages.receive(site, origin, signal({ seq: 4, elapsed_ms: 80000000, visible_ms: 90000000, active_ms: 90000000 }), '', start + 45000);
  row = store.get('SELECT * FROM page_visits');
  assert.equal(row.elapsed_ms, 47000); assert.ok(row.active_ms <= row.visible_ms && row.visible_ms <= row.elapsed_ms);
});
test('saída, expiração, retomada e visitas da véspera são tratadas separadamente', () => {
  const midnight = Date.parse('2026-10-14T07:00:10Z'); // meia-noite no fuso do painel
  pages.receive(site, origin, signal(), '', midnight - 30000);
  assert.equal(pages.snapshot({ date: '2026-10-14', scope: 'online' }, midnight).kpis.visits, 0);
  assert.equal(pages.snapshot({ date: '2026-10-14', scope: 'online' }, midnight).kpis.online, 1);
  assert.equal(pages.snapshot({ scope: 'online' }, midnight + 30000).kpis.online, 0);
  pages.receive(site, origin, signal({ seq: 2, closed: true }), '', midnight + 31000);
  assert.equal(pages.snapshot({}, midnight + 32000).kpis.online, 0);
  pages.receive(site, origin, signal({ seq: 3 }), '', midnight + 33000);
  assert.equal(pages.snapshot({}, midnight + 34000).kpis.online, 1);
});
test('guarda só campos definidos e cruza checkout exclusivamente pelo clickid exato', () => {
  pages.receive(site, origin, signal({ referrer: 'https://ref.test/path?email=private', source: 'facebook', email: 'private', clickid: 'click-12345678' }), '', start);
  const row = store.get('SELECT * FROM page_visits');
  assert.equal(row.page, origin + '/vsl'); assert.equal(row.referrer, 'https://ref.test');
  assert.ok(!JSON.stringify(row).includes('private'));
  store.run("INSERT INTO rt_conversions(id, clickid, country, campaign, is_purchase, conv_time) VALUES ('pv-test', 'click-12345678', 'US', 'Campanha A', 1, '2026-10-13T18:00:00Z')");
  const snap = pages.snapshot({ date: '2026-10-13', scope: 'day' }, start);
  assert.equal(snap.sessions[0].checkout, 'Venda registrada'); assert.equal(snap.sessions[0].country, 'US');
  assert.equal(snap.sessions[0].campaign_name, 'Campanha A'); assert.equal(snap.sessions[0].site, undefined);
  store.run("UPDATE rt_conversions SET conv_time = '2026-10-12T18:00:00Z' WHERE id = 'pv-test'");
  assert.equal(pages.snapshot({ date: '2026-10-13', scope: 'day' }, start).sessions[0].checkout, '');
  assert.throws(() => pages.receive(site, origin, signal({ seq: 2, page: origin + '/another' }), '', start), /outra página/);
});
test('a coleta pública tem origem, limites e métodos isolados da API privada', async () => {
  const post = (headers, body = signal(), suffix = site) => fetch(base + '/collect/page/' + suffix, { method: 'POST', headers: { 'Content-Type': 'text/plain', ...headers }, body: JSON.stringify(body) });
  assert.equal((await post({})).status, 403);
  assert.equal((await post({ Origin: 'https://wrong.test' })).status, 403);
  assert.equal((await post({ Origin: origin }, signal(), 'b'.repeat(32))).status, 403);
  assert.equal((await post({ Origin: origin }, signal({ page: 'https://wrong.test/vsl' }))).status, 400);
  assert.equal((await post({ Origin: origin }, signal({ id: '<script>' }))).status, 400);
  assert.equal((await post({ Origin: origin }, { padding: 'a'.repeat(9000) })).status, 413);
  const ok = await post({ Origin: origin }); assert.equal(ok.status, 200); assert.equal(ok.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(ok.headers.get('Access-Control-Allow-Credentials'), null);
  assert.equal((await fetch(base + '/collect/page/' + site, { headers: { Origin: origin } })).status, 405);
  const options = await fetch(base + '/collect/page/' + site, { method: 'OPTIONS', headers: { Origin: origin } });
  assert.equal(options.status, 204);
  store.setSecret('auth.password_hash', 'test-only:hash');
  try {
    assert.equal((await fetch(base + '/api/page-live')).status, 401);
    assert.equal((await fetch(base + '/api/page-live/config')).status, 401);
    assert.equal((await fetch(base + '/api/backredirect')).status, 401);
    assert.equal((await post({ Origin: origin }, signal({ seq: 2 }))).status, 200);
  } finally { store.setSecret('auth.password_hash', ''); }
  assert.equal((await fetch(base + '/api/page-live', { headers: { Origin: origin } })).status, 403);
  const asset = await fetch(base + '/page-live.js'); assert.equal(asset.status, 200); assert.match(asset.headers.get('content-type'), /javascript/);
});
test('configuração exige HTTPS e o limitador limita entradas por cliente', () => {
  assert.throws(() => pages.configure({ origins: ['http://example.test'] }), /HTTPS/);
  const req = { socket: { remoteAddress: '192.0.2.20' }, headers: {} };
  for (let i = 0; i < 240; i++) pages.rateLimit(req, start);
  assert.throws(() => pages.rateLimit(req, start), /minuto/);
  assert.doesNotThrow(() => pages.rateLimit(req, start + 60000));
});
test('retenção remove somente visitas antigas e a hora de atividade desconta a inatividade', () => {
  pages.receive(site, origin, signal(), '', start);
  pages.receive(site, origin, signal({ seq: 2, idle_ms: 10000, elapsed_ms: 15000, visible_ms: 15000, active_ms: 15000 }), '', start + 15000);
  assert.equal(store.get('SELECT last_action_at FROM page_visits').last_action_at, start + 5000);
  // A limpeza roda no máximo uma vez por hora e um teste anterior (coleta por HTTP) marca a última limpeza com o relógio
  // real. Contar o "futuro" a partir do relógio real mantém o teste válido em qualquer data: antes, ele passava a falhar
  // para sempre quando o relógio real alcançasse start + 32 dias.
  const future = Math.max(start, Date.now()) + 32 * 86400000;
  const fresh = signal({ id: 'z'.repeat(32) });
  pages.receive(site, origin, fresh, '', future);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM page_visits').n, 1);
  assert.equal(pages.snapshot({ scope: 'online' }, future).sessions[0].id, fresh.id);
});
