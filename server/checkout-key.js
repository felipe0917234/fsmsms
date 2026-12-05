'use strict';
// Referência por saída: não contém IP, dados de comprador ou a chave privada do VTurb.
const pattern = /^dtc1_([a-f0-9]{32})_([1-9][0-9]{0,4})$/;
function identify(value) {
  if (value === undefined || value === null || value === '') return { checkout_key: '', checkout_key_status: 'missing' };
  const match = typeof value === 'string' && value.match(pattern);
  return match && Number(match[2]) <= 10000
    ? { checkout_key: value, checkout_key_status: 'valid' }
    : { checkout_key: '', checkout_key_status: 'invalid' };
}
function belongs(value, visit, n) {
  return identify(value).checkout_key_status === 'valid' && value === `dtc1_${visit}_${n}`;
}
module.exports = { identify, belongs };
