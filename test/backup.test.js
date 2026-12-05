'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { backup, verify } = require('../scripts/backup-db');

test('backup: copia transações confirmadas mesmo com WAL aberto; resultado íntegro e restrito', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-backup-'));
  const source = path.join(dir, 'source.db'); const dest = path.join(dir, 'backup.db');
  const db = new DatabaseSync(source);
  try {
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE sales(id INTEGER PRIMARY KEY, amount REAL); INSERT INTO sales VALUES(1,125.50)");
    assert.ok(fs.existsSync(source + '-wal'));
    assert.ok(backup(source, dest).ok);
    const copy = new DatabaseSync(dest, { readOnly: true });
    assert.equal(copy.prepare('SELECT SUM(amount) AS amount FROM sales').get().amount, 125.5); copy.close();
    db.exec('INSERT INTO sales VALUES(2,75)');
    verify(dest);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 2);
    if (process.platform !== 'win32') assert.equal(fs.statSync(dest).mode & 0o777, 0o600);
    assert.throws(() => backup(source, dest), /destino já existe/);
    assert.throws(() => backup(source, source), /destino já existe/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 2);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('backup: origem inválida ou destino indisponível falha sem publicar arquivo parcial', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-backup-fail-'));
  try {
    const source = path.join(dir, 'invalid.db'); fs.writeFileSync(source, 'not a database');
    const dest = path.join(dir, 'backup.db');
    assert.throws(() => backup(source, dest));
    assert.ok(!fs.existsSync(dest));
    assert.deepEqual(fs.readdirSync(dir), ['invalid.db']);
    assert.throws(() => backup(source, path.join(dir, 'absent', 'backup.db')));
    assert.equal(fs.readFileSync(source, 'utf8'), 'not a database');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
