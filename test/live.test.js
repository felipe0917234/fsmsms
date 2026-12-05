'use strict';
// Tela "Ao vivo": sessões por clique, funil, indicadores, robôs/testes e avisos de rastreamento.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let store; let live; let dir;
const DATE = '2026-10-11';
const T = (hhmmss) => `${DATE}T${hhmmss}.000Z`; // UTC; 16:00Z = 09:00 em Los Angeles (ainda 11/10)
let seq = 0;
function conv(clickid, type, at, over = {}) {
  store.upsert('rt_conversions', [{
    id: `c${++seq}`, conv_time: at, date: DATE, type, is_purchase: type === 'Purchase' ? 1 : 0, payout: type === 'Purchase' ? 240 : 0,
    offer_id: 'of_6', offer: 'PrimeHoney 6 potes - VSL Buygoods', clickid, rt_campaign: over.camp ?? '[PrimeHoney][TESTE][USA]', rt_campaign_id: over.campaignId ?? '5263',
    rt_adgroup: 'Conjunto 1', rt_ad: 'AD01', placement: 'Facebook_Mobile_Feed', country: over.country || 'US', region: 'Texas', city: 'Tyler',
    device: 'Apple iPhone', os: 'iOS', browser: 'Safari', isp: over.isp || 'Comcast Cable', conn: over.conn || '',
  }]);
}
function order(id, at, over = {}) {
  store.upsert('hw_orders', [{ id, order_number: id, status: over.status || 'PAID', paid_at: at, created_at: at, date: DATE, product: 'PrimeHoney HT', sku: 'off_8697401', net: 240, clickid: over.clickid ?? '', is_test: 0, currency: 'USD' }]);
}

test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-live-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0' });
  store = require('../server/db');
  live = require('../server/live');
});
test.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('sessões por clique: checkout, pagamento e venda (com o pedido da H&W e como foi lançado)', () => {
  // A: entrou no checkout 2x no mesmo segundo (duplicado) e foi embora
  conv('clk_A', 'InitiateCheckout', T('16:00:00')); conv('clk_A', 'InitiateCheckout', T('16:00:00'));
  // B: preencheu o pagamento e não comprou
  conv('clk_B', 'InitiateCheckout', T('16:10:00')); conv('clk_B', 'AddPaymentInfo', T('16:12:00'));
  // C: comprou; a H&W mandou a compra com o clique (subid1)
  conv('clk_C', 'InitiateCheckout', T('16:20:00')); conv('clk_C', 'AddPaymentInfo', T('16:23:00')); conv('clk_C', 'Purchase', T('16:23:31'));
  order('124700:off_8697401', T('16:23:30'), { clickid: 'clk_C' });
  store.run("INSERT INTO hw_attrib (order_id, first_at, at, status, clickid, method) VALUES ('124700:off_8697401', ?, ?, 'hw', 'clk_C', 'postback_hw')", T('16:26:00'), T('16:26:00'));
  // robô: checkout vindo de servidor do Facebook
  conv('clk_BOT', 'InitiateCheckout', T('16:30:00'), { isp: 'Facebook, Inc.' });
  // seu teste: do Brasil e sem a campanha preenchida
  conv('clk_TEST', 'InitiateCheckout', T('16:31:00'), { country: 'BR', camp: '{{campaign.name}}' });

  const f = live.feed({ date: DATE, now: Date.parse(T('17:23:30')) });
  const s = (id) => f.sessions.find((x) => x.id === id);
  assert.equal(s('clk_A').stage, 'checkout'); assert.equal(s('clk_A').ic_raw, 2); assert.equal(s('clk_A').events.length, 1, 'o duplicado aparece uma vez');
  assert.equal(s('clk_B').stage, 'pagamento');
  assert.equal(s('clk_C').stage, 'venda'); assert.equal(s('clk_C').order.number, '124700:off_8697401'); assert.match(s('clk_C').order.how, /pelo H&W/);
  assert.deepEqual(s('clk_C').events.map((e) => e.kind), ['ic', 'pay', 'order', 'purchase']);
  assert.equal(s('clk_C').campaign, '[PrimeHoney][TESTE][USA]'); assert.equal(s('clk_C').ad, 'AD01');
  assert.equal(s('clk_BOT').quality, 'robo'); assert.match(s('clk_BOT').reason, /Facebook/);
  assert.equal(s('clk_TEST').quality, 'teste');
  assert.equal(f.sessions[0].id, 'clk_TEST', 'mais recente primeiro');

  assert.deepEqual(f.funnel, { total: 5, dropoff: 1, nao_qualificados: 2, qualificados: 1, recusados: 0, vendas: 1 });
  assert.equal(f.kpis.ic, 3, 'robô e teste não contam');
  assert.equal(f.kpis.ic_qualified, 2); assert.equal(f.kpis.sales, 1); assert.equal(f.kpis.revenue, 240);
  assert.equal(f.kpis.cr, 1 / 3); assert.equal(f.kpis.cr_qualified, 1 / 2);
  assert.equal(f.kpis.since_last_sale_s, 3600); assert.equal(f.kpis.sale_every_s, null);
  assert.deepEqual(f.kpis.filtered, { robo: 1, teste: 1, duplicados: 1 });
  assert.equal(f.warnings.length, 0);
});

