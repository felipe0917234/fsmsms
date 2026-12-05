'use strict';
// Despesas manuais (ferramentas, contas, equipe...) e sua distribuição por dia.
const store = require('./db');
const fx = require('./fx');
const { HttpError, isDate, addDays, lastDayOfMonth, monthOf, numBr, pad } = require('./util');

const RECURRENCES = ['none', 'daily', 'weekly', 'monthly'];

function validate(body, partial = false) {
  const out = {};
  const has = (k) => body[k] !== undefined;
  if (!partial || has('date')) { if (!isDate(body.date)) throw new HttpError(400, 'Data inválida (use AAAA-MM-DD).'); out.date = body.date; }
  if (!partial || has('category')) { const c = String(body.category || '').trim(); if (!c) throw new HttpError(400, 'Informe a categoria.'); out.category = c.slice(0, 60); }
  if (!partial || has('amount')) { const a = numBr(body.amount); if (!Number.isFinite(a) || a <= 0) throw new HttpError(400, 'Valor precisa ser maior que zero.'); out.amount = a; }
  if (!partial || has('currency')) { const c = String(body.currency || 'USD').toUpperCase(); if (!['USD', 'BRL'].includes(c)) throw new HttpError(400, 'Moeda deve ser USD ou BRL.'); out.currency = c; }
  if (!partial || has('recurrence')) { const r = body.recurrence || 'none'; if (!RECURRENCES.includes(r)) throw new HttpError(400, 'Recorrência inválida.'); out.recurrence = r; }
  if (has('description')) out.description = String(body.description || '').slice(0, 200);
  if (has('notes')) out.notes = String(body.notes || '').slice(0, 1000);
  if (has('recur_until')) { if (body.recur_until && !isDate(body.recur_until)) throw new HttpError(400, 'Data final inválida.'); out.recur_until = body.recur_until || null; }
  if (has('spread')) out.spread = body.spread ? 1 : 0;
  if (has('active')) out.active = body.active ? 1 : 0;
  return out;
}

function list({ from, to } = {}) {
  const rows = store.all('SELECT * FROM expenses ORDER BY date DESC, id DESC');
  if (!from || !to) return rows;
  // Só as que têm alguma ocorrência no período.
  return rows.filter((e) => occurrences(e, from, to).length > 0);
}

function create(body) {
  const v = validate(body);
  const now = new Date().toISOString();
  const r = store.run(
    'INSERT INTO expenses (date, category, description, amount, currency, recurrence, recur_until, spread, active, notes, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    v.date, v.category, v.description || '', v.amount, v.currency, v.recurrence, v.recur_until || null, v.spread || 0, v.active ?? 1, v.notes || '', now, now,
  );
  return store.get('SELECT * FROM expenses WHERE id = ?', Number(r.lastInsertRowid));
}

function update(id, body) {
  const cur = store.get('SELECT * FROM expenses WHERE id = ?', id);
  if (!cur) throw new HttpError(404, 'Despesa não encontrada.');
  const v = validate(body, true);
  const next = { ...cur, ...v, updated_at: new Date().toISOString() };
  store.run('UPDATE expenses SET date=?, category=?, description=?, amount=?, currency=?, recurrence=?, recur_until=?, spread=?, active=?, notes=?, updated_at=? WHERE id=?',
    next.date, next.category, next.description, next.amount, next.currency, next.recurrence, next.recur_until, next.spread, next.active, next.notes, next.updated_at, id);
  return store.get('SELECT * FROM expenses WHERE id = ?', id);
}

function remove(id) {
  const r = store.run('DELETE FROM expenses WHERE id = ?', id);
  if (!r.changes) throw new HttpError(404, 'Despesa não encontrada.');
}

const daysIn = (ym) => Number(lastDayOfMonth(ym).slice(8));

/** Ocorrências [{date, amount}] (na moeda original) de uma despesa dentro de [from, to]. */
function occurrences(e, from, to) {
  if (!e.active) return [];
  const out = [];
  const end = e.recur_until && e.recur_until < to ? e.recur_until : to;
  const start = e.date;
  if (e.recurrence === 'none') {
    if (e.spread) {
      const ym = monthOf(start); const per = e.amount / daysIn(ym);
      for (let d = `${ym}-01`; d <= lastDayOfMonth(ym); d = addDays(d, 1)) if (d >= from && d <= to) out.push({ date: d, amount: per });
    } else if (start >= from && start <= to) out.push({ date: start, amount: e.amount });
    return out;
  }
  if (start > end) return out;
  if (e.recurrence === 'daily' || e.recurrence === 'weekly') {
    const step = e.recurrence === 'daily' ? 1 : 7;
    let d = start;
    if (d < from) { const skip = Math.ceil((Date.parse(from) - Date.parse(d)) / 86400000 / step); d = addDays(d, skip * step); }
    for (; d <= end; d = addDays(d, step)) out.push({ date: d, amount: e.amount });
    return out;
  }
  // mensal
  const dom = Number(start.slice(8));
  let [y, m] = start.slice(0, 7).split('-').map(Number);
  for (let guard = 0; guard < 600; guard++) {
    const ym = `${y}-${pad(m)}`;
    if (`${ym}-01` > end) break;
    if (lastDayOfMonth(ym) >= from) {
      if (e.spread) {
        const per = e.amount / daysIn(ym);
        for (let d = `${ym}-01`; d <= lastDayOfMonth(ym); d = addDays(d, 1)) if (d >= from && d <= end && d >= start) out.push({ date: d, amount: per });
      } else {
        const d = `${ym}-${pad(Math.min(dom, daysIn(ym)))}`;
        if (d >= from && d <= end && d >= start) out.push({ date: d, amount: e.amount });
      }
    }
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

/** Mapa data -> { total (USD), byCategory: {cat: USD} } para o período. */
function byDay(from, to) {
  const map = new Map();
  for (const e of store.all('SELECT * FROM expenses WHERE active = 1')) {
    for (const o of occurrences(e, from, to)) {
      const usd = fx.toUsd(o.amount, e.currency, o.date);
      let day = map.get(o.date);
      if (!day) { day = { total: 0, byCategory: {} }; map.set(o.date, day); }
      day.total += usd;
      day.byCategory[e.category] = (day.byCategory[e.category] || 0) + usd;
    }
  }
  return map;
}

module.exports = { list, create, update, remove, occurrences, byDay, RECURRENCES };
