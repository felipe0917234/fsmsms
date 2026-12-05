'use strict';
// Gatilhos de segurança: o que disparam, quando só avisam, quando pausam no Meta e as travas contra pausa indevida.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mock = require('./mock-platforms');
require('./clock').shiftTo('2026-10-06T23:30:00-03:00'); // 19h30 de 06/10 em Los Angeles: o mesmo "agora" das plataformas de mentira

let m; let base; let server; let store; let dir; let guard;
const j = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};
const set = (settings) => j('PUT', '/api/settings', { settings });
const AD09 = '120223192201311100'; // [MemoFlow][BIDCAP][1-50-1][AD09img]CA01 - BM Lunar 07: gasto alto, 1 venda
const pauses = () => m.state.calls.filter((c) => /tools\/call:(pause|activate)_/.test(c));
const reset = () => { store.run('DELETE FROM guard_state'); store.run('DELETE FROM guard_log'); m.state.calls.length = 0; };

test.before(async () => {
  const world = mock.buildWorld({ today: '2026-10-06', days: 20, nowHour: 20 });
  for (const acc of world.accounts) acc.tz = 'America/Los_Angeles';
  m = await mock.start({ world });
  m.state.now = Date.parse('2026-10-06T23:30:00-03:00');
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-guard-'));
  Object.assign(process.env, m.env, { DATA_DIR: dir, NO_SCHEDULER: '1', RT_REFILL_MS: '1', RT_BURST: '100', PORT: '0', DA_ADSETS_PER_RUN: '50' });
  store = require('../server/db');
  store.setSecret('redtrack.api_key', m.rtKey); store.setSecret('directads.api_key', m.daKey); store.setSecret('vturb.api_key', m.vtKey);
  guard = require('../server/guard');
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const s = await j('POST', '/api/sync', { from: '2026-09-25', to: '2026-10-06' });
  assert.ok(s.data.results.every((x) => x.status === 'ok'), JSON.stringify(s.data.results));
});
test.after(async () => { await new Promise((r) => server.close(r)); await m.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('padrão: ligado em "só avisar", prejuízo do dia desligado até ter limite, e nada dispara numa operação saudável', async () => {
  const d = (await j('GET', '/api/guard')).data;
  assert.equal(d.config.enabled, true);
  assert.equal(d.config.nosale.mode, 'alert'); assert.equal(d.config.tracking.mode, 'alert'); assert.equal(d.config.dayloss.mode, 'off');
  assert.deepEqual(Object.keys(d.modes), ['off', 'alert', 'act']);
  assert.ok(d.preview.fresh.redtrack.fresh && d.preview.fresh.directads.fresh);
  assert.ok(d.preview.active >= 5, 'campanhas ativas com gasto hoje');
  assert.ok(d.preview.day.spend > 0 && d.preview.day.loss < 0, 'o dia do simulador dá lucro');
  assert.deepEqual(d.preview.findings, []);
  const r = await j('POST', '/api/guard/run', {});
  assert.equal(r.data.paused, 0); assert.equal(r.data.alerted, 0);
  assert.equal(pauses().length, 0);
  // limite de prejuízo sem valor: a regra continua desligada mesmo que o modo seja "pausar"
  await set({ 'guard.dayloss.mode': 'act' });
  assert.equal((await j('GET', '/api/guard')).data.config.dayloss.mode, 'off');
  assert.equal((await set({ 'guard.nosale.mode': 'explodir' })).status, 400);
  assert.equal((await set({ 'guard.dayloss.limit': -5 })).status, 400);
});

test('sem venda: avisa uma vez; com "pausar sozinho" pausa no Meta, registra e respeita quem foi reativado', async () => {
  reset();
  await set({ 'decisions.confidence': 0.3 }); // régua mais apertada: a campanha do AD09img passa a "Cortar"
  let d = (await j('GET', '/api/guard')).data;
  const camp = d.preview.findings.find((f) => f.key === `nosale|campaign|${AD09}`);
  assert.ok(camp, JSON.stringify(d.preview.findings.map((f) => f.key)));
  assert.equal(camp.would, 'avisar'); assert.match(camp.title, /AD09img.*1 venda/); assert.equal(camp.targets[0].level, 'campaign');
  assert.ok(d.preview.findings.some((f) => f.kind === 'adset'), 'conjuntos também são avaliados');

  // modo "só avisar": registra o aviso, não toca no Meta, não repete
  let r = (await j('POST', '/api/guard/run', {})).data;
  assert.ok(r.alerted >= 1); assert.equal(r.paused, 0); assert.equal(pauses().length, 0);
  assert.equal(store.get("SELECT COUNT(*) AS n FROM guard_log WHERE target_id = ? AND result = 'alerted'", AD09).n, 1);
  r = (await j('POST', '/api/guard/run', {})).data;
  assert.equal(r.alerted, 0, 'o mesmo aviso não se repete');

  // modo "pausar sozinho" com chave somente leitura: falha registrada, campanha continua ativa
  await set({ 'guard.nosale.mode': 'act', 'guard.nosale.adsets': false });
  reset();
  r = (await j('POST', '/api/guard/run', {})).data;
  assert.equal(r.paused, 0); assert.equal(r.failed, 1);
  const fail = store.get("SELECT * FROM guard_log WHERE target_id = ? AND result = 'failed'", AD09);
  assert.match(fail.error, /somente leitura/);
  assert.equal(store.get('SELECT status FROM da_campaigns WHERE id = ?', AD09).status, 'ACTIVE');
  r = (await j('POST', '/api/guard/run', {})).data;
  assert.equal(r.failed, 0, 'tentativa que falhou só se repete depois de 1 hora');

  // chave com escrita: pausa de verdade
  m.state.daWritable = true; reset();
  d = (await j('GET', '/api/guard')).data;
  assert.equal(d.preview.findings.find((f) => f.key === `nosale|campaign|${AD09}`).would, 'pausar');
  r = (await j('POST', '/api/guard/run', {})).data;
  assert.equal(r.paused, 1, JSON.stringify(r));
  assert.ok(m.state.paused.has(AD09)); assert.deepEqual(pauses(), ['DAMCP tools/call:pause_campaign']);
  assert.equal(store.get('SELECT status FROM da_campaigns WHERE id = ?', AD09).status, 'PAUSED');
  const row = store.get("SELECT * FROM guard_log WHERE target_id = ? AND result = 'paused'", AD09);
  assert.equal(row.rule, 'nosale'); assert.equal(row.mode, 'act'); assert.equal(row.account_id, 'acc-lunar');
  // pausada: some da lista; outra rodada não faz nada
  r = (await j('POST', '/api/guard/run', {})).data;
  assert.equal(r.paused, 0); assert.equal(r.findings, 0);

  // reativar pelo painel desfaz a pausa e a campanha fica intocada por 24 h, mesmo continuando "Cortar"
  const un = (await j('POST', '/api/guard/reactivate', { ids: [row.id] })).data;
  assert.equal(un.ok, 1); assert.ok(!m.state.paused.has(AD09));
  assert.ok(store.get('SELECT undone_at FROM guard_log WHERE id = ?', row.id).undone_at);
  assert.equal(store.get('SELECT status FROM da_campaigns WHERE id = ?', AD09).status, 'ACTIVE');
  m.state.calls.length = 0;
  r = (await j('POST', '/api/guard/run', {})).data;
  assert.equal(r.paused, 0); assert.equal(r.alerted, 0); assert.equal(pauses().length, 0);
  d = (await j('GET', '/api/guard')).data;
  const again = d.preview.findings.find((f) => f.key === `nosale|campaign|${AD09}`);
  assert.equal(again.snoozed, 1); assert.equal(again.would, 'avisar');
  assert.equal((await j('POST', '/api/guard/reactivate', { ids: [row.id] })).data.ok, 0, 'não reativa duas vezes');
  assert.equal((await j('POST', '/api/guard/reactivate', { ids: [] })).status, 400);

  // conjuntos: com a opção ligada, o conjunto ruim é pausado (pause_adset) sem mexer na campanha
  await set({ 'guard.nosale.adsets': true }); reset();
  r = (await j('POST', '/api/guard/run', {})).data;
  assert.ok(r.paused >= 1);
  const adset = store.get("SELECT * FROM guard_log WHERE level = 'adset' AND result = 'paused'");
  assert.ok(adset && adset.campaign_id && m.state.paused.has(adset.target_id));
  assert.equal(store.get('SELECT status FROM da_adsets WHERE id = ?', adset.target_id).status, 'PAUSED');
  assert.ok(pauses().includes('DAMCP tools/call:pause_adset'));
  await j('POST', '/api/guard/reactivate', { ids: store.all("SELECT id FROM guard_log WHERE result = 'paused' AND undone_at IS NULL").map((x) => x.id) });
  assert.equal(m.state.paused.size, 0);
  await set({ 'decisions.confidence': 0.1, 'guard.nosale.mode': 'alert' });
});

test('trava contra pausa em massa: metade das campanhas "provando prejuízo" de uma vez vira só aviso', async () => {
  reset(); store.run('DELETE FROM guard_log');
  // taxa absurda sobre a receita: toda campanha parece prejuízo — cenário típico de dado errado
  await set({ 'fees.revenue_pct': 95, 'guard.nosale.mode': 'act', 'guard.nosale.adsets': false, 'guard.tracking.mode': 'off' });
  const d = (await j('GET', '/api/guard')).data;
  assert.ok(d.preview.findings.filter((f) => f.kind === 'campaign').length >= 4);
  const r = (await j('POST', '/api/guard/run', {})).data;
  assert.equal(r.paused, 0, 'nada é pausado'); assert.ok(r.alerted >= 4);
  assert.equal(pauses().length, 0);
  assert.match(store.get("SELECT detail FROM guard_log WHERE result = 'alerted' LIMIT 1").detail, /não pausei nada sozinho/);
  await set({ 'guard.nosale.mode': 'off' });
});

test('prejuízo do dia: passou do limite, pausa todas as campanhas ativas e dá para reativar todas', async () => {
  reset();
  await set({ 'guard.dayloss.limit': '300', 'guard.dayloss.mode': 'alert' });
  let d = (await j('GET', '/api/guard')).data;
  assert.equal(d.config.dayloss.mode, 'alert'); assert.equal(d.config.dayloss.limit, 300);
  const f = d.preview.findings.find((x) => x.rule === 'dayloss');
  assert.ok(f && d.preview.day.loss > 300, JSON.stringify(d.preview.day));
  assert.ok(f.targets.length >= 5 && f.would === 'avisar');
  let r = (await j('POST', '/api/guard/run', {})).data;
  assert.equal(r.alerted, 1); assert.equal(pauses().length, 0);
  await set({ 'guard.dayloss.mode': 'act' }); reset();
  const active = store.all("SELECT id FROM da_campaigns WHERE status = 'ACTIVE'").length;
  r = (await j('POST', '/api/guard/run', {})).data;
  assert.ok(r.paused >= 5, JSON.stringify(r));
  const rows = store.all("SELECT * FROM guard_log WHERE rule = 'dayloss' AND result = 'paused'");
  assert.equal(rows.length, r.paused); assert.ok(rows.every((x) => m.state.paused.has(x.target_id)));
  assert.equal(store.all("SELECT id FROM da_campaigns WHERE status = 'ACTIVE'").length, active - r.paused);
  // com tudo pausado e sem gasto novo de campanha ativa, não há mais o que pausar
  r = (await j('POST', '/api/guard/run', {})).data;
  assert.equal(r.paused, 0, JSON.stringify(store.all("SELECT at, target_id, target_name, result FROM guard_log ORDER BY id")));
  const un = (await j('POST', '/api/guard/reactivate', { ids: rows.map((x) => x.id) })).data;
  assert.equal(un.ok, rows.length); assert.equal(m.state.paused.size, 0);
  await set({ 'fees.revenue_pct': 0, 'guard.dayloss.mode': 'off', 'guard.dayloss.limit': 0, 'guard.tracking.mode': 'alert' });
});

test('tracking quebrado: cliques sumindo, página fora do ar, vendas paradas — e só pausa depois de confirmar', async () => {
  reset(); store.run('DELETE FROM guard_log');
  const lastClick = Date.parse(store.get('SELECT MAX(t) AS t FROM rt_clicks').t);
  const now = lastClick + 16 * 60000; const iso = (x) => new Date(x).toISOString();
  assert.deepEqual(guard.evaluate(now).findings.map((f) => f.key), [], 'tudo normal: nada dispara');

  // (a) o Meta contou 300 cliques na última hora e o RedTrack quase nenhum
  const cur = store.get("SELECT COALESCE(SUM(link_clicks), 0) AS c FROM da_campaign_daily WHERE date = '2026-10-06'").c;
  const rt = store.get("SELECT COUNT(*) AS n FROM rt_clicks WHERE date = '2026-10-06'").n;
  store.run('INSERT INTO guard_samples (at, date, spend, meta_clicks, rt_clicks) VALUES (?, ?, ?, ?, ?)', iso(now - 60 * 60000), '2026-10-06', 0, cur - 300, rt - 12);
  let ev = guard.evaluate(now);
  const tracker = ev.findings.find((f) => f.kind === 'tracker');
  assert.ok(tracker && tracker.numbers.meta_clicks === 300 && tracker.numbers.rt_clicks === 12 && tracker.targets.length >= 5);
  store.run('DELETE FROM guard_samples');

  // (b) os cliques chegam ao RedTrack, mas o VTurb não vê ninguém na página
  const backup = store.all('SELECT * FROM vt_clicks');
  const win = store.all('SELECT id FROM rt_clicks WHERE t >= ? AND t < ?', iso(now - 75 * 60000), iso(now - 15 * 60000)).map((x) => x.id);
  assert.ok(win.length >= 40, `cliques na janela: ${win.length}`);
  for (const id of win) store.run('DELETE FROM vt_clicks WHERE clickid = ?', id);
  ev = guard.evaluate(now);
  const page = ev.findings.find((f) => f.kind === 'page');
  assert.ok(page && page.numbers.visits === 0 && page.targets.length >= 1, JSON.stringify(ev.findings.map((f) => f.key)));
  assert.ok(page.targets.every((t) => /MemoFlow|CardioFlush/.test(t.name)) && page.targets.length < ev.active, 'só as campanhas que mandam tráfego para uma VSL');

  // em "pausar sozinho", a primeira avaliação só avisa; a seguinte (problema confirmado) pausa
  await set({ 'guard.tracking.mode': 'act' });
  let r = await guard.run({ now });
  assert.equal(r.paused, 0); assert.equal(r.alerted, 1);
  assert.match(store.get("SELECT detail FROM guard_log WHERE kind = 'page' AND result = 'alerted'").detail, /confirmar na próxima avaliação/);
  r = await guard.run({ now: now + 3 * 60000 });
  assert.equal(r.paused, 0, 'três minutos depois ainda é cedo para confirmar');
  r = await guard.run({ now: now + 12 * 60000 });
  assert.ok(r.paused >= 1, JSON.stringify(r));
  const paused = store.all("SELECT * FROM guard_log WHERE kind = 'page' AND result = 'paused'");
  assert.ok(paused.length >= 1 && paused.every((x) => m.state.paused.has(x.target_id)));
  await j('POST', '/api/guard/reactivate', { ids: paused.map((x) => x.id) });
  store.tx(() => { store.run('DELETE FROM vt_clicks'); store.upsert('vt_clicks', backup); });
  await set({ 'guard.tracking.mode': 'alert' }); reset();

  // (d) vendas pararam: muito gasto desde a última venda
  await set({ 'guard.tracking.stall_sales': 3 });
  store.run("DELETE FROM rt_conversions WHERE is_purchase = 1 AND conv_time >= '2026-10-06T08:00:00.000Z'");
  ev = guard.evaluate(now);
  const stall = ev.findings.find((f) => f.kind === 'stall');
  assert.ok(stall && stall.numbers.need >= 3 && stall.numbers.hours > 10, JSON.stringify(ev.stall));
  await set({ 'guard.tracking.stall_sales': 5 });

  // dados velhos: nada é julgado; depois de 90 min sem leitura vira aviso (e nunca pausa)
  store.run("UPDATE sync_log SET finished_at = ? WHERE integration = 'redtrack'", iso(now - 3 * 3600000));
  ev = guard.evaluate(now);
  assert.equal(ev.fresh.redtrack.fresh, false);
  assert.deepEqual(ev.findings.map((f) => f.kind), ['blind']); assert.equal(ev.findings[0].targets.length, 0);
  assert.match(ev.notes[0], /RedTrack/);

  // desligado no geral: não avalia nem age
  await set({ 'guard.enabled': false });
  assert.equal((await guard.run({ now })).skipped, true);
  await set({ 'guard.enabled': true });
});

test('Meta recusa a pausa (conta que não pode ser editada): o painel avisa, não marca como pausada e separa quem deu certo', async () => {
  const directads = require('../server/integrations/directads');
  const camp = store.get('SELECT id, account_id FROM da_campaigns WHERE id = ?', AD09);
  const other = store.get("SELECT id FROM da_campaigns WHERE account_id = ? AND id != ? AND status = 'ACTIVE' LIMIT 1", camp.account_id, AD09);
  assert.ok(camp && other, 'duas campanhas ativas na mesma conta');
  m.state.lockedIds = new Set([AD09]);
  try {
    // pela tela: erro claro, nada muda
    const r = await j('POST', '/api/actions/campaign-status', { account_id: camp.account_id, ids: [AD09], action: 'pause' });
    assert.equal(r.status, 502); assert.match(r.data.error, /não pode ser editada/);
    assert.equal(store.get('SELECT status FROM da_campaigns WHERE id = ?', AD09).status, 'ACTIVE');
    assert.ok(!m.state.paused.has(AD09));
    // lote: uma recusada, outra aceita
    await assert.rejects(() => directads.setCampaignStatus(camp.account_id, [AD09, other.id], 'pause'), (e) => e.failed instanceof Map && e.failed.has(AD09) && !e.failed.has(other.id) && e.done.length === 1 && e.done[0] === other.id);
    assert.equal(store.get('SELECT status FROM da_campaigns WHERE id = ?', AD09).status, 'ACTIVE');
    assert.equal(store.get('SELECT status FROM da_campaigns WHERE id = ?', other.id).status, 'PAUSED');
    assert.ok(m.state.paused.has(other.id));
    // resposta sem identificar quem falhou: ninguém conta como feito
    assert.deepEqual(directads.batchOutcome({ summary: { total: 2, success: 1, failed: 1 }, errors: ['algo deu errado'] }, ['1', '2']).done, []);
    assert.deepEqual(directads.batchOutcome({ updated: 2 }, ['1', '2']).done, ['1', '2']);
  } finally {
    m.state.lockedIds = new Set();
    await directads.setCampaignStatus(camp.account_id, [other.id], 'activate');
  }
  assert.equal(store.get('SELECT status FROM da_campaigns WHERE id = ?', other.id).status, 'ACTIVE');
});
