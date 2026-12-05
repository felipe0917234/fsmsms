'use strict';
// Agendador e registro das sincronizações.
const store = require('./db');
const config = require('./config');
const redtrack = require('./integrations/redtrack');
const directads = require('./integrations/directads');
const vturb = require('./integrations/vturb');
const fx = require('./fx');
const metaSpend = require('./integrations/meta-spend');
const metaAccounts = require('./meta-account-health');
const { redact } = require('./util');

const spend = require('./spend');

/** Depois de cada sincronização, refaz a mescla "tracking do RedTrack + gasto do DirectAds". */
function remix(range) {
  spend.rebuild();
  // Período sincronizado fora da janela padrão (pedido específico, ou volta de vários dias com o painel fechado).
  if (range && range.from && range.to) spend.rebuild({ from: range.from, to: range.to });
}

const JOBS = {
  meta_billing: { label: 'Meta — cobranças das contas', run: () => require('./meta-billing').sync() },
  meta_accounts: { label: 'Meta — status das contas', run: async () => {
    const [result]=await Promise.all([metaAccounts.sync(), require('./meta-catalog').sync().catch(e => console.error('[config campanhas]',redact(e.message)))]);
    try { await require('./campaign-status').sync(); } catch(e) { console.error('[status campanhas]',redact(e.message)); }
    // Pausas agendadas: tenta assim que a conta bloqueada volta a aceitar alterações.
    try { await require('./pause-pending').run(); } catch(e) { console.error('[pausa agendada]',redact(e.message)); }
    // Cartão e BM dona de cada conta (planilhas da Organização): no máximo a cada 30 minutos, sem prender a rotina.
    require('./org').syncFunding().catch((e) => console.error('[organização]', redact(e.message)));
    return result;
  } },
  meta_spend: { label: 'Meta — gastos oficiais', run: async (opts) => {
    const result = await metaSpend.sync(opts);
    // Entrega por anúncio e divisão do gasto por país, posicionamento e região: no máximo a cada 30 minutos, sem prender
    // nem mudar o resultado da rotina.
    require('./integrations/meta-reports').sync().then((r) => { if (r && r.errors && r.errors.length) console.error('[relatórios Meta]', redact(r.errors.slice(0, 3).join(' | '))); }).catch((e) => console.error('[relatórios Meta]', redact(e.message)));
    // Anúncios rejeitados e com problema: no máximo a cada 15 minutos; depois confere se as rejeições dispararam.
    const review = require('./ad-review');
    review.sync().then((r) => { if (r && r.errors && r.errors.length) console.error('[rejeições]', redact(r.errors.slice(0, 3).join(' | '))); return r && !r.skipped ? review.check() : null; }).catch((e) => console.error('[rejeições]', redact(e.message)))
      // Rastreio de criativos: busca a figura das imagens novas que apareceram nos anúncios (só leitura, no máximo a cada 30 minutos).
      .then(() => require('./creative-tracking').sync()).then((r) => { if (r && r.errors && r.errors.length) console.error('[rastreio de criativos]', redact(r.errors.slice(0, 2).join(' | '))); }).catch((e) => console.error('[rastreio de criativos]', redact(e.message)))
      // Texto principal de cada anúncio e entrega por texto (só leitura, no máximo a cada 30 minutos).
      .then(() => require('./text-tracking').sync()).then((r) => { if (r && r.errors && r.errors.length) console.error('[rastreio de textos]', redact(r.errors.slice(0, 2).join(' | '))); }).catch((e) => console.error('[rastreio de textos]', redact(e.message)));
    return result;
  } },
  redtrack: { label: 'RedTrack', run: async (opts) => {
    const { range, ...r } = await redtrack.sync(opts);
    if (r.skipped) return r;
    remix(range);
    // Vendas do H&W que chegaram sem o clique: com os checkouts novos do RedTrack, tenta casar e lançar (attrib.js).
    try { const a = await require('./attrib').run(); if (a.sent) r.message = `${r.message || ''} · ${a.sent} venda(s) sem clique lançada(s) no RedTrack`.trim(); } catch (e) { console.error(`[vendas sem clique] ${redact(e.message || String(e))}`); }
    return r;
  } },
  directads: { label: 'DirectAds', run: async () => { const r = await directads.sync(); if (!r.skipped) remix(); return r; } },
  vturb: { label: 'VTurb', run: (opts) => vturb.sync(opts) },
  fx: { label: 'Câmbio', run: () => fx.sync() },
  newsbreak_spend: { label: 'NewsBreak — gasto oficial', run: async (opts) => {
    const r = await require('./integrations/newsbreak-spend').sync(opts);
    // Status, orçamento, lance e revisão dos anúncios: no máximo a cada 4 minutos; falha não muda o resultado do gasto.
    try { const a = await require('./integrations/newsbreak-ads').sync(); if (a && !a.skipped && r && r.message) r.message += ` · ${a.ads} anúncio(s), ${a.rejected} rejeitado(s)`; } catch (e) { console.error('[NewsBreak anúncios]', redact(e.message)); }
    return r;
  } },
};
const running = new Map(); // job -> Promise

