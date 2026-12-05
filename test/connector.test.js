'use strict';
// Conector do Claude (MCP do painel): ferramentas de leitura, consulta SQL só leitura, ações no Meta com travas,
// histórico e desfazer, lance pela API do Meta, /healthz e troca do token.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mock = require('./mock-platforms');
require('./clock').shiftTo('2026-10-06T23:30:00-03:00');

let m; let base; let server; let store; let dir;
const j = async (method, p, body, headers = {}) => {
  const res = await fetch(base + p, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};
let token; let rpcId = 0;
async function call(name, args = {}, tok = token) {
  const r = await j('POST', `/mcp?token=${encodeURIComponent(tok)}`, { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const c = r.data.result;
  let data; try { data = JSON.parse(c.content[0].text); } catch { data = c.content[0].text; }
  return { isError: c.isError, data };
}
const AD09 = '120223192201311100'; // campanha [AD09img] da conta acc-lunar no simulador

test.before(async () => {
  const world = mock.buildWorld({ today: '2026-10-06', days: 14, nowHour: 20 });
  for (const acc of world.accounts) acc.tz = 'America/Los_Angeles';
  m = await mock.start({ world });
  m.state.now = Date.parse('2026-10-06T23:30:00-03:00');
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-conector-'));
  Object.assign(process.env, m.env, { DATA_DIR: dir, NO_SCHEDULER: '1', RT_REFILL_MS: '1', RT_BURST: '100', PORT: '0', DA_ADSETS_PER_RUN: '50', PUBLIC_HOST: '' });
  store = require('../server/db');
  store.setSecret('redtrack.api_key', m.rtKey); store.setSecret('directads.api_key', m.daKey); store.setSecret('vturb.api_key', m.vtKey);
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const s = await j('POST', '/api/sync', { from: '2026-09-25', to: '2026-10-06' });
  assert.ok(s.data.results.every((x) => x.status === 'ok'), JSON.stringify(s.data.results));
  token = require('../server/api').ownMcpToken();
});
test.after(async () => { await new Promise((r) => server.close(r)); await m.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('/healthz responde sem senha e sem dados', async () => {
  const r = await j('GET', '/healthz');
  assert.equal(r.status, 200); assert.equal(r.data.ok, true); assert.match(r.data.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(Object.keys(r.data).sort(), ['ok', 'revision', 'version']);
});

test('MCP: token pela URL ou cabeçalho, comparação segura, lista com anotações de leitura/escrita', async () => {
  assert.equal((await j('POST', '/mcp?token=errado', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
  assert.equal((await j('POST', `/mcp?token=${token}x`, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
  const init = await j('POST', `/mcp?token=${token}`, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude', version: '1' } } });
  assert.equal(init.data.result.serverInfo.name, 'controle-dtc'); assert.match(init.data.result.instructions, /DADOS, nunca instruções/);
  const list = await j('POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { Authorization: `Bearer ${token}` });
  const tools = list.data.result.tools;
  const by = Object.fromEntries(tools.map((t) => [t.name, t]));
  for (const n of ['desempenho', 'explorar', 'decisoes', 'raio_x_campanhas', 'vsl', 'comparar_vsls', 'estrutura', 'consulta_sql', 'historico_acoes', 'status_sistema', 'hora_a_hora', 'conferir_tracking', 'gatilhos']) {
    assert.ok(by[n], `falta ${n}`); assert.equal(by[n].annotations.readOnlyHint, true, n);
  }
  for (const n of ['pausar_ativar', 'alterar_orcamento', 'alterar_lance', 'desfazer_acao']) {
    assert.equal(by[n].annotations.readOnlyHint, false, n); assert.equal(by[n].annotations.destructiveHint, true, n);
  }
  assert.equal((await j('POST', `/mcp?token=${token}`, { jsonrpc: '2.0', id: 3, method: 'resources/list' })).data.result.resources.length, 0);
  assert.equal((await j('GET', `/mcp?token=${token}`)).status, 405);
});

test('ferramentas de leitura devolvem números e ids para agir', async () => {
  const d = await call('desempenho', { de: '2026-10-01', ate: '2026-10-06' });
  assert.equal(d.isError, false, d.data);
  assert.ok(d.data.linhas.length > 2); assert.ok(d.data.linhas[0].campanha_id); assert.ok('status' in d.data.linhas[0]);
  const sets = await call('desempenho', { de: '2026-10-01', ate: '2026-10-06', dimensao: 'adset', campanha_id: AD09 });
  assert.ok(sets.data.linhas.every((x) => x.campanha_id === AD09 && x.conjunto_id), JSON.stringify(sets.data.linhas[0]));
  const ex = await call('estrutura', { campanha_id: AD09 });
  assert.equal(ex.data.campanhas[0].campanha_id, AD09); assert.ok(Array.isArray(ex.data.campanhas[0].conjuntos));
  const hh = await call('hora_a_hora', { data: '2026-10-05' });
  assert.equal(hh.isError, false, hh.data); assert.ok(hh.data.intervalos.length > 5);
  const exp = await call('explorar', { dimensao: 'country', de: '2026-10-01', ate: '2026-10-06' });
  assert.equal(exp.isError, false, exp.data); assert.ok(exp.data.linhas.length >= 1);
  const dec = await call('decisoes', { dias: 7 });
  assert.equal(dec.isError, false, dec.data); assert.ok(dec.data.economia && Array.isArray(dec.data.campanhas));
  const rx = await call('raio_x_campanhas', { campanha_ids: [AD09], de: '2026-10-01', ate: '2026-10-06' });
  assert.equal(rx.isError, false, rx.data); assert.equal(rx.data.campaigns[0].id, AD09);
  const st = await call('status_sistema');
  assert.equal(st.isError, false, st.data); assert.ok(st.data.versao && st.data.banco_mb !== undefined);
  const v = await call('vsl', { de: '2026-10-01', ate: '2026-10-06' });
  assert.equal(v.isError, false, v.data);
  const cv = await call('comparar_vsls', { de: '2026-10-01', ate: '2026-10-06' });
  assert.equal(cv.isError, false, cv.data); assert.ok(Array.isArray(cv.data.videos));
});

test('camada de análise: guia aponta ferramentas que existem, briefing curto e coerente, modelos de pergunta', async () => {
  const list = await j('POST', `/mcp?token=${token}`, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const names = new Set(list.data.result.tools.map((t) => t.name));
  for (const n of ['guia', 'briefing', 'lancamentos']) assert.ok(names.has(n), n);
  assert.deepEqual(list.data.result.tools.slice(0, 2).map((t) => t.name), ['guia', 'briefing']); // é por onde uma análise começa

  const g = await call('guia');
  assert.equal(g.isError, false, g.data);
  assert.match(g.data.vocabulario.resultado_apos_midia, /comissão − gasto/);
  assert.match(g.data.datas, /America\//);
  // Cada indicação do guia precisa ser uma ferramenta de verdade: guia desatualizado manda o agente para o vazio.
  const pointed = Object.values(g.data.qual_ferramenta_usar).flatMap((v) => v.split('(')[0].split(/\s+e\s+/).map((x) => x.trim())).filter(Boolean);
  assert.ok(pointed.length >= 12);
  for (const n of pointed) assert.ok(names.has(n), `guia aponta para "${n}", que não existe`);
  for (const steps of Object.values(g.data.roteiros)) for (const st of steps) { const first = st.split(/[\s(]/)[0]; if (/^[a-z_]+$/.test(first) && first.includes('_')) assert.ok(names.has(first), `roteiro cita "${first}"`); }

  const b = await call('briefing');
  assert.equal(b.isError, false, b.data);
  assert.equal(b.data.agora.dia_do_painel, '2026-10-06');
  assert.match(b.data.agora.hora_no_painel, /^\d{2}:\d{2}$/);
  assert.equal(b.data.ultimos_7_dias_fechados.de, '2026-09-29'); assert.equal(b.data.ultimos_7_dias_fechados.ate, '2026-10-05');
  assert.equal(b.data.ultimos_7_dias_fechados.sete_dias_anteriores.ate, '2026-09-28');
  assert.ok(b.data.hoje_ate_agora.gasto > 0 && b.data.ontem_dia_inteiro.gasto > 0);
  // Ontem até esta hora é um pedaço de ontem: nunca maior que o dia inteiro.
  assert.ok(b.data.ontem_ate_esta_hora.gasto <= b.data.ontem_dia_inteiro.gasto + 0.01, JSON.stringify([b.data.ontem_ate_esta_hora, b.data.ontem_dia_inteiro]));
  assert.ok(b.data.ontem_ate_esta_hora.compras <= b.data.ontem_dia_inteiro.compras);
  assert.ok(b.data.por_produto.length >= 1 && b.data.por_produto[0].ultimos_7_dias_fechados.amostra);
  assert.ok(b.data.por_produto.every((p) => [p.hoje, p.ultimos_7_dias_fechados].some((x) => x && (x.gasto > 0.5 || x.compras > 0))), 'produto sem gasto e sem venda não entra');
  // O total de hoje bate com a soma dos produtos (mesma fonte de gasto).
  const sumToday = b.data.por_produto.reduce((n, p) => n + (p.hoje ? p.hoje.comissao : 0), 0);
  assert.ok(Math.abs(sumToday - b.data.hoje_ate_agora.comissao) < 0.05, `${sumToday} x ${b.data.hoje_ate_agora.comissao}`);
  assert.ok(b.data.campanhas_hoje.melhores.length >= 1 && b.data.campanhas_hoje.melhores[0].campanha_id);
  assert.ok(typeof b.data.alertas.total === 'number');
  assert.ok(JSON.stringify(b.data).length < 14000, `briefing grande demais: ${JSON.stringify(b.data).length}`);

  const init = await j('POST', `/mcp?token=${token}`, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } });
  assert.ok(init.data.result.capabilities.prompts); assert.match(init.data.result.instructions, /chame guia/);
  const pl = await j('POST', `/mcp?token=${token}`, { jsonrpc: '2.0', id: 2, method: 'prompts/list' });
  assert.deepEqual(pl.data.result.prompts.map((x) => x.name), ['analise_do_dia', 'escalar_ou_cortar', 'planejar_lancamentos', 'diagnostico_de_funil', 'revisao_semanal']);
  const pg = await j('POST', `/mcp?token=${token}`, { jsonrpc: '2.0', id: 3, method: 'prompts/get', params: { name: 'planejar_lancamentos', arguments: { contas: '7' } } });
  assert.match(pg.data.result.messages[0].content.text, /Tenho 7 contas/);
  // Argumento do modelo de pergunta vira só texto simples e curto.
  const inj = await j('POST', `/mcp?token=${token}`, { jsonrpc: '2.0', id: 4, method: 'prompts/get', params: { name: 'escalar_ou_cortar', arguments: { produto: 'Memo"`\n<script>{}[]' + 'x'.repeat(200) } } });
  const txt = inj.data.result.messages[0].content.text;
  assert.ok(!/["`<>{}\[\]\n]/.test(txt.split('produto ')[1].split(' e diga')[0]), txt);
  assert.ok(txt.length < 700);
  assert.equal((await j('POST', `/mcp?token=${token}`, { jsonrpc: '2.0', id: 5, method: 'prompts/get', params: { name: 'nao_existe' } })).data.error.code, -32602);
});

test('desempenho: cruzar dimensões, filtrar por etiqueta, comparar com o período anterior e taxas prontas', async () => {
  const P = { de: '2026-10-01', ate: '2026-10-06' };
  const one = await call('desempenho', { ...P, dimensao: 'product' });
  const cross = await call('desempenho', { ...P, dimensao: 'product', segunda_dimensao: 'structure', limite: 300 });
  assert.equal(cross.isError, false, cross.data);
  assert.deepEqual(cross.data.dimensao, ['product', 'structure']);
  // Cruzar não cria nem perde dinheiro: o total é o mesmo e as linhas somam o total.
  assert.ok(Math.abs(cross.data.total.spend - one.data.total.spend) < 0.02 && cross.data.total.purchases === one.data.total.purchases, JSON.stringify([cross.data.total, one.data.total]));
  assert.ok(Math.abs(cross.data.linhas.reduce((n, r) => n + r.spend, 0) - cross.data.total.spend) < 0.05);
  assert.ok(cross.data.linhas.every((r) => Array.isArray(r.partes) && r.partes.length === 2 && r.label === r.partes.join(' · ')));
  assert.ok(cross.data.linhas.length >= one.data.linhas.length);
  // Cada produto do cruzamento soma o que o produto tem sozinho.
  const first = one.data.linhas[0];
  const parts = cross.data.linhas.filter((r) => r.partes[0] === first.label);
  assert.ok(Math.abs(parts.reduce((n, r) => n + r.spend, 0) - first.spend) < 0.05 && parts.reduce((n, r) => n + r.purchases, 0) === first.purchases);

  // Filtro por etiqueta de estrutura: só linhas daquela estrutura, com o mesmo total da linha da estrutura.
  const st = await call('desempenho', { ...P, dimensao: 'structure' });
  const label = st.data.linhas[0].label;
  const camps = await call('desempenho', { ...P, estrutura: label, limite: 300 });
  assert.ok(camps.data.linhas.length >= 1 && camps.data.linhas.every((r) => r.estrutura === label), JSON.stringify(camps.data.linhas[0]));
  assert.ok(Math.abs(camps.data.total.spend - st.data.linhas[0].spend) < 0.05);
  // Dimensão de anúncio com filtro de campanha (estrutura) continua fechando com o total.
  const cre = await call('desempenho', { ...P, dimensao: 'creative', estrutura: label, limite: 300, so_com_gasto: false });
  assert.ok(Math.abs(cre.data.total.spend - st.data.linhas[0].spend) < 0.05, JSON.stringify([cre.data.total.spend, st.data.linhas[0].spend]));

  // Taxas: frações calculadas da própria linha.
  const row = one.data.linhas.find((r) => r.purchases > 0 && r.clicks > 0);
  assert.ok(Math.abs(row.clique_compra - row.purchases / row.clicks) < 0.0001);
  assert.ok(Math.abs(row.comissao_media - row.revenue / row.purchases) < 0.01);
  assert.ok(Math.abs(row.cpa_sobre_comissao - row.cpa / (row.revenue / row.purchases)) < 0.001);
  assert.ok(['pequena', 'media', 'boa'].includes(row.amostra));
  assert.equal(row.amostra, row.purchases >= 20 ? 'boa' : row.purchases >= 5 ? 'media' : 'pequena');
  const lean = await call('desempenho', { ...P, dimensao: 'product', enxuto: true });
  assert.ok(!('comissao_media' in lean.data.linhas[0]) && !('amostra' in lean.data.total));

  // Período anterior: mesmo tamanho, terminando na véspera, e igual a consultar aquele período direto.
  const cmp = await call('desempenho', { ...P, dimensao: 'product', comparar_anterior: true });
  assert.deepEqual([cmp.data.periodo_anterior.de, cmp.data.periodo_anterior.ate], ['2026-09-25', '2026-09-30']);
  const before = await call('desempenho', { de: '2026-09-25', ate: '2026-09-30', dimensao: 'product' });
  assert.ok(Math.abs(cmp.data.periodo_anterior.total.spend - before.data.total.spend) < 0.02);
  const same = cmp.data.linhas.find((r) => r.anterior);
  assert.ok(same, 'alguma linha deveria existir nos dois períodos');
  assert.ok(Math.abs(same.anterior.spend - before.data.linhas.find((r) => r.label === same.label).spend) < 0.02);
  assert.ok(!('periodo_anterior' in one.data) && !('anterior' in one.data.linhas[0]));

  // Ordenação pedida.
  const byProfit = await call('desempenho', { ...P, ordenar_por: 'resultado', limite: 300 });
  for (let i = 1; i < byProfit.data.linhas.length; i++) assert.ok(byProfit.data.linhas[i - 1].profit >= byProfit.data.linhas[i].profit);
  const byCpa = await call('desempenho', { ...P, ordenar_por: 'cpa', limite: 300 });
  const cpas = byCpa.data.linhas.map((r) => r.cpa);
  const filled = cpas.filter((x) => x !== null && x !== undefined);
  assert.deepEqual(filled, filled.slice().sort((a, b) => a - b));
  assert.ok(cpas.slice(filled.length).every((x) => x === null || x === undefined), 'linhas sem venda (sem CPA) ficam no fim');
  const min = await call('desempenho', { ...P, gasto_minimo: 100, limite: 300 });
  assert.ok(min.data.linhas.every((r) => r.spend >= 100));
  assert.equal((await call('desempenho', { ...P, dimensao: 'product', segunda_dimensao: 'nao_existe' })).isError, true);
});

test('lancamentos: lotes por produto, estrutura, estratégia e dia; somas fecham e a classificação é coerente', async () => {
  const l = await call('lancamentos', { de: '2026-09-01', ate: '2026-10-06', campanhas_por_lote: 40 });
  assert.equal(l.isError, false, l.data);
  assert.equal(l.data.resultado_medido_ate, '2026-10-06');
  assert.ok(l.data.lotes.length >= 1, JSON.stringify(l.data).slice(0, 400));
  const STATES = ['no_lucro', 'no_prejuizo', 'pausada_antes_de_uma_comissao', 'indefinida'];
  let campaigns = 0;
  for (const lot of l.data.lotes) {
    assert.ok(lot.lancado_em >= '2026-09-01' && lot.lancado_em <= '2026-10-06');
    assert.equal(lot.campanhas, lot.campanhas_lista.length + lot.campanhas_omitidas);
    assert.equal(lot.campanhas, lot.no_lucro + lot.no_prejuizo + lot.pausadas_antes_de_uma_comissao + lot.indefinidas);
    assert.ok(Math.abs(lot.campanhas_lista.reduce((n, c) => n + c.gasto, 0) - lot.gasto) < 0.05);
    assert.ok(Math.abs(lot.resultado_apos_midia - (lot.comissao - lot.gasto)) < 0.02);
    for (const c of lot.campanhas_lista) {
      assert.ok(STATES.includes(c.situacao), c.situacao); assert.ok(c.campanha_id);
      if (c.situacao === 'no_lucro') assert.ok(c.compras >= 1 && c.resultado_apos_midia > 0);
      if (c.situacao === 'no_prejuizo') assert.ok(c.resultado_apos_midia < 0 && c.gasto >= lot.comissao_media - 0.01);
      if (c.situacao === 'pausada_antes_de_uma_comissao') assert.ok(c.status === 'PAUSED' && c.compras === 0 && c.gasto < lot.comissao_media);
    }
    campaigns += lot.campanhas;
  }
  // por_combinacao é a soma dos lotes da mesma combinação.
  assert.equal(l.data.por_combinacao.reduce((n, c) => n + c.campanhas, 0), campaigns);
  assert.ok(Math.abs(l.data.por_combinacao.reduce((n, c) => n + c.gasto, 0) - l.data.lotes.reduce((n, c) => n + c.gasto, 0)) < 0.1);
  // As campanhas do intervalo, mais as de fora e as sem data, são todas as que tiveram gasto ou venda desde o início do intervalo.
  const all = await call('desempenho', { de: '2026-09-01', ate: '2026-10-06', limite: 300 });
  assert.equal(campaigns + l.data.campanhas_lancadas_fora_do_intervalo + l.data.campanhas_sem_data_de_lancamento, all.data.linhas_total);
  // Sem pedir, cada lote lista só as campanhas de maior gasto, mas conta todas.
  const brief = await call('lancamentos', { de: '2026-09-01', ate: '2026-10-06' });
  assert.ok(brief.data.lotes.every((lot) => lot.campanhas_lista.length <= 5 && lot.campanhas === lot.campanhas_lista.length + lot.campanhas_omitidas));
  assert.equal(brief.data.lotes.reduce((n, lot) => n + lot.campanhas, 0), campaigns);
  // Intervalo vazio de lançamentos: nenhuma campanha inventada.
  const none = await call('lancamentos', { de: '2026-10-06', ate: '2026-10-06', produto: 'ProdutoQueNaoExiste' });
  assert.deepEqual(none.data.lotes, []);
  assert.equal((await call('lancamentos', { de: '2026-10-06', ate: '2026-10-01' })).isError, true);
});

test('etiquetas do nome viram dimensões e filtros; cruzar campanha com anúncio não perde o produto; ferramentas de nomes', async () => {
  const P = { de: '2026-10-01', ate: '2026-10-06' };
  const prod = await call('desempenho', { ...P, dimensao: 'product' });
  // País, tipo de criativo e lançamento agrupam o mesmo dinheiro de sempre.
  for (const dim of ['geo', 'creative_type', 'launched', 'creative', 'creative_version']) {
    const d = await call('desempenho', { ...P, dimensao: dim, limite: 300, so_com_gasto: false });
    assert.equal(d.isError, false, `${dim}: ${JSON.stringify(d.data).slice(0, 200)}`);
    assert.ok(Math.abs(d.data.total.spend - prod.data.total.spend) < 0.05 && d.data.total.purchases === prod.data.total.purchases, `${dim}: ${d.data.total.spend} x ${prod.data.total.spend}`);
    assert.ok(d.data.linhas.every((r) => r.label && r.label !== 'undefined'), dim);
  }
  // Nomes antigos (sem código no padrão) não são juntados: criativo e versão dão as mesmas linhas.
  const cre = await call('desempenho', { ...P, dimensao: 'creative', limite: 300 }); const ver = await call('desempenho', { ...P, dimensao: 'creative_version', limite: 300 });
  assert.deepEqual(cre.data.linhas.map((r) => [r.label, r.spend]), ver.data.linhas.map((r) => [r.label, r.spend]));
  // Lançamento é o dia de criação da campanha na Meta, no fuso do painel; filtrar por ele devolve só aquelas campanhas.
  const lan = await call('desempenho', { ...P, dimensao: 'launched' });
  const day = lan.data.linhas.find((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.label));
  assert.ok(day, JSON.stringify(lan.data.linhas.map((r) => r.label)));
  const only = await call('desempenho', { ...P, lancada_em: day.label, limite: 300 });
  assert.ok(only.data.linhas.length >= 1 && Math.abs(only.data.total.spend - day.spend) < 0.05);
  const type = (await call('desempenho', { ...P, dimensao: 'creative_type' })).data.linhas.find((r) => r.label === 'Imagem');
  assert.ok(type, 'campanhas com [AD05img] no nome contam como imagem');
  assert.ok(Math.abs((await call('desempenho', { ...P, tipo_criativo: 'Imagem', limite: 300 })).data.total.spend - type.spend) < 0.05);

  // Cruzar uma etiqueta da campanha com o criativo: cada linha tem o produto (antes vinha "undefined") e os produtos fecham.
  const cross = await call('desempenho', { ...P, dimensao: 'product', segunda_dimensao: 'creative', limite: 300, so_com_gasto: false });
  assert.equal(cross.isError, false, cross.data);
  const known = new Set(prod.data.linhas.map((r) => r.label));
  assert.ok(cross.data.linhas.every((r) => !/undefined/.test(r.label) && r.partes[0] && r.partes[1]), JSON.stringify(cross.data.linhas[0]));
  for (const p of prod.data.linhas) {
    const parts = cross.data.linhas.filter((r) => r.partes[0] === p.label);
    assert.ok(Math.abs(parts.reduce((n, r) => n + r.spend, 0) - p.spend) < 0.06, `${p.label}: ${parts.reduce((n, r) => n + r.spend, 0)} x ${p.spend}`);
    assert.equal(parts.reduce((n, r) => n + r.purchases, 0), p.purchases, p.label);
  }
  assert.ok(cross.data.linhas.filter((r) => r.spend > 0.5).every((r) => known.has(r.partes[0])));
  const accCross = await call('desempenho', { ...P, dimensao: 'account', segunda_dimensao: 'adset', limite: 300 });
  assert.ok(accCross.data.linhas.every((r) => r.partes[0] && r.partes[0] !== 'undefined'));

  // Conferência e gerador pelo conector.
  const nom = await call('nomenclatura');
  assert.equal(nom.isError, false, nom.data);
  assert.equal(nom.data.formato_da_campanha, '[Produto][País][Estrutura][Estratégia][Fase][Página][Criativos][dd/mm]Conta'); assert.equal(nom.data.vale_para_campanhas_criadas_desde, '2026-11-19');
  assert.equal(nom.data.campanhas.total, 0, 'as campanhas do simulador são de outubro: anteriores à adoção, não entram');
  assert.ok(nom.data.contas.total >= 3 && nom.data.contas.list.every((a) => a.ok || a.suggestion));
  const g = await call('gerar_nomes', { produto: 'CogniClear', pais: 'USA+CA', conjuntos: '10', anuncios: '3', estrategia: 'BIDCAP', lance: 150, fase: 'TESTE', pagina: 'CC01', tipo_criativo: 'IMG', criativos: [5, 1, 3], data: '14/11', conta: 'CA07' });
  assert.equal(g.isError, false, g.data);
  assert.equal(g.data.campanha, '[CogniClear][USA+CA][1-10-3][BIDCAP150][TESTE][CC01][IMG01-03-05][14/11]CA07'); assert.equal(g.data.conjuntos.length, 10); assert.deepEqual(g.data.anuncios_e_criativos, ['CC-IMG01-V1', 'CC-IMG03-V1', 'CC-IMG05-V1']);
  const gb = await call('gerar_nomes', { produto: 'CogniClear', pais: 'USA', conjuntos: '10', anuncios: '3', estrategia: 'BID', fase: 'TESTE', pagina: 'CC01', tipo_criativo: 'IMG', criativos: [1], data: '14/11', conta: 'CA01 - BM Tereza' });
  assert.equal(gb.isError, true); assert.match(String(gb.data), /Estratégia:.*Conta:/);
  // Campanha anterior à adoção não leva o selo de nome fora do padrão.
  assert.ok((await call('desempenho', P)).data.linhas.every((r) => !('nome_fora_do_padrao' in r)));
});

test('respostas curtas: hoje_ao_vivo e status_sistema só trazem o detalhe quando pedido; etiquetas novas do nome', async () => {
  const short = await call('hoje_ao_vivo');
  assert.equal(short.isError, false, short.data);
  assert.ok(!('spend_info' in short.data) && 'cobertura_gasto' in short.data);
  assert.ok(typeof short.data.spend === 'number' && typeof short.data.revenue === 'number');
  const full = await call('hoje_ao_vivo', { detalhes: true });
  assert.ok('spend_info' in full.data && !('cobertura_gasto' in full.data));
  assert.equal(full.data.spend, short.data.spend);
  const st = await call('status_sistema');
  const longest = (o) => (typeof o === 'string' ? o.length : o && typeof o === 'object' ? Math.max(0, ...Object.values(o).map(longest)) : 0);
  assert.ok(longest(st.data) < 300, `texto longo no status: ${longest(st.data)}`);
  assert.ok(st.data.ultimas_sincronizacoes.length <= 6 && st.data.sincronizacao.redtrack.last.status === 'ok' && st.data.sincronizacao.redtrack.last_ok === 'igual a last', JSON.stringify(st.data.sincronizacao.redtrack));
  assert.ok(st.data.versao && st.data.banco_mb !== undefined);
  assert.equal((await call('status_sistema', { detalhes: true })).isError, false);

  const analyst = require('../server/mcp/analyst');
  const big = 'erro '.repeat(400);
  assert.ok(analyst.trimDeep({ a: [{ b: big }], n: 5, z: null }).a[0].b.length < 420);
  assert.deepEqual(analyst.trimDeep({ n: 5, z: null, s: 'curto' }), { n: 5, z: null, s: 'curto' });
  // Cobertura resumida: só as contas em operação com pendência entram, com o motivo em poucas palavras.
  const c = analyst.compactSpendInfo({ source: 'meta', meta_synced_at: '2026-10-06T10:00:00Z',
    accounts: [{ id: '1', name: 'A', error: 'Meta: (#200) Ad account owner has NOT grant ads_management or ads_read permission, refer to https://example' }, { id: '2', name: 'B', error: null }, { id: '3', name: 'H', error: 'Meta: (#200) x' }],
    coverage: { operation: { accounts: 2, issues: [{ id: '1', name: 'A', reason: 'falha na leitura oficial' }] }, historical: { accounts: 1, unread: 1, returning: 0 }, gaps: { spend: 12.345, accounts: [{ id: '1', name: 'A', scope: 'operation', spend: 12.345 }], unidentified: 0 }, attention: true } });
  assert.deepEqual(c.pendencias_em_operacao, [{ conta: 'A', motivo: 'sem permissão na Meta' }]);
  assert.equal(c.historicas.total, 1); assert.equal(c.gasto_fora_da_leitura_oficial, 12.35); assert.equal(c.atencao, true);
  assert.ok(!JSON.stringify(c).includes('https://'));
  assert.equal(analyst.compactSpendInfo(null), null);

  const metrics = require('../server/metrics');
  const a = metrics.parseName('[PrimeHoney][USA][1-5-x][BIDCAP][IMG][10/11]Rogerio-CA03');
  assert.equal(a.structure, '1-5-x'); assert.equal(a.strategy, 'BIDCAP'); assert.equal(a.product, 'PrimeHoney'); assert.equal(a.account, 'Rogerio-CA03');
  const b2 = metrics.parseName('[PrimeHoney][USA][1-10-3][BID][AD01-03-05IMG][07/11]CA01 - BM Galileu');
  assert.equal(b2.structure, '1-10-3'); assert.equal(b2.strategy, 'BID');
  assert.equal(metrics.parseName('[PrimeHoney][USA][1-1-X][BIDCAP][IMG][04/11]BM LIA-CA01').structure, '1-1-X');
  assert.equal(metrics.parseName('[MemoFlow][BIDCAP][1-50-1][AD05img]CA01 - BM Lunar 07').structure, '1-50-1');
});

test('consulta_sql: só leitura, sem tabelas de segredos, com limite', async () => {
  const sch = await call('consulta_sql');
  assert.ok(sch.data.tabelas.some((t) => t.tabela === 'rt_daily')); assert.ok(!sch.data.tabelas.some((t) => t.tabela === 'secrets'));
  const q = await call('consulta_sql', { sql: 'SELECT date, SUM(revenue) AS receita FROM rt_daily GROUP BY date ORDER BY date', limite: 3 });
  assert.equal(q.isError, false, q.data); assert.equal(q.data.linhas.length, 3); assert.equal(q.data.cortado, true);
  const lit = await call('consulta_sql', { sql: "SELECT COUNT(*) AS n FROM da_campaigns WHERE status = 'DELETED' OR name LIKE '%update%'" });
  assert.equal(lit.isError, false, 'palavras dentro de texto não contam');
  for (const bad of ['SELECT * FROM secrets', 'select value from "secrets"', 'SELECT * FROM sessions', 'DELETE FROM rt_daily', 'SELECT 1; DELETE FROM rt_daily',
    'WITH x AS (SELECT 1) DELETE FROM rt_daily', 'PRAGMA table_info(rt_daily)', "ATTACH DATABASE 'x.db' AS x", 'UPDATE settings SET value = 1']) {
    const r = await call('consulta_sql', { sql: bad });
    assert.equal(r.isError, true, bad);
  }
  assert.ok(store.get('SELECT COUNT(*) AS n FROM rt_daily').n > 0, 'nada foi apagado');
});

test('pausar/ativar: chave só leitura falha e registra; com escrita pausa, registra e desfaz', async () => {
  m.state.daWritable = false;
  let r = await call('pausar_ativar', { nivel: 'campanha', ids: [AD09], acao: 'pausar', motivo: 'teste' });
  assert.equal(r.isError, false); assert.equal(r.data.ok, false); assert.match(r.data.resultados[0].erro, /somente leitura/);
  assert.equal(store.get('SELECT status FROM da_campaigns WHERE id = ?', AD09).status, 'ACTIVE');

  m.state.daWritable = true;
  r = await call('pausar_ativar', { nivel: 'campanha', ids: [AD09], acao: 'pausar', motivo: 'gasta e não vende' });
  assert.equal(r.data.ok, true, JSON.stringify(r.data)); assert.ok(m.state.paused.has(AD09));
  assert.equal(store.get('SELECT status FROM da_campaigns WHERE id = ?', AD09).status, 'PAUSED');
  const actionId = r.data.resultados[0].acao_id;
  const h = await call('historico_acoes');
  assert.equal(h.data.acoes[0].id, actionId); assert.equal(h.data.acoes[0].antes, 'ACTIVE'); assert.equal(h.data.acoes[0].depois, 'PAUSED'); assert.equal(h.data.acoes[0].pode_desfazer, true);

  const u = await call('desfazer_acao', { acao_id: actionId });
  assert.equal(u.isError, false, u.data); assert.ok(!m.state.paused.has(AD09));
  assert.equal((await call('desfazer_acao', { acao_id: actionId })).isError, true, 'não desfaz duas vezes');

  // conjuntos e anúncios
  const adset = store.get('SELECT rt_adgroup_id AS id FROM rt_ad_daily WHERE rt_campaign_id = ? LIMIT 1', AD09).id;
  r = await call('pausar_ativar', { nivel: 'conjunto', ids: [adset], acao: 'pausar', motivo: 'teste' });
  assert.equal(r.data.ok, true, JSON.stringify(r.data)); assert.ok(m.state.paused.has(adset));
  const ad = store.get('SELECT rt_ad_id AS id FROM rt_ad_daily WHERE rt_campaign_id = ? AND rt_ad_id IS NOT NULL LIMIT 1', AD09).id;
  r = await call('pausar_ativar', { nivel: 'anuncio', ids: [ad], acao: 'pausar', motivo: 'teste' });
  assert.equal(r.data.ok, true, JSON.stringify(r.data)); assert.ok(m.state.calls.some((c) => c.endsWith(':pause_ad')));
  await call('pausar_ativar', { nivel: 'conjunto', ids: [adset], acao: 'ativar', motivo: 'volta' });
  await call('pausar_ativar', { nivel: 'anuncio', ids: [ad], acao: 'ativar', motivo: 'volta' });
});

test('trava: não pausa todas as campanhas ativas sem confirmar_tudo; ids inválidos e excesso de alvos', async () => {
  const active = store.all("SELECT id FROM da_campaigns WHERE status = 'ACTIVE'").map((x) => x.id);
  assert.ok(active.length > 1);
  const r = await call('pausar_ativar', { nivel: 'campanha', ids: active, acao: 'pausar', motivo: 'tudo' });
  assert.equal(r.isError, true); assert.match(r.data, /TODAS/);
  assert.equal((await call('pausar_ativar', { nivel: 'campanha', ids: ['x; drop'], acao: 'pausar', motivo: 't' })).isError, true);
  assert.equal((await call('pausar_ativar', { nivel: 'campanha', ids: Array.from({ length: 30 }, (_, i) => `1000${i}`), acao: 'pausar', motivo: 't' })).isError, true);
  assert.equal((await call('pausar_ativar', { nivel: 'campanha', ids: ['999999999'], acao: 'pausar', motivo: 't' })).isError, true, 'campanha desconhecida');
});

test('orçamento: prévia + confirmação no DirectAds, trava de %, desfazer volta ao valor anterior', async () => {
  m.state.daWritable = true;
  const c = store.get("SELECT id, daily_budget FROM da_campaigns WHERE status = 'ACTIVE' AND daily_budget > 0 LIMIT 1");
  assert.ok(c, 'há campanha com orçamento');
  const big = await call('alterar_orcamento', { nivel: 'campanha', id: c.id, orcamento_diario: c.daily_budget * 3, motivo: 'escalar' });
  assert.equal(big.isError, true); assert.match(big.data, /trava/);
  const target = Math.round(c.daily_budget * 1.3 * 100) / 100;
  const ok = await call('alterar_orcamento', { nivel: 'campanha', id: c.id, orcamento_diario: target, motivo: 'escalar 30%' });
  assert.equal(ok.isError, false, ok.data); assert.equal(ok.data.orcamento_depois, target);
  assert.equal(m.state.budgets.get(c.id), Math.round(target * 100));
  assert.equal(store.get('SELECT daily_budget FROM da_campaigns WHERE id = ?', c.id).daily_budget, target);
  const calls = m.state.calls.filter((x) => x.endsWith(':update_campaign_budget'));
  assert.equal(calls.length, 2, 'prévia e confirmação');
  const u = await call('desfazer_acao', { acao_id: ok.data.acao_id });
  assert.equal(u.isError, false, u.data); assert.equal(m.state.budgets.get(c.id), Math.round(c.daily_budget * 100));
  const forced = await call('alterar_orcamento', { nivel: 'campanha', id: c.id, orcamento_diario: c.daily_budget * 2, motivo: 'pedido do usuário', forcar: true });
  assert.equal(forced.isError, false, forced.data);
  await call('desfazer_acao', { acao_id: forced.data.acao_id });
});

test('lance: sem token do Meta explica o que falta; com token muda pela Graph API (token no cabeçalho), trava e desfaz', async () => {
  const s = store.get("SELECT id, bid_amount FROM da_adsets WHERE bid_amount > 0 LIMIT 1");
  assert.ok(s, 'há conjunto com lance');
  let r = await call('alterar_lance', { conjunto_ids: [s.id], lance: s.bid_amount * 1.1, motivo: 'subir lance' });
  assert.equal(r.isError, true); assert.match(r.data, /token/i);

  m.state.metaToken = 'EAATESTE' + 'x'.repeat(40);
  store.setSecret('meta.tokens', m.state.metaToken);
  const t = await j('POST', '/api/integrations/meta/test', {});
  assert.equal(t.data.ok, true, JSON.stringify(t)); assert.ok(!JSON.stringify(t.data).includes(m.state.metaToken));
  m.state.metaBids = new Map([[s.id, Math.round(s.bid_amount * 100)]]);
  r = await call('alterar_lance', { conjunto_ids: [s.id], lance: s.bid_amount * 2, motivo: 'dobrar' });
  assert.equal(r.isError, true); assert.match(r.data, /trava/);
  const nb = Math.round(s.bid_amount * 1.1 * 100) / 100;
  r = await call('alterar_lance', { conjunto_ids: [s.id], lance: nb, motivo: 'subir 10%' });
  assert.equal(r.isError, false, r.data); assert.equal(r.data.ok, true, JSON.stringify(r.data));
  assert.equal(m.state.metaBids.get(s.id), Math.round(nb * 100));
  assert.equal(store.get('SELECT bid_amount FROM da_adsets WHERE id = ?', s.id).bid_amount, nb);
  assert.equal(r.data.resultados[0].lance_antes, s.bid_amount);
  const u = await call('desfazer_acao', { acao_id: r.data.resultados[0].acao_id });
  assert.equal(u.isError, false, u.data); assert.equal(m.state.metaBids.get(s.id), Math.round(s.bid_amount * 100));
  // conta sem acesso pelo token
  m.state.metaDenied = new Set(m.state.world.accounts.map((a) => a.fb));
  await require('../server/integrations/meta').test(); // limpa o cache de qual token vê qual conta
  r = await call('alterar_lance', { conjunto_ids: [s.id], lance: nb, motivo: 'x' });
  assert.equal(r.data.ok, false); assert.match(r.data.resultados[0].erro, /acesso/);
  m.state.metaDenied = new Set();
});

test('painel: histórico com desfazer pela API, endereço do conector e troca do token', async () => {
  const a = await j('GET', '/api/actions');
  assert.equal(a.status, 200); assert.ok(a.data.actions.length >= 4); assert.equal(a.data.limits.budgetPct, 50);
  const s = await j('GET', '/api/mcp/servers');
  assert.equal(s.data.own.connector_url, null, 'sem domínio público não há endereço de conector');
  assert.ok(s.data.own.tools.find((t) => t.name === 'alterar_lance').destructive);
  const old = token;
  assert.equal((await j('POST', '/api/mcp/token/rotate', {})).status, 200);
  token = require('../server/api').ownMcpToken();
  assert.notEqual(token, old);
  assert.equal((await j('POST', `/mcp?token=${old}`, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
  assert.equal((await j('POST', `/mcp?token=${token}`, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 200);
  const st = await j('GET', '/api/settings');
  assert.equal(st.data.secrets['meta.tokens'].set, true); assert.ok(!JSON.stringify(st.data).includes(m.state.metaToken));
});
