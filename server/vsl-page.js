'use strict';
// VSL da conversão quando a chave da VTurb não veio.
//
// O caminho normal é a chave que o player da VTurb põe no link do botão (sub12) e que chega junto com a conversão.
// Quando ela não vem (parâmetro configurado errado na VTurb, link montado por outro script), o painel ainda sabe qual
// vídeo a pessoa viu: a conversão traz a referência da saída (sub13) → a saída gravada pelo painel diz qual foi o clique
// da página → a VTurb informa qual player esse clique assistiu (vt_clicks). O checkout marcado pelo botão da página já
// chega no próprio clique da página.
//
// O resultado fica numa tabela própria, porque rt_conversions é regravada a cada leitura do RedTrack.
const store = require('./db');

/** Player que um clique da página assistiu (o de mais visualizações; empate: o mais recente). */
function playerOfClick(clickid) {
  if (!clickid) return '';
  const r = store.get(`SELECT v.player_id FROM vt_clicks v JOIN vt_players p ON p.id = v.player_id WHERE v.clickid = ?
    GROUP BY v.player_id ORDER BY SUM(v.viewed) DESC, MAX(v.date) DESC LIMIT 1`, clickid);
  return r ? r.player_id : '';
}

/**
 * Preenche o vínculo das conversões recentes sem chave. Quem ainda não tem dado da VTurb é tentado de novo na próxima
 * rodada (a VTurb entrega as visualizações com atraso). Só grava; não muda conversões nem envia nada.
 */
function refresh({ days = 45, now = Date.now() } = {}) {
  const since = new Date(now - days * 86400000).toISOString();
  const pending = store.all(`SELECT x.id, x.clickid, x.checkout_key FROM rt_conversions x
    WHERE x.conv_time >= ? AND x.vsl_key_status != 'identified' AND x.clickid != ''
      AND NOT EXISTS (SELECT 1 FROM vsl_page_attrib a WHERE a.conv_id = x.id) LIMIT 20000`, since);
  let added = 0;
  store.tx(() => {
    for (const c of pending) {
      const exit = c.checkout_key ? store.get("SELECT clickid FROM page_checkouts WHERE checkout_key = ? AND checkout_key != ''", c.checkout_key) : null;
      const pageClick = exit ? exit.clickid : (c.checkout_key ? '' : c.clickid); // sem referência, só vale o próprio clique (checkout pelo botão)
      const player = playerOfClick(pageClick);
      if (!player) continue;
      store.run('INSERT OR REPLACE INTO vsl_page_attrib (conv_id, player_id, clickid, at) VALUES (?, ?, ?, ?)', c.id, player, pageClick, new Date(now).toISOString());
      added++;
    }
  });
  return { checked: pending.length, added };
}

/** Mapa conversão → player para uma lista de ids (em blocos, para não estourar o limite de parâmetros). */
function lookup(ids) {
  const out = new Map(); const list = [...new Set(ids)].filter(Boolean);
  for (let i = 0; i < list.length; i += 400) {
    const part = list.slice(i, i + 400);
    for (const r of store.all(`SELECT conv_id, player_id FROM vsl_page_attrib WHERE conv_id IN (${part.map(() => '?').join(',')})`, ...part)) out.set(r.conv_id, r.player_id);
  }
  return out;
}

/** Player da conversão: pela chave da VTurb quando veio; senão, pelo caminho da página. */
function playerOf(c, byPage) {
  if (c.vsl_key_status === 'identified' && c.vsl_player_id) return { id: c.vsl_player_id, source: 'key' };
  const p = byPage ? byPage.get(c.id) : null;
  return p ? { id: p, source: 'page' } : { id: '', source: '' };
}

module.exports = { refresh, lookup, playerOf, playerOfClick };
