'use strict';
// Regras de "não atrapalhar quem está usando" (public/js/calm.js): quando a tela pode se recarregar sozinha
// e como o botão Atualizar lê o andamento da sincronização.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = () => import('../public/js/calm.js');

test('a tela não se recarrega sozinha com edição aberta, alguém digitando ou um clique agora há pouco', async () => {
  const { isBusy, QUIET_AFTER_INPUT_MS, TYPING_GRACE_MS } = await load();
  assert.equal(isBusy({}), false, 'ninguém mexendo: pode recarregar');
  assert.equal(isBusy({ sinceInput: 60000 }), false);
  // Editor de orçamento ou lance, janela ou calendário aberto: espera, não importa há quanto tempo.
  assert.equal(isBusy({ editing: true, sinceInput: 3600000 }), true);
  // Clique ou tecla há pouco: a pessoa está no meio de um gesto.
  assert.equal(isBusy({ sinceInput: QUIET_AFTER_INPUT_MS - 1 }), true);
  assert.equal(isBusy({ sinceInput: QUIET_AFTER_INPUT_MS }), false);
  // Campo em foco: vale enquanto a pessoa digitou há pouco; campo esquecido em foco não trava a tela para sempre.
  assert.equal(isBusy({ typing: true, sinceInput: 30000 }), true);
  assert.equal(isBusy({ typing: true, sinceInput: TYPING_GRACE_MS + 1 }), false);
});

test('andamento da sincronização: o que falta, o que terminou e o que deu erro', async () => {
  const { syncProgress } = await load();
  const names = ['redtrack', 'directads', 'fx', 'meta_spend'];
  const state = { jobs: {
    redtrack: { label: 'RedTrack', running: true, last: { status: 'running' } },
    directads: { label: 'DirectAds', running: false, last: { status: 'partial', message: 'contas sem acesso' } },
    fx: { label: 'Câmbio', running: false, last: { status: 'ok' } },
    meta_spend: { label: 'Meta — gastos oficiais', running: false, last: { status: 'error', message: 'Falha de rede' } },
    vturb: { label: 'VTurb', running: true, last: null }, // fora do que o clique iniciou: não entra na conta
  } };
  const p = syncProgress(names, state);
  assert.equal(p.total, 4); assert.equal(p.finished, false);
  assert.deepEqual(p.done, ['directads', 'fx', 'meta_spend']);
  assert.deepEqual(p.pending, [{ name: 'redtrack', label: 'RedTrack' }]);
  // "partial" (conta sem acesso) não é erro; erro de verdade aparece com o nome da rotina.
  assert.deepEqual(p.errors, [{ name: 'meta_spend', label: 'Meta — gastos oficiais', message: 'Falha de rede' }]);
  state.jobs.redtrack.running = false; state.jobs.redtrack.last.status = 'ok';
  assert.equal(syncProgress(names, state).finished, true);
  // Resposta vazia ou sem a rotina: não trava o botão em "sincronizando".
  assert.equal(syncProgress(names, null).finished, true);
  assert.deepEqual(syncProgress([], state), { total: 0, done: [], pending: [], errors: [], finished: true });
});

test('carimbo de dados novos muda quando uma sincronização termina ou entra uma venda', async () => {
  const { dataStamp } = await load();
  const status = { sync: { redtrack: { last_ok: { finished_at: 'A' } }, directads: { last_ok: null }, vturb: { last_ok: { finished_at: 'C' } }, meta_spend: { last_ok: { finished_at: 'D' } } },
    integrations: { hwhub: { last_event: { at: 'E' } } } };
  const before = dataStamp(status);
  assert.equal(before, 'A||C|D|E');
  assert.equal(dataStamp(JSON.parse(JSON.stringify(status))), before, 'nada mudou: o carimbo é o mesmo');
  status.sync.meta_spend.last_ok.finished_at = 'D2'; // gasto oficial da Meta chegou
  assert.notEqual(dataStamp(status), before);
  status.sync.meta_spend.last_ok.finished_at = 'D'; status.integrations.hwhub.last_event.at = 'E2'; // venda nova
  assert.notEqual(dataStamp(status), before);
  assert.equal(dataStamp(null), '||||');
});

test('a casca do painel usa a recarga calma nos caminhos automáticos', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  // O botão Atualizar não espera a sincronização inteira.
  assert.match(app, /api\.post\('\/api\/sync', \{ wait: false \}\)/);
  assert.doesNotMatch(app, /api\.post\('\/api\/sync', \{\}\)/);
  // O relógio de um minuto nunca chama a recarga direta: passa pela que espera a pessoa terminar.
  const tick = app.slice(app.indexOf('// Atualização silenciosa'));
  assert.match(tick, /softRefresh\(\)/);
  assert.doesNotMatch(tick.slice(0, tick.indexOf('boot();')), /[^t]refresh\(\)/);
  // Editores que seguram a recarga.
  assert.match(app, /\.modal-back, \.pop, \.meta-cell\.editing, \[data-editing\]/);
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'app.css'), 'utf8');
  assert.match(css, /#view\.still > \* \{ animation: none; \}/);
});
