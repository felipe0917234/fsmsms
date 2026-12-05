'use strict';
// Agenda de liberações do H&W: regra D+5 dias úteis, dias de pagamento seg/qua/sex, extrato + webhook sem contar em dobro.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let store; let payouts; let dir; let server; let base;
const j = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};
const NOW = Date.parse('2026-10-08T22:30:00Z'); // quinta, 19h30 em Brasília

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-payouts-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0' });
  store = require('../server/db');
  payouts = require('../server/payouts');
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const fin = (id, order, paid, release, status = 'PENDING') => ({ id, code: id, category: 'COMMISSION', type: 'IN', status, currency: 'USD', gross: 120, net: 120, fee: 0, order_id: order, created_at: paid, paid_at: paid, release_at: release, canceled_at: '', is_retention: 0, synced_at: '2026-10-07T01:37:30Z' });
  store.upsert('hw_finance', [
    fin('f1', 'u1', '2026-10-06T15:00:00Z', '2026-10-13T15:00:00Z'), fin('f2', 'u2', '2026-10-06T16:00:00Z', '2026-10-13T16:00:00Z'),
    fin('f3', 'u3', '2026-10-01T15:00:00Z', '2026-10-08T15:00:00Z'), // liberou hoje cedo (depois da sincronização)
    fin('f4', 'u4', '2026-10-06T17:00:00Z', '2026-10-13T17:00:00Z'), // pedido reembolsado depois (webhook)
    fin('f5', 'u5', '2026-09-20T15:00:00Z', '2026-09-27T15:00:00Z', 'RELEASED'),
  ]);
  const ord = (id, paid, status = 'PAID', extra = {}) => ({ id, order_number: id.startsWith('ORD') ? id : `N-${id}`, status, type: 'UNIQUE', currency: 'USD', is_test: 0, paid_at: paid, created_at: paid, updated_at: paid, date: paid.slice(0, 10), product: 'P', sku: '', offer_code: '', customer: '', gross: 120, net: 120, fee: 0, commission_type: 'CPA', clickid: '', utm_source: '', utm_campaign: '', utm_content: '', utm_term: '', utm_id: '', synced_at: paid, ...extra });
  store.upsert('hw_orders', [
    ord('u1', '2026-10-06T15:00:00Z'), ord('u4', '2026-10-06T17:00:00Z', 'REFUNDED'),
    ord('ORD-A', '2026-10-07T12:00:00Z'),            // antes da regra nova: D+7 corridos -> 14/10
    ord('ORD-B', '2026-10-08T16:00:00Z'),            // quinta: D+5 dias úteis -> 15/10
    ord('ORD-C', '2026-10-08T17:00:00Z', 'REFUNDED'), // reembolsado: fora
    ord('ORD-T', '2026-10-08T18:00:00Z', 'PAID', { is_test: 1 }),
    ord('ORD-OLD', '2026-09-01T12:00:00Z'),          // antigo sem extrato: fora da janela
  ]);
  store.snapshot('hwhub.last_sync', { at: '2026-10-07T01:37:30Z', source: 'sincronizador' });
  store.snapshot('hwhub.balance', { available: 0, pending_release: 600, pending_retention: 0, withdraw_approved: 0, withdraw_pending: 0 });
});
test.after(async () => { await new Promise((r) => server.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('regra: D+5 dias úteis como no comunicado, fim de semana e feriados', () => {
  const r = { ...payouts.rule(), since: '2026-01-01' }; const hol = payouts.holidaySet(r, [2026]);
  assert.equal(payouts.addBusinessDays('2026-10-05', 5, hol), '2026-10-12', 'vendeu dia 5, libera dia 12');
  assert.equal(payouts.addBusinessDays('2026-10-06', 5, hol), '2026-10-13', 'vendeu dia 6, libera dia 13');
  assert.equal(payouts.addBusinessDays('2026-10-10', 5, hol), '2026-10-16', 'sábado conta a partir de segunda');
  const br = { ...r, br_holidays: true };
  assert.equal(payouts.addBusinessDays('2026-10-05', 5, payouts.holidaySet(br, [2026])), '2026-10-13', '12/10 é feriado nacional');
  assert.equal(payouts.easter(2026), '2026-04-05'); assert.equal(payouts.easter(2027), '2027-03-28');
  assert.equal(payouts.nextPayoutDay('2026-10-13', r, hol), '2026-10-14', 'terça libera, quarta paga');
  assert.equal(payouts.nextPayoutDay('2026-10-12', r, hol), '2026-10-12');
  assert.equal(payouts.nextPayoutDay('2026-10-17', r, hol), '2026-10-19');
  // venda às 23h de Brasília conta no dia de Brasília (02h UTC do dia seguinte)
  assert.equal(payouts.releaseDay('2026-10-09T02:00:00Z', { ...r }), '2026-10-15');
});

test('agenda: extrato + webhook sem duplicar, reembolso fora, saldo e pagamentos previstos', () => {
  const f = payouts.forecast({ now: NOW });
  assert.equal(f.today, '2026-10-08');
  assert.deepEqual(f.schedule.map((x) => [x.date, x.amount, x.count]), [['2026-10-13', 240, 2], ['2026-10-14', 120, 1], ['2026-10-15', 120, 1]]);
  assert.equal(f.available_now_est, 120); assert.equal(f.released_since_sync, 120); assert.equal(f.pending_total, 480);
  assert.deepEqual(f.counts, { extrato: 3, webhook: 2, pending: 4, released_since_sync: 1 });
  const day = (d) => f.days.find((x) => x.date === d);
  assert.equal(day('2026-10-13').available_est, 360); assert.equal(day('2026-10-15').available_est, 600);
  assert.equal(day('2026-10-09').payout_day, true); assert.equal(day('2026-10-10').payout_day, false);
  assert.deepEqual(f.payouts.map((p) => [p.date, p.amount]), [['2026-10-09', 120], ['2026-10-14', 360], ['2026-10-16', 120]]);
  assert.deepEqual(f.next_release, { date: '2026-10-13', amount: 240, count: 2, paid_on: '2026-10-14' });
});

test('API: fluxo de caixa traz a agenda; regra ajustável e validada', async () => {
  const c = await j('GET', '/api/finance/cashflow');
  assert.equal(c.status, 200); assert.equal(c.data.source, 'hwhub'); assert.ok(c.data.forecast.days.length >= 7); assert.equal(c.data.rule.business_days, 5);
  assert.equal((await j('PUT', '/api/settings', { settings: { 'hwhub.release_business_days': 'cinco' } })).status, 400);
  assert.equal((await j('PUT', '/api/settings', { settings: { 'hwhub.payout_weekdays': [] } })).status, 400);
  assert.equal((await j('PUT', '/api/settings', { settings: { 'hwhub.holidays': ['2026-13-40'] } })).status, 400);
  assert.equal((await j('PUT', '/api/settings', { settings: { 'hwhub.release_business_days': 3, 'hwhub.payout_weekdays': [2, 4], 'hwhub.br_holidays': true } })).status, 200);
  const r = payouts.rule(); assert.equal(r.business_days, 3); assert.deepEqual(r.payout_weekdays, [2, 4]); assert.equal(r.br_holidays, true);
  await j('PUT', '/api/settings', { settings: { 'hwhub.release_business_days': 5, 'hwhub.payout_weekdays': [1, 3, 5], 'hwhub.br_holidays': false } });
});
