'use strict';
// VTurb (VSL) e a tela de decisões: sincronização, cruzamento com gasto/vendas e os vereditos.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mock = require('./mock-platforms');
require('./clock').shiftTo('2026-10-06T23:30:00-03:00'); // 19h30 de 06/10 em Los Angeles: o mesmo "agora" das plataformas de mentira

let m; let base; let server; let store; let dir; let insights; let vturb; let vsl;
const j = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};
const MEMO = '11111111-aaaa-4bbb-8ccc-000000000001';

test.before(async () => {
  const world = mock.buildWorld({ today: '2026-10-06', days: 20, nowHour: 20 });
  for (const acc of world.accounts) acc.tz = 'America/Los_Angeles';
  m = await mock.start({ world });
  m.state.now = Date.parse('2026-10-06T23:30:00-03:00'); // "agora" fixo: 19h30 de 06/10 em Los Angeles
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-vsl-'));
  Object.assign(process.env, m.env, { DATA_DIR: dir, NO_SCHEDULER: '1', RT_REFILL_MS: '1', RT_BURST: '100', PORT: '0' });
  store = require('../server/db');
  store.setSecret('redtrack.api_key', m.rtKey); store.setSecret('directads.api_key', m.daKey);
  insights = require('../server/insights'); vturb = require('../server/integrations/vturb'); vsl = require('../server/vsl');
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { await new Promise((r) => server.close(r)); await m.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('estatística: Poisson e o ponto de corte', () => {
  assert.ok(Math.abs(insights.poissonCdf(0, 2) - Math.exp(-2)) < 1e-12);
  assert.ok(Math.abs(insights.poissonCdf(2, 4.63) - Math.exp(-4.63) * (1 + 4.63 + 4.63 * 4.63 / 2)) < 1e-12);
  assert.equal(insights.poissonCdf(-1, 3), 0); assert.equal(insights.poissonCdf(5, 0), 1);
  assert.ok(Math.abs(insights.poissonCdf(480, 500) - 0.19) < 0.03, 'aproximação normal para volumes grandes');
  // sem nenhuma venda, o corte vem quando o gasto equivale a ln(1/0,1) = 2,3 vendas
  assert.ok(Math.abs(insights.lambdaForCut(0, 0.1) - Math.log(10)) < 1e-6);
  assert.ok(insights.lambdaForCut(3, 0.1) > insights.lambdaForCut(1, 0.1));
});

test('vereditos: a mesma régua para campanha, criativo, conta ou hora', () => {
  const eco = insights.economics(120); // comissão de US$ 120, sem taxas
  assert.equal(eco.breakeven_cpa, 120);
  const v = (spend, purchases) => insights.judge({ spend, purchases, revenue: purchases * 120 }, eco);
  assert.equal(v(40, 0).verdict, 'novo');
  assert.equal(v(593, 12).verdict, 'escalar');          // CPA 49: lucro que não é sorte
  assert.equal(v(300, 0).verdict, 'cortar');            // 2,5 vendas de gasto e nenhuma venda
  assert.equal(v(268, 0).verdict, 'atencao');           // quase lá: ainda pode ser azar
  assert.ok(v(268, 0).cut_after > 0 && v(268, 0).cut_after < 15);
  assert.equal(v(1371, 12).verdict, 'empate');          // muito gasto, ROAS 1,05
  assert.equal(v(556, 2).verdict, 'atencao');
  assert.equal(v(100, 2).verdict, 'promissor');         // ROAS 2,4 com 2 vendas: bom, mas ainda pode ser sorte
  assert.equal(v(146, 4).verdict, 'escalar');           // 4 vendas onde 1,2 já empatava: dificilmente é sorte
  assert.equal(v(3000, 34).verdict, 'escalar');         // ROAS 1,36 comprovado e acima da meta de 1,3
  // …e vira só "manter" quando a meta de ROAS é mais alta que isso
  store.setSetting('decisions.target_roas', 1.5);
  assert.equal(insights.judge({ spend: 3000, purchases: 34, revenue: 4080 }, insights.economics(120)).verdict, 'lucrativo');
  store.setSetting('decisions.target_roas', 1.3);
  // taxas entram no ponto de empate
  store.setSetting('fees.ad_spend_pct', 10); store.setSetting('fees.revenue_pct', 5);
  const eco2 = insights.economics(120);
  assert.ok(Math.abs(eco2.breakeven_cpa - (120 * 0.95) / 1.1) < 1e-9);
  store.setSetting('fees.ad_spend_pct', 0); store.setSetting('fees.revenue_pct', 0);
});

test('sem chave do VTurb: sincronização é pulada e a tela pede a conexão', async () => {
  const r = await j('POST', '/api/sync', { from: '2026-09-25', to: '2026-10-06' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.results.map((x) => `${x.job}:${x.status}`), ['redtrack:ok', 'directads:ok', 'vturb:skipped', 'fx:ok'], JSON.stringify(r.data.results));
  const v = await j('GET', '/api/vsl?from=2026-10-01&to=2026-10-06');
  assert.equal(v.data.configured, false);
  assert.equal((await j('GET', '/api/status')).data.integrations.vturb.configured, false);
});

test('VTurb: chave errada dá mensagem clara; a certa sincroniza vídeos, dias e origens', async () => {
  await j('PUT', '/api/settings', { secrets: { 'vturb.api_key': 'errada' } });
  const bad = await j('POST', '/api/integrations/vturb/test', {});
  assert.equal(bad.data.ok, false); assert.match(bad.data.message, /recusou a chave/);
  await j('PUT', '/api/settings', { secrets: { 'vturb.api_key': m.vtKey } });
  const ok = await j('POST', '/api/integrations/vturb/test', {});
  assert.equal(ok.data.ok, true, JSON.stringify(ok.data)); assert.match(ok.data.message, /3 vídeo\(s\)/);
  const s = await j('POST', '/api/sync', { job: 'vturb' });
  assert.equal(s.data.results[0].status, 'ok', JSON.stringify(s.data.results));
  const players = vturb.players();
  assert.equal(players.find((p) => p.id === MEMO).product, 'MemoFlow', 'o vídeo é ligado ao produto pelo nome');
  assert.equal(players.find((p) => p.name === 'Teste antigo').product, '');
  const days = store.all('SELECT * FROM vt_daily WHERE player_id = ? ORDER BY date', MEMO);
  assert.equal(days.length, 14, 'primeira leitura: 14 dias'); assert.equal(days[days.length - 1].date, '2026-10-06');
  assert.ok(days.every((d) => d.visitors >= d.players && d.players >= d.over_pitch && d.over_pitch >= d.clickers));
  const keys = store.all('SELECT qkey, COUNT(DISTINCT qvalue) AS n FROM vt_origin_daily WHERE player_id = ? GROUP BY qkey ORDER BY qkey', MEMO);
  assert.deepEqual(keys.map((k) => k.qkey), ['utm_campaign', 'utm_content', 'utm_id', 'utm_source', 'utm_term']);
  // o total por campanha (utm_id) fecha com o total do vídeo
  const a = store.get('SELECT SUM(visitors) AS v FROM vt_daily WHERE player_id = ?', MEMO).v;
  const b = store.get("SELECT SUM(visitors) AS v FROM vt_origin_daily WHERE player_id = ? AND qkey = 'utm_id'", MEMO).v;
  assert.equal(a, b);
  // …e fecha dia a dia: o VTurb devolve as origens com a data em UTC, mas o painel guarda no dia pedido (fuso do painel)
  const perDay = store.all("SELECT d.date, d.visitors AS v, (SELECT SUM(o.visitors) FROM vt_origin_daily o WHERE o.player_id = d.player_id AND o.date = d.date AND o.qkey = 'utm_id') AS o FROM vt_daily d WHERE d.player_id = ? AND d.visitors > 0", MEMO);
  assert.ok(perDay.length >= 10 && perDay.every((r) => r.v === r.o), JSON.stringify(perDay.filter((r) => r.v !== r.o).slice(0, 3)));
  assert.equal(store.get("SELECT COUNT(*) AS n FROM vt_origin_daily WHERE date > '2026-10-06'").n, 0, 'nenhuma origem com data no futuro');
  // clique a clique: cada visita do VTurb tem o clique do RedTrack que a trouxe
  const sess = store.get('SELECT COUNT(*) AS n, SUM(started > 0) AS players, SUM(over_pitch > 0) AS pitch FROM vt_clicks WHERE player_id = ?', MEMO);
  assert.equal(sess.n, a, 'uma sessão por visitante');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM vt_clicks v LEFT JOIN rt_clicks c ON c.id = v.clickid WHERE v.player_id = ? AND c.id IS NULL', MEMO).n, 0, 'todo click ID do VTurb existe no registro de cliques do RedTrack');
  const click = store.get("SELECT * FROM rt_clicks WHERE rt_ad = 'AD05img' LIMIT 1");
  assert.ok(click && /^\[MemoFlow\]/.test(click.rt_campaign) && click.rt_campaign_id && click.country && /^\d{4}-\d{2}-\d{2}$/.test(click.date) && click.hour >= 0 && click.hour < 24);
  assert.match(s.data.results[0].message, /Clique a clique: \d+ sessão/);
  // o VTurb devolve uma linha zerada do dia anterior ao período pedido: ela não pode apagar o dia que já estava certo
  const before = store.get("SELECT visitors FROM vt_daily WHERE player_id = ? AND date = '2026-10-04'", MEMO).visitors;
  assert.ok(before > 0);
  // rotina seguinte: só hoje e ontem, sem duplicar
  m.state.calls.length = 0;
  await j('POST', '/api/sync', { job: 'vturb' });
  assert.equal(store.all('SELECT * FROM vt_daily WHERE player_id = ?', MEMO).length, 14);
  assert.ok(m.state.calls.filter((c) => c.startsWith('VT ')).length <= 12, 'poucas consultas por rotina');
  assert.equal(m.state.calls.filter((c) => c === 'REST /rt/tracks').length, 1, 'cliques: uma página basta quando só há novidade recente');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM vt_clicks WHERE player_id = ?', MEMO).n, sess.n);
  assert.equal(store.get("SELECT visitors FROM vt_daily WHERE player_id = ? AND date = '2026-10-04'", MEMO).visitors, before, 'o dia anterior à rotina fica intacto');
});

test('tela da VSL: funil do anúncio à compra e cruzamento por campanha e anúncio', async () => {
  const v = (await j('GET', '/api/vsl?from=2026-10-01&to=2026-10-06')).data;
  assert.equal(v.configured, true); assert.equal(v.player.id, MEMO); assert.equal(v.product, 'MemoFlow');
  const f = Object.fromEntries(v.funnel.map((s) => [s.step, s.value]));
  assert.ok(f['Cliques no anúncio'] > f['Abriram a página'] && f['Abriram a página'] > f['Deram play'] && f['Deram play'] > f['Chegaram ao pitch']);
  assert.ok(f['Chegaram ao pitch'] >= f['Clicaram no botão'] && f['Iniciaram checkout'] >= f['Compras com esta VSL']);
  assert.equal(f['Compras com esta VSL'], 0, 'sem chave não atribui as vendas do produto à VSL');
  // cliques do RedTrack (só campanhas do MemoFlow) x visitantes do VTurb: o simulador faz 82% dos cliques virarem visita
  assert.ok(Math.abs(v.player.visitors / v.panel.clicks - 0.82) < 0.03, `${v.player.visitors} / ${v.panel.clicks}`);
  assert.equal(v.origins.source, 'clickid'); assert.equal(v.origins.coverage, 1);
  for (const dim of ['creative', 'campaign', 'adset', 'placement', 'country', 'os', 'device', 'hour']) {
    assert.ok(v.origins[dim].length >= 2, dim);
    assert.equal(v.origins[dim].reduce((x, r) => x + r.visitors, 0), v.player.visitors, `${dim}: a soma das linhas é o total do vídeo`);
  }
  assert.deepEqual(v.origins.device.map((r) => r.label).sort(), ['Celular', 'Tablet']);
  assert.ok(v.origins.hour.every((r) => /^\d\dh$/.test(r.label)));
  assert.ok(v.origins.country.every((r) => r.spend === null && r.purchases >= 0 && r.arrive_rate > 0.7 && r.arrive_rate < 0.95));
  assert.ok(v.origins.creative.every((r) => r.watch_avg >= 0.2 && r.watch_avg <= 1));
  // até onde assistem: curva por linha (de quem deu play, quantos chegaram a cada fatia do vídeo) e o "passam do começo"
  assert.equal(v.origins.stay_at, 300); assert.equal(v.origins.duration, 2400); assert.equal(v.origins.curve.length, 40);
  assert.equal(v.origins.curve[0], v.player.players, 'a curva geral começa em todos que deram play');
  assert.ok(v.origins.curve.every((x, i, arr) => i === 0 || x <= arr[i - 1]), 'a curva só desce');
  const big = v.origins.creative.find((r) => r.curve);
  assert.ok(big && big.curve[0] === big.players && big.curve[39] === big.over_pitch, 'no fim do vídeo sobram os que chegaram ao pitch');
  assert.ok(v.origins.creative.every((r) => r.stay_rate > 0 && r.stay_rate < 1 && r.stayed <= r.players && r.stayed >= r.over_pitch));
  assert.ok(v.origins.country.some((r) => r.conversions > 0), 'vendas que o VTurb ligou às visitas aparecem por país');
  assert.ok(v.utm.visitors > 0 && /^\d{4}-\d{2}-\d{2}$/.test(v.utm.since)); assert.ok(v.vturb_sales.count >= 0);
  const camps = v.origins.campaign;
  assert.ok(camps.length >= 4 && camps.every((c) => c.matched), 'toda campanha do VTurb acha o gasto no painel pelo utm_id');
  assert.ok(camps.every((c) => /^\[MemoFlow\]/.test(c.label)));
  const one = camps[0];
  assert.ok(one.spend > 0 && one.cost_per_pitch === null && Math.abs(one.arrive_rate - 0.82) < 0.05);
  const cr = v.origins.creative;
  assert.ok(cr.some((c) => c.label === 'AD05img' && c.matched && c.spend > 0), 'anúncio casa pelo nome (utm_content)');
  assert.ok(v.origins.adset.some((c) => c.matched));
  assert.ok(cr.some((c) => c.pitch_vs === 'acima') && cr.some((c) => c.pitch_vs === 'abaixo'), 'anúncios com público melhor e pior são marcados');
  const ret = (await j('GET', `/api/vsl/retention?player=${MEMO}&from=2026-10-01&to=2026-10-06`)).data;
  assert.ok(ret.points.length > 50 && ret.points[0].users > ret.points[ret.points.length - 1].users); assert.equal(ret.pitch_time, 1380); assert.equal(ret.clicks.length, 3);
  const geo = (await j('GET', `/api/vsl/field?player=${MEMO}&from=2026-10-01&to=2026-10-06&field=country`)).data;
  assert.ok(geo.rows.length >= 4 && geo.rows[0].visitors >= geo.rows[1].visitors);
  assert.equal((await j('GET', `/api/vsl/live?player=${MEMO}`)).data.users, 17);
  assert.equal((await j('GET', `/api/vsl/field?player=${MEMO}&from=2026-10-01&to=2026-10-06&field=senha`)).status, 400);
  // ligar o vídeo a outro produto à mão vale mais que o palpite pelo nome
  assert.equal((await j('PUT', `/api/vsl/players/${MEMO}`, { product: 'CardioFlush' })).status, 200);
  await j('POST', '/api/sync', { job: 'vturb' });
  assert.equal(vturb.player(MEMO).product, 'CardioFlush');
  await j('PUT', `/api/vsl/players/${MEMO}`, { product: 'MemoFlow' });
  // consulta livre: só caminhos da API de analytics
  assert.equal((await j('POST', '/api/vturb/raw', { method: 'GET', path: '/players/list' })).data.response.length, 3);
  assert.equal((await j('POST', '/api/vturb/raw', { method: 'GET', path: '/../admin' })).status, 400);
});

test('comparar VSLs: curvas na mesma grade, funil, gasto de cada vídeo e diferença contra a base', async () => {
  const CARDIO = '11111111-aaaa-4bbb-8ccc-000000000002'; const OLD = '11111111-aaaa-4bbb-8ccc-000000000003';
  const q = (ids) => j('GET', `/api/vsl/compare?from=2026-10-01&to=2026-10-06${ids !== undefined ? `&ids=${ids}` : ''}`);
  // sem escolha: os 2 com mais visitantes (produtos diferentes, então não é teste A/B)
  const auto = (await q()).data;
  assert.equal(auto.auto, true); assert.equal(auto.videos.length, 2); assert.equal(auto.same_product, false);
  assert.deepEqual(auto.candidates.map((c) => c.id).sort(), [MEMO, CARDIO].sort(), 'só vídeos com visitas no período');
  // escolha manual: a ordem manda (o primeiro é a base); id desconhecido é ignorado
  const c = (await q(`${CARDIO},${MEMO},nao-existe`)).data;
  assert.equal(c.auto, false); assert.deepEqual(c.selected, [CARDIO, MEMO]);
  const [a, b] = c.videos;
  assert.equal(a.name, 'CardioFlush VSL cf01'); assert.equal(b.product, 'MemoFlow');
  // funil de cada vídeo (VTurb)
  for (const v of c.videos) assert.ok(v.visitors > v.players && v.players > v.over_pitch && v.play_rate > 0 && v.pitch_rate > 0 && /^\d{4}-\d{2}-\d{2}$/.test(v.first_date));
  // curvas na mesma grade de tempo: até o fim do vídeo mais longo (2.700 s); a do mais curto (2.400 s) acaba antes
  assert.equal(c.grid.max, 2700); assert.equal(c.grid.step, 15);
  assert.equal(a.retention.ok, true); assert.equal(a.retention.time.length, 181); assert.equal(b.retention.time.length, 181);
  assert.equal(a.retention.time[0], 100); assert.equal(b.retention.time[0], 100);
  assert.ok(a.retention.time.every((x) => x !== null), 'o vídeo mais longo vai até o fim da grade');
  assert.equal(b.retention.time[160], b.retention.time[160]); assert.ok(b.retention.time[161] === null && b.retention.time[180] === null, 'depois de 2.400 s o vídeo B já acabou');
  assert.ok(b.retention.time.filter((x) => x !== null).every((x, i, arr) => i === 0 || x <= arr[i - 1]), 'a curva só desce');
  assert.equal(a.retention.pct.length, 201); assert.equal(a.retention.pct[0], 100);
  // momentos-chave, pitch e maior queda
  assert.deepEqual(Object.keys(b.retention.checkpoints).map(Number), [30, 60, 180, 300, 600, 1200, 1800]);
  assert.ok(b.retention.checkpoints[60].rate < 1 && b.retention.checkpoints[60].rate > b.retention.checkpoints[600].rate);
  assert.equal(b.retention.pitch.t, 1380); assert.equal(a.retention.pitch.t, 1500);
  assert.ok(b.retention.drop.from >= 60 && b.retention.drop.to - b.retention.drop.from === 60 && b.retention.drop.rate > 0);
  assert.equal(b.retention.average_watched, 512);
  // diferença contra a base: só nos outros vídeos, com as chaves das taxas e da curva
  assert.equal(a.vs, undefined);
  for (const k of ['play_rate', 'pitch_rate', 'pitch_click_rate', 'click_rate', 'ret_60', 'ret_pitch']) assert.ok(['', 'acima', 'abaixo'].includes(b.vs[k]), k);
  // gasto: cada campanha do simulador manda tráfego para um vídeo só — tudo é exclusivo e bate com o gasto do produto nos dias com visitas
  assert.equal(b.money.exclusive_share, 1); assert.equal(b.money.coverage, 1);
  const days = store.all('SELECT DISTINCT date FROM vt_clicks WHERE player_id = ? AND date >= ? AND date <= ?', MEMO, '2026-10-01', '2026-10-06').map((r) => r.date);
  const memoSpend = require('../server/metrics').loadDaily('2026-10-01', '2026-10-06').filter((r) => days.includes(r.date) && /^\[MemoFlow\]/.test(r.meta_campaign || '')).reduce((x, r) => x + r.spend, 0);
  assert.ok(memoSpend > 0 && Math.abs(b.money.spend - memoSpend) < 0.01, `${b.money.spend} x ${memoSpend}`);
  assert.ok(Math.abs(b.money.cost_per_pitch - b.money.spend / b.over_pitch) < 1e-9 && Math.abs(b.money.cost_per_click - b.money.spend / b.clickers) < 1e-9);
  assert.equal(b.money.purchases, 0); assert.equal(b.money.cpa, null);
  assert.ok(c.sales.unassigned > 0, 'compras sem chave aparecem na cobertura, não são rateadas');
  // teste A/B dentro da mesma campanha: visitas compartilhadas repartem somente o gasto.
  const day = days[days.length - 2];
  const half = store.all('SELECT * FROM vt_clicks WHERE player_id = ? AND date = ? ORDER BY clickid', MEMO, day).filter((_, i) => i % 2 === 0);
  const before = (await q(MEMO)).data.videos[0].money;
  store.tx(() => { for (const r of half) store.run('INSERT INTO vt_clicks (clickid, player_id, date, viewed, started, clicked, over_pitch, watched) VALUES (?, ?, ?, 1, 1, ?, ?, ?)', r.clickid, OLD, day, r.clicked, r.over_pitch, r.watched); });
  try {
    const split = (await q(`${MEMO},${OLD}`)).data;
    const [x, y] = split.videos;
    assert.ok(y.money.spend > 0 && x.money.spend < before.spend);
    assert.ok(Math.abs(x.money.spend + y.money.spend - before.spend) < 1e-6, 'o gasto da campanha é repartido, não duplicado');
    assert.ok(Math.abs(x.money.purchases + y.money.purchases - before.purchases) < 1e-9, 'as vendas também');
    assert.equal(y.money.exclusive_share, 0); assert.ok(x.money.exclusive_share < 1 && x.money.exclusive_share > 0.8);
  } finally { store.run('DELETE FROM vt_clicks WHERE player_id = ?', OLD); }
  // a curva não volta: vídeo sem retenção no VTurb aparece com o erro, sem derrubar a comparação
  const bad = (await q(`${MEMO},${OLD}`)).data;
  assert.equal(bad.videos[1].retention.ok, false); assert.match(bad.videos[1].retention.error, /retenção/); assert.equal(bad.videos[1].money.spend, null); assert.equal(bad.videos[1].money.purchases, 0);
  // o mesmo pela ferramenta do conector do Claude
  const tool = require('../server/mcp/server').TOOLS.find((t) => t.name === 'comparar_vsls');
  const out = await tool.run({ de: '2026-10-01', ate: '2026-10-06', videos: [CARDIO, MEMO] });
  assert.deepEqual(out.videos.map((v) => [v.id, v.base]), [[CARDIO, true], [MEMO, false]]);
  assert.ok(out.videos[1].retencao.ainda_assistindo['60s'] > 0 && out.videos[1].dinheiro.gasto > 0 && out.videos[1].vs_base.play_rate !== undefined);
  assert.ok(JSON.stringify(out).length < 8000, 'resposta enxuta: sem as curvas inteiras');
  assert.equal(vsl.twoProp(60, 100, 40, 100), 'acima'); assert.equal(vsl.twoProp(52, 100, 48, 100), ''); assert.equal(vsl.twoProp(5, 10, 1, 10), '', 'pouco volume: nada é marcado');
});

test('bid cap: o lance de cada conjunto vem do DirectAds e aparece por campanha e por conjunto', async () => {
  const sets = store.all('SELECT * FROM da_adsets');
  assert.ok(sets.length >= 4, `conjuntos lidos: ${sets.length}`);
  assert.ok(sets.every((x) => x.campaign_id && x.account_id && x.status === 'ACTIVE'));
  const camps = (await j('GET', '/api/breakdown?from=2026-10-01&to=2026-10-06&dim=meta_campaign')).data.rows;
  const capped = camps.filter((c) => c.meta && /BID_CAP/.test(c.meta.bid_strategy || '') && c.meta.status === 'ACTIVE' && c.meta.bid_max);
  assert.ok(capped.length >= 1, 'campanhas com bid cap mostram o lance');
  assert.ok(capped.every((c) => c.meta.bid_max === 100 && c.meta.bid_min >= 90 && c.meta.bid_sets >= 1));
  assert.ok(camps.filter((c) => c.meta && !/BID_CAP/.test(c.meta.bid_strategy || '')).every((c) => !c.meta.bid_max), 'sem bid cap, sem lance');
  const adsets = (await j('GET', '/api/breakdown?from=2026-10-01&to=2026-10-06&dim=adset')).data.rows;
  assert.ok(adsets.some((a) => a.bid === 100) && adsets.every((a) => a.bid === null || a.bid >= 90));
  const d = (await j('GET', '/api/decisions?days=7&cuts=0')).data;
  assert.ok(d.campaigns.some((c) => c.bid_max === 100)); assert.ok(d.adsets.some((a) => a.bid > 0));
  // relê no máximo 1 vez por hora: a rotina seguinte não consulta os conjuntos de novo
  m.state.calls.length = 0;
  await j('POST', '/api/sync', { job: 'directads' });
  assert.equal(m.state.calls.filter((c) => c === 'DAMCP tools/call:list_adsets').length, 0);
});

test('alertas: ocultar da visão geral guarda na aba Alertas; restaurar traz de volta', async () => {
  let list = (await j('GET', '/api/alerts')).data;
  assert.ok(list.length >= 1 && list.every((a) => a.id && a.dismissed === false), JSON.stringify(list.map((a) => a.id)));
  assert.equal(new Set(list.map((a) => a.id)).size, list.length, 'cada alerta tem um identificador próprio');
  const before = (await j('GET', '/api/status')).data.alerts_active;
  assert.equal(before, list.length);
  const first = list[0];
  let r = await j('POST', '/api/alerts/dismiss', { id: first.id });
  assert.equal(r.status, 200);
  list = (await j('GET', '/api/alerts')).data;
  assert.equal(list.find((a) => a.id === first.id).dismissed, true, 'continua na lista, marcado como oculto');
  assert.equal((await j('GET', '/api/status')).data.alerts_active, before - 1, 'o número do menu conta só os visíveis');
  assert.equal((await j('POST', '/api/alerts/dismiss', { id: 'nao-existe' })).status, 404);
  await j('POST', '/api/alerts/restore', { id: first.id });
  assert.equal((await j('GET', '/api/alerts')).data.find((a) => a.id === first.id).dismissed, false);
  await j('POST', '/api/alerts/dismiss', { all: true });
  assert.equal((await j('GET', '/api/status')).data.alerts_active, 0);
  await j('POST', '/api/alerts/restore', { all: true });
  assert.equal((await j('GET', '/api/status')).data.alerts_active, before);
  // visual do painel: quatro opções, guardado como padrão
  assert.equal((await j('GET', '/api/status')).data.ui.skin, 'aurora');
  assert.equal((await j('PUT', '/api/settings', { settings: { 'ui.skin': 'carbono' } })).status, 200);
  assert.equal((await j('GET', '/api/status')).data.ui.skin, 'carbono');
  assert.equal((await j('PUT', '/api/settings', { settings: { 'ui.skin': 'brasa' } })).status, 200);
  assert.equal((await j('GET', '/api/status')).data.ui.skin, 'brasa');
  assert.equal((await j('PUT', '/api/settings', { settings: { 'ui.skin': 'rosa' } })).status, 400);
});

test('raio-x de campanhas: números, dia a dia, veredito, funil com a VSL, público e horas', async () => {
  const camps = (await j('GET', '/api/breakdown?from=2026-10-01&to=2026-10-06&dim=meta_campaign')).data.rows.filter((c) => c.rt_campaign_id && c.spend > 0 && /MemoFlow/.test(c.label));
  const ids = camps.slice(0, 2).map((c) => c.rt_campaign_id);
  const d = (await j('GET', `/api/campaigns/analysis?from=2026-10-01&to=2026-10-06&ids=${ids.join(',')},nao-existe-1`)).data;
  assert.equal(d.campaigns.length, 2); assert.deepEqual(d.missing, ['nao-existe-1']);
  const c = d.campaigns[0]; const row = camps[0];
  assert.equal(c.id, String(row.rt_campaign_id)); assert.equal(c.label, row.label);
  assert.ok(Math.abs(c.totals.spend - row.spend) < 0.01 && c.totals.purchases === row.purchases, 'mesmos números da tabela de campanhas');
  assert.ok(Math.abs(c.daily.reduce((a, x) => a + x.spend, 0) - c.totals.spend) < 0.05, 'o dia a dia soma o total');
  assert.ok(c.daily.length >= 2 && c.daily.every((x, i, arr) => i === 0 || x.date > arr[i - 1].date));
  assert.ok(c.verdict && c.verdict.label && c.verdict.why && c.verdict.breakeven_cpa > 0);
  assert.deepEqual(c.funnel.map((f) => f.step), ['Cliques no anúncio', 'Abriram a página', 'Deram play', 'Chegaram ao pitch', 'Clicaram no botão', 'Iniciaram checkout', 'Dados de pagamento', 'Compraram']);
  assert.ok(c.vsl && c.vsl.visitors > 0 && c.vsl.arrive_rate > 0.7 && c.vsl.arrive_rate < 0.95 && c.vsl.pitch_rate > 0);
  assert.ok(c.audience.country.length >= 2 && c.audience.os.length >= 1 && c.audience.placement.length >= 1);
  assert.equal(c.audience.country.reduce((a, x) => a + x.clicks, 0) > 0, true);
  assert.equal(c.hours.clicks.length, 24); assert.ok(c.hours.clicks.reduce((a, x) => a + x, 0) > 0);
  assert.ok(c.adsets.length >= 1 && c.ads.length >= 1 && c.adsets[0].spend >= c.adsets[c.adsets.length - 1].spend);
  // a seleção somada e a referência geral
  assert.ok(Math.abs(d.combined.totals.spend - d.campaigns.reduce((a, x) => a + x.totals.spend, 0)) < 0.01);
  assert.ok(d.benchmark.spend >= d.combined.totals.spend && d.benchmark.roas > 0);
  assert.equal(d.combined.daily.length >= 2, true);
  assert.equal((await j('GET', '/api/campaigns/analysis?from=2026-10-01&to=2026-10-06')).status, 400);
  // fontes servidas com o tipo certo e cache longo
  const font = await fetch(`${base}/fonts/inter.woff2`);
  assert.equal(font.status, 200); assert.equal(font.headers.get('content-type'), 'font/woff2'); assert.match(font.headers.get('cache-control'), /immutable/);
});

test('decisões: vereditos coerentes, ações priorizadas e VSL no diagnóstico', async () => {
  const d = (await j('GET', '/api/decisions?days=14')).data;
  assert.equal(d.ready, true, JSON.stringify(d).slice(0, 300)); assert.equal(d.product, 'MemoFlow');
  assert.equal(Math.round(d.economics.payout), 120);
  assert.ok(d.creatives.length >= 5 && d.campaigns.length >= 4 && d.accounts.length >= 3 && d.hours.length >= 20);
  for (const list of [d.creatives, d.campaigns, d.accounts, d.adsets, d.hours]) {
    for (const r of list) {
      assert.ok(['escalar', 'lucrativo', 'promissor', 'empate', 'observar', 'atencao', 'cortar', 'novo'].includes(r.verdict), r.verdict);
      if (r.verdict === 'cortar') assert.ok(r.p_low <= 0.1 && r.spend > r.revenue);
      if (r.verdict === 'escalar') assert.ok(r.p_high <= 0.1 && r.purchases >= 3 && r.roas >= 1.3);
    }
  }
  // o simulador tem campanha forte (potência 1,9) e fracas (0,4 e 0,7): tem de haver o que escalar e o que cortar
  assert.ok(d.campaigns.some((c) => c.verdict === 'escalar' || c.verdict === 'lucrativo'), JSON.stringify(d.campaigns.map((c) => [c.label, c.verdict, Math.round(c.spend), c.purchases])));
  assert.ok([...d.campaigns, ...d.creatives].some((c) => ['cortar', 'atencao'].includes(c.verdict)));
  assert.ok(d.actions.filter((a) => a.kind === 'scale' && a.level === 'Criativo').length <= 4);
  assert.ok(d.actions.length > 0);
  const kinds = d.actions.map((a) => a.kind);
  assert.deepEqual(kinds, kinds.slice().sort((a, b) => ['cut', 'scale', 'fix', 'watch'].indexOf(a) - ['cut', 'scale', 'fix', 'watch'].indexOf(b)), 'cortar primeiro, depois escalar');
  assert.ok(d.actions.every((a) => a.title && a.why));
  // os totais batem com a visão geral do mesmo período e produto
  const sum = d.campaigns.reduce((a, c) => a + c.spend, 0);
  assert.ok(Math.abs(sum - d.total.spend) < 0.01);
  // VSL entra no diagnóstico
  assert.ok(d.vsl && d.vsl.visitors > 0 && d.vsl.pitch_rate > 0 && d.vsl.pitch_rate < 1 && d.vsl.cost_per_pitch > 0);
  // país (via RedTrack) com veredito
  assert.ok(d.cuts.country && d.cuts.country.rows.length >= 4);
  assert.ok(Math.abs(d.cuts.country.rows.reduce((a, r) => a + r.spend, 0) - d.total.spend) < 1, 'gasto por país é ajustado ao gasto real');
  const d3 = (await j('GET', '/api/decisions?days=3')).data;
  assert.equal(d3.days, 3); assert.ok(d3.total.spend < d.total.spend);
  assert.ok(Math.abs(d3.vsl.arrive_rate - 0.82) < 0.03, String(d3.vsl.arrive_rate));
  assert.equal((await j('PUT', '/api/settings', { settings: { 'decisions.target_roas': 0.5 } })).status, 400);
});

test('VTurb limitando as consultas (429): a sincronização falha com mensagem clara e não apaga o que havia', async () => {
  m.state.vtLimited = true;
  const s = await j('POST', '/api/sync', { job: 'vturb' });
  assert.equal(s.data.results[0].status, 'error'); assert.match(s.data.results[0].message, /limitou as consultas/);
  assert.equal(store.all('SELECT * FROM vt_daily WHERE player_id = ?', MEMO).length, 14);
  m.state.vtLimited = false;
});

test('um dia por dentro: 15 e 30 minutos somam o mesmo que hora a hora, para hoje e para dias passados', async () => {
  const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);
  const sum = (d, k) => d.buckets.reduce((a, b) => a + b[k], 0);
  const get = async (date, step) => (await j('GET', `/api/intraday?date=${date}&step=${step}`)).data;
  for (const date of ['2026-10-05', '2026-10-06']) {
    const [h60, h30, h15] = [await get(date, 60), await get(date, 30), await get(date, 15)];
    assert.equal(h60.step, 60); assert.equal(h30.step, 30); assert.equal(h15.step, 15); assert.ok(h15.fine, 'há registro clique a clique');
    assert.ok(sum(h60, 'clicks') > 0 && sum(h60, 'spend') > 0, 'o dia tem cliques e gasto');
    for (const k of ['spend', 'revenue', 'purchases', 'ic', 'clicks']) { near(sum(h30, k), sum(h60, k)); near(sum(h15, k), sum(h60, k)); near(h15.totals[k], sum(h15, k)); }
    // cada hora é a soma dos seus quatro quartos
    for (const b of h60.buckets) { const q = h15.buckets.filter((x) => x.minute >= b.minute && x.minute < b.minute + 60); near(q.reduce((a, x) => a + x.spend, 0), b.spend); assert.equal(q.reduce((a, x) => a + x.clicks, 0), b.clicks); assert.equal(q.reduce((a, x) => a + x.purchases, 0), b.purchases); }
    // a receita do dia bate com a da visão geral
    near(sum(h15, 'revenue'), (await j('GET', `/api/overview?from=${date}&to=${date}`)).data.totals.revenue);
    if (date === '2026-10-05') { assert.equal(h60.buckets.length, 24); assert.equal(h30.buckets.length, 48); assert.equal(h15.buckets.length, 96); assert.equal(h15.buckets[5].t, '01:15'); }
  }
  // hoje (19h30 no painel) vai só até o intervalo atual
  const now15 = await get('2026-10-06', 15); const now60 = await get('2026-10-06', 60);
  assert.equal(now60.buckets.length, 20); assert.ok(now15.buckets.length >= 79 && now15.buckets.length <= 80); assert.equal(now15.today, '2026-10-06');
  // pedidos estranhos: intervalo inválido vira 1 h; data no futuro vira hoje; em reais converte
  assert.equal((await get('2026-10-05', 7)).step, 60);
  assert.equal((await get('2030-01-01', 15)).date, '2026-10-06');
  const brl = (await j('GET', '/api/intraday?date=2026-10-05&step=30&currency=BRL')).data;
  assert.ok(sum(brl, 'spend') > sum(await get('2026-10-05', 30), 'spend') * 3, 'convertido para reais');
  // dia sem registro clique a clique: só de hora em hora
  const old = await get('2026-09-20', 15);
  assert.equal(old.step, 60); assert.equal(old.asked, 15); assert.equal(old.fine, false);
});

test('checkout qualificado (AddPaymentInfo): aparece nos totais, por campanha e na exportação, com a conversão até a compra', async () => {
  const o = (await j('GET', '/api/overview?from=2026-10-01&to=2026-10-06')).data;
  assert.ok(o.totals.payinfo > 0 && o.totals.payinfo <= o.totals.ic, 'qualificados existem e são parte dos checkouts');
  assert.ok(Math.abs(o.totals.pay_to_purchase - o.totals.purchases / o.totals.payinfo) < 1e-9);
  assert.ok(Math.abs(o.totals.ic_to_pay - o.totals.payinfo / o.totals.ic) < 1e-9);
  const b = (await j('GET', '/api/breakdown?from=2026-10-01&to=2026-10-06&dim=meta_campaign')).data;
  const sum = b.rows.reduce((a, r) => a + (r.payinfo || 0), 0);
  assert.equal(sum, o.totals.payinfo, 'a soma das campanhas bate com o total');
  const withPay = b.rows.find((r) => r.payinfo > 0 && r.purchases > 0);
  assert.ok(withPay && Math.abs(withPay.pay_to_purchase - withPay.purchases / withPay.payinfo) < 1e-9);
  assert.equal(b.rows.find((r) => !r.payinfo).pay_to_purchase, null, 'sem qualificados não há taxa');
  const res = await fetch(`${base}/api/export?from=2026-10-01&to=2026-10-06&what=breakdown&dim=meta_campaign`);
  assert.match((await res.text()).split('\n')[0], /checkout_qualificado/);
});
