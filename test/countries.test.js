'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('bandeiras: códigos, nomes em português/inglês e aliases comuns usam arquivos locais', async () => {
  const { countryInfo } = await import('../public/js/countries.js');
  for (const [input, code] of [['US', 'US'], [' br ', 'BR'], ['UK', 'GB'], ['USA', 'US'], ['Estados Unidos', 'US'], ['United States', 'US'], ['Brasil', 'BR'], ['Canadá', 'CA']]) {
    const c = countryInfo(input);
    assert.equal(c.code, code);
    assert.equal(c.flag, `/flags/${code.toLowerCase()}.svg`);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', c.flag)));
    assert.ok(c.name);
  }
});

test('bandeiras: país vazio, desconhecido ou malformado nunca vira URL de imagem', async () => {
  const { countryInfo } = await import('../public/js/countries.js');
  for (const input of [null, undefined, '', 'XX', 'ZZ', 'Não informado', '../../secrets', 'US.svg', '<img src=x>']) {
    assert.equal(countryInfo(input).flag, null);
    assert.equal(countryInfo(input).code, '');
  }
});
