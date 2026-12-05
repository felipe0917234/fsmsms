'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { freshness } = require('../server/hw-freshness');
const now = Date.parse('2026-10-13T12:00:00Z');
test('extrato: idade usa importação financeira e saldo; ausente, antigo, recente e data inválida', () => {
  const status = (at) => freshness({ lastSync: { at }, balanceAt: at, now });
  assert.equal(status(undefined).status, 'missing');
  assert.equal(status('invalid').status, 'missing');
  assert.equal(status('2026-10-14T00:00:00Z').status, 'missing');
  assert.equal(status('2026-10-13T11:00:00Z').status, 'fresh');
  assert.equal(status('2026-10-12T12:00:00Z').status, 'stale');
  const s = freshness({ lastSync: { at: '2026-10-13T11:00:00Z' }, balanceAt: '2026-10-06T12:00:00Z', now });
  assert.equal(s.status, 'stale'); assert.equal(s.age_hours, 168);
});

test('extrato: importação parcial e webhook não tornam o financeiro antigo recente', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-hw-fresh-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1' });
  const store = require('../server/db'); const hw = require('../server/integrations/hwhub');
  try {
    store.snapshot('hwhub.last_sync', { at: '2026-10-06T12:00:00Z' });
    store.snapshot('hwhub.balance', { available: 10 });
    store.run("UPDATE snapshots SET updated_at='2026-10-06T12:00:00Z' WHERE key='hwhub.balance'");
    hw.ingest({ orders: [] });
    assert.equal(hw.financeStatus().status, 'stale');
    hw.ingest({ balance: { balance: { available: 1500 } } });
    assert.equal(hw.financeStatus().status, 'stale', 'só saldo não atualiza extrato');
    hw.receive({ event: 'CART_ABANDONED' });
    assert.equal(hw.financeStatus().status, 'stale');
    hw.ingest({ orders: [], finances: [], balance: { balance: { available: 0 } } });
    assert.equal(hw.financeStatus().status, 'fresh', 'extrato vazio e saldo zero são válidos');
    const at = hw.financeStatus().last_import_at;
    hw.ingest({ orders: [] });
    assert.equal(hw.financeStatus().last_import_at, at);
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
