'use strict';
// Saúde das páginas de venda: junta o que o visitante mediu (tempos de carregamento, erros, player do vídeo, toques)
// com o que o servidor conferiu (página no ar, arquivos, certificado, alterações) e diz, em frases, se algo na página
// explica um dia ruim. Só leitura; não manda aviso nem mexe em página, campanha ou evento.
const store = require('./db');
const tz = require('./timezone');
const config = require('./config');
const { HttpError, dateInTz, isDate, zonedToUtc, addDays } = require('./util');
const check = require('./page-check');

const DAY = 86400000, MAX_TIME = 24 * 3600000, LOAD = 600000, SV = 6;
const KINDS = new Set(['none', 'buy', 'link', 'video', 'control']);
const ANCHOR = /^(#[A-Za-z][A-Za-z0-9_-]{0,50}|d:[a-f0-9]{5,12}|t:vturb-smartplayer)$/;
const text = (s, max = 120) => (typeof s === 'string' ? s.replace(/[\x00-\x1f\x7f]/g, '').slice(0, max) : '');
const opt = (n, max) => (Number.isFinite(n) && n >= 0 ? Math.min(max, Math.floor(n)) : null);
const first = (a, b) => a ?? b;
const most = (a, b) => (a == null ? b : b == null ? a : Math.max(a, b));
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

// ---- entrada: o que o script da página informa a cada sinal -------------------------------------------------------
/** Colunas de saúde da visita. Tempos de carregamento valem a primeira leitura; contagens e maiores valores só sobem. */
function fields(old, b) {
  const p = obj(b.perf), e = obj(b.err), v = obj(b.vid), o = old || {};
  let sample = o.err_sample || '';
  if (Array.isArray(e.list) && e.list.length) {
    const list = e.list.slice(0, 5).filter((x) => Array.isArray(x) && (x[0] === 'j' || x[0] === 'r') && typeof x[1] === 'string').map((x) => [x[0], text(x[1], 200)]);
    if (list.length) sample = JSON.stringify(list);
  }
  return {
    sv: Math.max(o.sv || 0, opt(b.v, 99) || 0),
    ttfb_ms: first(o.ttfb_ms, opt(p.ttfb, LOAD)), fcp_ms: first(o.fcp_ms, opt(p.fcp, LOAD)), dcl_ms: first(o.dcl_ms, opt(p.dcl, LOAD)), load_ms: first(o.load_ms, opt(p.load, LOAD)),
    lcp_ms: most(o.lcp_ms, opt(p.lcp, LOAD)), cls: most(o.cls, opt(p.cls, 100000)),
    vw: first(o.vw, opt(p.vw, 10000)), vh: first(o.vh, opt(p.vh, 10000)), doc_h: most(o.doc_h, opt(p.dh, 200000)),
    net: o.net || (typeof p.net === 'string' && /^[a-z0-9-]{1,12}$/.test(p.net) ? p.net : ''),
    js_errors: Math.max(o.js_errors || 0, opt(e.js, 50) || 0), res_errors: Math.max(o.res_errors || 0, opt(e.res, 50) || 0), err_sample: sample,
    has_player: o.has_player || v.has === 1 ? 1 : 0, buttons: most(o.buttons, opt(v.buttons, 200)),
    player_ms: first(o.player_ms, opt(v.player, MAX_TIME)), play_ms: first(o.play_ms, opt(v.play, MAX_TIME)), offer_ms: first(o.offer_ms, opt(v.offer, MAX_TIME)),
    video_max: most(o.video_max, opt(v.max, 86400)), video_dur: opt(v.dur, 86400) ?? o.video_dur ?? null,
    pitch_s: first(o.pitch_s, opt(v.pitch, 86400)), player_ratio: first(o.player_ratio, opt(v.ratio, 1000)),
  };
}
// Rótulo do elemento tocado. Se vier com cara de código (bloco que contém um script), fica só o nome do elemento.
const label = (value) => { const s = text(value, 60); return /[{};=]|\(\)/.test(s) ? s.split(' ')[0] : s; };
/** Toques da visita (mapa de calor). O mesmo toque pode chegar em mais de um sinal: a chave visita + número evita repetir. */
function recordTaps(row, b, now) {
  if (!Array.isArray(b.taps)) return;
  for (const t of b.taps.slice(0, 10)) {
    if (!t || typeof t !== 'object' || !Number.isSafeInteger(t.n) || t.n < 1 || t.n > 60) continue;
    const x = opt(t.x, 1000), y = opt(t.y, 200000);
    if (x === null || y === null) continue;
    const rx = opt(t.rx, 1000), ry = opt(t.ry, 1000);
    const anchor = typeof t.a === 'string' && ANCHOR.test(t.a) && rx !== null && ry !== null ? t.a : '';
    store.run('INSERT OR IGNORE INTO page_taps (visit_id, n, at, page, vw, x, y, doc_h, anchor, rx, ry, kind, label, rage) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      row.id, t.n, Math.min(now, row.first_at + (opt(t.t, MAX_TIME) || 0)), row.page, opt(t.w, 10000) || 0, x, y, opt(t.h, 200000) || 0,
      anchor, anchor ? rx : null, anchor ? ry : null, KINDS.has(t.k) ? t.k : 'none', label(t.l), t.r === 1 ? 1 : 0);
  }
}

// ---- contas ---------------------------------------------------------------------------------------------------------
const quantile = (list, p) => { if (!list.length) return null; const s = [...list].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const share = (n, d) => (d ? n / d : null);
const pctText = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`);
const secText = (ms) => (ms == null ? '—' : `${(ms / 1000).toFixed(1).replace('.', ',')} s`);
const pageName = (url) => { try { const u = new URL(url); return u.pathname === '/' ? u.hostname : u.pathname; } catch { return url; } };
const hostOf = (url) => { try { return new URL(url).host; } catch { return ''; } };

function ownHosts(pages) {
  const set = new Set(['converteai.net', 'vturb.com', 'vturb.com.br']);
  for (const p of pages) { const h = hostOf(p); if (h) set.add(h.replace(/^www\./, '')); }
  if (config.PUBLIC_HOST) set.add(config.PUBLIC_HOST);
  return [...set];
}
const isOwn = (entry, hosts) => { const m = /https?:\/\/([^/\s]+)/.exec(entry); const h = m ? m[1].toLowerCase() : ''; return !!h && hosts.some((o) => h === o || h.endsWith('.' + o)); };
function samples(row) { try { const l = JSON.parse(row.err_sample || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } }
// "Script error." é o que o navegador informa quando o erro acontece dentro de um script de outro site (pixel, medidor):
// não diz nada sobre a página. Só conta como erro de script a visita que teve algum erro com descrição.
const opaque = (entry) => /^Script error\.?/i.test(entry);
function scriptError(row) {
  if (!(row.js_errors > 0)) return false;
  const list = samples(row).filter((x) => x[0] === 'j');
  return !list.length || list.some((x) => !opaque(x[1]));
}

/** Resumo de um conjunto de visitas. As taxas do vídeo valem para visitas medidas, em páginas com player, que ficaram 10 s ou mais. */
function summarize(rows, exits, playerPages, hosts) {
  const measured = rows.filter((r) => r.sv >= SV);
  const col = (k, list = measured) => list.map((r) => r[k]).filter((v) => v != null);
  const engaged = measured.filter((r) => r.visible_ms >= 10000 && playerPages.has(r.page));
  const loaded = engaged.filter((r) => r.player_ms != null), played = engaged.filter((r) => r.play_ms != null);
  const watched = measured.filter((r) => r.play_ms != null), pitched = watched.filter((r) => r.pitch_s > 0);
  const timed = measured.filter((r) => r.load_ms != null || r.fcp_ms != null);
  const exited = rows.filter((r) => exits.has(r.id)).length;
  return {
    visits: rows.length, measured: measured.length,
    ttfb_p50: quantile(col('ttfb_ms'), 0.5), ttfb_p75: quantile(col('ttfb_ms'), 0.75),
    fcp_p50: quantile(col('fcp_ms'), 0.5), fcp_p75: quantile(col('fcp_ms'), 0.75), lcp_p75: quantile(col('lcp_ms'), 0.75),
    load_p50: quantile(col('load_ms'), 0.5), load_p75: quantile(col('load_ms'), 0.75),
    slow_pct: share(timed.filter((r) => (r.load_ms ?? 0) > 8000 || (r.fcp_ms ?? 0) > 4000).length, timed.length),
    js_error_pct: share(measured.filter(scriptError).length, measured.length),
    res_error_pct: share(measured.filter((r) => r.res_errors > 0).length, measured.length),
    own_error_pct: share(measured.filter((r) => r.res_errors > 0 && samples(r).some((x) => x[0] === 'r' && isOwn(x[1], hosts))).length, measured.length),
    engaged: engaged.length, player_pct: share(loaded.length, engaged.length), player_p50: quantile(col('player_ms', loaded), 0.5),
    play_pct: share(played.length, engaged.length), play_p50: quantile(col('play_ms', played), 0.5),
    watched: watched.length, watch_p50: quantile(col('video_max', watched), 0.5),
    watched_1m_pct: share(watched.filter((r) => r.video_max >= 60).length, watched.length), watched_10m_pct: share(watched.filter((r) => r.video_max >= 600).length, watched.length),
    pitch_pct: share(pitched.filter((r) => r.video_max >= r.pitch_s).length, pitched.length),
    offer_pct: share(measured.filter((r) => r.offer_ms != null).length, measured.length),
    stayed_pct: share(rows.filter((r) => r.visible_ms >= 60000).length, rows.length),
    exits: exited, exit_pct: share(exited, rows.length),
  };
}
function grouped(rows, keyOf, exits, playerPages, hosts, limit = 12) {
  const map = new Map();
  for (const r of rows) { const k = keyOf(r); if (!map.has(k)) map.set(k, []); map.get(k).push(r); }
  return [...map].map(([key, list]) => ({ key, ...summarize(list, exits, playerPages, hosts) })).sort((a, b) => b.visits - a.visits).slice(0, limit);
}

function range(query, now) {
  const timezone = tz.current();
  const date = isDate(query.date) ? query.date : dateInTz(new Date(now), timezone);
  return { timezone, date, start: zonedToUtc(date, 0, timezone).getTime(), end: zonedToUtc(addDays(date, 1), 0, timezone).getTime() };
}
function clockIn(timezone) {
  const f = new Intl.DateTimeFormat('pt-BR', { timeZone: timezone, hour: '2-digit', minute: '2-digit' });
  return (ms) => f.format(new Date(ms));
}

// ---- o que o servidor conferiu --------------------------------------------------------------------------------------
function availability(start, end, page, now) {
  const filter = page ? ' AND target = ?' : '', extra = page ? [page] : [];
  const rows = store.all(`SELECT at, target, ok, status, ms, ttfb_ms, bytes, detail FROM page_checks WHERE kind = 'page' AND at >= ? AND at < ?${filter} ORDER BY at`, start, end, ...extra);
  const base = store.get(`SELECT AVG(ms) AS ms, COUNT(*) AS n FROM page_checks WHERE kind = 'page' AND ok = 1 AND at >= ? AND at < ?${filter}`, start - 7 * DAY, start, ...extra);
  const targets = new Map();
  for (const r of rows) {
    const t = targets.get(r.target) || { page: r.target, total: 0, failed: 0, sum: 0, okCount: 0, max: 0, series: [], incidents: [] };
    t.total++; t.series.push({ at: r.at, ms: r.ms, ok: r.ok });
    if (r.ok) { t.sum += r.ms || 0; t.okCount++; t.max = Math.max(t.max, r.ms || 0); t.open = null; }
    else {
      t.failed++;
      let why = ''; try { why = JSON.parse(r.detail || '{}').error || ''; } catch { /* sem detalhe */ }
      if (t.open) { t.open.to = r.at; t.open.checks++; } else { t.open = { from: r.at, to: r.at, checks: 1, reason: why || 'sem resposta' }; t.incidents.push(t.open); }
    }
    targets.set(r.target, t);
  }
  const list = [...targets.values()].map(({ sum, okCount, open, ...t }) => ({ ...t, avg_ms: okCount ? Math.round(sum / okCount) : null, uptime: share(t.total - t.failed, t.total) }));
  const known = new Set([...check.pages(now), ...list.map((t) => t.page)]);
  const latest = [];
  for (const target of known) {
    if (page && target !== page) continue;
    const last = store.get("SELECT at, ok, status, ms, ttfb_ms, bytes, detail FROM page_checks WHERE kind = 'page' AND target = ? ORDER BY at DESC LIMIT 1", target);
    const assets = store.get("SELECT at, ok, detail FROM page_checks WHERE kind = 'assets' AND target = ? ORDER BY at DESC LIMIT 1", target);
    const parse = (r) => { try { return JSON.parse((r && r.detail) || '{}'); } catch { return {}; } };
    latest.push({ page: target, check: last ? { at: last.at, ok: last.ok, status: last.status, ms: last.ms, ttfb_ms: last.ttfb_ms, bytes: last.bytes, ...parse(last) } : null,
      assets: assets ? { at: assets.at, ok: assets.ok, ...parse(assets) } : null });
  }
  const tls = store.all("SELECT c.target AS host, c.at, c.ok, c.detail FROM page_checks c JOIN (SELECT target, MAX(at) AS at FROM page_checks WHERE kind = 'tls' AND at >= ? GROUP BY target) m ON m.target = c.target AND m.at = c.at WHERE c.kind = 'tls' ORDER BY c.ok, c.target", now - 2 * DAY)
    .map((r) => { let d = {}; try { d = JSON.parse(r.detail || '{}'); } catch { /* sem detalhe */ } return { host: r.host, at: r.at, ok: r.ok, days: d.days ?? null, error: d.error || '', role: d.role || '' }; });
  const changes = store.all(`SELECT at, page, detail FROM page_changes WHERE at >= ? AND at < ?${page ? ' AND page = ?' : ''} ORDER BY at DESC LIMIT 30`, start - 14 * DAY, end, ...extra)
    .map((r) => { let d = {}; try { d = JSON.parse(r.detail || '{}'); } catch { /* sem detalhe */ } return { at: r.at, page: r.page, what: d.what || [], bytes_from: d.bytes_from ?? null, bytes_to: d.bytes_to ?? null, in_day: r.at >= start && r.at < end }; });
  const total = list.reduce((n, t) => n + t.total, 0), failed = list.reduce((n, t) => n + t.failed, 0);
  const oks = rows.filter((r) => r.ok && r.ms != null).map((r) => r.ms);
  return { total, failed, uptime: share(total - failed, total), avg_ms: oks.length ? Math.round(oks.reduce((a, b) => a + b, 0) / oks.length) : null, p95_ms: quantile(oks, 0.95),
    base_ms: base && base.n >= 20 ? Math.round(base.ms) : null, targets: list, latest, tls, changes, every_minutes: check.EVERY / 60000 };
}

// ---- diagnóstico em frases ------------------------------------------------------------------------------------------
function verdict({ day, base, avail, groups, errors, clock, today }) {
  const out = [];
  const add = (level, title, detail) => out.push({ level, title, detail });
  const drop = (a, b) => (a != null && b != null ? b - a : 0);
  // 1. Página no ar, vista pelo servidor.
  if (!avail.total) add('info', 'Sem verificação do servidor neste dia', 'O servidor confere as páginas a cada 5 minutos desde que este acompanhamento foi publicado. Para dias anteriores não há registro.');
  else if (avail.failed) {
    const parts = avail.targets.filter((t) => t.failed).map((t) => `${pageName(t.page)}: ${t.failed} de ${t.total} verificações (${t.incidents.slice(0, 3).map((i) => (i.from === i.to ? clock(i.from) : `${clock(i.from)} às ${clock(i.to)}`) + `, ${i.reason}`).join('; ')})`);
    add('bad', 'A página ficou fora do ar ou respondeu com erro', `${parts.join(' · ')}. Horários no fuso do painel. Cada falha foi confirmada com uma segunda tentativa 3 segundos depois.`);
  } else add('ok', 'Página no ar o dia todo', `Respondeu certo nas ${avail.total} verificações do servidor (uma a cada 5 minutos por página).`);
  if (avail.avg_ms != null && avail.base_ms != null && avail.avg_ms > Math.max(1500, 2.5 * avail.base_ms)) add('warn', 'Hospedagem respondendo devagar', `Tempo médio de resposta ao servidor: ${secText(avail.avg_ms)}, contra ${secText(avail.base_ms)} nos 7 dias anteriores.`);
  // 2. O que a última conferência achou dentro da página.
  for (const l of avail.latest) {
    const c = l.check;
    if (c && c.ok && (c.problems || []).length) add('bad', `Falta algo em ${pageName(l.page)}`, c.problems.join(' '));
    if (l.assets && !l.assets.ok) add('bad', `Arquivos de ${pageName(l.page)} não carregam`, `${l.assets.failed.length} de ${l.assets.total} arquivos conferidos falharam: ${l.assets.failed.slice(0, 3).map((f) => `${f.url.split('/').pop() || f.url} (${f.status || f.error})`).join(', ')}${l.assets.failed.length > 3 ? '…' : ''}.`);
  }
  for (const c of avail.changes.filter((x) => x.in_day)) add('warn', `${pageName(c.page)} foi alterada neste dia`, `Mudança vista às ${clock(c.at)} (fuso do painel): ${c.what.join('; ')}. Se o resultado piorou depois desse horário, comece por aqui.`);
  for (const t of avail.tls) {
    if (!t.ok) add('bad', `Certificado de ${t.host} com problema`, `${t.error || 'certificado inválido'}. O navegador mostra aviso de site inseguro e o visitante não chega à página.`);
    else if (t.days != null && t.days < 10) add('warn', `Certificado de ${t.host} vence em ${t.days} dias`, 'Renove antes do vencimento para a página não sair do ar.');
  }
  // 3. O que os visitantes mediram.
  if (!day.visits) add('info', 'Nenhuma visita registrada neste dia', 'Sem visitas não há o que medir na página. Confira se as campanhas estão entregando e se o script do Ao vivo está na página.');
  else if (day.measured < 30) add('info', 'Poucas visitas medidas', `${day.measured} de ${day.visits} visitas trouxeram as medidas novas (carregamento, vídeo, erros). ${today ? 'Abas abertas antes da publicação continuam com o script antigo até recarregar.' : 'As medidas começaram em 19/11/2026.'}`);
  else {
    if (day.fcp_p75 != null && day.fcp_p75 > 4000) add('warn', 'Página demorando para aparecer', `Em 1 de cada 4 visitas a página levou mais de ${secText(day.fcp_p75)} para mostrar o primeiro conteúdo${base.fcp_p75 != null ? ` (7 dias anteriores: ${secText(base.fcp_p75)})` : ''}.`);
    else if (day.fcp_p75 != null && base.fcp_p75 != null && day.fcp_p75 > 1.5 * base.fcp_p75 && day.fcp_p75 - base.fcp_p75 > 700) add('warn', 'Página mais lenta que o normal', `Primeiro conteúdo em ${secText(day.fcp_p75)} (75% das visitas), contra ${secText(base.fcp_p75)} nos 7 dias anteriores.`);
    else if (day.fcp_p75 != null) add('ok', 'Carregamento normal', `75% das visitas viram o primeiro conteúdo em até ${secText(day.fcp_p75)}; carregamento completo em até ${secText(day.load_p75)}${base.fcp_p75 != null ? `. Nos 7 dias anteriores: ${secText(base.fcp_p75)}` : ''}.`);
    if (day.engaged >= 20) {
      const baseOk = base.engaged >= 50;
      if (day.player_pct < 0.7) add('bad', 'O player do vídeo não está carregando', `Carregou em ${pctText(day.player_pct)} das ${day.engaged} visitas que ficaram 10 s ou mais${baseOk ? ` (7 dias anteriores: ${pctText(base.player_pct)})` : ''}. Sem player não há VSL.`);
      else if (day.player_pct < 0.9 || (baseOk && drop(day.player_pct, base.player_pct) > 0.1)) add('warn', 'Player do vídeo carregando menos que o normal', `Carregou em ${pctText(day.player_pct)} das visitas que ficaram 10 s ou mais${baseOk ? `, contra ${pctText(base.player_pct)} nos 7 dias anteriores` : ''}.`);
      else add('ok', 'Player do vídeo carregando', `Carregou em ${pctText(day.player_pct)} das visitas que ficaram 10 s ou mais, em ${secText(day.player_p50)} (mediana).`);
      const fall = baseOk ? drop(day.play_pct, base.play_pct) : 0;
      if (baseOk && fall >= 0.15 && day.play_pct < 0.75 * base.play_pct) add(fall >= 0.3 ? 'bad' : 'warn', 'Menos gente dando play no vídeo', `Play em ${pctText(day.play_pct)} das visitas que ficaram 10 s ou mais, contra ${pctText(base.play_pct)} nos 7 dias anteriores. Veja abaixo se a queda é de uma rota, aparelho ou navegador.`);
      else if (!baseOk && day.play_pct < 0.35) add('warn', 'Pouca gente dando play no vídeo', `Play em ${pctText(day.play_pct)} das visitas que ficaram 10 s ou mais. Ainda não há 7 dias de histórico para comparar.`);
      else add('ok', 'Vídeo iniciando normalmente', `Play em ${pctText(day.play_pct)} das visitas que ficaram 10 s ou mais${baseOk ? ` (7 dias anteriores: ${pctText(base.play_pct)})` : ''}.`);
    }
    if (day.own_error_pct > 0.03 && day.own_error_pct > (base.own_error_pct || 0) + 0.02) {
      const top = errors.files.find((f) => f.own);
      add('warn', 'Arquivos da página falhando para visitantes', `${pctText(day.own_error_pct)} das visitas tiveram arquivo da página ou do vídeo que não carregou${top ? ` (mais comum: ${top.text.split('/').pop()}, ${top.visits} visitas)` : ''}.`);
    }
    if (day.js_error_pct > 0.1 && day.js_error_pct > (base.js_error_pct || 0) + 0.05) add('warn', 'Mais erros de script que o normal', `${pctText(day.js_error_pct)} das visitas tiveram erro de script${base.measured >= 50 ? `, contra ${pctText(base.js_error_pct)} nos 7 dias anteriores` : ''}${errors.scripts.some((e) => !opaque(e.text)) ? `. Mais comum: ${errors.scripts.find((e) => !opaque(e.text)).text.replace(/\.$/, '')}` : ''}.`);
    if (day.visits >= 150 && base.visits >= 300 && base.exit_pct > 0 && day.exit_pct < 0.5 * base.exit_pct) add('warn', 'Menos gente clicando no botão de compra', `${pctText(day.exit_pct)} das visitas clicaram no botão (${day.exits}), contra ${pctText(base.exit_pct)} nos 7 dias anteriores.${today ? ' O dia ainda está aberto e a oferta só aparece no fim do vídeo: as visitas recentes ainda podem clicar.' : ''}`);
    // Uma rota, aparelho ou navegador muito pior que o resto (caso real de 18/11: o vídeo não iniciava só na rota do endereço do anúncio).
    for (const [name, list] of [['Na rota', groups.route], ['No aparelho', groups.device], ['No navegador', groups.browser]]) {
      for (const g of list) {
        const others = list.filter((x) => x !== g), n = others.reduce((s, x) => s + x.engaged, 0);
        if (g.engaged < 15 || n < 15) continue;
        const rest = { play: others.reduce((s, x) => s + (x.play_pct || 0) * x.engaged, 0) / n, player: others.reduce((s, x) => s + (x.player_pct || 0) * x.engaged, 0) / n };
        if (rest.player - g.player_pct > 0.25) add('bad', `${name} ${g.key} o player quase não carrega`, `Carrega em ${pctText(g.player_pct)} das visitas; no restante, ${pctText(rest.player)}.`);
        else if (rest.play - g.play_pct > 0.3) add('bad', `${name} ${g.key} o vídeo quase não inicia`, `Play em ${pctText(g.play_pct)} das ${g.engaged} visitas que ficaram 10 s ou mais; no restante, ${pctText(rest.play)}.`);
      }
    }
  }
  const order = { bad: 0, warn: 1, info: 2, ok: 3 };
  out.sort((a, b) => order[a.level] - order[b.level]);
  const bad = out.filter((x) => x.level === 'bad').length, warn = out.filter((x) => x.level === 'warn').length;
  const headline = bad ? `${bad === 1 ? 'Um problema' : `${bad} problemas`} na página neste dia${warn ? ` e ${warn === 1 ? 'um ponto' : `${warn} pontos`} de atenção` : ''}.`
    : warn ? `${warn === 1 ? 'Um ponto' : `${warn} pontos`} de atenção na página neste dia.`
      : day.measured >= 30 && avail.total ? 'Nada indica problema na página neste dia. Se o dia está ruim, a causa deve estar fora dela: preço do clique, criativos, contas ou checkout.'
        : 'Ainda não há dados suficientes para julgar a página neste dia.';
  return { headline, level: bad ? 'bad' : warn ? 'warn' : day.measured >= 30 && avail.total ? 'ok' : 'info', items: out };
}

/** Relatório do dia. query: { date (AAAA-MM-DD no fuso do painel), page }. */
function report(query = {}, now = Date.now()) {
  const { timezone, date, start, end } = range(query, now);
  const today = date === dateInTz(new Date(now), timezone);
  const page = text(query.page, 700);
  const cols = 'id, page, shown, device, browser, first_at, visible_ms, sv, ttfb_ms, fcp_ms, lcp_ms, load_ms, js_errors, res_errors, err_sample, has_player, player_ms, play_ms, offer_ms, video_max, pitch_s';
  const all = store.all(`SELECT ${cols} FROM page_visits WHERE first_at >= ? AND first_at < ? AND lower(source) != 'dtc_verificacao'${page ? ' AND page = ?' : ''}`, start - 7 * DAY, end, ...(page ? [page] : []));
  const exits = new Set(store.all('SELECT DISTINCT visit_id FROM page_checkouts WHERE at >= ?', start - 7 * DAY).map((r) => r.visit_id));
  const playerPages = new Set(all.filter((r) => r.has_player).map((r) => r.page));
  const rows = all.filter((r) => r.first_at >= start), before = all.filter((r) => r.first_at < start);
  const pages = [...new Set([...store.all('SELECT DISTINCT page FROM page_visits WHERE first_at >= ? AND first_at < ? ORDER BY page LIMIT 200', start - 7 * DAY, end).map((r) => r.page), ...check.pages(now)])].sort();
  const hosts = ownHosts(pages);
  const day = summarize(rows, exits, playerPages, hosts), base = summarize(before, exits, playerPages, hosts);
  base.days = new Set(before.filter((r) => r.sv >= SV).map((r) => Math.floor((r.first_at - start) / DAY))).size;
  const groups = {
    page: grouped(rows, (r) => r.page, exits, playerPages, hosts),
    route: grouped(rows, (r) => (r.shown ? hostOf(r.shown) : 'endereço da própria página'), exits, playerPages, hosts),
    device: grouped(rows, (r) => r.device || 'Não informado', exits, playerPages, hosts),
    browser: grouped(rows, (r) => r.browser || 'Outro', exits, playerPages, hosts),
    hour: grouped(rows, (r) => Math.max(0, Math.min(23, Math.floor((r.first_at - start) / 3600000))), exits, playerPages, hosts, 24).sort((a, b) => a.key - b.key),
  };
  const tally = new Map();
  for (const r of rows) for (const [kind, entry] of samples(r)) { const k = kind + entry; const t = tally.get(k) || { kind, text: entry, visits: 0, own: kind === 'r' && isOwn(entry, hosts) }; t.visits++; tally.set(k, t); }
  const ranked = [...tally.values()].sort((a, b) => b.visits - a.visits);
  const errors = { files: ranked.filter((e) => e.kind === 'r').slice(0, 15), scripts: ranked.filter((e) => e.kind === 'j').slice(0, 15) };
  const avail = availability(start, end, page, now);
  return { date, timezone, today, generated_at: now, page, pages, day, base, groups, errors, availability: avail,
    verdict: verdict({ day, base, avail, groups, errors, clock: clockIn(timezone), today }), measured_since: '2026-11-19' };
}
/** Versão curta para o conector de IA. */
function brief(query = {}, now = Date.now()) {
  const r = report(query, now), a = r.availability;
  const slim = (g) => g.map(({ key, visits, measured, fcp_p75, load_p75, player_pct, play_pct, exit_pct }) => ({ chave: key, visitas: visits, medidas: measured, primeiro_conteudo_p75_ms: fcp_p75, carregamento_p75_ms: load_p75, player_carregou: player_pct, deu_play: play_pct, clicou_no_botao: exit_pct }));
  return { dia: r.date, fuso: r.timezone, dia_aberto: r.today, pagina: r.page || 'todas', conclusao: r.verdict.headline, pontos: r.verdict.items.map((i) => ({ nivel: i.level, titulo: i.title, detalhe: i.detail })),
    visitantes_do_dia: r.day, sete_dias_anteriores: r.base,
    servidor: { verificacoes: a.total, falhas: a.failed, resposta_media_ms: a.avg_ms, resposta_media_7_dias_ms: a.base_ms,
      paginas: a.latest.map((l) => ({ pagina: l.page, ultima_verificacao: l.check ? new Date(l.check.at).toISOString() : null, no_ar: l.check ? !!l.check.ok : null, resposta_ms: l.check?.ms ?? null, itens: l.check?.facts || null, problemas: l.check?.problems || [], arquivos_com_falha: l.assets?.failed || [] })),
      certificados: a.tls, alteracoes: a.changes.map((c) => ({ quando: new Date(c.at).toISOString(), pagina: c.page, o_que_mudou: c.what })) },
    por_pagina: slim(r.groups.page), por_rota: slim(r.groups.route), por_aparelho: slim(r.groups.device), por_navegador: slim(r.groups.browser),
    erros_de_arquivo: r.errors.files.slice(0, 8), erros_de_script: r.errors.scripts.slice(0, 8),
    observacoes: ['Taxas do vídeo valem para visitas medidas, em páginas com player, que ficaram 10 s ou mais.', 'As medidas dos visitantes começaram em 19/11/2026; antes disso só há visitas, tempo na página e cliques no botão.', 'O servidor confere as páginas a cada 5 minutos a partir da VPS; o tempo de resposta não é o do visitante.'] };
}

// ---- mapa de calor --------------------------------------------------------------------------------------------------
function knownPage(page, now) {
  const own = (store.getSetting('page_live.config') || {}).origins || [];
  let u; try { u = new URL(page); } catch { throw new HttpError(400, 'Página inválida.'); }
  if (!own.includes(u.origin) || !store.get('SELECT 1 AS ok FROM page_visits WHERE page = ? AND first_at >= ? LIMIT 1', page, now - 31 * DAY)) throw new HttpError(404, 'Página sem visitas registradas.');
  return u;
}
/** Toques de uma página num período. query: { page, date, days (1 a 30), device: mobile | desktop }. */
function heatmap(query = {}, now = Date.now()) {
  const { timezone, date, end } = range(query, now);
  const days = Math.max(1, Math.min(30, Math.floor(Number(query.days)) || 1));
  const start = zonedToUtc(addDays(date, 1 - days), 0, timezone).getTime();
  const pages = store.all('SELECT page, COUNT(*) AS taps FROM page_taps WHERE at >= ? AND at < ? GROUP BY page ORDER BY taps DESC LIMIT 40', start, end);
  const page = text(query.page, 700) || (pages[0] ? pages[0].page : '');
  if (!page) return { date, days, timezone, page: '', pages, taps: [], total: 0, elements: [], reach: [], visits: 0 };
  const mobile = query.device !== 'desktop';
  const size = mobile ? 'vw > 0 AND vw < 768' : 'vw >= 768';
  const total = store.get(`SELECT COUNT(*) AS n FROM page_taps WHERE page = ? AND at >= ? AND at < ? AND ${size}`, page, start, end).n;
  const taps = store.all(`SELECT x, y, doc_h, vw, anchor, rx, ry, kind, rage FROM page_taps WHERE page = ? AND at >= ? AND at < ? AND ${size} ORDER BY at DESC LIMIT 6000`, page, start, end)
    .map((t) => [t.x, t.y, t.doc_h, t.vw, t.anchor, t.rx, t.ry, t.kind, t.rage]);
  const elements = store.all(`SELECT label, kind, COUNT(*) AS taps, COUNT(DISTINCT visit_id) AS visits, SUM(rage) AS rage FROM page_taps WHERE page = ? AND at >= ? AND at < ? AND ${size} GROUP BY label, kind ORDER BY taps DESC LIMIT 40`, page, start, end);
  const visits = store.all(`SELECT scroll, doc_h, vw, player_ratio FROM page_visits WHERE page = ? AND first_at >= ? AND first_at < ? AND ${size}`, page, start, end);
  const reach = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((d) => ({ depth: d, share: share(visits.filter((v) => v.scroll >= d).length, visits.length) }));
  return { date, days, timezone, page, device: mobile ? 'mobile' : 'desktop', pages, taps, total, elements, reach, visits: visits.length,
    width: quantile(visits.map((v) => v.vw).filter(Boolean), 0.5), player_ratio: quantile(visits.map((v) => v.player_ratio).filter(Boolean), 0.5) };
}

// ---- retrato da página para o mapa de calor -------------------------------------------------------------------------
// O painel mostra o HTML da própria página, sem nenhum script, dentro de um quadro isolado. Assim abrir o mapa não
// gera visita, clique no RedTrack nem evento de pixel. A política de conteúdo da resposta impede qualquer script.
const frames = new Map();
function clean(html, page) {
  let s = html.replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '').replace(/<script\b[^>]*>/gi, '')
    .replace(/<noscript\b[\s\S]*?<\/noscript\s*>/gi, '')
    .replace(/<(iframe|object|embed)\b[\s\S]*?<\/\1\s*>/gi, '').replace(/<(iframe|object|embed|base)\b[^>]*>/gi, '')
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh[^>]*>/gi, '')
    .replace(/<link\b[^>]*\brel\s*=\s*["']?(?:preload|prefetch|dns-prefetch|preconnect|modulepreload|manifest)\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  const head = `<base href="${page.replace(/"/g, '&quot;')}"><meta name="referrer" content="no-referrer"><style>.elementor-invisible{visibility:visible!important}*{animation:none!important;transition:none!important}html{scroll-behavior:auto!important}</style>`;
  return /<head\b[^>]*>/i.test(s) ? s.replace(/<head\b[^>]*>/i, (m) => m + head) : head + s;
}
async function frame(query = {}, now = Date.now(), fetcher = check.timed) {
  const page = text(query.page, 700);
  const u = knownPage(page, now);
  let hit = frames.get(page);
  if (!hit || now - hit.at > 5 * 60000 || now < hit.at) {
    let r;
    try { r = await fetcher(page); } catch { throw new HttpError(502, 'Não foi possível ler a página agora.'); }
    let final; try { final = new URL(r.url || page).origin; } catch { final = ''; }
    if (r.status !== 200 || final !== u.origin) throw new HttpError(502, `A página respondeu ${r.status}${final && final !== u.origin ? ' em outro endereço' : ''}.`);
    hit = { at: now, html: clean(r.text, page) };
    if (frames.size > 20) frames.clear();
    frames.set(page, hit);
  }
  const o = u.origin;
  return { __raw: hit.html, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `default-src 'none'; img-src ${o} https: data:; style-src ${o} https: 'unsafe-inline'; font-src ${o} https: data:; base-uri ${o}; form-action 'none'; frame-ancestors 'self'; sandbox allow-same-origin` } };
}

module.exports = { fields, recordTaps, report, brief, heatmap, frame, clean, summarize, SV };
