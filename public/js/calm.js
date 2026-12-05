// Regras de "não atrapalhar quem está usando": quando a tela pode se recarregar sozinha e como ler o andamento
// da sincronização. Sem tela (não toca no documento), para poder ser testado.

/** Tempo, depois do último clique ou tecla, em que a tela não se recarrega sozinha. */
export const QUIET_AFTER_INPUT_MS = 4000;
/** Campo de texto em foco conta como "digitando" por este tempo depois da última tecla. */
export const TYPING_GRACE_MS = 90000;

/**
 * A pessoa está no meio de alguma coisa? Recarregar agora desfaria o que ela está fazendo.
 * editing: há janela, menu ou campo de edição aberto · typing: o foco está num campo de texto ou lista ·
 * sinceInput: milissegundos desde o último clique ou tecla.
 */
export function isBusy({ editing = false, typing = false, sinceInput = Infinity } = {}) {
  if (editing) return true;
  if (typing && sinceInput < TYPING_GRACE_MS) return true;
  return sinceInput < QUIET_AFTER_INPUT_MS;
}

/**
 * Andamento de uma sincronização iniciada pelo botão Atualizar.
 * names: as rotinas que o clique iniciou · state: resposta de /api/sync/state.
 * Uma rotina terminou quando não está mais rodando.
 */
export function syncProgress(names, state) {
  const jobs = (state && state.jobs) || {};
  const done = []; const pending = []; const errors = [];
  for (const name of names || []) {
    const j = jobs[name];
    if (j && j.running) { pending.push({ name, label: j.label || name }); continue; }
    done.push(name);
    if (j && j.last && j.last.status === 'error') errors.push({ name, label: j.label || name, message: j.last.message || '' });
  }
  return { total: (names || []).length, done, pending, errors, finished: pending.length === 0 };
}

/** Carimbo do que já chegou: muda quando uma sincronização termina ou quando entra um aviso de venda. */
export function dataStamp(status) {
  const s = (status && status.sync) || {};
  const hw = status && status.integrations && status.integrations.hwhub ? status.integrations.hwhub.last_event : null;
  return [...['redtrack', 'directads', 'vturb', 'meta_spend'].map((k) => (s[k] && s[k].last_ok ? s[k].last_ok.finished_at : '')), hw ? hw.at : ''].join('|');
}