test('quem comprou nunca é robô; frequência de vendas; avisos de venda sem clique, ambígua e sem compra no RedTrack', () => {
  conv('clk_D', 'InitiateCheckout', T('17:00:00'), { isp: 'Amazon.com' }); conv('clk_D', 'Purchase', T('17:05:00'), { isp: 'Amazon.com' });
  order('124710:off_8697401', T('17:05:00'), { clickid: 'clk_D' });
  order('124720:off_8697401', T('17:40:00')); // sem clique e sem tentativa (recurso desligado)
  order('124730:off_8697401', T('17:50:00'));
  store.run("INSERT INTO hw_attrib (order_id, first_at, at, status, candidates) VALUES ('124730:off_8697401', ?, ?, 'ambiguous', 3)", T('17:52:00'), T('17:52:00'));
  order('124740:off_8697401', T('18:00:00'), { clickid: 'clk_E' }); // veio com o clique, mas a compra não chegou ao RedTrack
  conv('clk_E', 'InitiateCheckout', T('17:56:00'));
  const f = live.feed({ date: DATE, now: Date.parse(T('18:30:00')) });
  const s = (id) => f.sessions.find((x) => x.id === id);
  assert.equal(s('clk_D').quality, 'ok'); assert.equal(s('clk_D').stage, 'venda');
  assert.equal(s('clk_E').stage, 'venda', 'a venda da H&W conta mesmo antes da compra chegar ao RedTrack');
  assert.equal(s('pedido:124720:off_8697401').no_click, true);
  assert.equal(f.kpis.sales, 5); assert.equal(f.kpis.revenue, 1200);
  assert.equal(f.kpis.sale_every_s, Math.round((Date.parse(T('18:00:00')) - Date.parse(T('16:23:30'))) / 1000 / 4));
  const w = (n) => f.warnings.find((x) => x.order === n);
  assert.match(w('124720:off_8697401').text, /sem clique/);
  assert.match(w('124730:off_8697401').text, /3 checkouts/);
  assert.match(w('124740:off_8697401').text, /não aparece no RedTrack/);
  assert.equal(f.funnel.total, f.sessions.filter((x) => !x.no_click).length);
});

test('busca no RedTrack: no máximo 1 vez por minuto, uma de cada vez, e erro não derruba a tela', async () => {
  live.resetPull();
  let calls = 0; let after = 0;
  const syncDay = async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return { rows: 3, added: 1, purchases_added: 0 }; };
  const t0 = Date.parse(T('19:00:00'));
  const [a, b] = await Promise.all([live.pull({ date: DATE, now: t0, syncDay, after: () => { after++; } }), live.pull({ date: DATE, now: t0, syncDay })]);
  assert.equal(calls, 1, 'duas telas abertas: uma busca só'); assert.equal(a.at, b.at); assert.equal(after, 1, 'conferiu as vendas sem clique');
  const c = await live.pull({ date: DATE, now: t0 + 30000, syncDay });
  assert.equal(c.skipped, 'recente'); assert.equal(calls, 1);
  await live.pull({ date: DATE, now: t0 + 61000, syncDay });
  assert.equal(calls, 2);
  const e = await live.pull({ date: DATE, now: t0 + 200000, syncDay: async () => { throw new Error('RedTrack fora'); } });
  assert.equal(e.error, 'RedTrack fora');
  assert.equal(live.pullState().error, 'RedTrack fora');
});

test('provedores de servidor reconhecidos como robô', () => {
  for (const isp of ['Facebook, Inc.', 'Amazon.com, Inc.', 'Google LLC', 'Microsoft Corporation', 'Fastly, Inc.', 'Amazon Technologies Inc.']) assert.ok(live.BOT_ISP.test(isp), isp);
  for (const isp of ['Comcast Cable Communications, LLC', 'AT&T Enterprises, LLC', 'T-Mobile USA, Inc.', 'Verizon Business', 'Charter Communications', 'Brightspeed']) assert.ok(!live.BOT_ISP.test(isp), isp);
});

