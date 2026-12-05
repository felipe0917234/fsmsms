'use strict';
// VSL da conversão sem a chave da VTurb: referência da saída → clique da página → player que esse clique assistiu.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let store; let vslPage; let dir;
const DATE = '2026-11-15';
const T = (hhmmss) => `${DATE}T${hhmmss}.000Z`;
const OLD = '61e7aec733ae04db81c731c3'; const NEW = '657e47deb5635c3747bb6cca';
const key = (visit, n = 1) => `dtc1_${visit.repeat(32).slice(0, 32)}_${n}`;
function conv(id, clickid, over = {}) {
  store.upsert('rt_conversions', [{ id, conv_time: over.at || T('18:00:00'), date: DATE, type: over.type || 'Purchase', is_purchase: (over.type || 'Purchase') === 'Purchase' ? 1 : 0, payout: 240,
    offer: 'PrimeHoney 6 potes - VSL Buygoods', clickid, rt_campaign: '[PrimeHoney][USA]', country: 'US', dup: '0',
    vsl_player_id: over.player || '', vsl_key_status: over.status || 'missing', checkout_key: over.key || '', checkout_key_status: over.key ? 'valid' : 'missing' }]);
}
const exit = (visit, clickid, k) => store.run("INSERT INTO page_checkouts (visit_id, n, site, page, kind, from_page, clickid, kit, at, entry_at, checkout_key, shown) VALUES (?, 1, 's', 'https://loja-exemplo.com/pr1m3ml02/', 'page', '', ?, '6 potes', ?, ?, ?, '')", visit.repeat(32).slice(0, 32), clickid, Date.parse(T('17:59:00')), Date.parse(T('17:00:00')), k);
const watched = (clickid, player, viewed = 1, date = DATE) => store.upsert('vt_clicks', [{ clickid, player_id: player, date, viewed, started: 1, finished: 0, clicked: 1, over_pitch: 1, conversions: 0, amount_usd: 0, watched: 90, synced_at: T('19:00:00') }]);

test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-vsl-page-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0' });
  store = require('../server/db'); vslPage = require('../server/vsl-page');
  store.upsert('vt_players', [{ id: OLD, name: 'VSL antiga', product: 'PrimeHoney', pitch_time: 3324, duration: 3742 }, { id: NEW, name: 'VSL nova', product: 'PrimeHoney', pitch_time: 3488, duration: 3900 }]);
});
test.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('compra sem a chave da VTurb ganha a VSL pelo clique da página; quem tem a chave não muda', () => {
  // A: comprou sem a chave; a saída gravada aponta o clique da página, que assistiu a VSL nova
  exit('a', 'pagina_A', key('a')); watched('pagina_A', NEW); conv('compra_A', 'saida_A', { key: key('a') });
  // B: tem a chave da VTurb (VSL antiga); o caminho da página não é usado
  exit('b', 'pagina_B', key('b')); watched('pagina_B', NEW); conv('compra_B', 'saida_B', { key: key('b'), status: 'identified', player: OLD });
  // C: sem a chave e sem saída gravada pelo painel: continua sem VSL
  conv('compra_C', 'saida_C', { key: key('c') });
  // D: saída gravada, mas a VTurb ainda não entregou as visualizações do clique
  exit('d', 'pagina_D', key('d')); conv('compra_D', 'saida_D', { key: key('d') });
  // E: checkout marcado pelo botão da página (sem referência; o clique é o da própria página)
  watched('pagina_E', NEW); conv('ic_E', 'pagina_E', { type: 'InitiateCheckout' });
  // F: compra sem referência não herda VSL pelo próprio clique? o clique da compra não é da página, então não há visualização
  conv('compra_F', 'saida_F');

  const r = vslPage.refresh({ now: Date.parse(T('20:00:00')) });
  assert.equal(r.added, 2);
  const map = vslPage.lookup(['compra_A', 'compra_B', 'compra_C', 'compra_D', 'ic_E', 'compra_F']);
  assert.equal(map.get('compra_A'), NEW); assert.equal(map.get('ic_E'), NEW);
  for (const id of ['compra_B', 'compra_C', 'compra_D', 'compra_F']) assert.equal(map.has(id), false, id);
  assert.deepEqual(vslPage.playerOf({ id: 'compra_B', vsl_key_status: 'identified', vsl_player_id: OLD }, map), { id: OLD, source: 'key' });
  assert.deepEqual(vslPage.playerOf({ id: 'compra_A', vsl_key_status: 'missing', vsl_player_id: '' }, map), { id: NEW, source: 'page' });

  // a VTurb entrega depois: a próxima rodada completa a D, sem duplicar as outras
  watched('pagina_D', OLD);
  assert.equal(vslPage.refresh({ now: Date.parse(T('20:15:00')) }).added, 1);
  assert.equal(vslPage.lookup(['compra_D']).get('compra_D'), OLD);
  assert.equal(vslPage.refresh({ now: Date.parse(T('20:30:00')) }).added, 0);
  assert.equal(store.get('SELECT COUNT(*) n FROM vsl_page_attrib').n, 3);
});

test('clique que viu dois players fica com o de mais visualizações; player desconhecido não vale', () => {
  watched('pagina_G', OLD, 1); watched('pagina_G', NEW, 3, '2026-11-16');
  assert.equal(vslPage.playerOfClick('pagina_G'), NEW);
  watched('pagina_H', 'ffffffffffffffffffffffff');
  assert.equal(vslPage.playerOfClick('pagina_H'), '');
  assert.equal(vslPage.playerOfClick(''), '');
});

test('relatório de vendas por VSL e tela Ao vivo usam os dois caminhos', () => {
  const rep = require('../server/vsl-sales').report(DATE, DATE);
  const row = (id) => rep.rows.find((x) => x.id === id);
  assert.equal(row('compra_A').status, 'identified'); assert.equal(row('compra_A').player_name, 'VSL nova'); assert.equal(row('compra_A').vsl_source, 'page');
  assert.equal(row('compra_B').player_name, 'VSL antiga'); assert.equal(row('compra_B').vsl_source, 'key');
  assert.equal(row('compra_C').status, 'missing');
  assert.equal(rep.summary.identified, 3); assert.equal(rep.summary.identified_by_page, 2);
  assert.equal(rep.byPlayer.get(NEW).purchases, 1); assert.equal(rep.byPlayer.get(OLD).purchases, 2);
  const live = require('../server/live').feed({ date: DATE, now: Date.parse(T('21:00:00')) });
  assert.equal(live.sessions.find((s) => s.id === 'saida_A').vsl_name, 'VSL nova');
  assert.equal(live.sessions.find((s) => s.id === 'saida_B').vsl_name, 'VSL antiga');
  assert.equal(live.sessions.find((s) => s.id === 'saida_C').vsl_status, 'unassigned');
  assert.ok(require('../server/sql-policy').TABLES.includes('vsl_page_attrib'));
});
