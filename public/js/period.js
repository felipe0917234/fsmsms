// Regras de período, sem nada de tela: atalhos do seletor, período anterior e limites. Fica separado para ser testado direto.
import { addDays } from './format.js';

/** Limite do servidor para um período (diferença entre a primeira e a última data). */
export const MAX_SPAN_DAYS = 800;
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
/** Período anterior de mesmo tamanho, terminando na véspera do início. */
export const previousRange = (from, to) => { const n = daysBetween(from, to) + 1; return { from: addDays(from, -n), to: addDays(from, -1) }; };
/** Semana de domingo a sábado, como no calendário do painel. */
export const weekStart = (t) => addDays(t, -new Date(`${t}T12:00:00Z`).getUTCDay());

// Atalhos na ordem do Gerenciador de Anúncios. "Últimos N dias" inclui hoje, como sempre foi nesta dashboard.
export const PRESETS = [
  { id: 'today', label: 'Hoje', range: (t) => [t, t] },
  { id: 'yesterday', label: 'Ontem', range: (t) => [addDays(t, -1), addDays(t, -1)] },
  { id: '2d', label: 'Hoje e ontem', range: (t) => [addDays(t, -1), t] },
  { id: '7d', label: 'Últimos 7 dias', range: (t) => [addDays(t, -6), t] },
  { id: '14d', label: 'Últimos 14 dias', range: (t) => [addDays(t, -13), t] },
  { id: '28d', label: 'Últimos 28 dias', range: (t) => [addDays(t, -27), t] },
  { id: '30d', label: 'Últimos 30 dias', range: (t) => [addDays(t, -29), t] },
  { id: 'week', label: 'Esta semana', range: (t) => [weekStart(t), t] },
  { id: 'lastweek', label: 'Semana passada', range: (t) => { const s = weekStart(t); return [addDays(s, -7), addDays(s, -1)]; } },
  { id: 'month', label: 'Este mês', range: (t) => [`${t.slice(0, 7)}-01`, t] },
  { id: 'lastmonth', label: 'Mês passado', range: (t) => { const first = `${t.slice(0, 7)}-01`; const end = addDays(first, -1); return [`${end.slice(0, 7)}-01`, end]; } },
  // Máximo: desde o primeiro dia com dados, respeitando o limite de dias que o servidor aceita por consulta.
  { id: 'max', label: 'Máximo', range: (t, since) => { const floor = addDays(t, -MAX_SPAN_DAYS); return [since && since <= t ? (since < floor ? floor : since) : t, t]; } },
];
/** Os atalhos já calculados para um dia: [{ id, label, from, to }]. */
export const presetRanges = (today, since) => PRESETS.map((p) => { const [from, to] = p.range(today, since); return { id: p.id, label: p.label, from, to }; });
/** Período de comparação a partir do que foi escolhido: { mode, from, to } ou null. */
export function comparisonOf(compare, from, to) {
  if (!compare || !from || !to) return null;
  if (compare.mode === 'custom' && compare.from && compare.to && compare.from <= compare.to) return { mode: 'custom', from: compare.from, to: compare.to };
  return { mode: 'previous', ...previousRange(from, to) };
}
