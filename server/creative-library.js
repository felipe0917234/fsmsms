'use strict';
// Biblioteca de criativos: o que não cabe no nome do criativo fica aqui, por código-base (PH-IMG05).
// Ângulo, gancho, formato, editor, de qual criativo ele nasceu, situação e link do arquivo são informados por você.
// O desempenho ao lado vem dos mesmos números do relatório por criativo (as versões e ganchos somam no código).
// Nada aqui é enviado à Meta nem altera anúncio.
const store = require('./db');
const naming = require('./naming');
const { HttpError } = require('./util');

const STATUSES = ['Testando', 'Validado', 'Vencedor', 'Perdedor', 'Aposentado'];
const NO_ANGLE = '(sem ângulo)';
const FIELDS = { angle: 60, hook: 160, format: 20, editor: 60, origin: 80, note: 400 };
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const BASE = /^[A-Z]{2,4}-(IMG|VID|CAR)\d{2,3}$/;

const all = () => new Map(store.all('SELECT * FROM creative_library').map((r) => [r.code, r]));
/** Código-base → ângulo, para a dimensão "ângulo" dos relatórios. */
const angles = () => new Map(store.all("SELECT code, angle FROM creative_library WHERE angle != ''").map((r) => [r.code, r.angle]));

/** Cria ou altera a ficha de um criativo. Só os campos enviados mudam. */
function save(code, patch = {}) {
  const c = naming.creativeBase(text(code, 80));
  if (!c || /^\(/.test(c)) throw new HttpError(400, 'Informe o código do criativo, como PH-IMG05.');
  const prev = store.get('SELECT * FROM creative_library WHERE code = ?', c) || { angle: '', hook: '', format: '', editor: '', origin: '', status: '', link: '', note: '', created_on: '' };
  const next = { ...prev };
  for (const [k, max] of Object.entries(FIELDS)) if (patch[k] !== undefined) next[k] = text(patch[k], max);
  if (patch.origin !== undefined && next.origin) next.origin = naming.creativeBase(next.origin);
  if (next.origin && next.origin === c) throw new HttpError(400, 'A origem é o criativo de onde este nasceu: não pode ser ele mesmo.');
  if (patch.status !== undefined) { const s = text(patch.status, 20); if (s && !STATUSES.includes(s)) throw new HttpError(400, `Situação: escolha ${STATUSES.join(', ')}.`); next.status = s; }
  if (patch.link !== undefined) {
    const l = text(patch.link, 300);
    if (l) { let u; try { u = new URL(l); } catch { u = null; } if (!u || !['http:', 'https:'].includes(u.protocol)) throw new HttpError(400, 'Link: cole o endereço completo, começando com https://.'); }
    next.link = l;
  }
  if (patch.created_on !== undefined) { const d = text(patch.created_on, 10); if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new HttpError(400, 'Data de criação: use a data no formato do calendário.'); next.created_on = d; }
  store.run(`INSERT INTO creative_library(code,angle,hook,format,editor,origin,status,link,note,created_on,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(code) DO UPDATE SET angle=excluded.angle,hook=excluded.hook,format=excluded.format,editor=excluded.editor,origin=excluded.origin,status=excluded.status,link=excluded.link,note=excluded.note,created_on=excluded.created_on,updated_at=excluded.updated_at`,
  c, next.angle, next.hook, next.format, next.editor, next.origin, next.status, next.link, next.note, next.created_on, new Date().toISOString());
  return { ...store.get('SELECT * FROM creative_library WHERE code = ?', c) };
}

function remove(code) {
  const c = text(code, 80);
  if (!store.get('SELECT code FROM creative_library WHERE code = ?', c)) throw new HttpError(404, 'Criativo não está na biblioteca.');
  store.run('DELETE FROM creative_library WHERE code = ?', c);
  return { removed: true, code: c };
}

const pick = (r) => ({ spend: r.spend, revenue: r.revenue, profit: r.profit, roas: r.roas, purchases: r.purchases, cpa: r.cpa, clicks: r.clicks, ic: r.ic, cpc: r.cpc });

/**
 * A planilha de criativos de um período: todo criativo com tráfego no período e todo criativo cadastrado, com a ficha,
 * o desempenho e quantos anúncios dele a Meta rejeitou. Maior gasto primeiro.
 */
function report({ from, to, filters = {} }) {
  const metrics = require('./metrics'); const lib = all();
  const b = metrics.breakdown({ from, to, dim: 'creative', filters });
  const review = new Map();
  for (const r of store.all('SELECT name, status, COUNT(*) AS n FROM meta_ad_review GROUP BY name, status')) {
    const k = naming.creativeBase(r.name); const g = review.get(k) || { ads: 0, rejected: 0 };
    g.ads += r.n; if (r.status === 'DISAPPROVED') g.rejected += r.n; review.set(k, g);
  }
  const rows = new Map();
  const row = (code) => {
    if (!rows.has(code)) {
      const l = lib.get(code) || null; const m = BASE.exec(code); const rv = review.get(code) || { ads: 0, rejected: 0 };
      rows.set(code, { code, standard: !!m, type: m ? m[1] : '', registered: !!l, angle: l ? l.angle : '', hook: l ? l.hook : '', format: l ? l.format : '', editor: l ? l.editor : '', origin: l ? l.origin : '',
        status: l ? l.status : '', link: l ? l.link : '', note: l ? l.note : '', created_on: l ? l.created_on : '', perf: null, fb: null, ads: rv.ads, rejected: rv.rejected });
    }
    return rows.get(code);
  };
  for (const r of b.rows) { if (!r.label || /^\(|^ID /.test(r.label)) continue; const x = row(r.label); x.perf = pick(r); x.fb = r.fb ? { cpm: r.fb.cpm, ctr: r.fb.ctr, cpc: r.fb.cpc, impressions: r.fb.impressions } : null; }
  for (const code of lib.keys()) row(code);
  const list = [...rows.values()].sort((a, b2) => ((b2.perf ? b2.perf.spend : -1) - (a.perf ? a.perf.spend : -1)) || a.code.localeCompare(b2.code));
  // Resumo por ângulo: soma dos criativos de cada um (sem média de médias).
  const byAngle = new Map();
  for (const x of list) {
    if (!x.perf) continue; const k = x.angle || NO_ANGLE; const g = byAngle.get(k) || { angle: k, creatives: 0, spend: 0, revenue: 0, purchases: 0, clicks: 0 };
    g.creatives++; g.spend += x.perf.spend; g.revenue += x.perf.revenue; g.purchases += x.perf.purchases; g.clicks += x.perf.clicks; byAngle.set(k, g);
  }
  const angleRows = [...byAngle.values()].map((g) => ({ ...g, profit: g.revenue - g.spend, roas: g.spend > 0 ? g.revenue / g.spend : null, cpa: g.purchases > 0 ? g.spend / g.purchases : null })).sort((a, b2) => b2.spend - a.spend);
  const uniq = (k) => [...new Set([...lib.values()].map((l) => l[k]).filter(Boolean))].sort((a, b2) => a.localeCompare(b2, 'pt-BR'));
  return { from, to, currency: b.currency, statuses: STATUSES, creatives: list, angles: angleRows, total: pick(b.total),
    counts: { total: list.length, registered: list.filter((x) => x.registered).length, with_angle: list.filter((x) => x.angle).length, standard: list.filter((x) => x.standard).length, with_traffic: list.filter((x) => x.perf).length },
    vocabulary: { angles: uniq('angle'), formats: uniq('format'), editors: uniq('editor') } };
}

module.exports = { STATUSES, NO_ANGLE, all, angles, save, remove, report };
