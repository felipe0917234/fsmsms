'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-outbox-'));
Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PUSH_RETRY_MS: '3600000' });
const store = require('../server/db');
const push = require('../server/push');
const queue = require('../server/push-queue');
const receipt = require('../server/sale-receipt');
const devices = [{ id: 'one', label: 'Primeiro' }, { id: 'two', label: 'Segundo' }];
const msg = { title: 'Venda', body: 'Valor de teste' };
test.beforeEach(async () => {
  await queue.stop();
  store.run('DELETE FROM push_queue'); store.run('DELETE FROM hw_notified'); store.run('DELETE FROM hw_receipts'); store.run('DELETE FROM hw_orders');
  store.setSetting('notify.enabled', true); store.setSetting('notify.kinds', { sale: true });
});
test.after(async () => { await queue.stop(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('queda prolongada persiste, só repete aparelho sem aceite, mantém tag e não duplica fila', async () => {
  let calls = []; let offline = true;
  push.sendDevice = async (id, message) => { calls.push({ id, tag: message.tag }); return id === 'two' && offline ? { ok: false, status: 0 } : { ok: true, status: 201 }; };
  assert.equal(queue.enqueue('sale:1', 'sale', '1', msg, { devices }), true);
  assert.equal(queue.enqueue('sale:1', 'sale', '1', msg, { devices }), false);
  await queue.tick();
  assert.equal(queue.status().counts.accepted, 1); assert.equal(queue.status().counts.pending, 1);
  for (let i = 0; i < 5; i++) { store.run("UPDATE push_deliveries SET next_at=0 WHERE state='pending'"); await queue.tick(); }
  assert.equal(calls.filter(x => x.id === 'one').length, 1);
  assert.equal(queue.status().counts.pending, 1, 'não desiste após 4 tentativas');
  offline = false; store.run("UPDATE push_deliveries SET next_at=0 WHERE state='pending'"); await queue.tick();
  assert.equal(queue.status().counts.accepted, 2); assert.equal(new Set(calls.map(x => x.tag)).size, 1);
  assert.deepEqual(store.get('SELECT sent,failed FROM push_log ORDER BY id DESC LIMIT 1'), { sent: 2, failed: 0 });
});

test('reinício em outro processo recupera envio em andamento sem repetir aceite anterior', async () => {
  queue.enqueue('sale:restart', 'sale', 'restart', msg, { devices });
  store.run("UPDATE push_deliveries SET state='accepted' WHERE device_id='one'");
  store.run("UPDATE push_deliveries SET state='sending',lease_until=0 WHERE device_id='two'");
  const script = `const q=require('./server/push-queue'); const p=require('./server/push'); p.sendDevice=async id=>{if(id!=='two')throw Error('duplicado');return {ok:true,status:201}}; q.stop().then(()=>q.tick()).then(()=>{console.log(JSON.stringify(q.status().counts));require('./server/db').close()});`;
  const child = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', script], { cwd: path.resolve(__dirname, '..'), env: process.env, encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, 0, child.stderr); assert.equal(JSON.parse(child.stdout).accepted, 2);
});

test('recibo, pedido, marcador e fila fazem rollback juntos se persistência falha', () => {
  const original = queue.enqueue;
  queue.enqueue = () => { throw Error('disco indisponível'); };
  const sale = { order_id: 'atomic', commission: 240, status: 'paid', paid_at: new Date().toISOString() };
  assert.throws(() => receipt.receive(sale, 'relay', 'r1'), /disco/);
  for (const table of ['hw_orders', 'hw_receipts', 'hw_notified', 'push_queue']) assert.equal(store.get(`SELECT COUNT(*) n FROM ${table}`).n, 0, table);
  queue.enqueue = original;
  receipt.receive(sale, 'relay', 'r1'); receipt.receive(sale, 'relay', 'r1');
  assert.equal(store.get('SELECT COUNT(*) n FROM hw_orders').n, 1); assert.equal(store.get('SELECT COUNT(*) n FROM push_queue').n, 1);
});

test('cancelamento, erro permanente e prazo esgotado ficam visíveis sem loop de envio', async () => {
  queue.enqueue('sale:stop', 'sale', 'stop', msg, { devices });
  push.sendDevice = async id => id === 'one' ? { ok: false, removed: true, status: 410 } : { ok: false, status: 403 };
  await queue.tick(); assert.equal(queue.status().counts.removed, 1); assert.equal(queue.status().counts.blocked, 1);
  push.sendDevice = async () => { throw Error('não deveria enviar'); };
  await queue.tick();
  queue.enqueue('sale:old', 'sale', 'old', msg, { devices, now: Date.now() - 8 * 86400000 });
  await queue.tick(); assert.equal(queue.status().counts.expired, 2);
});

test('desligar avisos pausa pendências e aparelhos novos não recebem vendas anteriores', async () => {
  queue.enqueue('sale:pause', 'sale', 'pause', msg, { devices: [devices[0]] });
  store.setSetting('notify.enabled', false); let calls = 0;
  push.sendDevice = async () => { calls++; return { ok: true, status: 201 }; };
  await queue.tick(); assert.equal(calls, 0); assert.equal(queue.status().counts.pending, 1);
  store.setSetting('notify.enabled', true); await queue.tick(); assert.equal(calls, 1);
});

test('tipos desligados não bloqueiam vendas habilitadas atrás deles na fila', async () => {
  store.setSetting('notify.kinds', { sale: true, refund: false });
  for (let i = 0; i < 25; i++) queue.enqueue(`refund:${i}`, 'refund', String(i), msg, { devices: [devices[0]], now: Date.now() - 1000 });
  queue.enqueue('sale:enabled', 'sale', 'enabled', msg, { devices: [devices[0]] });
  let calls = 0; push.sendDevice = async () => { calls++; return { ok: true, status: 201 }; };
  await queue.tick(); assert.equal(calls, 1); assert.equal(queue.status().counts.accepted, 1); assert.equal(queue.status().counts.pending, 25);
});
