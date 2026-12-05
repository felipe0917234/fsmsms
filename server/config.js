'use strict';
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

module.exports = {
  ROOT,
  DATA_DIR,
  PUBLIC_DIR: path.join(ROOT, 'public'),
  DB_FILE: process.env.DB_FILE || path.join(DATA_DIR, 'controle.db'),
  PORT: Number(process.env.PORT || 4317),
  HOST: process.env.HOST || '127.0.0.1',
  VERSION: require('../package.json').version,
  // Endereços das integrações (podem ser trocados por variáveis de ambiente, usado nos testes).
  REDTRACK_API: process.env.REDTRACK_API || 'https://api.redtrack.io',
  REDTRACK_MCP: process.env.REDTRACK_MCP || 'https://mcp.redtrack.io/mcp',
  DIRECTADS_MCP: process.env.DIRECTADS_MCP || 'https://app.directads.ai/mcp',
  VTURB_API: process.env.VTURB_API || 'https://analytics.vturb.net',
  FX_API: process.env.FX_API || '',
  // Servidor na internet atrás de um proxy HTTPS (ex.: Caddy): domínio público pelo qual o painel é acessado.
  PUBLIC_HOST: String(process.env.PUBLIC_HOST || '').toLowerCase().trim(),
  NO_SCHEDULER: process.env.NO_SCHEDULER === '1',
};