const specific = (o) => !!(o && (o.full || o.from));

async function runJob(name, opts = {}) {
  const job = JOBS[name];
  if (!job) throw new Error(`Sincronização desconhecida: ${name}`);
  if (running.has(name)) {
    const current = running.get(name);
    // Um pedido específico (período/recarga completa) não pode ser "engolido" pela rotina em andamento.
    if (!specific(opts)) return current;
    await current.catch(() => {});
    if (running.has(name)) return runJob(name, opts);
  }
  const p = (async () => {
    let id = null;
    try {
      const started = new Date().toISOString();
      const ins = store.run('INSERT INTO sync_log (integration, job, started_at, status) VALUES (?, ?, ?, ?)', name, opts.full ? 'completa' : (opts.from ? 'período' : 'rotina'), started, 'running');
      id = Number(ins.lastInsertRowid);
      const r = await job.run(opts);
      const status = r && r.skipped ? 'skipped' : (r && r.partial ? 'partial' : 'ok');
      store.run('UPDATE sync_log SET finished_at = ?, status = ?, rows = ?, message = ? WHERE id = ?', new Date().toISOString(), status, (r && r.rows) || 0, redact((r && r.message) || ''), id);
      // Conversões novas do RedTrack: confere se algum checkout parou de registrar (aviso no celular, uma vez por ocorrência).
      // VSL das conversões sem a chave da VTurb: vínculo pelo clique da página (só grava na tabela própria).
      if ((name === 'redtrack' || name === 'vturb') && ['ok', 'partial'].includes(status)) {
        try { require('./vsl-page').refresh(); } catch (e) { console.error('[vsl]', redact(e.message)); }
      }
      if (name === 'redtrack' && ['ok','partial'].includes(status)) {
        require('./checkout-health').check().catch((e) => console.error('[checkout]', redact(e.message)));
      }
      return { job: name, status, ...r };
    } catch (e) {
      const message = redact(e.message || String(e));
      try { if (id !== null) store.run('UPDATE sync_log SET finished_at = ?, status = ?, message = ? WHERE id = ?', new Date().toISOString(), 'error', message.slice(0, 1000), id); } catch { /* banco indisponível: devolve o erro mesmo assim */ }
      return { job: name, status: 'error', message };
    } finally {
      running.delete(name);
    }
  })();
  running.set(name, p);
  return p;
}

/** As rotinas que uma sincronização completa (botão Atualizar) dispara, na configuração atual. */
function allJobs() {
  const jobs = ['redtrack', 'directads', 'vturb', 'fx'];
  if (store.getSetting('spend.source') === 'meta') jobs.push('meta_spend');
  if (metaAccounts.configured()) jobs.push('meta_accounts', 'meta_billing');
  if (require('./integrations/newsbreak-spend').configured()) jobs.push('newsbreak_spend');
  return jobs;
}

async function runAll(opts = {}) {
  const out = [];
  // Em paralelo: cada integração tem seu próprio limite de chamadas.
  const jobs = allJobs();
  const res = await Promise.all(jobs.map((j) => runJob(j, ['redtrack', 'vturb', 'meta_spend'].includes(j) ? opts : {})));
  out.push(...res);
  return out;
}

/** Depois de cada rodada de sincronização: os gatilhos de segurança avaliam os dados novos. */
function guardTick() {
  return require('./guard').run().catch((e) => { console.error(`[gatilhos] ${redact(e.message || String(e))}`); });
}

