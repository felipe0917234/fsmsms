'use strict';

const { createHash } = require('node:crypto');
const store = require('./db');
const meta = require('./integrations/meta');
const { knownAccounts } = require('./integrations/meta-spend');
const { HttpError, dateInTz, zonedToUtc, addDays, isDate, diffDays } = require('./util');
const panelTz = require('./timezone');

const kinds = new Map(Object.entries({
  ad_account_billing_charge: 'charge', ad_account_billing_charge_failed: 'failed',
  ad_account_billing_decline: 'declined', ad_account_billing_refund: 'refund',
  ad_account_billing_chargeback: 'chargeback', ad_account_billing_chargeback_reversal: 'reversal',
}));
const sec = d => Math.floor(d.getTime() / 1000);
const day = 86400;
const clock = () => sec(new Date());
const accessErrors = new Set([10, 100, 190, 200, 294, 803]);
const preferred = new Map();

function range(params, now = clock()) {
  const tz = panelTz.current(), today = dateInTz(new Date(now * 1000), tz);
  const from = params.from ?? addDays(today, -29), to = params.to ?? today;
  if (!isDate(from) || !isDate(to) || from > to || to > today || diffDays(from, to) > 365)
    throw new HttpError(400, 'Escolha um período de até 366 dias, até hoje.');
  return { from, to, tz, start: sec(zonedToUtc(from, 0, tz)), end: sec(zonedToUtc(addDays(to, 1), 0, tz)) };
}

function periods(start, end) {
  const d = new Date(start * 1000);
  d.setUTCDate(1); d.setUTCHours(0, 0, 0, 0);
  const out = [];
  while (sec(d) < end) {
    const start = sec(d);
    d.setUTCMonth(d.getUTCMonth() + 1);
    out.push({ start, end: sec(d) });
  }
  return out;
}
function queue(params = {}, now = clock()) {
  const r = range(params, now);
  for (const p of periods(r.start, Math.min(now + 1, r.end)))
    store.run('INSERT OR IGNORE INTO meta_billing_periods VALUES (?,?)', p.start, p.end);
}

function record(row) {
  const kind = kinds.get(row?.event_type);
  if (!kind) return null;
  const at = Date.parse(row.event_time) / 1000;
  if (!Number.isFinite(at)) throw new Error('Evento de faturamento sem horário válido.');
  let extra = row.extra_data;
  if (typeof extra === 'string') {
    try { extra = JSON.parse(extra, (k,v,ctx) => k === 'transaction_id' && typeof v === 'number' ? ctx.source : v); }
    catch { extra = null; }
  }
  const rawRef = extra?.transaction_id;
  const ref = (typeof rawRef === 'string' || Number.isSafeInteger(rawRef)) && /^[a-zA-Z0-9_-]{1,120}$/.test(rawRef) ? String(rawRef) : null;
  const currency = /^[A-Z]{3}$/.test(extra?.currency) ? extra.currency : null;
  const value = extra?.new_value;
  const minor = extra?.type === 'payment_amount' && currency && /^-?\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
  const fallback = () => createHash('sha256').update(JSON.stringify([at, currency, minor, extra?.action ?? null, row.object_id ?? null, row.extra_data ?? null])).digest('hex');
  return { key: kind + ':' + (ref || 'no-ref:' + fallback()), at: Math.floor(at), kind, ref, currency, minor };
}

