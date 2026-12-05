'use strict';
// Limite diário de chamadas da chave do DirectAds: o painel conta, poupa e para quando o DirectAds recusa.
// Cenário: 5.000 chamadas em 24 h estouradas pela rotina, e pausar campanha recusado por uma hora.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mock = require('./mock-platforms');

let m; let store; let sync; let directads; let quota; let world; let dir;
const toolCalls = () => m.state.calls.filter((c) => c.startsWith('DAMCP tools/call')).length;
const listed = (account) => m.state.args.filter((a) => a.tool === 'list_campaigns' && a.adAccountId === account).length;
const LIMIT_TEXT = 'Limite atingido: o limite geral desta chave de API (todas as ferramentas somadas) por dia (janela de 24 h contada da primeira chamada). Usadas 5000 de 5000; sobram 0. Reabre em 06/10/2026 às 04:15 (BRT), daqui a 2700 s. Pare de chamar esta ferramenta até lá: repetir antes não é processado e não adianta.';

test.before(async () => {
  world = mock.buildWorld({ today: '2026-10-06', days: 30 });
  m = await mock.start({ world });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-da-quota-'));
  Object.assign(process.env, m.env, { DATA_DIR: dir, NO_SCHEDULER: '1', RT_REFILL_MS: '1', RT_BURST: '100' });
  store = require('../server/db');
  sync = require('../server/sync');
  directads = require('../server/integrations/directads');
  quota = directads.quota;
  store.setSecret('directads.api_key', m.daKey);
  m.state.now = Date.parse('2026-10-06T06:30:00Z'); // 03:30 em Brasília
  m.state.args = []; m.state.daWritable = true;
});
test.after(async () => { await m.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('a rotina conta cada chamada e mostra o total das últimas 24 horas', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  const r = await sync.runJob('directads');
  assert.equal(r.status, 'ok', r.message);
  assert.ok(toolCalls() > 3);
  assert.equal(quota.used(), toolCalls());
  assert.match(r.message, new RegExp(`${toolCalls()} de 5000 chamadas em 24 h`));
  assert.equal(store.snapshot('directads.quota').value.blocked_until, null);
  // Depois de 24 horas as chamadas antigas deixam de contar.
  assert.equal(quota.used(m.state.now + 26 * 3600000), 0);
  assert.equal(quota.used(m.state.now), toolCalls(), 'conferir o futuro não apaga a contagem atual');
});

test('conta que falha sempre não é perguntada de novo a cada rodada', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now });
  const broken = world.accounts[0].id;
  m.state.daBroken = new Set([broken]); m.state.args = [];
  const first = await sync.runJob('directads');
  assert.equal(first.status, 'partial'); assert.match(first.message, /Erro interno/);
  const asked = listed(broken); assert.ok(asked >= 1);
  const second = await sync.runJob('directads');
  assert.equal(listed(broken), asked, 'a conta com erro descansa');
  assert.equal(second.status, 'ok', second.message);
  // Meia hora depois ela é tentada de novo; falhando outra vez, a espera dobra.
  t.mock.timers.setTime(m.state.now + 31 * 60000);
  await sync.runJob('directads');
  assert.ok(listed(broken) > asked);
  const again = listed(broken);
  t.mock.timers.setTime(m.state.now + 62 * 60000);
  await sync.runJob('directads');
  assert.equal(listed(broken), again, 'segunda falha seguida: espera de 1 hora');
  // Quando volta a responder, sai do descanso.
  m.state.daBroken = new Set();
  t.mock.timers.setTime(m.state.now + 95 * 60000);
  const ok = await sync.runJob('directads');
  assert.ok(listed(broken) > again); assert.equal(ok.status, 'ok', ok.message);
});

test('perto do limite a rotina para e as ações do usuário continuam passando', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: m.state.now + 3 * 3600000 });
  // Limite pequeno para o teste: 200 chamadas, das quais 20 (10%) ficam guardadas para as ações. O painel já fez 185.
  process.env.DA_DAILY_CALLS = '200';
  while (quota.used() < 185) quota.count();
  try {
    const before = toolCalls();
    const r = await sync.runJob('directads');
    assert.equal(r.status, 'skipped'); assert.match(r.message, /leitura adiada para não estourar o limite/); assert.match(r.message, /ficam guardadas para pausar e ajustar campanhas/);
    assert.equal(toolCalls(), before, 'nenhuma chamada foi feita');
    const id = world.meta[0].id;
    await directads.setCampaignStatus(world.accounts[0].id, [id], 'pause');
    assert.equal(store.get('SELECT status FROM da_campaigns WHERE id = ?', id).status, 'PAUSED');
    await directads.setCampaignStatus(world.accounts[0].id, [id], 'activate');
    assert.equal(toolCalls(), before + 2);
  } finally { delete process.env.DA_DAILY_CALLS; }
  assert.equal((await sync.runJob('directads')).status, 'ok', 'com o limite normal a rotina volta');
});

