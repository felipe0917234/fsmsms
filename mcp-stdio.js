#!/usr/bin/env node
'use strict';
// Ponte stdio -> HTTP para o servidor MCP do painel. Serve para clientes que só falam MCP por stdio
// (ex.: Claude Desktop). O painel precisa estar aberto (Iniciar.bat).
// Configuração no cliente:  { "command": "node", "args": ["<caminho>/mcp-stdio.js"] }
const path = require('node:path');
const readline = require('node:readline');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 4317;
const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
let token = process.env.CONTROLE_MCP_TOKEN || '';
if (!token) {
  try {
    const db = new DatabaseSync(path.join(dataDir, 'controle.db'), { readOnly: true });
    const row = db.prepare("SELECT value FROM secrets WHERE key = 'mcp_server.token'").get();
    token = row ? row.value : '';
    db.close();
  } catch { /* banco ainda não existe */ }
}

const out = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(msg) });
    if (res.status === 202) return;
    const text = await res.text();
    if (text) out(JSON.parse(text));
  } catch (e) {
    if (msg && msg.id !== undefined) out({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: `Painel FSFY fora do ar (abra o Iniciar.bat). Detalhe: ${e.message}` } });
  }
});
