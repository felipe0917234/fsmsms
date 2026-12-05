'use strict';
// Fuso do painel. Todos os "dias" do painel (relatórios do RedTrack, vendas, gasto, hoje/ontem) seguem UM fuso:
// o da conta de anúncio (padrão: America/Los_Angeles, UTC-7 no horário de verão e UTC-8 no inverno, igual ao Meta).
// Assim o dia do painel é o mesmo dia do Gerenciador de Anúncios e do DirectAds.
const store = require('./db');
const { safeTz, dateOfInstant } = require('./util');

const DEFAULT_TZ = 'America/Los_Angeles';
const current = () => safeTz(store.getSetting('general.timezone'), DEFAULT_TZ);

/**
 * Garante que os dados guardados "por dia" estão no fuso atual. Quando o fuso muda, o que foi gravado com os dias
 * do fuso antigo é descartado (o RedTrack é consultado de novo, já no fuso certo) e as datas das conversões e dos
 * pedidos do H&W são recalculadas a partir do horário exato de cada um.
 * Devolve true se precisou trocar (o chamador deve fazer uma recarga completa do RedTrack).
 */
function apply() {
  const tz = current();
  if (store.getSetting('general.timezone_applied') === tz) return false;
  const hadData = !!store.get('SELECT 1 AS x FROM rt_daily LIMIT 1') || !!store.get('SELECT 1 AS x FROM rt_conversions LIMIT 1') || !!store.get('SELECT 1 AS x FROM hw_orders LIMIT 1');
  store.tx(() => {
    for (const t of ['rt_daily', 'rt_ad_daily', 'rt_hourly', 'spend_adj']) store.run(`DELETE FROM ${t}`);
    store.setSetting('redtrack.hourly_from', null);
    for (const c of store.all('SELECT id, conv_time, date FROM rt_conversions')) {
      const d = dateOfInstant(c.conv_time, tz);
      if (d && d !== c.date) store.run('UPDATE rt_conversions SET date = ? WHERE id = ?', d, c.id);
    }
    for (const o of store.all('SELECT id, paid_at, created_at, date FROM hw_orders')) {
      const d = dateOfInstant(o.paid_at || o.created_at, tz);
      if (d && d !== o.date) store.run('UPDATE hw_orders SET date = ? WHERE id = ?', d, o.id);
    }
    store.setSetting('general.timezone_applied', tz);
  });
  return hadData;
}

module.exports = { DEFAULT_TZ, current, apply };
