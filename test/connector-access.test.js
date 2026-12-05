'use strict';
// Acesso do agente aos dados: mapa das tabelas da consulta livre, tabelas novas sem conteúdo privado, cópia só do que a
// consulta cita, rastreio de um clique ou pedido de ponta a ponta e vendas recentes com o clique.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mock = require('./mock-platforms');
require('./clock').shiftTo('2026-10-06T23:30:00-03:00');

let m; let base; let server; let store; let dir; let token; let rpcId = 0;
const j = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};
async function call(name, args = {}) {
  const r = await j('POST', `/mcp?token=${encodeURIComponent(token)}`, { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const c = r.data.result; let data; try { data = JSON.parse(c.content[0].text); } catch { data = c.content[0].text; }
  return { isError: c.isError, data };
}

const VISIT = 'a'.repeat(32); const KEY = `dtc1_${VISIT}_1`;
const PAGE_CLICK = 'clk-pagina-0001'; const OFFER_CLICK = 'clk-oferta-0001'; const SECRET_NAME = 'Fulana Compradora Ficticia';
const T0 = Date.parse('2026-10-06T18:00:00Z');
const at = (min) => new Date(T0 + min * 60000).toISOString();

function insert(table, row) {
  const cols = store.all(`PRAGMA table_info("${table}")`).map((c) => c.name).filter((c) => c in row);
  store.run(`INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`, ...cols.map((c) => row[c]));
}

test.before(async () => {
  const world = mock.buildWorld({ today: '2026-10-06', days: 3, nowHour: 20 });
  m = await mock.start({ world });
  m.state.now = Date.parse('2026-10-06T23:30:00-03:00');
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-acesso-'));
  Object.assign(process.env, m.env, { DATA_DIR: dir, NO_SCHEDULER: '1', RT_REFILL_MS: '1', RT_BURST: '100', PORT: '0', PUBLIC_HOST: '' });
  store = require('../server/db');
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  token = require('../server/api').ownMcpToken();

  insert('da_accounts', { id: 'acc-x', fb_id: '111', name: 'CA07', currency: 'USD', listed: 1 });
  insert('da_campaigns', { id: 'camp-x', account_id: 'acc-x', name: '[PrimeHoney][USA][1-1-3]CA07', status: 'ACTIVE' });
  const click = { date: '2026-10-06', hour: 11, campaign_id: 'rt-camp', rt_campaign_id: 'camp-x', rt_adgroup_id: 'as-x', rt_ad_id: 'ad-x', rt_campaign: '[PrimeHoney][USA][1-1-3]CA07', rt_adgroup: 'CJ01', rt_ad: 'PH-IMG05-V1', placement: 'Facebook_Mobile_Feed', country: 'US', os: 'iOS', device: 'DevicePhone', browser: 'Safari' };
  insert('rt_clicks', { ...click, id: PAGE_CLICK, t: at(0) });
  insert('rt_clicks', { ...click, id: OFFER_CLICK, t: at(61) });
  insert('page_visits', { id: VISIT, site: 's', page: '/pr1m3ml02/', referrer: '', source: 'fb', medium: '', campaign: '', content: '', clickid: PAGE_CLICK, device: 'mobile', browser: 'Safari', first_at: T0 + 5000, last_at: T0 + 62 * 60000, seq: 9,
    elapsed_ms: 3700000, visible_ms: 3600000, visible: 1, active: 1, closed: 0, scroll: 80, shown: 'https://www.exemplo-cloaker.com/ph-01/', sv: 6, fcp_ms: 1800, load_ms: 3900, has_player: 1, player_ms: 4000, play_ms: 6000, video_max: 3500, pitch_s: 3488, offer_ms: 3490000 });
  insert('page_checkouts', { visit_id: VISIT, n: 1, site: 's', page: '/pr1m3ml02/', kind: 'vsl', from_page: '', clickid: PAGE_CLICK, kit: '6', at: T0 + 61 * 60000, entry_at: T0 + 5000, checkout_key: KEY, shown: 'https://www.exemplo-cloaker.com/ph-01/' });
  const conv = { date: '2026-10-06', status: 'other', payout: 0, cost: 0, campaign_id: 'rt-camp', campaign: 'RT', offer_id: 'of', offer: 'PrimeHoney 6 potes', rt_campaign_id: 'camp-x', rt_campaign: click.rt_campaign, rt_adgroup: 'CJ01', rt_ad: 'PH-IMG05-V1', placement: click.placement, country: 'US', os: 'iOS', dup: '0', synced_at: at(70), checkout_key: KEY, checkout_key_status: 'valid', vsl_player_id: '', vsl_key_status: 'missing', is_purchase: 0 };
  insert('rt_conversions', { ...conv, id: 'conv-ic', type: 'InitiateCheckout', conv_time: at(61), track_time: at(61), clickid: PAGE_CLICK, checkout_key: '', checkout_key_status: 'missing' });
  insert('rt_conversions', { ...conv, id: 'conv-buy', type: 'Purchase', is_purchase: 1, status: 'approved', payout: 240, conv_time: at(64), track_time: at(61), clickid: OFFER_CLICK, order_id: 'ped-1', vsl_key_status: 'identified', vsl_player_id: 'pl-1' });
  insert('hw_orders', { id: 'ped-1', order_number: '140999:off_8697401', status: 'PAID', type: 'INITIAL', currency: 'USD', paid_at: at(64), created_at: at(63), date: '2026-10-06', product: 'PrimeHoney HT', customer: SECRET_NAME, net: 240, clickid: OFFER_CLICK, platform: 'BUY_GOODS', kit: 'PrimeHoney HT - 6 Bottles', release_at: '2026-10-13' });
  insert('hw_events', { received_at: at(64), source: 'webhook', payload: JSON.stringify({ customer: SECRET_NAME }), event: 'ORDER_PAID', kind: 'sale', order_id: 'ped-1', result: 'novo:PAID' });
  insert('hw_failed', { order_id: 'ped-0', order_number: 'ORD-RECUSADO', failed_at: at(62), created_at: at(62), date: '2026-10-06', platform: 'INTERNAL_PAYMENTS', product: 'PrimeHoney HT', clickid: OFFER_CLICK, tries: 3 });
  insert('push_log', { id: 9001, at: at(64), kind: 'sale', title: 'Venda Aprovada!', body: 'PrimeHoney', sent: 1, failed: 0 });
  insert('push_queue', { key: 'sale:ped-1', kind: 'sale', order_id: 'ped-1', message: '{}', created_at: T0, expires_at: T0 + 9e8, log_id: 9001 });
});
test.after(async () => { await new Promise((r) => server.close(r)); await m.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('mapa dos dados: toda tabela liberada tem descrição, a coluna de tempo existe e as ligações vêm junto', async () => {
  const policy = require('../server/sql-policy'); const { CATALOG, RECIPES } = require('../server/sql-catalog');
  for (const t of policy.TABLES) assert.ok(CATALOG[t] && CATALOG[t].o_que_e, `sem descrição: ${t}`);
  for (const t of Object.keys(CATALOG)) assert.ok(policy.TABLES.includes(t), `descrita mas não liberada: ${t}`);
  for (const t of policy.tables(store.db)) {
    const tempo = CATALOG[t].tempo; if (!tempo) continue;
    assert.ok(policy.columns(store.db, t).some((c) => c.name === tempo.coluna), `${t}: coluna de tempo ${tempo.coluna} não existe`);
  }
  const map = await call('consulta_sql');
  assert.equal(map.isError, false, JSON.stringify(map.data).slice(0, 300));
  const visits = map.data.tabelas.find((t) => t.tabela === 'page_visits');
  assert.match(visits.o_que_e, /abertura da página/); assert.match(visits.tempo, /milissegundos/); assert.match(visits.periodo.de, /^2026-10-06T18:00:05/);
  assert.match(map.data.tabelas.find((t) => t.tabela === 'rt_conversions').liga_com, /page_checkouts\.checkout_key/);
  assert.ok(map.data.consultas_modelo.length === RECIPES.length && map.data.como_ler);
  const one = await call('consulta_sql', { tabela: 'hw_events' });
  assert.equal(one.data.tabelas.length, 1); assert.ok(!one.data.tabelas[0].colunas.includes('payload'));
  assert.equal((await call('consulta_sql', { tabela: 'secrets' })).isError, true);
  // as consultas-modelo são SQL válido contra o esquema real
  for (const r of RECIPES) { const q = await call('consulta_sql', { sql: r.sql }); assert.equal(q.isError, false, `${r.para}: ${JSON.stringify(q.data)}`); }
});

test('tabelas novas na consulta livre: páginas, avisos do H&W sem o conteúdo e registros do painel; só o citado é copiado', async () => {
  const ev = await call('consulta_sql', { sql: 'SELECT * FROM hw_events' });
  assert.equal(ev.isError, false, JSON.stringify(ev.data)); assert.equal(ev.data.linhas[0].event, 'ORDER_PAID');
  assert.ok(!JSON.stringify(ev.data).includes(SECRET_NAME)); assert.ok(!('payload' in ev.data.linhas[0]));
  assert.equal((await call('consulta_sql', { sql: 'SELECT payload FROM hw_events' })).isError, true);
  const orders = await call('consulta_sql', { sql: 'SELECT * FROM hw_orders' });
  assert.ok(!JSON.stringify(orders.data).includes(SECRET_NAME));
  const joined = await call('consulta_sql', { sql: "SELECT v.page, c.kit, datetime(c.at/1000, 'unixepoch') AS quando, r.type FROM page_checkouts c JOIN page_visits v ON v.id = c.visit_id JOIN rt_conversions r ON r.checkout_key = c.checkout_key" });
  assert.deepEqual(joined.data.linhas, [{ page: '/pr1m3ml02/', kit: '6', quando: '2026-10-06 19:01:00', type: 'Purchase' }]);
  assert.equal((await call('consulta_sql', { sql: 'SELECT kind, title, sent FROM push_log' })).data.linhas[0].title, 'Venda Aprovada!');
  const policy = require('../server/sql-policy');
  assert.deepEqual(policy.referenced('select * from "RT_Clicks" k join page_visits v on 1', policy.TABLES).sort(), ['page_visits', 'rt_clicks']);
  assert.deepEqual(policy.referenced("select 'hw_orders_x', rt_clicks_old from xpage_taps", policy.TABLES), []);
  // tabela não citada existe vazia na cópia: o esquema continua visível, os dados não são carregados
  const empty = await call('consulta_sql', { sql: "SELECT (SELECT COUNT(*) FROM sqlite_master WHERE name = 'hw_orders') AS existe, (SELECT COUNT(*) FROM rt_clicks) AS cliques" });
  assert.equal(empty.data.linhas[0].existe, 1); assert.equal(empty.data.linhas[0].cliques, 2);
});

test('rastrear: do pedido ou do clique chega à mesma jornada, ligando o clique da página ao da saída, sem dados do comprador', async () => {
  for (const args of [{ pedido: '140999' }, { clique: PAGE_CLICK }, { clique: OFFER_CLICK }, { pedido: 'ped-1' }, { pedido: '140999:off_8697401' }]) {
    const r = await call('rastrear', args);
    assert.equal(r.isError, false, JSON.stringify(r.data).slice(0, 400));
    const d = r.data; const what = d.linha_do_tempo.map((e) => e.o_que);
    assert.equal(d.encontrado, true, JSON.stringify(args));
    assert.deepEqual(d.resumo.pedidos_no_hw, ['140999:off_8697401']); assert.equal(d.resumo.comprou, true); assert.equal(d.resumo.comissao, 240);
    assert.equal(d.resumo.conta, 'CA07'); assert.equal(d.resumo.cliques_ligados, 2); assert.equal(d.resumo.pagamentos_recusados, 3);
    assert.equal(d.resumo.minutos_do_clique_a_compra, 64); assert.equal(d.resumo.checkouts, 1);
    assert.deepEqual(what, ['clique no anúncio', 'abriu a página', 'saída para o checkout (clique da oferta no RedTrack)', 'clicou no botão de compra', 'checkout iniciado (RedTrack)', 'pagamento recusado (aviso do H&W)',
      'compra (RedTrack)', 'pedido pago no H&W', 'aviso do H&W recebido', 'notificação no celular'].filter((x) => what.includes(x)).sort((a, b) => what.indexOf(a) - what.indexOf(b)));
    for (const need of ['clique no anúncio', 'abriu a página', 'clicou no botão de compra', 'compra (RedTrack)', 'pedido pago no H&W', 'aviso do H&W recebido', 'notificação no celular', 'pagamento recusado (aviso do H&W)']) assert.ok(what.includes(need), `${need} em ${JSON.stringify(args)}`);
    const page = d.linha_do_tempo.find((e) => e.o_que === 'abriu a página');
    assert.equal(page.exibida_em, 'https://www.exemplo-cloaker.com/ph-01/'); assert.equal(page.video.chegou_ao_pitch, true); assert.equal(page.video.play_s, 6);
    const buy = d.linha_do_tempo.find((e) => e.o_que === 'compra (RedTrack)');
    assert.deepEqual(buy.origem, { pagina: '/pr1m3ml02/', exibida_em: 'https://www.exemplo-cloaker.com/ph-01/', kit: '6' }); assert.match(buy.hora_brasilia, /06\/10,? 16:04:00/);
    assert.ok(!JSON.stringify(d).includes(SECRET_NAME));
    for (let i = 1; i < d.linha_do_tempo.length; i++) assert.ok(d.linha_do_tempo[i - 1].quando_utc <= d.linha_do_tempo[i].quando_utc);
  }
  assert.equal((await call('rastrear', { clique: 'nao-existe' })).data.encontrado, false);
  assert.equal((await call('rastrear', { pedido: '14099' })).data.encontrado, false, 'parte do número não casa');
  assert.equal((await call('rastrear', { pedido: '%' })).data.encontrado, false);
  assert.equal((await call('rastrear', {})).isError, true);
});

test('vendas_recentes: traz conta, clique, pedido e a página de saída; filtra por produto e dia', async () => {
  const r = await call('vendas_recentes', { produto: 'PrimeHoney 6', de: '2026-10-06' });
  const sale = r.data.find((x) => x.clique === OFFER_CLICK);
  assert.ok(sale, JSON.stringify(r.data).slice(0, 300));
  assert.equal(sale.conta, 'CA07'); assert.equal(sale.pedido, '140999:off_8697401'); assert.equal(sale.saiu_de.kit, '6'); assert.equal(sale.vsl_identificada, true);
  assert.equal((await call('vendas_recentes', { produto: 'ProdutoQueNaoExiste' })).data.length, 0);
  const ic = await call('vendas_recentes', { tipo: 'InitiateCheckout', produto: 'PrimeHoney 6' });
  assert.ok(ic.data.some((x) => x.clique === PAGE_CLICK && x.tipo === 'InitiateCheckout'));
  const guide = await call('guia');
  assert.match(JSON.stringify(guide.data.qual_ferramenta_usar), /rastrear/); assert.ok(guide.data.ordem_de_consulta && guide.data.roteiros.conferir_uma_venda);
});
