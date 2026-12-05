'use strict';
// Organização da contingência: as planilhas do painel.
//   Contas    uma linha por conta de anúncio: código novo (CAnn), situação na Meta, cartão, BM dona, se já está
//             compartilhada com a BM principal, fornecedor, custo, limite e observações.
//   Cartões   um por cartão (bandeira e 4 últimos dígitos), com as contas em que está e o gasto delas.
//   BMs, perfis, páginas e domínios: cadastro simples, editável.
// O cartão e a BM dona de cada conta são lidos da Meta (GET). O resto é informado por você e fica só no painel:
// nada aqui renomeia, pausa ou altera conta, cartão, BM ou campanha na Meta nem no DirectAds.
// Do cartão só existem a bandeira e os 4 últimos dígitos. Número completo, validade e código não são aceitos.
const store = require('./db');
const meta = require('./integrations/meta');
const accountDirectory = require('./account-directory');
const accountScope = require('./account-scope');
const { HttpError, dateInTz, addDays } = require('./util');

const FUNDING_EVERY_MS = 30 * 60000;
const CODE = /^CA\d{2,3}$/;
const STAGES = ['Aquecendo', 'Rodando', 'Reserva', 'Em recurso', 'Descartada'];
const KINDS = {
  card: { label: 'Cartões', one: 'cartão', name: 'Apelido', id_label: 'Cartão', statuses: ['Ativo', 'Reserva', 'Bloqueado', 'Cancelado'], fields: [
    { key: 'brand', label: 'Bandeira', type: 'text' }, { key: 'last4', label: 'Final', type: 'last4' }, { key: 'issuer', label: 'Banco / emissor', type: 'text' },
    { key: 'holder', label: 'Titular', type: 'text' }, { key: 'limit', label: 'Limite', type: 'number' }, { key: 'due_day', label: 'Dia do vencimento', type: 'day' }] },
  bm: { label: 'BMs', one: 'BM', name: 'Nome', id_label: 'ID da BM', statuses: ['Ativa', 'Restrita', 'Desabilitada', 'Reserva'], fields: [
    { key: 'role', label: 'Papel', type: 'select', options: ['Principal', 'Origem das contas', 'Reserva'] }, { key: 'supplier', label: 'Fornecedor', type: 'text' },
    { key: 'acquired_at', label: 'Comprada em', type: 'date' }, { key: 'cost', label: 'Custo', type: 'number' }] },
  profile: { label: 'Perfis', one: 'perfil', name: 'Nome', id_label: 'ID / login', statuses: ['Ativo', 'Restrito', 'Caiu', 'Reserva'], fields: [
    { key: 'role', label: 'Uso', type: 'text' }, { key: 'supplier', label: 'Fornecedor', type: 'text' }, { key: 'acquired_at', label: 'Comprado em', type: 'date' }, { key: 'cost', label: 'Custo', type: 'number' }] },
  page: { label: 'Páginas', one: 'página', name: 'Nome', id_label: 'ID da página', statuses: ['Ativa', 'Restrita', 'Caiu', 'Reserva'], fields: [
    { key: 'bm', label: 'BM', type: 'text' }, { key: 'used_in', label: 'Usada em', type: 'text' }] },
  domain: { label: 'Domínios', one: 'domínio', name: 'Domínio', id_label: 'Rota / pasta', statuses: ['Ativo', 'Reserva', 'Bloqueado', 'Aposentado'], fields: [
    { key: 'reason', label: 'Motivo do bloqueio', type: 'text' }, { key: 'blocked_at', label: 'Bloqueado em', type: 'date' }, { key: 'use', label: 'Uso', type: 'text' }, { key: 'registrar', label: 'Onde está registrado', type: 'text' }, { key: 'acquired_at', label: 'Comprado em', type: 'date' }] },
};

