'use strict';

// Extrai somente o player. A chave completa contém a sessão do visitante e não é persistida.
function identify(value) {
  if (value === undefined || value === null || value === '') return { vsl_player_id: '', vsl_key_status: 'missing' };
  const match = typeof value === 'string' && value.length <= 2048 && value.match(/^v3_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_([0-9a-f]{24})_\d+(?:\.\d+)?(?:_[^\s]+)?$/i);
  return match ? { vsl_player_id: match[1].toLowerCase(), vsl_key_status: 'identified' } : { vsl_player_id: '', vsl_key_status: 'invalid' };
}

module.exports = { identify };