test('recusa por limite: mensagem certa, nada de "chave somente leitura", e ninguém insiste até reabrir', async (t) => {
  const at = Date.parse('2026-10-06T06:30:00Z'); // 03:30 em Brasília; o DirectAds diz que reabre às 04:15
  t.mock.timers.enable({ apis: ['Date'], now: at });
  const id = world.meta[0].id, account = world.accounts[0].id;
  m.state.daLimit = LIMIT_TEXT;
  const calls = toolCalls();
  await assert.rejects(() => directads.setCampaignStatus(account, [id], 'pause'), (e) => {
    assert.equal(e.status, 429); assert.equal(e.limited, true);
    assert.match(e.message, /O DirectAds bloqueou a chave do painel até 04:16 \(horário de Brasília\): o limite de 5000 chamadas em 24 horas foi atingido\. Nada foi alterado/);
    assert.doesNotMatch(e.message, /somente leitura/);
    return true;
  });
  assert.equal(toolCalls(), calls + 1);
  assert.equal(store.get('SELECT status FROM da_campaigns WHERE id = ?', id).status, 'ACTIVE', 'nada mudou no painel');
  // Bloqueada: nem a rotina nem outra ação chegam ao DirectAds (repetir só prolonga o bloqueio).
  const r = await sync.runJob('directads');
  assert.equal(r.status, 'skipped'); assert.match(r.message, /bloqueada até 04:16/); assert.match(r.message, /o gasto oficial vem da Meta/);
  await assert.rejects(() => directads.setDailyBudget('campaign', { accountId: account, campaignId: id, amount: 50, idempotencyKey: 'k' }), /bloqueou a chave do painel até 04:16/);
  assert.equal(toolCalls(), calls + 1, 'nenhuma chamada durante o bloqueio');
  // O bloqueio sobrevive a um reinício do painel.
  quota.reset();
  assert.equal(quota.status().blocked_until_brt, '04:16');
  // Passada a hora de reabertura, tudo volta sozinho.
  m.state.daLimit = null;
  t.mock.timers.setTime(Date.parse('2026-10-06T07:17:00Z'));
  await directads.setCampaignStatus(account, [id], 'pause');
  assert.equal(store.get('SELECT status FROM da_campaigns WHERE id = ?', id).status, 'PAUSED');
  assert.equal((await sync.runJob('directads')).status, 'ok');
  await directads.setCampaignStatus(account, [id], 'activate');
});

test('recusa por limite no meio da rotina encerra a rodada sem tentar as outras contas', async (t) => {
  const at = Date.parse('2026-10-06T09:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: at });
  // As duas primeiras chamadas (contas e gasto do dia) passam; a recusa vem na primeira leitura de campanhas.
  let n = 0; m.state.onCall = () => { if (++n === 3) m.state.daLimit = LIMIT_TEXT.replace('04:15', '07:30'); };
  const before = toolCalls();
  const r = await sync.runJob('directads');
  m.state.onCall = null; m.state.daLimit = null;
  assert.equal(r.status, 'partial'); assert.match(r.message, /leitura interrompida: O DirectAds bloqueou a chave do painel até 07:31/);
  assert.equal(toolCalls(), before + 3, 'parou na primeira recusa');
  assert.equal((await sync.runJob('directads')).status, 'skipped');
  assert.equal(toolCalls(), before + 3);
});

test('hora de reabertura: lida da mensagem do DirectAds; sem hora legível, espera 15 minutos', () => {
  const now = Date.parse('2026-11-15T23:14:25Z'); // 20:14 em Brasília
  assert.equal(new Date(quota.reopenAt('... Reabre em 15/11/2026 às 21:15 (BRT), daqui a 3600 s.', now)).toISOString(), '2026-11-16T00:16:00.000Z');
  assert.equal(quota.reopenAt('Too many requests', now), now + 15 * 60000);
  assert.equal(quota.reopenAt('Reabre em 14/11/2026 às 21:12 (BRT)', now), now + 15 * 60000, 'hora já passada não vale');
  assert.equal(quota.isLimit(new Error('MCP directads › pause_campaign: {"error":"Chamada não processada: freio de repetição ativo."}')), true);
  assert.equal(quota.isLimit(new Error('Permissão negada: esta API key é somente leitura.')), false);
});
