'use strict';
// Uso: node scripts/backfill-vsl.js AAAA-MM-DD AAAA-MM-DD
// Só consulta RedTrack e atualiza dois campos derivados em conversões já existentes.
const store = require('../server/db');
const rt = require('../server/integrations/redtrack');
(async () => {
  if (!rt.configured()) throw new Error('RedTrack não configurado.');
  console.log(JSON.stringify(await rt.backfillVslAttribution(process.argv[2] || '', process.argv[3] || '')));
})().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => store.close());
