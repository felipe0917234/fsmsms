'use strict';
// Manutenção explícita. Não executa tracking, postbacks, guardas ou ações em anúncios.
// node scripts/meta-spend.js 2026-10-01 2026-10-30 [--activate]
process.env.NO_SCHEDULER = '1';
const store = require('../server/db');
const sync = require('../server/sync');
(async () => {
  const [from, to] = process.argv.slice(2);
  const result = await sync.runJob('meta_spend', { from, to });
  if (process.argv.includes('--activate')) {
    if (!result.ok || result.status === 'error') throw new Error('Nenhuma conta importada; fonte anterior preservada.');
    store.setSetting('spend.source', 'meta');
    require('../server/spend').rebuild({ full: true });
    result.activated = true;
    result.message += ' Fonte Meta ativada. Reinicie o serviço para iniciar o agendador de 5 minutos.';
  }
  console.log(JSON.stringify(result));
  if (result.status === 'error') process.exitCode = 1;
})().catch(e => { console.error(require('../server/integrations/meta').safeError(e.message)); process.exitCode = 1; }).finally(() => store.close());
