'use strict';
// Utilidades gerais: datas no fuso configurado, números, erros HTTP.

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const pad = (n) => String(n).padStart(2, '0');

// Criar um Intl.DateTimeFormat é caro; guardamos um por fuso (um fuso inválido lança RangeError e não é guardado).
const dayFmt = new Map(); const fullFmt = new Map();
const fmtOf = (cache, tz, opts) => { let f = cache.get(tz); if (!f) { f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, ...opts }); cache.set(tz, f); } return f; };

/** Data YYYY-MM-DD de um instante em um fuso IANA. */
function dateInTz(d = new Date(), tz = 'America/Sao_Paulo') {
  const parts = fmtOf(dayFmt, tz, { year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Diferença (em minutos) entre a hora local de um fuso e o UTC, num dado instante. */
function tzOffsetMinutes(tz, instant) {
  const parts = fmtOf(fullFmt, tz, { hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(instant);
  const g = (t) => Number(parts.find((p) => p.type === t).value);
  const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour') % 24, g('minute'), g('second'));
  return Math.round((asUtc - instant.getTime()) / 60000);
}

/** Devolve o fuso se o Node o reconhece; senão o `fallback` (um fuso estranho vindo de fora não pode derrubar os cálculos). */
const tzOk = new Map();
function safeTz(tz, fallback = 'America/Los_Angeles') {
  if (!tz) return fallback;
  if (!tzOk.has(tz)) { try { fmtOf(dayFmt, tz, { year: 'numeric', month: '2-digit', day: '2-digit' }); tzOk.set(tz, true); } catch { tzOk.set(tz, false); } }
  return tzOk.get(tz) ? tz : fallback;
}

/**
 * Dia (YYYY-MM-DD), no fuso `tz`, de um horário em texto. Com fuso explícito (…-03:00 ou …Z) converte o instante;
 * sem fuso, o texto já é uma hora local e vale o dia escrito nele.
 */
function dateOfInstant(text, tz) {
  const t = String(text || '');
  if (!t) return '';
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(t)) { const d = new Date(t); if (!Number.isNaN(d.getTime())) return dateInTz(d, tz); }
  return t.slice(0, 10);
}

/** Instante (Date) correspondente a uma data + hora locais de um fuso. */
function zonedToUtc(dateStr, hour, tz, minute = 0) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, hour, minute);
  let t = guess - tzOffsetMinutes(tz, new Date(guess)) * 60000;
  t = guess - tzOffsetMinutes(tz, new Date(t)) * 60000; // segunda passada acerta as viradas de horário de verão
  return new Date(t);
}

function isDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; // recusa 2026-02-31
}

/** Soma dias a uma data YYYY-MM-DD (aritmética em UTC, sem fuso). */
function addDays(s, n) {
  const d = new Date(s + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function diffDays(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

/** Lista de datas [from..to] inclusive. */
function dateRange(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Quebra um período em janelas de no máximo `size` dias. */
function chunkRange(from, to, size) {
  const out = [];
  let a = from;
  while (a <= to) {
    let b = addDays(a, size - 1);
    if (b > to) b = to;
    out.push([a, b]);
    a = addDays(b, 1);
  }
  return out;
}

function monthOf(s) { return s.slice(0, 7); }
function lastDayOfMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
}

/** Número vindo das APIs (já numérico ou string no padrão "1234.56"). */
function num(v, def = 0) {
  if (v === null || v === undefined || v === '') return def;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isFinite(n) ? n : def;
}

/**
 * Número digitado por uma pessoa no padrão brasileiro: "1.234,56", "10.000", "197", "5,41".
 * Ponto seguido de exatamente 3 dígitos é separador de milhar; vírgula é sempre decimal.
 */
function numBr(v, def = NaN) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : def;
  if (v === null || v === undefined) return def;
  if (/\d\s*[eE]\s*[+-]?\d/.test(String(v))) return def; // nada de notação científica
  let s = String(v).trim().replace(/[^\d,.\-]/g, '');
  if (s === '' || s === '-') return def;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : def;
}

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const safeDiv = (a, b) => (b ? a / b : null);

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** fetch com timeout e erro legível. */
async function fetchJson(url, opts = {}) {
  const { timeout = 45000, ...rest } = opts;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  let res;
  try {
    res = await fetch(url, { ...rest, signal: ctrl.signal });
  } catch (e) {
    const why = e.name === 'AbortError' ? `tempo esgotado (${timeout / 1000}s)` : (e.cause?.code || e.cause?.message || e.message);
    throw new Error(`Falha de rede em ${new URL(url).host}: ${why}`);
  } finally {
    clearTimeout(t);
  }
  const text = await res.text();
  let body = text;
  try { body = text ? JSON.parse(text) : null; } catch { /* mantém texto */ }
  if (!res.ok) {
    const msg = (body && typeof body === 'object' && (body.error || body.message)) || String(text).slice(0, 300) || res.statusText;
    const err = new Error(`${new URL(url).host} respondeu ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

/** Remove segredos de uma URL/texto para log. */
function redact(s) {
  return String(s)
    .replace(/(api_key|apikey|token|access_token|key|secret|password)=([^&\s"']+)/gi, '$1=***')
    .replace(/(Bearer\s+)[\w.\-~+/=]+/gi, '$1***')
    .replace(/\bEAA[A-Za-z0-9]{20,}/g, 'EAA***') // token de acesso do Meta
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}/g, 'github_pat_***');
}

function csvEscape(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  // Textos vindos de fora (UTMs, nomes) não podem virar fórmula ao abrir no Excel.
  if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function toCsv(rows, columns) {
  const cols = columns || (rows[0] ? Object.keys(rows[0]) : []);
  const lines = [cols.map(csvEscape).join(';')];
  for (const r of rows) lines.push(cols.map((c) => (typeof r[c] === 'number' ? String(r[c]).replace('.', ',') : csvEscape(r[c]))).join(';'));
  return '﻿' + lines.join('\r\n');
}

module.exports = {
  HttpError, dateInTz, tzOffsetMinutes, zonedToUtc, isDate, addDays, diffDays, dateRange, chunkRange, monthOf, lastDayOfMonth,
  num, numBr, round2, safeDiv, sleep, fetchJson, redact, toCsv, pad,
 safeTz, dateOfInstant };