test('conta pelo ID da campanha: nomes repetidos, todos os eventos e enriquecimento sem mudar totais', () => {
  conv('account_A', 'InitiateCheckout', T('20:00:00'), { campaignId: 'meta_A', camp: 'Campanha repetida' });
  conv('account_B', 'AddPaymentInfo', T('20:01:00'), { campaignId: 'meta_B', camp: 'Campanha repetida' });
  conv('account_C', 'Purchase', T('20:02:00'), { campaignId: 'meta_A', camp: 'Campanha renomeada' });
  const before = live.feed({ date: DATE });
  store.upsert('da_accounts', [{ id: 'account_A', name: 'Conta A' }, { id: 'account_B', name: 'Conta B' }]);
  store.upsert('da_campaigns', [{ id: 'meta_A', account_id: 'account_A', name: 'Campanha repetida' }, { id: 'meta_B', account_id: 'account_B', name: 'Campanha repetida' }]);
  const after = live.feed({ date: DATE, now: Date.parse(before.generated_at) });
  for (const [id, accountId, name] of [['account_A', 'account_A', 'Conta A'], ['account_B', 'account_B', 'Conta B'], ['account_C', 'account_A', 'Conta A']]) {
    const s = after.sessions.find((r) => r.id === id);
    assert.equal(s.account_id, accountId); assert.equal(s.account_name, name);
  }
  assert.deepEqual(after.kpis, before.kpis);
  assert.deepEqual(after.funnel, before.funnel);
  assert.deepEqual(after.warnings, before.warnings);
});

  test('identifica conta pelo ID oficial antes do DirectAds', () => {
    store.upsert('meta_spend_accounts', [{id:'7111',da_id:'conta_nova',name:'Conta nova',currency:'USD'}]);
    store.upsert('meta_spend_campaigns', [{id:'7222',account_id:'7111',name:'Campanha repetida'}]);
    conv('clique_novo', 'InitiateCheckout', T('20:07:00'), { campaignId:'7222' });
    const s=live.feed({date:DATE}).sessions.find(s=>s.id==='clique_novo');
    assert.equal(s.account_name,'Conta nova'); assert.equal(s.account_id,'conta_nova');
  });

  test('não inventa conta por nome, ID desconhecido, vínculo incompleto ou campanhas conflitantes', () => {
  for (const [id, campaignId] of [['missing', ''], ['unknown', 'unknown'], ['orphan', 'orphan'], ['conflict', 'meta_A']]) {
    conv(id, 'InitiateCheckout', T('21:00:00'), { campaignId, camp: 'Campanha repetida' });
  }
  store.upsert('da_campaigns', [{ id: 'orphan', account_id: 'no-account', name: 'Campanha repetida' }]);
  conv('conflict', 'AddPaymentInfo', T('21:01:00'), { campaignId: 'meta_B', camp: 'Campanha repetida' });
  order('no-click-account', T('21:02:00'));
  store.run("UPDATE hw_orders SET utm_campaign = 'Campanha repetida' WHERE id = 'no-click-account'");
  const f = live.feed({ date: DATE });
  for (const id of ['missing', 'unknown', 'orphan', 'conflict', 'pedido:no-click-account']) {
    const s = f.sessions.find((r) => r.id === id);
    assert.equal(s.account_id, '', id); assert.equal(s.account_name, '', id);
  }
});

test('NewsBreak no ao vivo não recebe conta Meta por coincidência de ID', () => {
  store.upsert('rt_entities', [{ kind: 'source', id: 'nb', title: 'NewsBreak', extra: '{"alias":"newsbreak"}' }]);
  conv('newsbreak_live', 'InitiateCheckout', T('22:00:00'), { campaignId: 'meta_A', camp: 'Campanha NewsBreak' });
  store.run("UPDATE rt_conversions SET source_id='nb', source='NewsBreak' WHERE clickid='newsbreak_live'");
  const s = live.feed({ date: DATE }).sessions.find(s => s.id === 'newsbreak_live');
  assert.equal(s.source, 'NewsBreak'); assert.equal(s.account_id, ''); assert.equal(s.account_name, '');
});