function nextPage(r) {
  if (!Array.isArray(r?.data)) throw new Error('A Meta não devolveu a lista de atividades.');
  if (!r.paging?.next) return null;
  const after = r.paging.cursors?.after;
  if (typeof after !== 'string' || !after || after.length > 8192 || /https?:\/\//i.test(after)) throw new Error('Paginação indisponível.');
  return after;
}
async function discover(tokens, now) {
  const snapshot = store.snapshot('meta_billing.discovery')?.value;
  if (snapshot && now - snapshot.at < (snapshot.complete ? 21600 : 600)) return snapshot;
  let complete = true;
  for (const token of tokens) {
    const seen = new Set();
    let after = null;
    try {
      do {
        const r = await meta.graph('GET','me/adaccounts',{ token, params: { fields: 'account_id,name', limit: 200, ...(after && {after}) } });
        after = nextPage(r);
        for (const a of r.data) {
          if (!/^\d+$/.test(a.account_id)) continue;
          store.run('INSERT OR IGNORE INTO meta_billing_accounts(account_id,name) VALUES (?,?)',String(a.account_id),a.name || String(a.account_id));
        }
        if (seen.has(after) || seen.size > 100) throw new Error('Paginação repetida.');
        seen.add(after);
      } while (after);
    } catch { complete = false; }
  }
  const result = { at:now, complete };
  store.snapshot('meta_billing.discovery', result);
  return result;
}

async function syncWindow(w, now, tokens) {
  const until = w.query_end || Math.min(w.end, now);
  const since = Math.max(w.start, (w.covered || w.start) - day);
  let after = w.cursor;
  const seen = new Set();
  let inserted = 0;
  for (let page = 0; page < 12; page++) {
    let response;
    const hint = preferred.get(w.account_id);
    const list = tokens.includes(hint) ? [hint, ...tokens.filter(t => t !== hint)] : tokens;
    for (const [i, token] of list.entries()) {
      try {
        response = await meta.graph('GET', 'act_' + w.account_id + '/activities', { token, params: {
          fields:'event_type,event_time,extra_data,object_id', add_children:false, since, until, limit:250, ...(after && {after}),
        } });
        preferred.set(w.account_id, token);
        break;
      } catch (e) {
        if (after && e.code === 100 && i === list.length - 1) {
          store.run('UPDATE meta_billing_windows SET cursor=NULL WHERE account_id=? AND start=?',w.account_id,w.start);
          throw new Error('Cursor expirado.');
        }
        if (i === list.length - 1 || !accessErrors.has(e.code)) throw e;
      }
    }
    const next = nextPage(response);
    if (next && (after === next || seen.has(next))) throw new Error('Paginação repetida.');
    seen.add(next);
    store.tx(() => {
      for (const item of response.data) {
        const e = record(item);
        if (!e || e.at < since || e.at > until) continue;
        inserted += Number(store.run(`INSERT OR IGNORE INTO meta_billing_events
          (account_id,event_key,at,kind,reference,currency,minor) VALUES (?,?,?,?,?,?,?)`,
          w.account_id,e.key,e.at,e.kind,e.ref,e.currency,e.minor).changes);
      }
      store.run(`UPDATE meta_billing_windows SET covered=?,query_end=?,cursor=? WHERE account_id=? AND start=?`,
        next ? w.covered : until, next ? until : null, next, w.account_id,w.start);
    });
    if (!next) break;
    after = next;
  }
  return inserted;
}

async function sync(now = clock()) {
  const tokens = meta.tokens();
  if (!tokens.length) return { skipped:true, message:'Conecte a API da Meta.' };
  queue({}, now);
  const discovery = await discover(tokens, now);
  for (const a of knownAccounts()) store.run(`INSERT INTO meta_billing_accounts(account_id,name) VALUES (?,?)
    ON CONFLICT(account_id) DO UPDATE SET name=excluded.name`,a.fb_id,a.name || a.fb_id);
  store.run(`INSERT OR IGNORE INTO meta_billing_windows(account_id,start,end)
    SELECT account_id,start,end FROM meta_billing_accounts CROSS JOIN meta_billing_periods`);
  const accounts = store.all('SELECT account_id FROM meta_billing_accounts WHERE IFNULL(retry_at,0)<=?', now);
  let rows = 0, failed = 0;
  async function worker() {
    while (accounts.length) {
      const { account_id } = accounts.pop();
      const windows = store.all(`SELECT * FROM meta_billing_windows WHERE account_id=? AND start<=? AND
        (covered IS NULL OR covered<MIN(end,?)) ORDER BY start DESC LIMIT 3`, account_id,now,now);
      if (!windows.length) continue;
      try {
        for (const w of windows) rows += await syncWindow(w,now,tokens);
        store.run("UPDATE meta_billing_accounts SET access='ok',last_attempt=?,retry_at=NULL WHERE account_id=?",now,account_id);
      } catch (e) {
        const denied = accessErrors.has(e.code);
        store.run('UPDATE meta_billing_accounts SET access=?,last_attempt=?,retry_at=? WHERE account_id=?',
          denied ? 'denied' : 'error', now, now + (denied ? 3600 : 600), account_id);
        failed++;
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return { rows, partial:!!failed || !discovery.complete, message:`${rows} novo(s) lançamento(s) · ${failed} conta(s) com falha nesta rodada` };
}

function list(params = {}, now = clock()) {
  const r = range(params, now), account = String(params.account || '');
  if (account && !/^\d{1,32}$/.test(account)) throw new HttpError(400,'Conta inválida.');
  const args = [r.start,r.end];
  let where = 'at>=? AND at<?';
  if (account) { where += ' AND account_id=?'; args.push(account); }
  const count = store.get('SELECT COUNT(*) AS n FROM meta_billing_events WHERE '+where,...args).n;
  const totals = store.all(`SELECT currency, COUNT(*) AS charges, COUNT(minor) AS valued, SUM(minor) AS minor
    FROM meta_billing_events WHERE ${where} AND kind='charge' GROUP BY currency ORDER BY currency`, ...args)
    .map(t => ({currency:t.currency, charges:t.charges, valued:t.valued,
      amount:t.currency === 'USD' && t.minor != null ? t.minor/100 : null}));
  if (params.before) {
    const m = /^(\d{1,12}):(\d{1,16})$/.exec(params.before);
    if (!m || !Number.isSafeInteger(Number(m[2]))) throw new HttpError(400,'Página inválida.');
    where += ' AND (at,id)<(?,?)'; args.push(Number(m[1]),Number(m[2]));
  }
  const events = store.all('SELECT id,account_id,at,kind,reference,currency,minor FROM meta_billing_events WHERE '+where+' ORDER BY at DESC,id DESC LIMIT 51', ...args);
  const hasMore = events.length > 50;
  if (hasMore) events.pop();
  const last = events.at(-1);
  const accounts = store.all('SELECT account_id,name,access,last_attempt FROM meta_billing_accounts ORDER BY name COLLATE NOCASE,account_id');
  const windows = store.all('SELECT account_id,start,covered FROM meta_billing_windows WHERE end>? AND start<?',r.start,r.end);
  const covered = new Map(windows.map(w=>[w.account_id+':'+w.start,w.covered]));
  const parts = periods(r.start,Math.min(now + 1,r.end));
  for (const a of accounts) a.complete = a.access === 'ok' && parts.every(p => {
    const through = covered.get(a.account_id+':'+p.start);
    return through != null && through >= Math.min(p.end,r.end,now - 1200);
  });
  return {from:r.from,to:r.to,timezone:r.tz,configured:meta.configured(),accounts,count,totals,
    discovery:store.snapshot('meta_billing.discovery')?.value || null,
    events:events.map(e=>({id:e.id,account_id:e.account_id,at:new Date(e.at*1000).toISOString(),kind:e.kind,
      reference:e.reference,currency:e.currency,amount:e.minor != null && e.currency === 'USD' ? e.minor/100 : null})),
    next:hasMore ? last.at+':'+last.id : null };
}

function latestCharges() {
  const rows = store.all(`SELECT a.account_id,e.at,e.minor,e.currency FROM meta_billing_accounts a
    JOIN meta_billing_events e ON e.id=(SELECT id FROM meta_billing_events
      WHERE account_id=a.account_id AND kind='charge' ORDER BY at DESC,id DESC LIMIT 1)`);
  return new Map(rows.map(e=>[e.account_id,{at:new Date(e.at*1000).toISOString(),currency:e.currency,
    amount:e.minor!=null && e.currency==='USD' ? e.minor/100 : null}]));
}

module.exports = { sync, queue, list, latestCharges };
