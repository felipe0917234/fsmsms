'use strict';
// Define (ou troca) a senha de acesso do painel pelo terminal. Uso: node scripts/definir-senha.js
const readline = require('node:readline');
const crypto = require('node:crypto');
const store = require('../server/db');

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let muted = false;
    rl._writeToOutput = (s) => { if (!muted) rl.output.write(s); };
    rl.question(question, (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer); });
    muted = true; // não mostra o que é digitado
  });
}

(async () => {
  const a = await ask('Nova senha do painel (mínimo 10 caracteres): ');
  if (a.length < 10) { console.error('Senha curta demais. Nada foi alterado.'); process.exit(1); }
  const b = await ask('Repita a senha: ');
  if (a !== b) { console.error('As senhas não conferem. Nada foi alterado.'); process.exit(1); }
  const salt = crypto.randomBytes(16).toString('hex');
  store.setSecret('auth.password_hash', `${salt}:${crypto.scryptSync(a, salt, 32).toString('hex')}`);
  store.run('DELETE FROM sessions');
  store.close();
  console.log('Senha definida. Sessões antigas foram encerradas.');
})();
