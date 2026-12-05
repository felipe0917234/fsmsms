'use strict';
const store = require('./db');
const hwhub = require('./integrations/hwhub');
const notify = require('./notify');
const config = require('./config');

// Pedido + deduplicação + saída push são um único commit. A confirmação só sai depois dele.
function receive(input, source, receiptId) {
  const out = store.tx(() => {
    if (receiptId && store.get('SELECT id FROM hw_receipts WHERE id=?', receiptId)) return { ok: true, duplicate: true };
    const ev = hwhub.receive(input, source);
    notify.onEvent(ev, source === 'relay' ? { maxAge: 7 * 86400000 } : {});
    if (receiptId) store.run('INSERT INTO hw_receipts(id,received_at) VALUES (?,?)', receiptId, new Date().toISOString());
    return ev;
  });
  // Venda nova com clique: busca já a campanha no RedTrack (fora da gravação; não atrasa a resposta ao H&W).
  try {
    const o = out && out.order;
    if (o && o.clickid && !out.was_paid && /PAID/.test(o.status || '') && !config.NO_SCHEDULER) require('./live').chase(o.clickid);
  } catch { /* a leitura normal cobre */ }
  return out;
}
module.exports = { receive };
