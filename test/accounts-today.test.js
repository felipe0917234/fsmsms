'use strict';
// Hoje nas contas: mudanças de status do dia (desabilitada, pagamento, liberada) e anúncios rejeitados no dia, por
// campanha, com a hora da detecção; primeira leitura não conta como mudança; conta histórica e dias antigos ficam fora.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');

let dir; let store; let today;
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();

test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-accounts-today-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0' });
  store = require('../server/db'); today = require('../server/accounts-today');
  const now = new Date().toISOString();
  for (const [id, fb, name] of [['a1', 'act_101', 'CA01'], ['a2', 'act_102', 'CA02'], ['a3', 'act_103', 'CA03'], ['a4', 'act_104', 'Antiga-CA09']])
    store.upsert('da_accounts', [{ id, fb_id: fb, name, listed: 1, archived: 0, status: 'ACTIVE', payment_state: 'PRESENT', timezone: 'America/Los_Angeles', currency: 'USD', updated_at: now, last_sync_at: now }]);
  require('../server/account-scope').set('meta:104', 'historical', { origin: 'teste' });
  store.run("INSERT INTO meta_account_funding(account_id,display,informed,business_id,business_name,created_time,checked_at,seen_at) VALUES('101','',0,'9','Elisa Montes','',?,?)", now, now);
  const hist = (acc, name, at, kind, status, reason) => store.run('INSERT INTO meta_account_health_history(account_id,name,observed_at,kind,account_status,disable_reason,checks) VALUES(?,?,?,?,?,?,?)', acc, name, at, kind, status, reason, '[]');
  hist('101', 'nome antigo', ago(60 * 24 * 5), 'initial', 1, 0); hist('101', 'nome antigo', ago(1), 'change', 2, 1);        // caiu agora
  hist('102', 'CA02', ago(60 * 24 * 5), 'initial', 2, 1); hist('102', 'CA02', ago(2), 'change', 1, 0);                     // foi liberada
  hist('103', 'CA03', ago(3), 'initial', 2, 1);                                                                        // primeira leitura: não é mudança
  hist('104', 'Antiga-CA09', ago(60 * 24 * 5), 'initial', 1, 0); hist('104', 'Antiga-CA09', ago(1), 'change', 2, 1);      // histórica: fora
  hist('103', 'CA03', ago(60 * 24 * 4), 'change', 3, 0);                                                                // pagamento, há 4 dias
  const ad = (id, acc, camp, at, reason) => store.run("INSERT INTO meta_ad_review(ad_id,account_id,campaign_id,adset_id,name,status,domain,reasons,reason_text,issues,updated_time,rejected_at,checked_at) VALUES(?,?,?,'s',?,'DISAPPROVED','exemplo.com',?,'texto da política','[]',?,?,?)",
    id, acc, camp, `AD${id}`, JSON.stringify([reason]), at, at, now);
  ad('1', '101', 'c1', ago(3), 'Spam'); ad('2', '101', 'c1', ago(1), 'Spam'); ad('3', '102', 'c2', ago(2), 'Práticas inaceitáveis'); ad('4', '102', 'c2', ago(60 * 24 * 4), 'Spam'); ad('5', '104', 'c9', ago(1), 'Spam');
  store.upsert('da_campaigns', [{ id: 'c1', account_id: 'a1', name: '[PrimeHoney][USA]CA01', status: 'ACTIVE', updated_at: now }]);
});
test.after(() => { try { store.close(); } catch { /* já fechado */ } fs.rmSync(dir, { recursive: true, force: true }); });

test('hoje: conta que caiu, conta liberada e rejeições por campanha, da mais recente para a mais antiga', () => {
  const f = today.feed({ days: 1 });
  // os registros de poucos minutos atrás podem cair no "ontem" do painel logo depois da meia-noite: o teste usa 2 dias nesse caso
  const g = f.events.length ? f : today.feed({ days: 2 });
  assert.deepEqual(g.summary, { disabled: 1, payment: 0, restored: 1, ads_rejected: 3, ads_campaigns: 2, ads_accounts: 2 });
  const down = g.events.find((e) => e.kind === 'account' && e.type === 'disabled');
  assert.equal(down.account, 'CA01'); assert.equal(down.bm, 'Elisa Montes'); assert.equal(down.before, 'Ativa'); // nome atual da conta, não o da época
  assert.equal(g.events.find((e) => e.type === 'restored').account, 'CA02');
  const c1 = g.events.find((e) => e.kind === 'ads' && e.campaign_id === 'c1');
  assert.equal(c1.count, 2); assert.equal(c1.campaign, '[PrimeHoney][USA]CA01'); assert.equal(c1.reason, 'Spam'); assert.equal(c1.domain, 'exemplo.com'); assert.ok(c1.first < c1.at);
  assert.ok(!g.events.some((e) => e.account === 'Antiga-CA09')); // histórica fica de fora
  assert.ok(!g.events.some((e) => e.account === 'CA03'));        // primeira leitura não é mudança
  assert.deepEqual(g.events.map((e) => e.at), [...g.events.map((e) => e.at)].sort().reverse());
});

test('7 dias inclui o que aconteceu antes; período inválido vira hoje', () => {
  const w = today.feed({ days: 7 });
  assert.equal(w.summary.payment, 1); assert.equal(w.summary.ads_rejected, 4);
  assert.equal(today.feed({ days: 99 }).days, 1);
});
