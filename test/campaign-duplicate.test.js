'use strict';
// Duplicar campanhas pelo DirectAds (duplicate_campaign): cópia pausada, chave de idempotência por cópia,
// prévia de custo extra só aceita com confirmação, fila de espera da Meta e falhas sem repetir o que já foi criado.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
let m, store, server, base, dir, campaign, other, account, dup, seq = 0;
const j = async (method, route, body) => {
  const r = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, data: await r.json() };
};
const req = () => `pedido-teste-${++seq}`;
const calls = () => m.state.args.filter((a) => a.tool === 'duplicate_campaign');
const actions = () => store.all("SELECT * FROM actions_log WHERE kind = 'duplicate' ORDER BY id");

test.before(async () => {
  m = await require('./mock-platforms').start({ world: require('./mock-platforms').buildWorld({ today: '2026-10-14', days: 2 }) });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-duplicate-'));
  Object.assign(process.env, m.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', HOST: '127.0.0.1', PUBLIC_HOST: '' });
  store = require('../server/db'); dup = require('../server/campaign-duplicate');
  campaign = m.state.world.meta[0]; account = campaign.account; other = m.state.world.meta.find((c) => c.id !== campaign.id);
  store.setSecret('directads.api_key', m.daKey);
  for (const c of [campaign, other]) {
    store.upsert('da_accounts', [{ id: c.account.id, fb_id: c.account.fb, name: `Conta ${c.account.id}`, currency: 'USD', listed: 1 }]);
    store.upsert('da_campaigns', [{ id: c.id, account_id: c.account.id, fb_account_id: c.account.fb, name: `Campanha ${c.id}`, currency: 'USD', daily_budget: 100, status: 'ACTIVE', updated_at: new Date().toISOString() }]);
  }
  ({ server } = require('../server/index')); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.beforeEach(() => {
  m.state.daWritable = true; m.state.daLimit = null; m.state.daDuplicate = null; m.state.duplicates = new Map(); m.state.args = []; m.state.calls.length = 0;
  require('../server/integrations/directads').quota.reset({ clear: true });
  store.run("UPDATE da_campaigns SET status = 'ACTIVE', updated_at = ?", new Date().toISOString());
  store.run('DELETE FROM actions_log'); store.run('DELETE FROM meta_account_health');
});
test.after(async () => { await new Promise((r) => server.close(r)); await m.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('duplica uma campanha: uma chamada, cópia completa, id da cópia e registro no histórico', async () => {
  const id = req();
  const r = await j('POST', '/api/actions/campaign-duplicate', { ids: [campaign.id], copies: 1, request_id: id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.summary, { total: 1, created: 1, pending: 0, failed: 0, uncertain: 0, not_sent: 0, needs_confirmation: 0 });
  assert.equal(r.data.rows[0].result, 'created'); assert.match(r.data.rows[0].copy_id, /^99\d+$/);
  const c = calls();
  assert.equal(c.length, 1); assert.equal(c[0].adAccountId, account.id); assert.equal(c[0].campaignId, campaign.id); assert.equal(c[0].deepCopy, true);
  assert.equal(c[0].idempotencyKey, `${id}-${campaign.id}-1`); assert.equal(c[0].confirmExtraCharge, undefined);
  const a = actions();
  assert.equal(a.length, 1); assert.equal(a[0].result, 'ok'); assert.equal(a[0].origin, 'painel'); assert.equal(JSON.parse(a[0].after), r.data.rows[0].copy_id);
  // Não é ação que se desfaz.
  const recent = require('../server/actions').recent(5)[0];
  assert.equal(recent.tipo, 'duplicação'); assert.equal(recent.pode_desfazer, false);
  await assert.rejects(require('../server/actions').undo(a[0].id), /não se desfaz/);
});

test('repetir o mesmo pedido não cria outra cópia nem chama o DirectAds de novo', async () => {
  const id = req();
  const one = await dup.run({ ids: [campaign.id], copies: 2, request_id: id });
  assert.equal(one.summary.created, 2); assert.equal(calls().length, 2);
  assert.notEqual(one.rows[0].copy_id, one.rows[1].copy_id); assert.notEqual(calls()[0].idempotencyKey, calls()[1].idempotencyKey);
  const two = await dup.run({ ids: [campaign.id], copies: 2, request_id: id });
  assert.deepEqual(two.rows.map((r) => r.copy_id), one.rows.map((r) => r.copy_id)); assert.equal(calls().length, 2); assert.equal(actions().length, 2);
  await assert.rejects(dup.run({ ids: [campaign.id], copies: 1, request_id: id }), /já foi usado/);
});

test('várias campanhas: cada uma na própria conta', async () => {
  const r = await dup.run({ ids: [campaign.id, other.id], copies: 1, request_id: req() });
  assert.equal(r.summary.created, 2);
  assert.deepEqual(calls().map((c) => [c.campaignId, c.adAccountId]), [[campaign.id, campaign.account.id], [other.id, other.account.id]]);
});

test('custo extra: sem confirmação nada é criado e o resto não é enviado; com confirmação, cria com outra chave', async () => {
  m.state.daDuplicate = 'quota'; const id = req();
  const first = await dup.run({ ids: [campaign.id], copies: 2, request_id: id });
  assert.equal(first.needs_confirmation, true); assert.equal(first.summary.created, 0); assert.equal(first.rows[0].result, 'needs_confirmation'); assert.match(first.rows[0].message, /custo extra/);
  assert.equal(first.rows[1].result, 'not_sent'); assert.equal(calls().length, 1); assert.equal(m.state.duplicates.size, 0); assert.equal(actions().length, 0);
  // Repetir sem confirmar não insiste.
  await dup.run({ ids: [campaign.id], copies: 2, request_id: id }); assert.equal(calls().length, 1);
  const second = await dup.run({ ids: [campaign.id], copies: 2, request_id: id, confirm_extra: true });
  assert.equal(second.summary.created, 2); assert.equal(second.needs_confirmation, false);
  const sent = calls().slice(1);
  assert.ok(sent.every((c) => c.confirmExtraCharge === true)); assert.deepEqual(sent.map((c) => c.idempotencyKey), [`${id}-${campaign.id}-1-c`, `${id}-${campaign.id}-2-c`]);
  assert.match(actions()[0].reason, /custo extra confirmado/);
});

test('a Meta pede espera: fica na fila do DirectAds, com consulta de andamento', async () => {
  m.state.daDuplicate = 'pending';
  const r = await dup.run({ ids: [campaign.id], copies: 1, request_id: req() });
  assert.equal(r.rows[0].result, 'pending'); assert.equal(r.rows[0].bulk_id, 'bulk-1'); assert.equal(actions()[0].result, 'pending');
  const p = await j('GET', '/api/actions/campaign-duplicate/progress/bulk-1');
  assert.equal(p.status, 200); assert.equal(p.data.status, 'RUNNING'); assert.equal(p.data.total, 1);
});

test('recusa do DirectAds vira falha; a seguinte ainda é tentada; tentar de novo só reenvia a que falhou', async () => {
  const id = req();
  m.state.daDuplicate = 'error';
  const r = await dup.run({ ids: [campaign.id], copies: 1, request_id: id });
  assert.equal(r.rows[0].result, 'failed'); assert.match(r.rows[0].message, /limite de campanhas/); assert.equal(actions()[0].result, 'failed');
  m.state.daDuplicate = null;
  const again = await dup.run({ ids: [campaign.id], copies: 1, request_id: id });
  assert.equal(again.rows[0].result, 'created'); assert.equal(calls().length, 2); assert.equal(calls()[1].idempotencyKey, calls()[0].idempotencyKey);
});

test('sem resposta: fica como incerta, para as demais, e a nova tentativa usa a mesma chave', async () => {
  const id = req(); m.state.daDuplicate = 'down';
  const r = await dup.run({ ids: [campaign.id], copies: 2, request_id: id });
  assert.equal(r.rows[0].result, 'uncertain'); assert.match(r.rows[0].message, /é seguro/); assert.equal(r.rows[1].result, 'not_sent'); assert.equal(actions()[0].result, 'unverified');
  m.state.daDuplicate = null;
  const again = await dup.run({ ids: [campaign.id], copies: 2, request_id: id });
  assert.equal(again.summary.created, 2);
  assert.equal(calls().filter((c) => c.idempotencyKey === `${id}-${campaign.id}-1`).length >= 2, true);
});

test('limite de chamadas do DirectAds: falha com a hora de reabertura e não envia as demais', async () => {
  m.state.daLimit = 'Limite atingido: o limite geral desta chave de API (todas as ferramentas somadas) por dia. Usadas 5000 de 5000; sobram 0.';
  const r = await dup.run({ ids: [campaign.id, other.id], copies: 1, request_id: req() });
  assert.equal(r.rows[0].result, 'failed'); assert.match(r.rows[0].message, /bloqueou a chave/); assert.equal(r.rows[1].result, 'not_sent');
});

test('validações: conta bloqueada, campanha desconhecida, limites e pedido sem identificação', async () => {
  const fb = account.fb.replace(/^act_/, ''); const now = new Date().toISOString();
  store.run("INSERT INTO meta_account_health (account_id, name, account_status, disable_reason, checks, checked_at, attempted_at, changed_at) VALUES (?, 'x', 3, 0, '[]', ?, ?, ?)", fb, now, now, now);
  const r = await dup.run({ ids: [campaign.id], copies: 1, request_id: req() });
  assert.equal(r.rows[0].result, 'blocked'); assert.match(r.rows[0].message, /bloqueada na Meta/); assert.equal(calls().length, 0);
  store.run('DELETE FROM meta_account_health');
  const unknown = await dup.run({ ids: ['123456789'], copies: 1, request_id: req() });
  assert.equal(unknown.rows[0].result, 'blocked'); assert.equal(calls().length, 0);
  await assert.rejects(dup.run({ ids: [campaign.id], copies: 6, request_id: req() }), /1 a 5/);
  await assert.rejects(dup.run({ ids: [campaign.id, other.id, '11111', '22222', '33333', '44444'], copies: 2, request_id: req() }), /Máximo de 10/);
  await assert.rejects(dup.run({ ids: [campaign.id], copies: 1, request_id: 'x' }), /identificação/);
  await assert.rejects(dup.run({ ids: ['abc'], copies: 1, request_id: req() }), /válidas/);
  const noAuth = await j('POST', '/api/actions/campaign-duplicate', { ids: [campaign.id] });
  assert.equal(noAuth.status, 400);
});

test('leitura da resposta: acha o id da cópia em formatos diferentes e não confunde com a origem nem com a conta', () => {
  assert.equal(dup.copyId({ newCampaignId: '120200000000001' }, '120100000000001'), '120200000000001');
  assert.equal(dup.copyId({ campaignId: '120100000000001', copy: { id: '120200000000002' } }, '120100000000001'), '120200000000002');
  assert.equal(dup.copyId({ result: { copied_campaign_id: 120200000000003, ad_account_id: '999999999999' } }, '120100000000001'), '120200000000003');
  assert.equal(dup.copyId({ success: true, campaignId: '120100000000001', adAccountId: '888888888888' }, '120100000000001'), null);
  assert.equal(dup.interpret({ success: true }, '1').result, 'created');
  assert.equal(dup.interpret({ success: false, error: 'x' }, '1').result, 'failed');
});

test('conector: duplicar_campanha usa o mesmo caminho', async () => {
  const tool = require('../server/mcp/server');
  const list = (tool.TOOLS || tool.tools || []);
  if (list.length) assert.ok(list.some((t) => t.name === 'duplicar_campanha'));
  const r = await dup.run({ ids: [campaign.id], copies: 1, request_id: req(), origin: 'mcp' });
  assert.equal(r.summary.created, 1); assert.equal(actions()[0].origin, 'mcp');
});

test('confirmar custo extra sem o DirectAds ter pedido não é repassado', async () => {
  const r = await dup.run({ ids: [campaign.id], copies: 1, request_id: req(), confirm_extra: true });
  assert.equal(r.summary.created, 1); assert.equal(calls()[0].confirmExtraCharge, undefined);
});