const text = (v, max = 120) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const parse = (s) => { try { const o = JSON.parse(s || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; } };
const round2 = (v) => Math.round(v * 100) / 100;
/** Sequência longa de dígitos (com ou sem espaço, ponto ou hífen no meio): parece número de cartão inteiro. */
const longDigits = (v) => /(?:\d[ .-]?){9,}/.test(String(v ?? ''));

/** "VISA *1111" → chave VISA*1111, bandeira e final. Formas de pagamento sem final ficam com o texto inteiro. */
function cardKey(display) {
  const d = text(display, 60); if (!d) return null;
  const m = /^(.*?)[\s*·.-]*(\d{4})$/.exec(d);
  if (!m || !m[1].trim()) return { key: d.toUpperCase(), brand: d, last4: '' };
  const brand = m[1].replace(/[^A-Za-zÀ-ÿ0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  return { key: `${brand.toUpperCase()}*${m[2]}`, brand, last4: m[2] };
}
const cardLabel = (a) => { const d = a.data || {}; const base = [d.brand, d.last4 ? `*${d.last4}` : ''].filter(Boolean).join(' ') || a.external_id; return a.name ? `${a.name} · ${base}` : base; };

// ---- cadastros (cartões, BMs, perfis, páginas, domínios) ---------------------------------
function kindOf(kind) { const k = KINDS[kind]; if (!k) throw new HttpError(400, 'Planilha desconhecida.'); return k; }
const rowOf = (r) => ({ id: r.id, kind: r.kind, name: r.name, external_id: r.external_id, status: r.status, data: parse(r.data), note: r.note, origin: r.origin, created_at: r.created_at, updated_at: r.updated_at });
function assets(kind) { kindOf(kind); return store.all('SELECT * FROM org_assets WHERE kind = ? ORDER BY id', kind).map(rowOf); }

function fieldValue(f, v) {
  if (v === undefined) return undefined;
  if (f.type === 'number') { if (v === null || v === '') return null; const n = Number(String(v).replace(',', '.')); if (!Number.isFinite(n) || n < 0 || n > 1e9) throw new HttpError(400, `${f.label}: informe um número maior ou igual a zero.`); return round2(n); }
  if (f.type === 'day') { if (v === null || v === '') return null; const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 31) throw new HttpError(400, `${f.label}: dia de 1 a 31.`); return n; }
  if (f.type === 'date') { const s = text(v, 10); if (s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new HttpError(400, `${f.label}: use a data no formato do calendário.`); return s; }
  if (f.type === 'last4') { const s = text(v, 12); if (s && !/^\d{4}$/.test(s)) throw new HttpError(400, 'Final do cartão: só os 4 últimos dígitos.'); return s; }
  if (f.type === 'select') { const s = text(v, 40); if (s && !f.options.includes(s)) throw new HttpError(400, `${f.label}: escolha ${f.options.join(', ')}.`); return s; }
  return text(v);
}

/** Cria (sem id) ou altera (com id) uma linha de cadastro. Só os campos enviados mudam. */
function saveAsset(kind, input = {}, { origin = 'painel' } = {}) {
  const k = kindOf(kind); const now = new Date().toISOString();
  const id = input.id == null || input.id === '' ? null : Number(input.id);
  const prev = id ? store.get('SELECT * FROM org_assets WHERE id = ? AND kind = ?', id, kind) : null;
  if (id && !prev) throw new HttpError(404, 'Linha não encontrada.');
  const data = prev ? parse(prev.data) : {};
  for (const f of k.fields) { const v = fieldValue(f, (input.data || {})[f.key]); if (v !== undefined) data[f.key] = v; }
  const next = { name: input.name === undefined ? (prev ? prev.name : '') : text(input.name), external_id: input.external_id === undefined ? (prev ? prev.external_id : '') : text(input.external_id, 80),
    status: input.status === undefined ? (prev ? prev.status : '') : text(input.status, 40), note: input.note === undefined ? (prev ? prev.note : '') : text(input.note, 400) };
  if (next.status && !k.statuses.includes(next.status)) throw new HttpError(400, `Situação: escolha ${k.statuses.join(', ')}.`);
  if (kind === 'card') {
    if ([next.name, next.external_id, next.note, ...Object.values(data)].some(longDigits)) throw new HttpError(400, 'Não guarde o número do cartão aqui: só a bandeira e os 4 últimos dígitos.');
    // A identidade do cartão é bandeira + final. Cartão criado à mão ganha a mesma chave que a Meta usaria.
    if (!prev || prev.origin !== 'meta') { const key = data.last4 ? cardKey(`${data.brand || 'Cartão'} *${data.last4}`) : null; next.external_id = key ? key.key : ''; }
    else next.external_id = prev.external_id;
    if (!next.name && !next.external_id) throw new HttpError(400, 'Informe o apelido ou a bandeira e o final do cartão.');
  } else if (!next.name && !next.external_id) throw new HttpError(400, `Informe o nome d${k.one === 'página' ? 'a' : 'o'} ${k.one}.`);
  if (kind === 'domain') next.name = cleanDomain(next.name);
  if (next.external_id) { const dup = store.get('SELECT id FROM org_assets WHERE kind = ? AND external_id = ? AND id != ?', kind, next.external_id, id || 0); if (dup && (kind === 'card' || kind === 'bm')) throw new HttpError(409, `Já existe ${k.one === 'BM' ? 'uma BM' : 'um cartão'} com essa identificação.`); }
  if (prev) store.run('UPDATE org_assets SET name=?, external_id=?, status=?, data=?, note=?, updated_at=? WHERE id=?', next.name, next.external_id, next.status, JSON.stringify(data), next.note, now, id);
  else store.run('INSERT INTO org_assets(kind,name,external_id,status,data,note,origin,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)', kind, next.name, next.external_id, next.status, JSON.stringify(data), next.note, text(origin, 20), now, now);
  return rowOf(store.get('SELECT * FROM org_assets WHERE id = ?', prev ? id : store.get('SELECT last_insert_rowid() AS id').id));
}

/** Apaga uma linha de cadastro. Cartão ou BM que a Meta ainda informa volta sozinho na leitura seguinte. */
function removeAsset(id) {
  const row = store.get('SELECT * FROM org_assets WHERE id = ?', Number(id));
  if (!row) throw new HttpError(404, 'Linha não encontrada.');
  store.tx(() => {
    if (row.kind === 'card') store.run('UPDATE account_org SET card_id = NULL WHERE card_id = ?', row.id);
    store.run('DELETE FROM org_assets WHERE id = ?', row.id);
  });
  return { removed: true, id: row.id, kind: row.kind };
}

// ---- cartão e BM dona, lidos da Meta ------------------------------------------------------
const fundingRows = () => new Map(store.all('SELECT * FROM meta_account_funding').map((r) => [r.account_id, r]));
function known() {
  return accountDirectory.groups().map(([a]) => ({ name: a.name, account_id: meta.accountId(a.fb_id) })).filter((a) => /^\d+$/.test(a.account_id));
}
async function readFunding(accountId) {
  let failure;
  for (const token of meta.tokens()) {
    try {
      const r = await meta.graph('GET', `act_${accountId}`, { token, params: { fields: 'id,funding_source_details,business,created_time' } });
      if (meta.accountId(r.id) !== accountId) throw Error('Meta: resposta de outra conta.');
      const fs = r.funding_source_details && typeof r.funding_source_details === 'object' ? r.funding_source_details : {};
      const b = r.business && typeof r.business === 'object' ? r.business : {};
      return { display: longDigits(fs.display_string) ? '' : text(fs.display_string, 60), business_id: /^\d+$/.test(String(b.id || '')) ? String(b.id) : '', business_name: text(b.name, 120),
        created_time: Number.isNaN(Date.parse(r.created_time || '')) ? null : new Date(r.created_time).toISOString() };
    } catch (e) { failure = e; }
  }
  throw failure || Error('Meta: nenhum token cadastrado.');
}

/** Cartões e BMs que a Meta informou e ainda não estão nas planilhas entram sozinhos (origem "meta"). */
function adopt() {
  const now = new Date().toISOString(); let created = 0;
  const has = (kind, ext) => !!store.get('SELECT id FROM org_assets WHERE kind = ? AND external_id = ?', kind, ext);
  for (const f of store.all("SELECT DISTINCT display FROM meta_account_funding WHERE display != ''")) {
    const k = cardKey(f.display); if (!k || has('card', k.key)) continue;
    store.run('INSERT INTO org_assets(kind,name,external_id,status,data,note,origin,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)', 'card', '', k.key, 'Ativo', JSON.stringify({ brand: k.brand, last4: k.last4 }), '', 'meta', now, now); created++;
  }
  for (const f of store.all("SELECT business_id, MAX(business_name) AS name FROM meta_account_funding WHERE business_id != '' GROUP BY business_id")) {
    if (has('bm', f.business_id)) continue;
    store.run('INSERT INTO org_assets(kind,name,external_id,status,data,note,origin,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)', 'bm', f.name || f.business_id, f.business_id, '', JSON.stringify({ role: 'Origem das contas' }), '', 'meta', now, now); created++;
  }
  return created;
}

let running = null;
/** Lê na Meta o cartão e a BM dona de cada conta. No máximo a cada 30 minutos, salvo force. Só GET. */
async function syncFunding({ force = false } = {}) {
  if (running) return running;
  if (!meta.configured()) return { skipped: true, message: 'Conecte o token da Meta para ler cartão e BM das contas.' };
  const last = store.snapshot('org.funding.last_sync');
  if (!force && last && Date.now() - Date.parse(last.value.at) < FUNDING_EVERY_MS) return { skipped: true, message: 'Leitura recente.' };
  running = (async () => {
    const denied = new Set(store.all('SELECT account_id FROM meta_account_health WHERE error IS NOT NULL').map((r) => r.account_id));
    let ok = 0, failed = 0, skipped = 0, changes = 0;
    for (const a of known()) {
      if (denied.has(a.account_id)) { skipped++; continue; }
      const at = new Date().toISOString();
      try {
        const r = await readFunding(a.account_id);
        store.tx(() => {
          const prev = store.get('SELECT * FROM meta_account_funding WHERE account_id = ?', a.account_id);
          const display = r.display || (prev ? prev.display : '');
          if (r.display && (!prev || prev.display !== r.display)) { store.run('INSERT INTO meta_account_funding_log(account_id,display,observed_at) VALUES(?,?,?)', a.account_id, r.display, at); changes++; }
          store.run(`INSERT INTO meta_account_funding(account_id,display,informed,business_id,business_name,created_time,checked_at,seen_at,error) VALUES(?,?,?,?,?,?,?,?,NULL)
            ON CONFLICT(account_id) DO UPDATE SET display=excluded.display,informed=excluded.informed,business_id=excluded.business_id,business_name=excluded.business_name,
              created_time=excluded.created_time,checked_at=excluded.checked_at,seen_at=excluded.seen_at,error=NULL`,
          a.account_id, display, r.display ? 1 : 0, r.business_id || (prev ? prev.business_id : ''), r.business_name || (prev ? prev.business_name : ''), r.created_time || (prev ? prev.created_time : null), at, r.display ? at : (prev ? prev.seen_at : null));
        });
        ok++;
      } catch (e) {
        failed++;
        store.run('INSERT INTO meta_account_funding(account_id,error) VALUES(?,?) ON CONFLICT(account_id) DO UPDATE SET error=excluded.error', a.account_id, meta.safeError(String(e.message || '')).slice(0, 300));
      }
    }
    const created = adopt();
    const result = { at: new Date().toISOString(), ok, failed, skipped, changes, created, message: `${ok} conta(s) com cartão e BM lidos na Meta; ${failed} com falha; ${skipped} sem acesso.` };
    store.snapshot('org.funding.last_sync', result);
    return result;
  })();
  try { return await running; } finally { running = null; }
}

// ---- planilha de contas -------------------------------------------------------------------
const orgRows = () => new Map(store.all('SELECT * FROM account_org').map((r) => [r.account_key, r]));

function spendOf(aliases, now) {
  const a = aliases[0]; const id = meta.accountId(a.fb_id); const ids = aliases.map((x) => x.id);
  let d; try { d = dateInTz(now, a.timezone || 'UTC'); } catch { d = dateInTz(now, 'UTC'); }
  const from = addDays(d, -29); const days = new Map();
  for (const r of store.all(`SELECT date, MAX(spend) AS spend FROM da_account_daily WHERE account_id IN (${ids.map(() => '?').join(',')}) AND date >= ? GROUP BY date`, ...ids, from)) days.set(r.date, r.spend || 0);
  // O total diário oficial da Meta vale sobre o do DirectAds nos dias em que existe.
  if (store.getSetting('spend.source') === 'meta' && /^\d+$/.test(id)) for (const r of store.all('SELECT date, daily_spend FROM meta_spend_checks WHERE account_id = ? AND date >= ?', id, from)) days.set(r.date, r.daily_spend || 0);
  let d7 = 0, d30 = 0; const week = addDays(d, -6);
  for (const [date, v] of days) { if (date > d) continue; d30 += v; if (date >= week) d7 += v; }
  return { today: round2(days.get(d) || 0), d7: round2(d7), d30: round2(d30) };
}

/** Uma linha por conta real, com tudo o que a planilha de contas mostra. */
function accounts(now = new Date()) {
  const scopes = new Map(accountScope.directory().map((s) => [s.key, s]));
  const health = new Map(require('./meta-account-health').current().map((x) => [x.account_id, x]));
  const limits = require('./account-limits').all(); const org = orgRows(); const funding = fundingRows();
  const cards = assets('card'); const cardById = new Map(cards.map((c) => [c.id, c])); const cardByKey = new Map(cards.filter((c) => c.external_id).map((c) => [c.external_id, c]));
  const bmById = new Map(assets('bm').filter((b) => b.external_id).map((b) => [b.external_id, b]));
  return accountDirectory.groups().map((aliases) => {
    const a = aliases[0]; const key = accountDirectory.keyOf(a); const id = meta.accountId(a.fb_id);
    const s = scopes.get(key) || { scope: 'operation' }; const hl = health.get(id) || null; const o = org.get(key) || {}; const f = funding.get(id) || null;
    const seen = f && f.display ? cardByKey.get((cardKey(f.display) || {}).key) || null : null;
    const manual = o.card_id ? cardById.get(o.card_id) || null : null;
    // Vale o que a Meta informa agora; depois o que você marcou; por último o cartão visto antes de a Meta parar de informar.
    const chosen = f && f.informed && seen ? { c: seen, source: 'meta' } : manual ? { c: manual, source: 'manual' } : seen ? { c: seen, source: 'last_seen' } : null;
    const bm = f && f.business_id ? bmById.get(f.business_id) || null : null;
    const status = hl && hl.account_status != null ? hl.account_status : null;
    const group = status === 1 ? 'active' : status === 2 || status === 101 || status === 100 ? 'disabled' : status === 3 || status === 8 || status === 9 || status === 7 ? 'payment' : 'unknown';
    return { key, name: a.name, account_id: /^\d+$/.test(id) ? id : null, scope: s.scope, returning: !!s.returning, listed: !!a.listed && !a.archived, currency: a.currency || 'USD', timezone: a.timezone || null,
      code: o.code || '', named: CODE.test(a.name), stage: o.stage || '', supplier: o.supplier || '', acquired_at: o.acquired_at || '', cost: o.cost ?? null, shared_main: !!o.shared_main, note: o.note || '',
      status, status_group: group, status_label: hl && hl.checked_at ? hl.status_label : 'Sem confirmação', reason_label: hl && hl.checked_at && (hl.problem || hl.blocked) ? hl.reason_label : '', status_since: hl ? hl.changed_at || null : null, status_confirmed: !!(hl && hl.confirmed),
      card: chosen ? { id: chosen.c.id, label: cardLabel(chosen.c), source: chosen.source, seen_at: f ? f.seen_at : null } : null, card_manual_id: o.card_id || null,
      bm: bm ? { id: bm.id, name: bm.name, external_id: bm.external_id } : f && f.business_name ? { id: null, name: f.business_name, external_id: f.business_id } : a.business ? { id: null, name: a.business, external_id: '' } : null,
      created: f && f.created_time ? f.created_time.slice(0, 10) : '', limit: limits.get(key) ? limits.get(key).daily_limit : null,
      spend: spendOf(aliases, now), amount_spent: a.amount_spent || 0, balance: a.balance || 0 };
  }).sort((x, y) => (x.scope === 'historical') - (y.scope === 'historical') || String(x.code || x.name).localeCompare(String(y.code || y.name), 'pt-BR', { numeric: true }));
}

/** Altera os dados administrativos de uma conta. Só os campos enviados mudam; nada vai para a Meta. */
function setAccount(key, patch = {}) {
  const k = String(key || ''); const item = accountScope.directory().find((x) => x.key === k);
  if (!item) throw new HttpError(404, 'Conta não encontrada no cadastro do painel.');
  const prev = store.get('SELECT * FROM account_org WHERE account_key = ?', k) || { code: '', card_id: null, stage: '', supplier: '', acquired_at: '', cost: null, shared_main: 0, note: '' };
  const next = { ...prev };
  if (patch.code !== undefined) {
    const code = text(patch.code, 8).toUpperCase();
    if (code && !CODE.test(code)) throw new HttpError(400, 'Código: use CA e o número, como CA01.');
    if (code) { const other = accounts().find((x) => x.key !== k && (x.code === code || (x.named && x.name === code))); if (other) throw new HttpError(409, `O código ${code} já está com a conta ${other.name}.`); }
    next.code = code;
  }
  if (patch.card_id !== undefined) {
    const id = patch.card_id === null || patch.card_id === '' ? null : Number(patch.card_id);
    if (id !== null && !store.get("SELECT id FROM org_assets WHERE id = ? AND kind = 'card'", id)) throw new HttpError(400, 'Cartão não encontrado na planilha de cartões.');
    next.card_id = id;
  }
  if (patch.stage !== undefined) { const s = text(patch.stage, 20); if (s && !STAGES.includes(s)) throw new HttpError(400, `Fase: escolha ${STAGES.join(', ')}.`); next.stage = s; }
  if (patch.supplier !== undefined) next.supplier = text(patch.supplier);
  if (patch.acquired_at !== undefined) next.acquired_at = fieldValue({ type: 'date', label: 'Comprada em' }, patch.acquired_at);
  if (patch.cost !== undefined) next.cost = fieldValue({ type: 'number', label: 'Custo' }, patch.cost);
  if (patch.shared_main !== undefined) next.shared_main = patch.shared_main ? 1 : 0;
  if (patch.note !== undefined) next.note = text(patch.note, 400);
  store.run(`INSERT INTO account_org(account_key,code,card_id,stage,supplier,acquired_at,cost,shared_main,note,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(account_key) DO UPDATE SET code=excluded.code,card_id=excluded.card_id,stage=excluded.stage,supplier=excluded.supplier,acquired_at=excluded.acquired_at,cost=excluded.cost,shared_main=excluded.shared_main,note=excluded.note,updated_at=excluded.updated_at`,
  k, next.code, next.card_id, next.stage, next.supplier, next.acquired_at, next.cost, next.shared_main, next.note, new Date().toISOString());
  return accounts().find((x) => x.key === k);
}

/**
 * Plano de numeração CA01, CA02…: mantém os códigos já dados (na planilha ou no próprio nome da conta) e sugere o
 * próximo número livre para as contas em operação que a Meta não desabilitou. Ativas primeiro, depois por nome.
 */
function numbering(list = accounts()) {
  const used = new Set(); const codeOf = (x) => x.code || (x.named ? x.name : '');
  for (const x of list) if (codeOf(x)) used.add(codeOf(x));
  let n = 0; const next = () => { let c; do { n++; c = `CA${String(n).padStart(2, '0')}`; } while (used.has(c)); used.add(c); return c; };
  const rank = { active: 0, payment: 1, unknown: 2 };
  const plan = list.filter((x) => x.scope !== 'historical' && x.listed && x.status_group !== 'disabled' && !codeOf(x))
    .sort((a, b) => rank[a.status_group] - rank[b.status_group] || a.name.localeCompare(b.name, 'pt-BR', { numeric: true }))
    .map((x) => ({ key: x.key, name: x.name, code: next() }));
  const taken = list.filter((x) => codeOf(x)).map((x) => ({ code: codeOf(x), name: x.name, historical: x.scope === 'historical', by: x.code ? 'planilha' : 'nome' }))
    .sort((a, b) => a.code.localeCompare(b.code, 'pt-BR', { numeric: true }));
  return { plan, kept: taken.length, taken };
}
function applyNumbering() {
  const { plan } = numbering(); const now = new Date().toISOString();
  store.tx(() => { for (const p of plan) store.run(`INSERT INTO account_org(account_key,code,updated_at) VALUES(?,?,?) ON CONFLICT(account_key) DO UPDATE SET code=excluded.code,updated_at=excluded.updated_at`, p.key, p.code, now); });
  return { applied: plan.length, plan };
}

// ---- planilhas derivadas ------------------------------------------------------------------
const sum = (list, f) => round2(list.reduce((n, x) => n + f(x), 0));
function cardsSheet(list = accounts()) {
  return assets('card').map((c) => {
    const mine = list.filter((x) => x.card && x.card.id === c.id);
    return { ...c, label: cardLabel(c), accounts: mine.map((x) => ({ key: x.key, name: x.code || x.name, status_group: x.status_group, source: x.card.source })),
      active: mine.filter((x) => x.status_group === 'active').length, blocked: mine.filter((x) => x.status_group === 'disabled' || x.status_group === 'payment').length,
      spend_today: sum(mine, (x) => x.spend.today), spend_7d: sum(mine, (x) => x.spend.d7), spend_30d: sum(mine, (x) => x.spend.d30) };
  });
}
function bmsSheet(list = accounts()) {
  return assets('bm').map((b) => {
    const mine = list.filter((x) => x.bm && (x.bm.id === b.id || (!x.bm.id && x.bm.name && x.bm.name === b.name)));
    return { ...b, accounts: mine.map((x) => ({ key: x.key, name: x.code || x.name, status_group: x.status_group })), total: mine.length,
      active: mine.filter((x) => x.status_group === 'active').length, disabled: mine.filter((x) => x.status_group === 'disabled').length, spend_30d: sum(mine, (x) => x.spend.d30) };
  });
}
// ---- domínios e blacklist ------------------------------------------------------------------
/** "https://WWW.Exemplo.com/oferta?x=1" → "exemplo.com". */
function cleanDomain(v) {
  return String(v ?? '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^www\./, '').replace(/\.$/, '').slice(0, 120);
}
const isDomain = (d) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d);
/** O anúncio aponta para este domínio? Vale o próprio domínio e qualquer subdomínio dele (ph.exemplo.com casa com exemplo.com). */
const covers = (domain, host) => !!domain && !!host && (host === domain || host.endsWith(`.${domain}`));

/** O que a leitura de anúncios da Meta sabe de cada domínio de destino. */
function adDomains() {
  return store.all(`SELECT domain, COUNT(*) AS ads, SUM(CASE WHEN status = 'DISAPPROVED' THEN 1 ELSE 0 END) AS rejected, SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) AS active,
    COUNT(DISTINCT CASE WHEN status = 'ACTIVE' THEN campaign_id END) AS active_campaigns FROM meta_ad_review WHERE domain != '' GROUP BY domain`);
}
function domainsSheet() {
  const seen = adDomains();
  return assets('domain').map((d) => {
    const mine = seen.filter((s) => covers(d.name, s.domain)); const n = (k) => mine.reduce((t, s) => t + (s[k] || 0), 0);
    return { ...d, ads: n('ads'), rejected: n('rejected'), active: n('active'), active_campaigns: n('active_campaigns'), hosts: mine.map((s) => s.domain).sort() };
  });
}
/** Blacklist: os domínios com a situação "Bloqueado". Mais recente primeiro. */
function blacklist() {
  return domainsSheet().filter((d) => d.status === 'Bloqueado').sort((a, b) => String(b.data.blocked_at || '').localeCompare(String(a.data.blocked_at || '')) || a.name.localeCompare(b.name));
}
/** O domínio (ou o host de um anúncio) está na blacklist? Devolve a entrada que o cobre, ou null. */
function blockedMatch(host, list = blacklist()) {
  const h = cleanDomain(host);
  return (h && list.find((d) => covers(d.name, h))) || null;
}
/** Põe um domínio na blacklist. Se já estiver cadastrado na planilha de domínios, só muda a situação. */
function blockDomain({ domain, reason, blocked_at } = {}) {
  const name = cleanDomain(domain);
  if (!isDomain(name)) throw new HttpError(400, 'Informe o domínio, como exemplo.com ou ph.exemplo.com.');
  const today = dateInTz(new Date(), require('./timezone').current());
  const when = blocked_at === undefined || blocked_at === null || blocked_at === '' ? today : fieldValue({ type: 'date', label: 'Bloqueado em' }, blocked_at);
  const prev = store.get("SELECT id, status FROM org_assets WHERE kind = 'domain' AND name = ?", name);
  if (prev && prev.status === 'Bloqueado') throw new HttpError(409, `${name} já está na blacklist.`);
  const data = { reason: text(reason), blocked_at: when };
  return saveAsset('domain', prev ? { id: prev.id, status: 'Bloqueado', data } : { name, status: 'Bloqueado', data });
}
/** Tira um domínio da blacklist. A linha continua na planilha de domínios, sem situação, com o motivo e a data guardados. */
function unblockDomain(id) {
  const row = store.get("SELECT id, status FROM org_assets WHERE kind = 'domain' AND id = ?", Number(id));
  if (!row) throw new HttpError(404, 'Domínio não encontrado.');
  if (row.status !== 'Bloqueado') throw new HttpError(409, 'Este domínio não está na blacklist.');
  return saveAsset('domain', { id: row.id, status: '' });
}
/** Aviso quando um domínio da blacklist ainda tem anúncio ativo na Meta. O id muda com a contagem. */
function blacklistAlerts() {
  return blacklist().filter((d) => d.active > 0).map((d) => ({ id: `domain_blacklist_${d.name}_${d.active}`, level: 'warn', title: `Domínio bloqueado em uso: ${d.name}`,
    detail: `${d.active} anúncio(s) ativo(s) em ${d.active_campaigns} campanha(s) ainda apontam para ${d.hosts.join(', ')}, que você pôs na blacklist${d.data.blocked_at ? ` em ${d.data.blocked_at.slice(8, 10)}/${d.data.blocked_at.slice(5, 7)}` : ''}.${d.data.reason ? ` Motivo: ${d.data.reason}.` : ''}`,
    link: '#/rejeicoes' }));
}

function summary(list = accounts()) {
  const op = list.filter((x) => x.scope !== 'historical'); const main = assets('bm').filter((b) => b.data.role === 'Principal');
  return { accounts: list.length, operation: op.length, historical: list.length - op.length,
    active: op.filter((x) => x.status_group === 'active').length, disabled: op.filter((x) => x.status_group === 'disabled').length, payment: op.filter((x) => x.status_group === 'payment').length,
    unknown: op.filter((x) => x.status_group === 'unknown').length, without_card: op.filter((x) => x.status_group === 'active' && !x.card).length,
    coded: op.filter((x) => x.code || x.named).length, renamed: op.filter((x) => x.named).length, shared_main: op.filter((x) => x.shared_main).length,
    main_bm: main.length ? main.map((b) => b.name).join(', ') : null, cards: assets('card').length };
}

/** Tudo o que a tela Organização mostra. */
function report() {
  const list = accounts();
  return { summary: summary(list), accounts: list, cards: cardsSheet(list), bms: bmsSheet(list), profiles: assets('profile'), pages: assets('page'), domains: domainsSheet(),
    numbering: numbering(list), stages: STAGES, kinds: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, { label: v.label, one: v.one, name: v.name, id_label: v.id_label, statuses: v.statuses, fields: v.fields }])),
    funding: { configured: meta.configured(), last_sync: (store.snapshot('org.funding.last_sync') || {}).value || null, running: !!running } };
}