let timer = null; let fxTimer = null; let metaTimer = null; let accountTimer = null;
let billingTimer = null; let rulesTimer = null; let nbTimer = null; let directTimer = null;
function schedule() {
  if (timer) clearInterval(timer);
  if (fxTimer) clearInterval(fxTimer);
  if (metaTimer) clearInterval(metaTimer);
  if (accountTimer) clearInterval(accountTimer);
  if (billingTimer) clearInterval(billingTimer);
  if (rulesTimer) clearInterval(rulesTimer);
  if (nbTimer) clearInterval(nbTimer);
  if (directTimer) clearInterval(directTimer);
  if (config.NO_SCHEDULER) return;
  // Vendas fora do H&W (Everflow): o aviso vem da compra no RedTrack, lida de minuto em minuto enquanto houver tráfego.
  directTimer = setInterval(() => { require('./direct-sales').tick().catch((e) => console.error('[vendas diretas]', redact(e.message || String(e)))); }, 60000);
  directTimer.unref();
  // Regras do Gerenciador de campanhas: conferidas a cada minuto, mesmo com a sincronização automática desligada.
  rulesTimer = setInterval(() => { require('./campaign-rules').tick().catch((e) => console.error('[regras]', redact(e.message || String(e)))); }, 60000);
  rulesTimer.unref();
  if (!store.getSetting('sync.enabled')) return;
  const minutes = Math.min(1440, Math.max(5, Number(store.getSetting('sync.interval_minutes')) || 15));
  timer = setInterval(() => { Promise.all([runJob('redtrack'), runJob('directads'), runJob('vturb')].map((p) => p.catch(() => {}))).then(guardTick); }, minutes * 60 * 1000);
  fxTimer = setInterval(() => { runJob('fx').catch(() => {}); }, 6 * 3600 * 1000);
  timer.unref(); fxTimer.unref();
  if (metaAccounts.configured()) {
    billingTimer = setInterval(() => runJob('meta_billing').catch(() => {}), 10 * 60000);
    billingTimer.unref();
    accountTimer = setInterval(() => runJob('meta_accounts').catch(() => {}), 5 * 60000);
    accountTimer.unref();
  }
  // NewsBreak: gasto oficial a cada 5 minutos (o limite da API é muito maior que isso).
  if (require('./integrations/newsbreak-spend').configured()) {
    nbTimer = setInterval(() => runJob('newsbreak_spend').catch(() => {}), 5 * 60000);
    nbTimer.unref();
  }
  if (store.getSetting('spend.source') === 'meta') {
    const minutes = Math.max(2, Math.min(60, Number(store.getSetting('meta.spend_interval_minutes')) || 5));
    metaTimer = setInterval(() => runJob('meta_spend').catch(() => {}), minutes * 60000);
    metaTimer.unref();
  }
}

function start() {
  // Limpa execuções que ficaram "rodando" de um desligamento anterior.
  store.run("UPDATE sync_log SET status = 'error', message = 'Interrompida (o painel foi fechado durante a sincronização).', finished_at = ? WHERE status = 'running'", new Date().toISOString());
  store.run("DELETE FROM sync_log WHERE id NOT IN (SELECT id FROM sync_log ORDER BY id DESC LIMIT 2000)");
  // Fuso do painel diferente do fuso em que os dados foram gravados (ex.: atualização do painel): descarta o que
  // estava por dia no fuso antigo; a sincronização a seguir recarrega tudo no fuso certo.
  if (require('./timezone').apply()) console.log(`  Fuso do painel: ${require('./timezone').current()} — recarregando o histórico do RedTrack neste fuso (alguns minutos).`);
  schedule();
  if (!config.NO_SCHEDULER && store.getSetting('sync.enabled')) setTimeout(() => { runAll().catch(() => {}).then(guardTick); }, 1500).unref();
}

/** Andamento, enxuto, para a tela acompanhar uma sincronização sem pedir o status inteiro. */
function progress() {
  const jobs = {};
  for (const name of Object.keys(JOBS)) {
    const last = store.get('SELECT started_at, finished_at, status, message FROM sync_log WHERE integration = ? ORDER BY id DESC LIMIT 1', name) || null;
    jobs[name] = { label: JOBS[name].label, running: running.has(name), last };
  }
  return { at: new Date().toISOString(), jobs };
}

function state() {
  const last = {};
  for (const name of Object.keys(JOBS)) {
    last[name] = {
      label: JOBS[name].label, running: running.has(name),
      last: store.get('SELECT * FROM sync_log WHERE integration = ? ORDER BY id DESC LIMIT 1', name) || null,
      last_ok: store.get("SELECT * FROM sync_log WHERE integration = ? AND status IN ('ok','partial') ORDER BY id DESC LIMIT 1", name) || null,
    };
  }
  return last;
}

module.exports = { runJob, runAll, allJobs, progress, start, schedule, state, JOBS };
