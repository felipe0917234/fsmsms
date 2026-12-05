'use strict';
// O compromisso de envio fica no SQLite antes do HTTP 200 ao produtor.
// Aceite é por aparelho: um retry nunca inclui destinos já confirmados.
const store = require('./db');
const push = require('./push');
const crypto = require('node:crypto');
const WEEK = 7 * 86400000;
const delays = String(process.env.PUSH_RETRY_MS || '3000,15000,60000,300000,900000,3600000').split(',').map(Number).filter(x => Number.isFinite(x) && x >= 0);
let timer; let running = null; let stopped = false;
const activeKinds = () => ['sale', 'upsell', 'renewal', 'refund'].map(kind => (store.getSetting('notify.kinds') || {})[kind] === false ? null : kind);

function enqueue(key, kind, orderId, msg, { now = Date.now(), devices = push.devices() } = {}) {
  return store.tx(() => {
    if (store.get('SELECT key FROM push_queue WHERE key = ?', key)) return false;
    // Uma tag estável também evita cartões duplicados se o provedor aceitou antes de a conexão cair.
    const message = { ...msg, url: '/#/hwhub', tag: `hw-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 24)}` };
    const log = devices.length ? store.run('INSERT INTO push_log(at,kind,title,body,sent,failed) VALUES (?,?,?,?,0,0)', new Date(now).toISOString(), kind, msg.title, msg.body).lastInsertRowid : null;
    store.run('INSERT INTO push_queue(key,kind,order_id,message,created_at,expires_at,log_id) VALUES (?,?,?,?,?,?,?)', key, kind, orderId, JSON.stringify(message), now, now + WEEK, log);
    for (const d of devices) store.run('INSERT INTO push_deliveries(notice_key,device_id,label,next_at) VALUES (?,?,?,?)', key, d.id, d.label || 'Aparelho', now);
    return true;
  });
}

function updateLog(key) {
  store.run(`UPDATE push_log SET sent=(SELECT COUNT(*) FROM push_deliveries WHERE notice_key=? AND state='accepted'),
    failed=(SELECT COUNT(*) FROM push_deliveries WHERE notice_key=? AND state IN ('blocked','expired','removed'))
    WHERE id=(SELECT log_id FROM push_queue WHERE key=?)`, key, key, key);
}

async function drain() {
  const now = Date.now();
  // Uma tentativa interrompida volta à fila depois de vencer a concessão de 60 s.
  store.run("UPDATE push_deliveries SET state='pending',lease_until=0 WHERE state='sending' AND lease_until<=?", now);
  const due = store.all(`SELECT d.*,q.message,q.kind,q.expires_at FROM push_deliveries d JOIN push_queue q ON q.key=d.notice_key
    WHERE d.state='pending' AND d.next_at<=? AND q.kind IN (?,?,?,?) ORDER BY d.next_at,q.created_at LIMIT 20`, now, ...activeKinds());
  await Promise.all(due.map(async d => {
    if (d.expires_at <= now) {
      store.run("UPDATE push_deliveries SET state='expired',last_error='Prazo de 7 dias esgotado.' WHERE notice_key=? AND device_id=?", d.notice_key, d.device_id);
      updateLog(d.notice_key); return;
    }
    // Desligar notificações pausa os envios, inclusive os que estavam aguardando.
    if (!store.getSetting('notify.enabled') || (store.getSetting('notify.kinds') || {})[d.kind] === false) return;
    const claimed = store.run("UPDATE push_deliveries SET state='sending',attempts=attempts+1,lease_until=? WHERE notice_key=? AND device_id=? AND state='pending'", now + 60000, d.notice_key, d.device_id);
    if (!claimed.changes) return;
    const result = await push.sendDevice(d.device_id, JSON.parse(d.message));
    const retry = !result.ok && (result.status === 0 || result.status === 408 || result.status === 429 || result.status >= 500);
    const state = result.ok ? 'accepted' : result.removed ? 'removed' : retry ? 'pending' : 'blocked';
    // Erros HTTP arbitrários não ficam repetindo para sempre; continuam visíveis para correção.
    const delay = delays[Math.min(d.attempts, delays.length - 1)] ?? 3600000;
    store.run(`UPDATE push_deliveries SET state=?,next_at=?,lease_until=0,last_error=?,accepted_at=? WHERE notice_key=? AND device_id=?`,
      state, Date.now() + delay, result.ok ? null : (result.status ? `HTTP ${result.status}` : 'Falha de conexão com o serviço do aparelho.'),
      result.ok ? new Date().toISOString() : null, d.notice_key, d.device_id);
    updateLog(d.notice_key);
  }));
  // Preserva falhas e pendências; remove somente avisos encerrados antigos.
  store.run(`DELETE FROM push_queue WHERE created_at<? AND NOT EXISTS (SELECT 1 FROM push_deliveries d WHERE d.notice_key=push_queue.key AND state NOT IN ('accepted','removed'))`, now - 120 * 86400000);
}

function tick() {
  if (running) return running;
  running = drain().catch(() => { console.error('[push] Fila preservada; nova tentativa no próximo ciclo.'); }).finally(() => {
    running = null;
    if (!stopped) {
      const row = store.get("SELECT MIN(CASE WHEN d.state='sending' THEN d.lease_until ELSE d.next_at END) AS at FROM push_deliveries d JOIN push_queue q ON q.key=d.notice_key WHERE d.state IN ('pending','sending') AND q.kind IN (?,?,?,?)", ...activeKinds());
      wake(row?.at != null && store.getSetting('notify.enabled') ? Math.min(30000, Math.max(250, row.at - Date.now())) : 30000);
    }
  });
  return running;
}
function wake(ms = 0) { if (stopped) return; clearTimeout(timer); timer = setTimeout(() => { timer = null; void tick(); }, ms); timer.unref(); }
function start() { stopped = false; wake(); }
async function stop() { stopped = true; clearTimeout(timer); if (running) await running; }
function status() {
  return {
    counts: Object.fromEntries(store.all('SELECT state,COUNT(*) AS n FROM push_deliveries GROUP BY state').map(r => [r.state, r.n])),
    deliveries: store.all(`SELECT q.order_id,q.created_at,d.label,d.state,d.attempts,d.next_at,d.last_error,d.accepted_at
      FROM push_deliveries d JOIN push_queue q ON q.key=d.notice_key ORDER BY q.created_at DESC,d.device_id LIMIT 40`),
  };
}
module.exports = { enqueue, tick, wake, start, stop, status };