// ---- exportação ---------------------------------------------------------------------------
const SOURCE = { meta: 'Meta', manual: 'informado', last_seen: 'último visto na Meta' };
const SCOPE = { operation: 'Em operação', historical: 'Histórica' };
function exportRows(sheet) {
  const list = accounts();
  if (sheet === 'accounts') return list.map((x) => ({ 'Código': x.code, 'Conta': x.name, 'ID na Meta': x.account_id || '', 'Organização': SCOPE[x.scope], 'Situação na Meta': x.status_label, 'Motivo': x.reason_label, 'Desde': x.status_since ? x.status_since.slice(0, 10) : '',
    'Fase': x.stage, 'Cartão': x.card ? x.card.label : '', 'Origem do cartão': x.card ? SOURCE[x.card.source] : '', 'BM dona': x.bm ? x.bm.name : '', 'Na BM principal': x.shared_main ? 'sim' : 'não', 'Limite diário': x.limit,
    'Gasto hoje': x.spend.today, 'Gasto 7 dias': x.spend.d7, 'Gasto 30 dias': x.spend.d30, 'Gasto total': x.amount_spent, 'A faturar': x.balance, 'Criada em': x.created, 'Fornecedor': x.supplier, 'Comprada em': x.acquired_at, 'Custo': x.cost, 'Observações': x.note }));
  if (sheet === 'cards') return cardsSheet(list).map((c) => ({ 'Apelido': c.name, 'Bandeira': c.data.brand || '', 'Final': c.data.last4 || '', 'Banco / emissor': c.data.issuer || '', 'Titular': c.data.holder || '', 'Limite': c.data.limit ?? null, 'Dia do vencimento': c.data.due_day ?? null, 'Situação': c.status,
    'Contas': c.accounts.map((a) => a.name).join(', '), 'Contas ativas': c.active, 'Contas bloqueadas': c.blocked, 'Gasto hoje': c.spend_today, 'Gasto 7 dias': c.spend_7d, 'Gasto 30 dias': c.spend_30d, 'Observações': c.note }));
  if (sheet === 'bms') return bmsSheet(list).map((b) => ({ 'BM': b.name, 'ID': b.external_id, 'Papel': b.data.role || '', 'Situação': b.status, 'Contas': b.total, 'Ativas': b.active, 'Desabilitadas': b.disabled, 'Gasto 30 dias': b.spend_30d, 'Fornecedor': b.data.supplier || '', 'Comprada em': b.data.acquired_at || '', 'Custo': b.data.cost ?? null, 'Observações': b.note }));
  const kind = { profiles: 'profile', pages: 'page', domains: 'domain' }[sheet];
  if (!kind) throw new HttpError(400, 'Planilha desconhecida.');
  const k = KINDS[kind];
  return assets(kind).map((a) => ({ [k.name]: a.name, [k.id_label]: a.external_id, 'Situação': a.status, ...Object.fromEntries(k.fields.map((f) => [f.label, a.data[f.key] ?? (f.type === 'number' ? null : '')])), 'Observações': a.note }));
}

module.exports = { KINDS, STAGES, CODE, cardKey, cardLabel, assets, saveAsset, removeAsset, syncFunding, adopt, accounts, setAccount, numbering, applyNumbering, cardsSheet, bmsSheet, domainsSheet, cleanDomain, blockedMatch, blacklist, blockDomain, unblockDomain, blacklistAlerts, summary, report, exportRows };
