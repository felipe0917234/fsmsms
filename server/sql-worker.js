'use strict';
const { workerData, parentPort } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const policy = require('./sql-policy');

let source; let isolated;
try {
  source = new DatabaseSync(workerData.file, { readOnly: true, allowExtension: false });
  source.exec('PRAGMA busy_timeout = 3000; BEGIN');
  isolated = new DatabaseSync(':memory:', { allowExtension: false });
  isolated.exec('PRAGMA temp_store = MEMORY; BEGIN');
  // Só as tabelas citadas na consulta recebem os dados: a cópia fica pequena e a resposta, rápida. As outras existem
  // vazias (o esquema continua visível); nenhuma tabela fora da lista positiva entra, citada ou não.
  const all = policy.tables(source);
  const wanted = new Set(policy.referenced(workerData.sql, all));
  for (const table of all) {
    const cols = policy.columns(source, table);
    const names = cols.map((c) => policy.quote(c.name)).join(', ');
    const types = cols.map((c) => `${policy.quote(c.name)} ${/^(TEXT|INTEGER|REAL|BLOB|NUMERIC)$/i.test(c.type) ? c.type : ''}`);
    isolated.exec(`CREATE TABLE ${policy.quote(table)} (${types.join(', ')})`);
    if (!wanted.has(table)) continue;
    const insert = isolated.prepare(`INSERT INTO ${policy.quote(table)} (${names}) VALUES (${cols.map(() => '?').join(',')})`);
    for (const row of source.prepare(`SELECT ${names} FROM ${policy.quote(table)}`).iterate()) insert.run(...cols.map((c) => row[c.name]));
  }
  source.exec('COMMIT');
  source.close(); source = null;
  // O SQL do cliente só é preparado DEPOIS de fechar a conexão com o arquivo real.
  // Não há ATTACH, views sobre produção, credenciais, sessões ou configurações nesta conexão.
  isolated.exec('COMMIT; PRAGMA query_only = ON');
  const rows = isolated.prepare(`SELECT * FROM (${workerData.sql}) LIMIT ${workerData.limit + 1}`).all().map((r) => ({ ...r }));
  parentPort.postMessage({ rows });
} catch (e) {
  parentPort.postMessage({ error: e.message });
} finally {
  try { if (source) source.close(); } catch { /* já fechado */ }
  try { if (isolated) isolated.close(); } catch { /* já fechado */ }
}
