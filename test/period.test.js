'use strict';
// Regras do seletor de período: atalhos no dia do painel, período anterior e limites. Sem tela e sem banco.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../public/js/period.js');
const byId = (list) => Object.fromEntries(list.map((p) => [p.id, [p.from, p.to]]));

test('atalhos: os que já existiam continuam com as mesmas datas (incluindo hoje)', async () => {
  const { presetRanges } = await load();
  const r = byId(presetRanges('2026-11-13', '2026-09-30')); // sexta-feira
  assert.deepEqual(r.today, ['2026-11-13', '2026-11-13']);
  assert.deepEqual(r.yesterday, ['2026-11-12', '2026-11-12']);
  assert.deepEqual(r['7d'], ['2026-11-07', '2026-11-13']);
  assert.deepEqual(r['14d'], ['2026-10-31', '2026-11-13']);
  assert.deepEqual(r['30d'], ['2026-10-15', '2026-11-13']);
  assert.deepEqual(r.month, ['2026-11-01', '2026-11-13']);
  assert.deepEqual(r.lastmonth, ['2026-10-01', '2026-10-31']);
});

test('atalhos novos: hoje e ontem, 28 dias, semanas de domingo a sábado e máximo', async () => {
  const { presetRanges } = await load();
  const r = byId(presetRanges('2026-11-13', '2026-09-30'));
  assert.deepEqual(r['2d'], ['2026-11-12', '2026-11-13']);
  assert.deepEqual(r['28d'], ['2026-10-17', '2026-11-13']);
  assert.deepEqual(r.week, ['2026-11-08', '2026-11-13']); // domingo 08/11
  assert.deepEqual(r.lastweek, ['2026-11-01', '2026-11-07']);
  assert.deepEqual(r.max, ['2026-09-30', '2026-11-13']);
  // No domingo, "esta semana" é só o próprio dia e a semana passada termina no sábado.
  const sun = byId(presetRanges('2026-11-08', null));
  assert.deepEqual(sun.week, ['2026-11-08', '2026-11-08']);
  assert.deepEqual(sun.lastweek, ['2026-11-01', '2026-11-07']);
});

test('viradas de mês e de ano, e fevereiro bissexto', async () => {
  const { presetRanges } = await load();
  const jan = byId(presetRanges('2027-01-01', null));
  assert.deepEqual(jan.lastmonth, ['2026-12-01', '2026-12-31']);
  assert.deepEqual(jan['7d'], ['2026-12-26', '2027-01-01']);
  assert.deepEqual(jan.month, ['2027-01-01', '2027-01-01']);
  const mar = byId(presetRanges('2028-03-01', null));
  assert.deepEqual(mar.lastmonth, ['2028-02-01', '2028-02-29']);
  assert.deepEqual(mar.yesterday, ['2028-02-29', '2028-02-29']);
});

test('máximo: sem dados fica em hoje, e nunca passa do limite que o servidor aceita', async () => {
  const { presetRanges, daysBetween, MAX_SPAN_DAYS } = await load();
  assert.deepEqual(byId(presetRanges('2026-11-13', null)).max, ['2026-11-13', '2026-11-13']);
  assert.deepEqual(byId(presetRanges('2026-11-13', '2026-12-01')).max, ['2026-11-13', '2026-11-13']); // data futura não vale
  const [from, to] = byId(presetRanges('2026-11-13', '2020-01-01')).max;
  assert.equal(to, '2026-11-13');
  assert.equal(daysBetween(from, to), MAX_SPAN_DAYS);
});

test('período anterior: mesmo tamanho, terminando na véspera', async () => {
  const { previousRange, daysBetween } = await load();
  assert.deepEqual(previousRange('2026-11-07', '2026-11-13'), { from: '2026-10-31', to: '2026-11-06' });
  assert.deepEqual(previousRange('2026-11-13', '2026-11-13'), { from: '2026-11-12', to: '2026-11-12' });
  assert.deepEqual(previousRange('2026-11-01', '2026-11-30'), { from: '2026-10-02', to: '2026-10-31' });
  assert.deepEqual(previousRange('2028-03-01', '2028-03-01'), { from: '2028-02-29', to: '2028-02-29' });
  assert.equal(daysBetween('2026-10-31', '2026-11-06'), 6);
  assert.equal(daysBetween('2026-11-13', '2026-11-13'), 0);
});

test('comparação: desligada, período anterior ou outro período', async () => {
  const { comparisonOf } = await load();
  assert.equal(comparisonOf(null, '2026-11-07', '2026-11-13'), null);
  assert.equal(comparisonOf({ mode: 'previous' }, null, null), null);
  assert.deepEqual(comparisonOf({ mode: 'previous' }, '2026-11-07', '2026-11-13'), { mode: 'previous', from: '2026-10-31', to: '2026-11-06' });
  assert.deepEqual(comparisonOf({ mode: 'custom', from: '2026-10-01', to: '2026-10-07' }, '2026-11-07', '2026-11-13'), { mode: 'custom', from: '2026-10-01', to: '2026-10-07' });
  // Datas guardadas incompletas ou invertidas: volta para o período anterior em vez de consultar um intervalo inválido.
  assert.deepEqual(comparisonOf({ mode: 'custom', from: '2026-10-07', to: '2026-10-01' }, '2026-11-13', '2026-11-13'), { mode: 'previous', from: '2026-11-12', to: '2026-11-12' });
  assert.deepEqual(comparisonOf({ mode: 'custom' }, '2026-11-13', '2026-11-13'), { mode: 'previous', from: '2026-11-12', to: '2026-11-12' });
});
