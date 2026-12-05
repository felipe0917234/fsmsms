'use strict';
// Gerenciador: campanhas ativas por conta e filtros por conta (várias) e por tipo de lance.
const { test, before, after } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
let db, metrics, dir;
const DAY = '2026-11-05', now = () => new Date().toISOString();

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-accfilter-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1' });
  db = require('../server/db'); metrics = require('../server/metrics');
  db.run("INSERT INTO rt_entities(kind,id,title,extra) VALUES('source','meta','Meta','{\"alias\":\"facebook\"}')");
  for (const [id, fb, name] of [['a1', 'act_101', 'CA01'], ['a2', 'act_102', 'CA02'], ['a3', 'act_103', 'CA10']]) db.run('INSERT INTO da_accounts(id,fb_id,name,listed) VALUES(?,?,?,1)', id, fb, name);
  const camp = (id, acc, name, status, strategy, cost) => {
    db.run('INSERT INTO da_campaigns(id,account_id,name,status,bid_strategy,updated_at) VALUES(?,?,?,?,?,?)', id, acc, name, status, strategy, now());
    db.run("INSERT INTO rt_daily(date,campaign_id,offer_id,source_id,rt_campaign_id,clicks,cost) VALUES(?,'rt','offer','meta',?,10,?)", DAY, id, cost);
  };
  camp('9001', 'a1', '[Prod][USA][1-10-1][BIDCAP][01/11]CA01', 'ACTIVE', 'LOWEST_COST_WITH_BID_CAP', 10);
  camp('9002', 'a1', '[Prod][USA][1-10-1][COSTCAP][01/11]CA01', 'ACTIVE', 'COST_CAP', 20);
  camp('9003', 'a1', '[Prod][USA][1-10-1][BIDCAP][02/11]CA01', 'PAUSED', 'LOWEST_COST_WITH_BID_CAP', 30);
  // nome diz Cost Cap, mas na Meta a estratégia foi trocada para Bid Cap: vale a Meta
  camp('9004', 'a2', '[Prod][USA][1-10-1][COSTCAP][01/11]CA02', 'ACTIVE', 'LOWEST_COST_WITH_BID_CAP', 40);
  // sem estratégia lida: vale a etiqueta do nome
  camp('9005', 'a3', '[Prod][USA][1-10-1][COSTCAP][01/11]CA10', 'ACTIVE', '', 50);
  camp('9006', 'a3', '[Prod][USA][1-10-1][CBO][01/11]CA10', 'ACTIVE', 'LOWEST_COST_WITHOUT_CAP', 60);
});
after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('tipo de lance: Meta primeiro, nome como reserva', () => {
  assert.equal(metrics.bidKind('LOWEST_COST_WITH_BID_CAP', 'COSTCAP'), 'bidcap');
  assert.equal(metrics.bidKind('COST_CAP', 'BIDCAP'), 'costcap');
  assert.equal(metrics.bidKind('LOWEST_COST_WITHOUT_CAP', 'BIDCAP'), 'other');
  assert.equal(metrics.bidKind('', 'BIDCAP180'), 'bidcap');
  assert.equal(metrics.bidKind('', 'COST CAP'), 'costcap');
  assert.equal(metrics.bidKind('', 'CC'), 'costcap');
  assert.equal(metrics.bidKind('', '(não identificada)'), 'other');
});

test('campanhas ativas por conta, com a divisão por tipo de lance', () => {
  const r = metrics.activeByAccount();
  assert.deepEqual(r.accounts.map((a) => a.account), ['CA01', 'CA02', 'CA10'], 'ordem numérica; pausada não cria conta');
  const lean = ({ campaigns, ...a }) => a;
  assert.equal(r.accounts[0].campaigns.length, 2);
  assert.deepEqual(lean(r.accounts[0]), { account: 'CA01', active: 2, bidcap: 1, costcap: 1, other: 0 });
  assert.deepEqual(lean(r.accounts[1]), { account: 'CA02', active: 1, bidcap: 1, costcap: 0, other: 0 });
  assert.deepEqual(lean(r.accounts[2]), { account: 'CA10', active: 2, bidcap: 0, costcap: 1, other: 1 });
  assert.deepEqual(r.total, { active: 5, bidcap: 2, costcap: 2, other: 1 });
});

test('filtros por várias contas e por tipo de lance, sozinhos e juntos', () => {
  const b = (filters) => metrics.breakdown({ from: DAY, to: DAY, dim: 'meta_campaign', filters });
  const ids = (x) => x.rows.map((r) => String(r.rt_campaign_id)).sort();
  assert.equal(b({}).rows.length, 6);
  assert.deepEqual(ids(b({ accounts: 'CA01' })), ['9001', '9002', '9003']);
  assert.deepEqual(ids(b({ accounts: 'CA01|CA10' })), ['9001', '9002', '9003', '9005', '9006']);
  assert.deepEqual(ids(b({ bid_kind: 'bidcap' })), ['9001', '9003', '9004']);
  assert.deepEqual(ids(b({ bid_kind: 'costcap' })), ['9002', '9005']);
  assert.deepEqual(ids(b({ accounts: 'CA01|CA02', bid_kind: 'bidcap' })), ['9001', '9003', '9004']);
  assert.deepEqual(ids(b({ accounts: 'CA10', bid_kind: 'bidcap' })), []);
  assert.equal(b({ bid_kind: 'costcap' }).total.spend, 70, 'o total acompanha o filtro');
  // nas outras abas o filtro de campanha continua valendo
  const acc = metrics.breakdown({ from: DAY, to: DAY, dim: 'account', filters: { bid_kind: 'bidcap' } });
  assert.deepEqual(acc.rows.map((r) => r.label).sort(), ['CA01', 'CA02']);
});
