'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const available = spawnSync('php', ['-r', 'echo extension_loaded("pdo_sqlite") ? "yes" : "no";'], { encoding: 'utf8' }).stdout === 'yes';

test('coletor independente: autenticação, queda da VPS, reinício, confirmação perdida e deduplicação', { skip: !available }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-relay-'));
  const pub = path.join(dir, 'public_html'); const priv = path.join(dir, 'dtc-relay-private');
  fs.mkdirSync(pub); fs.mkdirSync(priv);
  fs.copyFileSync(path.join(__dirname, '../integrations/hw-relay/dtc-relay.php'), path.join(pub, 'dtc-relay.php'));
  const ingress = 'test-ingress-'.padEnd(40, 'a'); const reader = 'test-reader-'.padEnd(40, 'b');
  fs.writeFileSync(path.join(priv, 'config.php'), `<?php return ['ingress_key'=>'${ingress}', 'reader_key'=>'${reader}'];`);
  const listener = net.createServer(); await new Promise(r => listener.listen(0, '127.0.0.1', r));
  const port = listener.address().port; await new Promise(r => listener.close(r));
  const base = `http://127.0.0.1:${port}`; let proc;
  async function start() {
    proc = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', pub], { stdio: 'ignore' });
    for (let i = 0; i < 100; i++) { try { await fetch(base); return; } catch { await new Promise(r => setTimeout(r, 30)); } }
    throw Error('PHP não iniciou');
  }
  async function stop() { if (proc && proc.exitCode === null) { const p = new Promise(r => proc.once('exit', r)); proc.kill(); await p; } }
  const request = (op, body, key = reader) => fetch(`${base}/dtc-relay.php?op=${op}${op === 'receive' ? `&key=${key}` : ''}`, {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
  });
  let store; let client; let queue;
  try {
    await start();
    assert.equal((await request('read', {}, ingress)).status, 403);
    assert.equal((await request('receive', {}, 'wrong')).status, 403);
    assert.equal((await request('receive', {}, ingress)).status, 422);
    assert.equal((await fetch(`${base}/dtc-relay-private/config.php`)).status, 404);
    const input = { order_number: 'relay-order', order_status: 'PAID', order_payout: '240', order_currency: 'USD', order_paid_at: new Date().toISOString(), product_name: 'Oferta', clickid: 'click-a', email: 'not-stored@example.test' };
    assert.equal((await request('receive', input, ingress)).status, 200);
    assert.equal((await request('receive', input, ingress)).status, 200);
    await stop(); await start();
    const backlog = await (await request('read')).json();
    assert.equal(backlog.pending, 1); assert.equal(backlog.events.length, 1); assert.equal(backlog.events[0].input.email, undefined);
    assert.equal((await request('ack', { ids: ['../config.php'] })).status, 400);
    Object.assign(process.env, { DATA_DIR: path.join(dir, 'dashboard'), NO_SCHEDULER: '1', HW_RELAY_TEST_ORIGIN: base });
    store = require('../server/db'); client = require('../server/hw-relay'); queue = require('../server/push-queue');
    await client.stop(); await queue.stop();
    store.setSecret('hwhub.relay_url', `${base}/dtc-relay.php`); store.setSecret('hwhub.relay_reader', reader);
    // A primeira confirmação se perde depois de a dashboard gravar o pedido.
    const realFetch = global.fetch;
    global.fetch = async (url, opts) => String(url).endsWith('?op=ack') ? new Response('{}', { status: 503 }) : realFetch(url, opts);
    try { await client.tick(); } finally { global.fetch = realFetch; }
    assert.ok(client.status().error); assert.equal(store.get('SELECT COUNT(*) n FROM hw_orders').n, 1);
    assert.equal((await (await request('read')).json()).pending, 1);
    await client.tick();
    assert.equal((await (await request('read')).json()).pending, 0); assert.equal(client.status().error, null);
    assert.equal(store.get('SELECT COUNT(*) n FROM hw_orders').n, 1); assert.equal(store.get('SELECT COUNT(*) n FROM hw_events').n, 1);
    assert.equal(store.get('SELECT COUNT(*) n FROM push_queue').n, 1);
    // Reenvio de evento já confirmado não ressuscita o payload nem a venda.
    await request('receive', input, ingress); assert.equal((await (await request('read')).json()).pending, 0);
    assert.equal((await request('receive', { ...input, order_number: 'x', product_name: 'a'.repeat(33000) }, ingress)).status, 413);
  } finally { if (client) await client.stop(); if (queue) await queue.stop(); if (store) store.close(); await stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});
