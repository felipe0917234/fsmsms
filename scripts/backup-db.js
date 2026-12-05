#!/usr/bin/env node
'use strict';
// Snapshot consistente sem importar a aplicação, executar migrações ou iniciar integrações.
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function verify(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const check = db.prepare('PRAGMA quick_check').all();
    if (check.length !== 1 || check[0].quick_check !== 'ok') throw new Error('Verificação de integridade do backup falhou.');
  } finally { db.close(); }
}

function backup(sourceFile, destinationFile) {
  const source = fs.realpathSync(sourceFile);
  const destination = path.resolve(destinationFile);
  if (source === destination || fs.existsSync(destination)) throw new Error('O destino já existe; nenhum arquivo foi substituído.');
  const temporary = path.join(path.dirname(destination), `.backup-${crypto.randomUUID()}.partial`);
  let db;
  try {
    fs.closeSync(fs.openSync(temporary, 'wx', 0o600));
    db = new DatabaseSync(source, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 30000');
    db.prepare('VACUUM INTO ?').run(temporary);
    db.close(); db = null;
    verify(temporary);
    const fd = fs.openSync(temporary, 'r+');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    // Cria o nome final apenas quando íntegro, sem sobrescrever um destino concorrente.
    fs.linkSync(temporary, destination);
    return { ok: true, bytes: fs.statSync(destination).size };
  } finally {
    if (db) db.close();
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

if (require.main === module) {
  try {
    if (process.argv.length !== 4) throw new Error('Uso: node scripts/backup-db.js origem.db destino.db');
    console.log(JSON.stringify(backup(process.argv[2], process.argv[3])));
  } catch (e) { console.error(`Backup não concluído: ${e.message}`); process.exitCode = 1; }
}
module.exports = { backup, verify };
