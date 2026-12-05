'use strict';
// Exercita o shell real com Git/serviços simulados. Nenhum serviço do host é alterado.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const MOCK = `#!/usr/bin/env node
const fs=require('node:fs'); const path=require('node:path'); const cp=require('node:child_process');
const name=path.basename(process.argv[1]); const a=process.argv.slice(2); const root=process.env.FIXTURE;
const log=s=>fs.appendFileSync(root+'/calls',s+'\\n');
if(name==='sudo'){const r=cp.spawnSync(a[2],a.slice(3),{stdio:'inherit',env:process.env});process.exit(r.status??1)}
if(name==='git'){
 if(a[0]==='rev-parse'){console.log(a[1]==='HEAD'?'1111111111111111111111111111111111111111':'2222222222222222222222222222222222222222')}
 if(a[0]==='log')console.log('release fixture');
 if(a[0]==='worktree'&&a[1]==='add'){const p=a[a.length-2];fs.mkdirSync(p+'/test',{recursive:true});fs.writeFileSync(p+'/test/sample.test.js','')}
 if(a[0]==='reset')log('reset '+a.at(-1));
 process.exit(0);
}
if(name==='timeout'){log('tests');console.log('# pass 1\\n# fail 0');process.exit(process.env.FAIL_TESTS==='1'?1:0)}
if(name==='systemctl'){log(a.join(' '));process.exit(0)}
if(name==='curl'){if(process.env.FAIL_HEALTH==='1')process.exit(22);console.log(JSON.stringify({revision:'2222222222222222222222222222222222222222'}));process.exit(0)}
if(name==='sleep')process.exit(0);
`;

function run(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-deploy-test-'));
  const app = path.join(dir, 'app'); const state = path.join(dir, 'state'); const bin = path.join(dir, 'bin');
  for (const p of [app + '/.git', app + '/data/backups', state, bin]) fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(app + '/data/controle.db', 'original-sales');
  for (const name of ['sudo', 'git', 'timeout', 'systemctl', 'curl', 'sleep']) fs.writeFileSync(bin + '/' + name, MOCK, { mode: 0o755 });
  const backup = path.join(dir, 'backup.js');
  fs.writeFileSync(backup, `const fs=require('node:fs');fs.appendFileSync(process.env.FIXTURE+'/calls','backup\\n');if(process.env.FAIL_BACKUP==='1')process.exit(1);fs.copyFileSync(process.argv[2],process.argv[3]);`);
  const r = spawnSync('bash', [path.resolve(__dirname, '../deploy/auto-deploy.sh')], { encoding: 'utf8', timeout: 30000,
    env: { ...process.env, ...env, FIXTURE: dir, APP: app, STATE: state, BACKUP_SCRIPT: backup, LOCK_FILE: dir + '/lock', PATH: bin + path.delimiter + process.env.PATH } });
  const calls = fs.existsSync(dir + '/calls') ? fs.readFileSync(dir + '/calls', 'utf8') : '';
  const log = fs.existsSync(app + '/data/deploy.log') ? fs.readFileSync(app + '/data/deploy.log', 'utf8') : '';
  const source = fs.readFileSync(app + '/data/controle.db', 'utf8');
  const files = fs.readdirSync(state);
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...r, calls, log, source, files };
}

test('deploy Linux: teste ou backup falhando impede reset e reinício', { skip: process.platform === 'win32' }, () => {
  for (const env of [{ FAIL_TESTS: '1' }, { FAIL_BACKUP: '1' }]) {
    const r = run(env); assert.equal(r.status, 1, r.stderr);
    assert.ok(!r.calls.includes('reset '), r.calls); assert.ok(!r.calls.includes('restart '), r.calls);
    assert.equal(r.source, 'original-sales');
    assert.equal(r.files.some((n) => n.startsWith('falhou-')), !!env.FAIL_TESTS, 'falha de backup permite nova tentativa');
  }
});
test('deploy Linux: sucesso exige backup; healthcheck ruim volta o código sem restaurar banco', { skip: process.platform === 'win32' }, () => {
  const ok = run(); assert.equal(ok.status, 0, ok.stderr);
  assert.ok(ok.calls.indexOf('backup') < ok.calls.indexOf('reset '), ok.calls);
  assert.match(ok.log, /NO AR/);
  const bad = run({ FAIL_HEALTH: '1' }); assert.equal(bad.status, 1, bad.stderr);
  assert.match(bad.calls, /reset 222[\s\S]*reset 111/);
  assert.equal(bad.source, 'original-sales');
  assert.match(bad.log, /Banco atual preservado/);
});
