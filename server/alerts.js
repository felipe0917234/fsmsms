'use strict';
// Ocultar mantém na aba Alertas; excluir remove das duas telas durante a ocorrência atual.
// Quando o problema se resolve, a preferência é limpa: uma nova ocorrência volta a aparecer.
const store = require('./db');
const metrics = require('./metrics');

let cache = { at: 0, list: null };

function list({ fresh = false } = {}) {
  if (!fresh && cache.list && Date.now() - cache.at < 30000) return cache.list;
  const active = metrics.alerts();
  const ids = new Set(active.map((a) => a.id));
  const dismissed = new Map(store.all('SELECT id, at FROM alert_dismissed').map((r) => [r.id, r.at]));
  for (const id of dismissed.keys()) if (!ids.has(id)) { store.run('DELETE FROM alert_dismissed WHERE id = ?', id); dismissed.delete(id); }
  const deleted = new Set(store.all("SELECT id FROM alert_deleted WHERE source = 'alert'").map((r) => r.id));
  for (const id of deleted) if (!ids.has(id)) { store.run("DELETE FROM alert_deleted WHERE source = 'alert' AND id = ?", id); deleted.delete(id); }
  const out = active.filter((a) => !deleted.has(a.id)).map((a) => ({ ...a, dismissed: dismissed.has(a.id), dismissed_at: dismissed.get(a.id) || null }));
  cache = { at: Date.now(), list: out };
  return out;
}

function dismiss(id) {
  const a = list({ fresh: true }).find((x) => x.id === id);
  if (!a) return false;
  store.run('INSERT OR REPLACE INTO alert_dismissed (id, at, title) VALUES (?, ?, ?)', id, new Date().toISOString(), a.title);
  cache.list = null;
  return true;
}
function dismissAll() { for (const a of list({ fresh: true })) if (!a.dismissed) store.run('INSERT OR REPLACE INTO alert_dismissed (id, at, title) VALUES (?, ?, ?)', a.id, new Date().toISOString(), a.title); cache.list = null; }
function restore(id) { store.run('DELETE FROM alert_dismissed WHERE id = ?', id); cache.list = null; }
function restoreAll() { store.run('DELETE FROM alert_dismissed'); cache.list = null; }

/** A exclusão de um aviso de gatilho não altera o log usado na auditoria, cooldown e reativação. */
function history() {
  store.run("DELETE FROM alert_deleted WHERE source = 'guard' AND NOT EXISTS (SELECT 1 FROM guard_log WHERE CAST(guard_log.id AS TEXT) = alert_deleted.id)");
  return store.all("SELECT g.* FROM guard_log g WHERE NOT EXISTS (SELECT 1 FROM alert_deleted d WHERE d.source = 'guard' AND d.id = CAST(g.id AS TEXT)) ORDER BY g.id DESC LIMIT 6");
}

function remove(id, source = 'alert') {
  if (!['alert', 'guard'].includes(source)) return false;
  const exists = source === 'guard'
    ? /^\d+$/.test(id) && store.get('SELECT id FROM guard_log WHERE CAST(id AS TEXT) = ?', id)
    : list({ fresh: true }).some((a) => a.id === id);
  if (!exists) return false;
  store.tx(() => {
    store.run('INSERT OR REPLACE INTO alert_deleted (source, id, at) VALUES (?, ?, ?)', source, id, new Date().toISOString());
    if (source === 'alert') store.run('DELETE FROM alert_dismissed WHERE id = ?', id);
  });
  cache.list = null;
  return true;
}

/** Quantos alertas ainda aparecem na visão geral (para o número no menu). */
function count() { try { return list().filter((a) => !a.dismissed).length; } catch { return 0; } }

module.exports = { list, dismiss, dismissAll, restore, restoreAll, remove, history, count };
