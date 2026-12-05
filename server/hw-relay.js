'use strict';
const store = require('./db');
const receipt = require('./sale-receipt');
let timer; let running; let stopped = false;
function configuration() {
  const url = store.getSecret('hwhub.relay_url');
  const token = store.getSecret('hwhub.relay_reader');
  if (!url || !token) return null;
  const parsed = new URL(url);
  const test = process.env.HW_RELAY_TEST_ORIGIN;
  if (parsed.href !== 'https://loja-exemplo.com/dtc-relay.php' && !(test && parsed.origin === test)) throw Error('Destino do coletor não permitido.');
  return { url, token };
}
async function request(config, op, body = {}) {
  const response = await fetch(`${config.url}?op=${op}`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw Error(`Coletor respondeu HTTP ${response.status}.`);
  const text = await response.text();
  if (text.length > 2 * 1024 * 1024) throw Error('Resposta do coletor grande demais.');
  const result = JSON.parse(text);
  if (result.ok !== true) throw Error('Coletor não confirmou a operação.');
  return result;
}
async function poll() {
  let config;
  try {
    config = configuration(); if (!config) return;
    const result = await request(config, 'read');
    if (!Array.isArray(result.events) || result.events.length > 50) throw Error('Lote inválido.');
    const ack = [];
    for (const ev of result.events) {
      if (!/^[a-f0-9]{64}$/.test(ev.id) || !ev.input || typeof ev.input !== 'object' || Array.isArray(ev.input)) throw Error('Evento inválido.');
      receipt.receive(ev.input, 'relay', ev.id);
      ack.push(ev.id);
    }
    // Se o ACK falha, o mesmo lote volta; hw_receipts impede processá-lo de novo.
    if (ack.length) await request(config, 'ack', { ids: ack });
    store.snapshot('hwhub.relay_status', { last_ok: new Date().toISOString(), pending: Math.max(0, Number(result.pending || 0) - ack.length), oldest_at: result.oldest_at || null, last_batch: ack.length, error: null });
  } catch (e) {
    const previous = (store.snapshot('hwhub.relay_status') || {}).value || {};
    // Não repassa respostas externas/URLs/chaves para interface ou logs.
    store.snapshot('hwhub.relay_status', { ...previous, last_error_at: new Date().toISOString(), error: 'Falha ao consultar ou confirmar o recebimento reserva. Nova tentativa automática em 15 segundos.' });
  }
}
function tick() {
  if (running) return running;
  running = poll().finally(() => { running = null; if (!stopped) { timer = setTimeout(tick, 15000); timer.unref(); } });
  return running;
}
function start() { stopped = false; clearTimeout(timer); void tick(); }
async function stop() { stopped = true; clearTimeout(timer); if (running) await running; }
function status() {
  const configured = !!store.getSecret('hwhub.relay_url') && !!store.getSecret('hwhub.relay_reader');
  const state = (store.snapshot('hwhub.relay_status') || {}).value || {};
  return { configured, ...state, stale: configured && (!state.last_ok || Date.now() - Date.parse(state.last_ok) > 90000) };
}
module.exports = { tick, start, stop, status };