test('campanha ausente ou macro não preenchida é atribuição incompleta, não teste: IC e pagamento contam', () => {
  const before = live.feed({ date: DATE });
  const names = ['', '{{campaign.name}}', '__CAMPAIGN_NAME__', '{sub1}', '   '];
  for (const [i, camp] of names.entries()) {
    const id = `cogni_missing_${i}`;
    conv(id, 'InitiateCheckout', T('22:10:00'), { camp, campaignId: '' });
    conv(id, 'AddPaymentInfo', T('22:11:00'), { camp, campaignId: '' });
    // Inclui o histórico que o antigo script enviou à rota Meta, além de NewsBreak e fonte ausente.
    store.run('UPDATE rt_conversions SET source_id=?, source=?, offer=? WHERE clickid=?',
      i === 0 ? 'legacy-meta' : i === 4 ? '' : 'nb', i === 0 ? 'Meta' : i === 4 ? '' : 'NewsBreak', 'CogniClear', id);
  }
  const after = live.feed({ date: DATE });
  for (let i = 0; i < names.length; i++) {
    const s = after.sessions.find(s => s.id === `cogni_missing_${i}`);
    assert.equal(s.quality, 'ok'); assert.equal(s.reason, ''); assert.equal(s.stage, 'pagamento');
    assert.equal(s.campaign_status, 'missing'); assert.equal(s.campaign, names[i]);
    assert.equal(s.account_id, ''); assert.equal(s.events.length, 2);
  }
  assert.equal(after.kpis.ic, before.kpis.ic + names.length);
  assert.equal(after.kpis.ic_qualified, before.kpis.ic_qualified + names.length);
  assert.deepEqual(after.kpis.filtered, before.kpis.filtered);
  assert.equal(after.kpis.sales, before.kpis.sales); assert.equal(after.kpis.revenue, before.kpis.revenue);
  assert.equal(after.kpis.cr, after.kpis.sales / after.kpis.ic);
  assert.equal(after.sessions.find(s => s.id === 'clk_A').campaign_status, 'identified', 'TESTE no nome comercial não marca QA');
});

test('atribuição incompleta preserva filtros de servidor/país configurado e reconhece QA explícito', () => {
  for (const [id, opts, expected] of [
    ['missing_server', { camp: '', isp: 'Amazon.com' }, 'robo'],
    ['missing_conn', { camp: '', conn: 'Hosting' }, 'robo'],
    ['missing_br', { camp: '', country: 'BR' }, 'teste'],
    ['explicit_qa', { camp: 'DTC_QA_CHECKOUT_20261031' }, 'teste'],
    ['explicit_verificacao', { camp: 'dtc_verificacao' }, 'teste'],
  ]) {
    conv(id, 'InitiateCheckout', T('22:20:00'), opts);
    const s = live.feed({ date: DATE }).sessions.find(s => s.id === id);
    assert.equal(s.quality, expected, id); assert.ok(s.reason, id);
  }
  store.setSetting('live.test_countries', []);
  assert.equal(live.feed({ date: DATE }).sessions.find(s => s.id === 'missing_br').quality, 'ok');
  store.setSetting('live.test_countries', ['BR']);
  conv('missing_server', 'Purchase', T('22:25:00'), { camp: '', isp: 'Amazon.com' });
  const sale = live.feed({ date: DATE }).sessions.find(s => s.id === 'missing_server');
  assert.equal(sale.stage, 'venda'); assert.equal(sale.quality, 'ok'); assert.equal(sale.campaign_status, 'missing');
});

test('venda nova do H&W: busca a campanha no RedTrack na hora, repete até a compra aparecer e para', async () => {
  live.resetPull();
  let calls = 0; const waits = [];
  const wait = async (ms) => { waits.push(ms); };
  const syncDay = async () => { calls++; if (calls === 3) store.run("INSERT INTO rt_conversions(id,conv_time,date,type,is_purchase,clickid,synced_at) VALUES('chase-1',?,?,'Purchase',1,'clique-novo',?)", T('19:30:00'), DATE, T('19:30:05')); return { rows: 1, added: calls === 3 ? 1 : 0, purchases_added: 0 }; };
  const a = live.chase('clique-novo', { steps: [10, 20, 30, 40, 50], syncDay, wait });
  assert.equal(live.chase('clique-novo', { steps: [10], syncDay, wait }), null, 'mesmo clique: uma perseguição só');
  const r = await a;
  assert.deepEqual(r, { clickid: 'clique-novo', tries: 3, found: true }); assert.equal(calls, 3); assert.deepEqual(waits, [10, 20, 30]);
  const again = await live.chase('clique-novo', { steps: [10, 20], syncDay, wait });
  assert.equal(again.tries, 0, 'compra já lida: não chama o RedTrack'); assert.equal(calls, 3);
  const never = await live.chase('clique-que-nao-chega', { steps: [1, 2], syncDay: async () => { calls++; throw new Error('RedTrack fora'); }, wait });
  assert.deepEqual(never, { clickid: 'clique-que-nao-chega', tries: 2, found: false }); assert.equal(live.chase('', {}), null);
});
