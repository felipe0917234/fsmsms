'use strict';
// Cota de chamadas do DirectAds.
// A chave tem um limite geral por 24 horas (todas as ferramentas somadas; 5.000 no plano atual). Quando estoura, o
// DirectAds recusa tudo até a janela reabrir, inclusive pausar campanha, e ainda pune quem insiste ("freio de
// repetição"). Por isso o painel:
//  - conta as próprias chamadas por hora e soma as últimas 24 horas (nunca menos do que o DirectAds contou na janela dele);
//  - para de sincronizar antes do limite, guardando uma parte para as ações do usuário (pausar, ativar, orçamento);
//  - se mesmo assim vier uma recusa por limite, não chama de novo até a hora de reabertura informada.
const store = require('../db');
const { HttpError } = require('../util');

const KEY = 'directads.quota';
const HOUR = 3600000;
const limit = () => Math.max(100, Number(process.env.DA_DAILY_CALLS) || 5000);
const reserve = () => Math.round(limit() * 0.1);

let state = null; let dirty = 0;
const bucket = (ms) => new Date(ms).toISOString().slice(0, 13);
function load() {
  if (!state) {
    const saved = (store.snapshot(KEY) || {}).value || {};
    state = { hours: { ...(saved.hours || {}) }, blocked_until: saved.blocked_until || null, refused: saved.refused || null };
  }
  return state;
}
function save() { dirty = 0; store.snapshot(KEY, load()); }
/** Chamadas feitas pelo painel nas últimas 24 horas (a hora mais antiga entra inteira: conta para cima, nunca para baixo). */
function used(now = Date.now()) {
  const s = load(); const min = bucket(now - 24 * HOUR), max = bucket(now); let n = 0;
  for (const k of Object.keys(s.hours)) if (k >= min && k <= max) n += s.hours[k];
  return n;
}
function count(now = Date.now()) {
  const s = load(); const k = bucket(now), min = bucket(now - 24 * HOUR);
  for (const old of Object.keys(s.hours)) if (old < min) delete s.hours[old];
  s.hours[k] = (s.hours[k] || 0) + 1;
  if (++dirty >= 10) save();
}
/** Até quando o DirectAds mandou parar (0 = liberado). */
function blockedUntil(now = Date.now()) {
  const t = Date.parse(load().blocked_until || '');
  return Number.isFinite(t) && t > now ? t : 0;
}
const brt = (ms) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(new Date(ms));

const LIMIT_RE = /limite atingido|freio de repeti|rate.?limit|too many requests/i;
const isLimit = (e) => !!e && (e.status === 429 || LIMIT_RE.test(String(e.message || '')));
/** "Reabre em 15/11/2026 às 21:15 (BRT)" -> instante em UTC, com 1 min de folga (a hora vem sem os segundos). */
function reopenAt(message, now) {
  const m = /Reabre em (\d{2})\/(\d{2})\/(\d{4}) às (\d{2}):(\d{2})\s*\(BRT\)/.exec(String(message || ''));
  const t = m ? Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4]) + 3, Number(m[5])) + 60000 : NaN;
  // Sem hora legível (ou hora já passada/absurda): espera 15 minutos antes de tentar de novo.
  return Number.isFinite(t) && t > now && t < now + 25 * HOUR ? t : now + 15 * 60000;
}
function limitError(now = Date.now()) {
  const e = new HttpError(429, `O DirectAds bloqueou a chave do painel até ${brt(blockedUntil(now) || now)} (horário de Brasília): o limite de ${limit()} chamadas em 24 horas foi atingido. Nada foi alterado pelo DirectAds. Tente de novo depois desse horário; se for urgente, faça a mudança direto no Gerenciador de Anúncios.`);
  e.limited = true; e.tool = true; // recusa explícita: nada foi enviado nem ficou pendente
  return e;
}
/** Registra a recusa por limite e devolve o erro em português, com a hora de reabertura. */
function refused(error, now = Date.now()) {
  const s = load();
  s.blocked_until = new Date(reopenAt(error && error.message, now)).toISOString();
  s.refused = { at: new Date(now).toISOString(), used: used(now) };
  save();
  return limitError(now);
}
/**
 * Pode chamar agora? kind 'sync' = rotina (respeita a reserva); 'action' = pedido do usuário (pode usar a reserva).
 * Lança erro com .limited (DirectAds bloqueou) ou .budget (o painel está poupando chamadas).
 */
function check(kind, now = Date.now()) {
  if (blockedUntil(now)) throw limitError(now);
  if (kind !== 'sync') return;
  const n = used(now);
  if (n < limit() - reserve()) return;
  const e = new Error(`DirectAds: leitura adiada para não estourar o limite de ${limit()} chamadas em 24 horas da chave (${n} usadas; ${reserve()} ficam guardadas para pausar e ajustar campanhas).`);
  e.budget = true; throw e;
}
function status(now = Date.now()) {
  const until = blockedUntil(now);
  return { limit: limit(), reserve: reserve(), used_24h: used(now), blocked_until: until ? new Date(until).toISOString() : null, blocked_until_brt: until ? brt(until) : null, last_refusal: load().refused };
}
/** Só para testes: esquece o que está em memória (o que foi salvo continua no banco). */
function reset({ clear = false } = {}) { state = clear ? { hours: {}, blocked_until: null, refused: null } : null; dirty = 0; if (clear) save(); }

module.exports = { check, count, used, refused, isLimit, limitError, blockedUntil, status, save, reset, reopenAt, limit, reserve };
