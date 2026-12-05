'use strict';
// Biblioteca de criativos, dimensões novas do padrão de nomes (fase, página, lance, segmentação, ângulo) e cruzamento.
// Banco temporário, sem rede. O dinheiro de cada recorte tem de fechar com o total por campanha.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
let dir, store, lib, metrics, app, base, token;
const DAY = '2026-11-20';
const j = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};
let rpc = 0;
const call = async (name, args = {}) => {
  const r = await j('POST', `/mcp?token=${encodeURIComponent(token)}`, { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } });
  const c = r.data.result; let data; try { data = JSON.parse(c.content[0].text); } catch { data = c.content[0].text; }
  return { isError: c.isError, data };
};
const by = (rows) => Object.fromEntries(rows.map((r) => [r.label, r]));
const cents = (v) => Math.round(v * 100) / 100;

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-creatives-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', PUBLIC_HOST: '' });
  store = require('../server/db'); lib = require('../server/creative-library'); metrics = require('../server/metrics');
  store.setSetting('spend.source', 'redtrack');
  const now = new Date().toISOString();
  store.upsert('rt_entities', [{ kind: 'source', id: 'src', title: 'Facebook', extra: JSON.stringify({ alias: 'facebook' }), updated_at: now }, { kind: 'campaign', id: 'rtc', title: 'PrimeHoney - Meta', extra: '{}', updated_at: now }, { kind: 'offer', id: 'of', title: 'PrimeHoney - 6 potes', extra: '{}', updated_at: now }]);
  store.upsert('da_accounts', [{ id: 'a1', fb_id: 'act_1', name: 'CA07', listed: 1, archived: 0, status: 'ACTIVE', timezone: 'America/Los_Angeles', currency: 'USD', updated_at: now }]);
  // Duas campanhas no padrão novo (estruturas e lances diferentes) e uma antiga.
  const camps = [['c1', '[PrimeHoney][USA][1-10-3][BIDCAP180][TESTE][ML02][IMG01-05][20/11]CA07', 300, 480], ['c2', '[PrimeHoney][USA][1-1-3][BIDCAP200][ESCALA][ML01][IMG01-05][20/11]CA07', 200, 240], ['c3', '[PrimeHoney][USA][1-10-3][BIDCAP][IMG][10/11]Tereza-CA01', 100, 0]];
  for (const [id, name, cost, revenue] of camps) {
    store.upsert('da_campaigns', [{ id, account_id: 'a1', name, status: 'ACTIVE', created_time: '2026-11-20T10:00:00-0800', updated_at: now }]);
    store.upsert('rt_names', [{ kind: 'campaign', id, name, parent_id: '', updated_at: now }]);
    store.run('INSERT INTO rt_daily (date, source_id, campaign_id, offer_id, rt_campaign_id, clicks, cost, revenue, purchases, ic) VALUES (?,?,?,?,?,?,?,?,?,?)', DAY, 'src', 'rtc', 'of', id, cost, cost, revenue, revenue / 240, 6);
  }
  // Anúncios: em cada campanha, dois conjuntos; o criativo PH-IMG01 aparece em V1 e V2 e em H2; PH-IMG05 só em V1.
  const ad = (camp, adset, adsetName, id, name, cost, revenue) => {
    store.upsert('rt_names', [{ kind: 'adgroup', id: adset, name: adsetName, parent_id: camp, updated_at: now }, { kind: 'ad', id, name, parent_id: adset, updated_at: now }]);
    store.run('INSERT INTO rt_ad_daily (date, rt_campaign_id, rt_adgroup_id, rt_ad_id, clicks, cost, revenue, purchases, ic) VALUES (?,?,?,?,?,?,?,?,?)', DAY, camp, adset, id, cost, cost, revenue, revenue / 240, 3);
  };
  ad('c1', 's11', 'CJ01-BROAD-T-45+-AUTO', 'ad1', 'PH-IMG01-V1', 100, 240); ad('c1', 's11', 'CJ01-BROAD-T-45+-AUTO', 'ad2', 'PH-IMG05-V1', 50, 0);
  ad('c1', 's12', 'CJ02-BROAD-T-45+-AUTO', 'ad3', 'PH-IMG01-V2', 100, 240); ad('c1', 's12', 'CJ02-BROAD-T-45+-AUTO', 'ad4', 'PH-IMG01-H2-V1', 50, 0);
  ad('c2', 's21', 'CJ01-LAL1-M-35-64-FEED', 'ad5', 'PH-IMG01-V1', 120, 240); ad('c2', 's21', 'CJ01-LAL1-M-35-64-FEED', 'ad6', 'PH-IMG05-V1', 80, 0);
  ad('c3', 's31', 'Conjunto antigo', 'ad7', 'limpa_AD05', 100, 0);
  store.run("INSERT INTO meta_ad_review (ad_id, account_id, campaign_id, name, status, checked_at) VALUES ('ad2','1','c1','PH-IMG05-V1','DISAPPROVED','x'), ('ad6','1','c2','PH-IMG05-V1','ACTIVE','x'), ('ad1','1','c1','PH-IMG01-V1','ACTIVE','x')");
  app = require('../server/index').server; await new Promise((r) => app.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${app.address().port}`;
  token = require('../server/api').ownMcpToken();
});
test.after(async () => { await new Promise((r) => app.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('dimensões do nome da campanha: fase, página e lance; a estratégia não se divide por lance', () => {
  const b = (dim, filters) => metrics.breakdown({ from: DAY, to: DAY, dim, filters });
  const total = b('meta_campaign').total;
  assert.equal(cents(total.spend), 600); assert.equal(cents(total.revenue), 720);
  const phase = by(b('phase').rows);
  assert.deepEqual(Object.keys(phase).sort(), ['(não identificada)', 'Escala', 'Teste']);
  assert.deepEqual([phase.Teste.spend, phase.Escala.spend, phase['(não identificada)'].spend].map(cents), [300, 200, 100]);
  assert.deepEqual(Object.keys(by(b('page').rows)).sort(), ['(não identificada)', 'ML01', 'ML02']);
  const bid = by(b('bid_tag').rows);
  assert.deepEqual([bid.BIDCAP180.spend, bid.BIDCAP200.spend, bid['(sem lance no nome)'].spend].map(cents), [300, 200, 100]);
  const strategy = by(b('strategy').rows);
  assert.deepEqual(Object.keys(strategy), ['BIDCAP'], 'BIDCAP180, BIDCAP200 e BIDCAP antigo somam na mesma estratégia');
  assert.equal(cents(strategy.BIDCAP.spend), 600);
  // filtros novos e a linha da campanha com as etiquetas
  assert.equal(cents(b('meta_campaign', { phase: 'Teste' }).total.spend), 300);
  assert.equal(cents(b('meta_campaign', { page: 'ML01' }).total.spend), 200);
  assert.equal(cents(b('creative', { bid_tag: 'BIDCAP180' }).total.spend), 300);
  const row = b('meta_campaign').rows.find((r) => r.rt_campaign_id === 'c1');
  assert.deepEqual([row.phase, row.page, row.bid_tag, row.strategy, row.structure, row.geo], ['Teste', 'ML02', 'BIDCAP180', 'BIDCAP', '1-10-3', 'USA']);
  for (const dim of ['phase', 'page', 'bid_tag']) assert.equal(cents(b(dim).rows.reduce((n, r) => n + r.spend, 0)), 600, dim);
});

test('segmentação do conjunto e ângulo do criativo: somam entre campanhas e fecham com o total', () => {
  const b = (dim, filters) => metrics.breakdown({ from: DAY, to: DAY, dim, filters });
  const t = by(b('targeting').rows);
  assert.deepEqual(Object.keys(t).sort(), ['(fora do padrão)', 'BROAD-T-45+-AUTO', 'LAL1-M-35-64-FEED']);
  assert.deepEqual([t['BROAD-T-45+-AUTO'].spend, t['LAL1-M-35-64-FEED'].spend, t['(fora do padrão)'].spend].map(cents), [300, 200, 100], 'CJ01 e CJ02 com a mesma segmentação somam');
  assert.deepEqual(Object.keys(by(b('angle').rows)), ['(sem ângulo)'], 'sem ficha, todo criativo fica sem ângulo');
  lib.save('PH-IMG01-V2', { angle: ' Mecanismo ', hook: 'O mel que os médicos escondem', format: '4:5', editor: 'Ana', status: 'Vencedor' }); // a versão vira o código-base
  lib.save('PH-IMG05', { angle: 'Prova social', origin: 'PH-IMG01-V1', status: 'Testando' });
  const a = by(b('angle').rows);
  assert.deepEqual([a.Mecanismo.spend, a['Prova social'].spend, a['(sem ângulo)'].spend].map(cents), [370, 130, 100]);
  assert.equal(a.Mecanismo.purchases, 3);
  assert.equal(cents(b('creative', { angle: 'Mecanismo' }).total.spend), 370);
  for (const dim of ['targeting', 'angle', 'creative']) assert.equal(cents(b(dim).rows.reduce((n, r) => n + r.spend, 0)), 600, dim);
  const c = by(b('creative').rows);
  assert.equal(cents(c['PH-IMG01'].spend), 370, 'V1, V2 e H2 somam no código-base');
});

test('ficha do criativo: validação, origem e apagar', () => {
  const l = lib.all();
  assert.deepEqual([l.get('PH-IMG01').angle, l.get('PH-IMG01').format, l.get('PH-IMG05').origin], ['Mecanismo', '4:5', 'PH-IMG01']);
  assert.equal(lib.save('PH-IMG01', { note: 'escalar' }).angle, 'Mecanismo', 'só o campo enviado muda');
  assert.throws(() => lib.save('PH-IMG01', { status: 'Campeão' }), /Situação/);
  assert.throws(() => lib.save('PH-IMG01', { link: 'javascript:alert(1)' }), /https/);
  assert.throws(() => lib.save('PH-IMG01', { origin: 'PH-IMG01-V3' }), /não pode ser ele mesmo/);
  assert.throws(() => lib.save('PH-IMG01', { created_on: '20/11/2026' }), /calendário/);
  assert.throws(() => lib.save('', { angle: 'x' }), /código do criativo/);
  assert.equal(lib.save('PH-IMG01', { link: 'https://drive.exemplo.com/arquivo', created_on: '2026-11-18' }).link, 'https://drive.exemplo.com/arquivo');
  assert.equal(lib.save('limpa_AD05', { angle: 'Antigo' }).code, 'limpa_AD05', 'nome antigo também pode ter ficha, pelo nome exato');
  assert.equal(lib.remove('limpa_AD05').removed, true);
  assert.throws(() => lib.remove('limpa_AD05'), /não está na biblioteca/);
});

test('planilha de criativos: ficha, desempenho, rejeições e resumo por ângulo', async () => {
  lib.save('PH-VID09', { angle: 'Mecanismo', status: 'Testando' }); // cadastrado, ainda sem tráfego
  const r = (await j('GET', `/api/creatives?from=${DAY}&to=${DAY}`)).data;
  assert.deepEqual(r.creatives.map((c) => c.code), ['PH-IMG01', 'PH-IMG05', 'limpa_AD05', 'PH-VID09'], 'maior gasto primeiro; sem tráfego no fim');
  const c = Object.fromEntries(r.creatives.map((x) => [x.code, x]));
  assert.deepEqual([c['PH-IMG01'].standard, c['PH-IMG01'].type, c['PH-IMG01'].registered, c['PH-IMG01'].angle, c['PH-IMG01'].status], [true, 'IMG', true, 'Mecanismo', 'Vencedor']);
  assert.deepEqual([cents(c['PH-IMG01'].perf.spend), cents(c['PH-IMG01'].perf.revenue), c['PH-IMG01'].perf.purchases, cents(c['PH-IMG01'].perf.roas)], [370, 720, 3, 1.95]);
  assert.deepEqual([c['PH-IMG05'].ads, c['PH-IMG05'].rejected, c['PH-IMG01'].ads, c['PH-IMG01'].rejected], [2, 1, 1, 0]);
  assert.deepEqual([c.limpa_AD05.standard, c.limpa_AD05.registered, c.limpa_AD05.type], [false, false, '']);
  assert.equal(c['PH-VID09'].perf, null);
  assert.deepEqual(r.counts, { total: 4, registered: 3, with_angle: 3, standard: 3, with_traffic: 3 });
  assert.deepEqual(r.angles.map((g) => [g.angle, g.creatives, cents(g.spend), cents(g.roas)]), [['Mecanismo', 1, 370, 1.95], ['Prova social', 1, 130, 0], ['(sem ângulo)', 1, 100, 0]]);
  assert.deepEqual(r.vocabulary.angles, ['Mecanismo', 'Prova social']);
  assert.equal(cents(r.total.spend), 600);
  // rotas de edição
  assert.equal((await j('POST', '/api/creatives', { code: 'PH-VID09', patch: { editor: 'Bia' } })).data.creative.editor, 'Bia');
  assert.equal((await j('POST', '/api/creatives', { code: 'PH-VID09', patch: { status: 'x' } })).status, 400);
  assert.equal((await j('POST', '/api/creatives/delete', { code: 'PH-VID09' })).data.removed, true);
  assert.equal((await j('POST', '/api/creatives/delete', { code: 'PH-VID09' })).status, 404);
});

test('cruzamento: criativo × estrutura fecha com o total; dimensão inválida ou repetida é recusada', async () => {
  const r = (await j('GET', `/api/cross?rows=creative&cols=structure&from=${DAY}&to=${DAY}`)).data;
  const cell = (row, col) => r.cells.find((x) => x.row === row && x.col === col);
  assert.deepEqual([cents(cell('PH-IMG01', '1-10-3').spend), cents(cell('PH-IMG01', '1-1-3').spend), cents(cell('PH-IMG05', '1-10-3').spend), cents(cell('PH-IMG05', '1-1-3').spend)], [250, 120, 50, 80]);
  assert.equal(cents(cell('PH-IMG01', '1-10-3').roas), 1.92); assert.equal(cell('PH-IMG01', '1-1-3').purchases, 1);
  assert.equal(cents(r.cells.reduce((n, x) => n + x.spend, 0)), 600); assert.equal(cents(r.total.spend), 600);
  const one = (await j('GET', `/api/cross?rows=structure&cols=bid_tag&creative=PH-IMG05&from=${DAY}&to=${DAY}`)).data;
  assert.deepEqual(one.cells.map((x) => [x.row, x.col, cents(x.spend)]).sort(), [['1-1-3', 'BIDCAP200', 80], ['1-10-3', 'BIDCAP180', 50]]);
  assert.equal((await j('GET', '/api/cross?rows=creative&cols=creative')).status, 400);
  assert.equal((await j('GET', '/api/cross?rows=creative&cols=nada')).status, 400);
});

test('conector: desempenho com as dimensões novas, biblioteca e registro de ficha', async () => {
  const d = await call('desempenho', { de: DAY, ate: DAY, dimensao: 'structure', segunda_dimensao: 'bid_tag', enxuto: true });
  assert.ok(!d.isError, JSON.stringify(d.data).slice(0, 300));
  assert.ok(JSON.stringify(d.data).includes('1-10-3 · BIDCAP180'));
  const f = await call('desempenho', { de: DAY, ate: DAY, dimensao: 'creative', fase: 'Escala', enxuto: true });
  assert.ok(JSON.stringify(f.data).includes('PH-IMG05')); assert.ok(!JSON.stringify(f.data).includes('limpa_AD05'));
  const reg = await call('registrar_criativo', { criativos: [{ criativo: 'PH-IMG05-V1', angulo: 'Urgência', situacao: 'Perdedor' }] });
  assert.deepEqual(reg.data.registrados, [{ criativo: 'PH-IMG05', angulo: 'Urgência', gancho: null, formato: null, editor: null, nasceu_de: 'PH-IMG01', situacao: 'Perdedor' }]);
  assert.equal((await call('registrar_criativo', { criativos: [{ criativo: 'PH-IMG05', situacao: 'Ruim' }] })).isError, true);
  assert.equal((await call('registrar_criativo', { criativos: [] })).isError, true);
  const b = await call('biblioteca_criativos', { de: DAY, ate: DAY });
  const c = b.data.criativos.find((x) => x.criativo === 'PH-IMG05');
  assert.deepEqual([c.angulo, c.situacao, c.desempenho.gasto, c.anuncios_rejeitados, c.no_padrao], ['Urgência', 'Perdedor', 130, 1, true]);
  assert.deepEqual(b.data.por_angulo.map((g) => g.angulo), ['Mecanismo', 'Urgência', '(sem ângulo)']);
  const g = await call('gerar_nomes', { produto: 'PrimeHoney', pais: 'USA', conjuntos: '10', anuncios: '3', estrategia: 'BIDCAP', lance: 180, fase: 'TESTE', pagina: 'ML02', tipo_criativo: 'IMG', criativos: [1, 3, 5], data: '18/11', conta: 'CA07', idade: '45+' });
  assert.equal(g.data.campanha, '[PrimeHoney][USA][1-10-3][BIDCAP180][TESTE][ML02][IMG01-03-05][18/11]CA07'); assert.equal(g.data.conjuntos[0], 'CJ01-BROAD-T-45+-AUTO');
  assert.equal((await call('gerar_nomes', { produto: 'PrimeHoney', pais: 'USA', conjuntos: '10', anuncios: '3', estrategia: 'BIDCAP', fase: 'TESTE', pagina: 'ML02', tipo_criativo: 'IMG', criativos: [1], data: '18/11', conta: 'CA07' })).isError, true, 'BIDCAP sem lance não monta');
  const n = await call('nomenclatura');
  assert.equal(n.data.padrao.conta.formato, 'CAnn'); assert.equal(n.data.vale_para_campanhas_criadas_desde, '2026-11-19');
});
