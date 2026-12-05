'use strict';
// Saúde do painel para o Claude (ferramenta status_sistema): versão no ar, deploy, sincronizações, disco e memória.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const config = require('../config');
const store = require('../db');
const sync = require('../sync');

function revision() {
  try { return fs.readFileSync(path.join(config.ROOT, '.revision'), 'utf8').trim() || null; } catch { /* sem deploy por git */ }
  try { return require('node:child_process').execFileSync('git', ['rev-parse', 'HEAD'], { cwd: config.ROOT, timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return null; }
}
let cachedRev; const rev = () => (cachedRev === undefined ? (cachedRev = revision()) : cachedRev);

function tail(file, n = 25) {
  try { const t = fs.readFileSync(file, 'utf8').trimEnd().split('\n'); return t.slice(-n); } catch { return null; }
}

function status() {
  const sizeOf = (f) => { try { return Math.round(fs.statSync(f).size / 1048576 * 10) / 10; } catch { return null; } };
  let disk = null;
  try { const s = fs.statfsSync(config.DATA_DIR); disk = { livre_gb: Math.round((s.bavail * s.bsize) / 1e9 * 10) / 10, total_gb: Math.round((s.blocks * s.bsize) / 1e9 * 10) / 10 }; } catch { /* Windows antigo */ }
  const recent = store.all('SELECT integration, job, started_at, finished_at, status, rows, message FROM sync_log ORDER BY id DESC LIMIT 12');
  const errors = store.all("SELECT integration, started_at, status, message FROM sync_log WHERE status NOT IN ('ok', 'skipped') AND started_at >= ? ORDER BY id DESC LIMIT 10", new Date(Date.now() - 86400000).toISOString());
  return {
    versao: config.VERSION, commit: rev(), publicado_em: config.PUBLIC_HOST || null, no_ar_desde: new Date(Date.now() - process.uptime() * 1000).toISOString(),
    node: process.versions.node, servidor: { host: os.hostname(), memoria_livre_mb: Math.round(os.freemem() / 1048576), memoria_total_mb: Math.round(os.totalmem() / 1048576), carga: os.loadavg().map((x) => Math.round(x * 100) / 100), disco: disk },
    banco_mb: sizeOf(config.DB_FILE), sincronizacao: sync.state(), ultimas_sincronizacoes: recent, erros_24h: errors,
    integracoes: { redtrack: !!store.getSecret('redtrack.api_key'), directads: !!store.getSecret('directads.api_key'), vturb: !!store.getSecret('vturb.api_key'), meta_tokens: require('../integrations/meta').tokens().length },
    deploy_automatico: fs.existsSync('/usr/local/sbin/controle-dtc-auto-deploy') ? 'ativo (GitHub → testes → no ar, com volta automática)' : 'não instalado neste servidor',
    deploy_log: tail(path.join(config.DATA_DIR, 'deploy.log')),
  };
}

module.exports = { status, revision: rev };
