'use strict';
// Consulta livre ao banco, SOMENTE LEITURA (ferramenta consulta_sql do MCP).
// Roda numa thread separada, sobre uma cópia em memória contendo só os dados permitidos.
// O filtro textual é uma validação de entrada; o isolamento dos dados é a proteção de acesso.
const { Worker } = require('node:worker_threads');
const path = require('node:path');
const config = require('./config');
const store = require('./db');
const { HttpError } = require('./util');
const policy = require('./sql-policy');

const BLOCKED = ['secrets', 'sessions', 'push_subs'];
const BLOCK_RE = new RegExp(`\\b(${BLOCKED.join('|')})\\b`, 'i');
const FORBIDDEN_RE = /\b(attach|detach|pragma|vacuum|insert|update|delete|create|drop|alter|reindex|analyze|load_extension|readfile|writefile|fts3_tokenizer)\b/i;

function stripComments(sql) {
  return String(sql || '').replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').trim();
}

function validate(sql) {
  const s = stripComments(sql).replace(/;\s*$/, '');
  if (!s) throw new HttpError(400, 'Informe a consulta SQL.');
  if (s.length > 8000) throw new HttpError(400, 'Consulta longa demais (máx. 8.000 caracteres).');
  if (!/^(select|with)\b/i.test(s)) throw new HttpError(400, 'Só consultas de leitura: comece com SELECT ou WITH.');
  if (s.includes(';')) throw new HttpError(400, 'Uma consulta por vez (sem ";" no meio).');
  // Strings literais não contam para as travas (ex.: WHERE status = 'DELETED').
  const code = s.replace(/'(?:[^']|'')*'/g, "''");
  if (BLOCK_RE.test(code)) throw new HttpError(403, `As tabelas ${BLOCKED.join(', ')} guardam segredos e não podem ser consultadas.`);
  if (FORBIDDEN_RE.test(code)) throw new HttpError(400, 'Comando não permitido numa consulta de leitura.');
  return s;
}

let activeWorker = null;
function query(sql, { limit = 200, timeoutMs = 10000 } = {}) {
  const clean = validate(sql);
  if (activeWorker) throw new HttpError(429, 'Já há uma consulta SQL em andamento. Aguarde a conclusão.');
  const lim = Math.min(1000, Math.max(1, Math.round(Number(limit)) || 200));
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, 'sql-worker.js'), { workerData: { file: config.DB_FILE, sql: clean, limit: lim }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    activeWorker = w;
    let settled = false;
    const finish = () => { settled = true; clearTimeout(timer); };
    const timer = setTimeout(() => { finish(); w.terminate(); reject(new HttpError(408, `A consulta passou de ${timeoutMs / 1000}s e foi cancelada. Filtre por data ou use agregações.`)); }, timeoutMs);
    w.once('message', (m) => {
      finish();
      if (activeWorker === w) activeWorker = null;
      if (m.error) return reject(new HttpError(400, `Erro na consulta: ${m.error}`));
      const truncated = m.rows.length > lim;
      const rows = truncated ? m.rows.slice(0, lim) : m.rows;
      resolve({ colunas: rows.length ? Object.keys(rows[0]) : [], linhas: rows, total_linhas: rows.length, cortado: truncated, ms: Date.now() - started });
    });
    w.once('error', (e) => { finish(); reject(new HttpError(500, `Falha na consulta: ${e.message}`)); });
    w.once('exit', () => {
      if (activeWorker === w) activeWorker = null;
      if (!settled) { finish(); reject(new HttpError(500, 'A consulta SQL foi encerrada antes de concluir.')); }
    });
  });
}

const catalog = require('./sql-catalog');

/** Primeiro e último valor da coluna de tempo, já legíveis (milissegundos viram ISO). */
function span(table, tempo) {
  if (!tempo) return null;
  try {
    const r = store.get(`SELECT MIN("${tempo.coluna}") AS a, MAX("${tempo.coluna}") AS b FROM "${table}" WHERE "${tempo.coluna}" IS NOT NULL AND "${tempo.coluna}" != ''`);
    const show = (v) => (v === null || v === undefined ? null : tempo.tipo === 'ms' ? new Date(Number(v)).toISOString() : String(v));
    return { de: show(r.a), ate: show(r.b) };
  } catch { return null; }
}

/** Tabelas e colunas (sem as de segredos), com o que cada uma guarda, a coluna de tempo e como se ligam: o mapa para montar consultas. */
function schema(only) {
  const tables = policy.tables(store.db).sort().filter((t) => !only || t === only);
  return tables.map((t) => {
    const info = catalog.CATALOG[t] || {};
    const out = { tabela: t, grupo: info.grupo || null, o_que_e: info.o_que_e || null, linhas: store.get(`SELECT COUNT(*) AS n FROM "${t}"`).n };
    if (info.tempo) { out.tempo = `${info.tempo.coluna}: ${catalog.UNITS[info.tempo.tipo]}`; out.periodo = span(t, info.tempo); }
    if (info.liga) out.liga_com = info.liga;
    out.colunas = policy.columns(store.db, t).map((c) => `${c.name}${c.type ? ` ${c.type}` : ''}`).join(', ');
    return out;
  });
}

/** O mapa inteiro, ou uma tabela só (resposta curta). */
function guide(table) {
  const name = String(table || '').trim().toLowerCase();
  if (name) {
    const one = schema(name);
    if (!one.length) throw new HttpError(404, `Tabela "${name}" não existe na consulta livre. Chame sem "tabela" para ver a lista.`);
    return { tabelas: one };
  }
  return { como_ler: 'Datas "date" são o dia do painel, salvo nas tabelas marcadas como dia da conta. Horários em texto são UTC; colunas em milissegundos precisam de datetime(coluna/1000, "unixepoch"). Só as tabelas citadas na consulta são carregadas.',
    tabelas: schema(), consultas_modelo: catalog.RECIPES, bloqueadas: BLOCKED };
}

module.exports = { query, schema, guide, validate, BLOCKED };
