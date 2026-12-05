'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let dir; let store; let sql;
test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-sql-security-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1' });
  store = require('../server/db'); sql = require('../server/sqlro');
  store.setSecret('test.synthetic', 'FAKE_SECRET_NOT_FOR_QUERIES');
  store.setSetting('test.synthetic', 'FAKE_SETTING_NOT_FOR_QUERIES');
  store.run("INSERT INTO rt_entities(kind,id,title,extra) VALUES('offer','test','Oferta segura','FAKE_PRIVATE_URL')");
  store.run('CREATE TABLE future_credentials (value TEXT)');
  store.run("INSERT INTO future_credentials VALUES ('FAKE_FUTURE_SECRET')");
  store.run("CREATE VIEW credentials_view AS SELECT value FROM secrets");
});
test.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('SQL: credenciais ficam fora da conexão de consulta, inclusive nomes entre aspas e views', async () => {
  for (const table of ["'secrets'", "'SeCrEtS'", "main.'secrets'", '`secrets`', '[secrets]', '"secrets"', "'sessions'", "'push_subs'", "'settings'", "'snapshots'", 'future_credentials', 'credentials_view']) {
    await assert.rejects(async () => sql.query(`SELECT * FROM ${table}`), undefined, table);
  }
  await assert.rejects(async () => sql.query("WITH x AS (SELECT * FROM 'secrets') SELECT * FROM x"));
  await assert.rejects(async () => sql.query("SELECT title FROM rt_entities UNION SELECT value FROM 'secrets'"));
  await assert.rejects(async () => sql.query('SELECT extra FROM rt_entities'));
  const q = await sql.query("SELECT title FROM rt_entities WHERE title != 'DELETED' AND title NOT LIKE '%update%'");
  assert.deepEqual(q.linhas, [{ title: 'Oferta segura' }]);
  const schema = sql.schema();
  assert.ok(!schema.some((t) => ['secrets', 'settings', 'future_credentials', 'credentials_view'].includes(t.tabela)));
  assert.ok(!schema.find((t) => t.tabela === 'rt_entities').colunas.includes('extra'));
});

test('SQL: só existe a cópia segura em memória; consultas não alteram o arquivo de origem', async () => {
  const q = await sql.query("SELECT name FROM sqlite_master WHERE type = 'table'");
  assert.ok(q.linhas.length > 10);
  assert.ok(!JSON.stringify(q).includes('secrets'));
  const grouped = await sql.query("WITH x AS (SELECT title FROM rt_entities) SELECT count(*) AS n FROM x");
  assert.equal(grouped.linhas[0].n, 1);
  for (const statement of ['DELETE FROM rt_entities', "ATTACH DATABASE 'other.db' AS other", "SELECT load_extension('x')", 'SELECT 1; SELECT 2']) {
    await assert.rejects(async () => sql.query(statement));
  }
  assert.equal(store.getSecret('test.synthetic'), 'FAKE_SECRET_NOT_FOR_QUERIES');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM rt_entities').n, 1);
});
