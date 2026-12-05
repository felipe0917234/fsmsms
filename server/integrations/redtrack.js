'use strict';
// RedTrack: tracking, custo e receita.
// Transporte: MCP (https://mcp.redtrack.io/mcp) quando o plano libera; senão a API REST oficial
// (https://api.redtrack.io) com a MESMA chave. No modo "auto" o sistema tenta MCP e cai para REST sozinho.
const config = require('../config');
const store = require('../db');
const { McpClient } = require('../mcp/client');
const { RateLimiter } = require('../ratelimit');
const { fetchJson, num, addDays, chunkRange, dateInTz, sleep, dateOfInstant, safeTz, zonedToUtc } = require('../util');
const panelTz = require('../timezone');

// O RedTrack corta com 429 depois de poucas chamadas seguidas de relatório (documentado: ~20/min).
// Relatórios: 2 em rajada, depois 1 a cada 3,3 s. Demais chamadas: balde próprio, mais folgado.
const reportLimiter = new RateLimiter(Number(process.env.RT_BURST || 2), Number(process.env.RT_REFILL_MS || 3300));
const otherLimiter = new RateLimiter(Number(process.env.RT_BURST || 3), Number(process.env.RT_REFILL_MS || 1500));
const limiterFor = (path) => (path.startsWith('/report') ? reportLimiter : otherLimiter);
const apiKey = () => store.getSecret('redtrack.api_key');

let mcpClient = null; let mcpKey = null;
function mcp() {
  const key = apiKey();
  if (!mcpClient || mcpKey !== key) {
    mcpKey = key;
    mcpClient = new McpClient({ name: 'redtrack', url: `${config.REDTRACK_MCP}?api_key=${encodeURIComponent(key)}` });
  }
  return mcpClient;
}

function configured() { return !!apiKey(); }

// ---- REST -------------------------------------------------------------------
async function rest(path, params = {}, attempt = 0) {
  if (!configured()) throw new Error('RedTrack: chave de API não configurada (Configurações › Integrações).');
  await limiterFor(path).take();
  const u = new URL(config.REDTRACK_API + path);
  u.searchParams.set('api_key', apiKey());
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  try {
    return await fetchJson(u.toString(), { timeout: 60000 });
  } catch (e) {
    if ((e.status === 429 || e.status >= 500) && attempt < 3) {
      await sleep(e.status === 429 ? 20000 * (attempt + 1) : 3000 * (attempt + 1));
      return rest(path, params, attempt + 1);
    }
    if (e.status === 401 || e.status === 403) throw new Error('RedTrack recusou a chave de API (401). Confira a chave em Configurações › Integrações.');
    throw e;
  }
}

// ---- MCP --------------------------------------------------------------------
const MCP_RECHECK_MS = 6 * 3600 * 1000;

/** Verifica se o MCP do RedTrack está liberado para a conta. Guarda o resultado nas configurações. */
async function probeMcp(force = false) {
  const prev = store.getSetting('redtrack.mcp_state');
  if (!force && prev && Date.now() - Date.parse(prev.checked_at) < MCP_RECHECK_MS) return prev;
  let state;
  try {
    const client = mcp();
    client.reset();
    const tools = await client.listTools({ maxAgeMs: 0 });
    try {
      await client.callTool('getSources', {});
      state = { enabled: true, tools: tools.length, message: `MCP ativo (${tools.length} ferramentas).` };
    } catch (e) {
      const txt = e.toolText || e.message;
      state = { enabled: false, tools: tools.length, message: /not enabled/i.test(txt)
        ? 'O servidor MCP do RedTrack respondeu, mas o acesso MCP não está habilitado no seu plano. Peça ao suporte do RedTrack para liberar; enquanto isso o sistema usa a API oficial com a mesma chave.'
        : `MCP respondeu com erro: ${txt.slice(0, 200)}` };
    }
  } catch (e) {
    state = { enabled: false, tools: 0, message: `Não foi possível conectar ao MCP do RedTrack: ${e.message}` };
  }
  state.checked_at = new Date().toISOString();
  store.setSetting('redtrack.mcp_state', state);
  return state;
}

async function useMcp() {
  const mode = store.getSetting('redtrack.transport');
  if (mode === 'rest') return false;
  if (mode === 'mcp') return true;
  const st = await probeMcp();
  return !!st.enabled;
}

/**
 * Lista devolvida pela API. Só aceita um array ou { items: [...] } — qualquer outra coisa (objeto de erro com
 * HTTP 200, texto, HTML) vira erro, para nunca confundir "resposta estranha" com "período sem dados".
 */
function itemsOf(body, what = 'RedTrack') {
  if (Array.isArray(body)) return body;
  if (body && typeof body === 'object' && Array.isArray(body.items)) return body.items;
  if (body === null || body === undefined) return [];
  const hint = typeof body === 'string' ? body.slice(0, 160) : JSON.stringify(body).slice(0, 160);
  throw new Error(`${what}: resposta inesperada (${hint})`);
}

/** Executa via MCP quando disponível; no modo auto, qualquer falha do MCP cai para REST. */
async function viaBoth(mcpCall, restCall) {
  if (mcpCall && await useMcp()) {
    try { return { transport: 'mcp', data: await mcpCall(mcp()) }; } catch (e) {
      if (store.getSetting('redtrack.transport') === 'mcp') throw e;
      lastMcpError = e.message;
    }
  }
  return { transport: 'rest', data: await restCall() };
}
let lastMcpError = null;
let lastTransport = null;

const METRIC_FIELDS = ['clicks', 'unique_clicks', 'lp_views', 'lp_clicks', 'impressions', 'conversions', 'total_conversions',
  'convtype1', 'convtype2', 'convtype3', 'convtype4', 'convtype5', 'cost', 'revenue'];
const ID_FIELDS = { campaign: ['campaign', 'campaign_id'], offer: ['offer', 'offer_id'], source: ['source', 'source_id'], landing: ['landing', 'landing_id'], network: ['network', 'network_id'] };
const MCP_REPORT_FILTERS = new Set(['campaign_id', 'source_id']);
const REPORT_PAGE = 1000; // a API devolve no máximo 1000 linhas por página

/** Relatório agregado. group = array de dimensões (máx. 5). Percorre todas as páginas. */
/** Data e hora (0-23) de um instante em um fuso. */
const hourFmt = new Map();
function localHour(ms, tz) {
  if (!hourFmt.has(tz)) hourFmt.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }));
  const p = Object.fromEntries(hourFmt.get(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return [`${p.year}-${p.month}-${p.day}`, Number(p.hour) % 24];
}

// ---- em que fuso o RedTrack gravou cada dia/hora -------------------------------------------------------------
// O RedTrack grava cada clique/conversão com a hora "de parede" do fuso que a conta tinha NAQUELE momento, e não
// refaz o passado quando o fuso da conta é trocado: o que entrou antes da troca continua nos dias/horas do fuso
// antigo (e as conversões antigas passam a vir com o rótulo do fuso novo, mas com os mesmos números de hora).
// Por isso guardamos as trocas — redtrack.tz_changes = [{ date, hour, from }]: "até o dia `date`, hora `hour`
// (no fuso novo), a conta estava no fuso `from`" — e convertemos cada linha para o instante real.

/** Fuso atual da conta do RedTrack (é nele que a API devolve `date` e `hour_of_day` do que entra agora). */
const accountTz = () => safeTz(store.getSetting('redtrack.account_timezone'), panelTz.current());

function tzChanges() {
  const list = store.getSetting('redtrack.tz_changes');
  if (!Array.isArray(list)) return [];
  return list.filter((c) => c && /^\d{4}-\d{2}-\d{2}$/.test(c.date) && Number.isInteger(c.hour) && c.hour >= 0 && c.hour <= 23 && c.from && safeTz(c.from, '') === c.from)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.hour - b.hour));
}

/**
 * Fuso em que uma linha (dia, hora "de parede") foi gravada. `now` = [dia, hora] atuais no fuso da conta: uma hora
 * que ainda não aconteceu no fuso novo só pode ter vindo do fuso antigo (no dia da troca as duas faixas se cruzam).
 */
function wallTz(date, hour, changes, now) {
  for (const c of changes) {
    if (date < c.date) return c.from;
    if (date === c.date && (hour < c.hour || (now && (date > now[0] || (date === now[0] && hour > now[1]))))) return c.from;
  }
  return accountTz();
}

/** O período [from, to] (dias do painel) pode ser lido direto do RedTrack, sem converter fuso? */
function directRange(from) {
  if (accountTz() !== panelTz.current()) return false;
  // dias gravados no fuso antigo (até o dia da troca, e o dia seguinte por causa da virada) precisam de conversão
  return !tzChanges().some((c) => addDays(from, -1) <= c.date);
}

/**
 * Relatório agregado, nos dias e horas "de parede" do RedTrack. Quem precisa dos dias do painel usa panelReport().
 * Não enviamos o parâmetro `timezone`: testado com outros fusos, ele só muda o recorte do período (não o agrupamento
 * por dia), então não serve para converter — a conversão é feita aqui, hora a hora.
 */
async function report({ from, to, group, filters = {} }) {
  // A tool MCP só aceita filtro por campanha e fonte; com outros filtros a consulta vai pela API.
  const mcpOk = Object.keys(filters).every((k) => MCP_REPORT_FILTERS.has(k) || !filters[k]);
  const r = await viaBoth(
    mcpOk ? async (client) => {
      const fields = [...new Set([...group.flatMap((g) => ID_FIELDS[g] || [g]), ...METRIC_FIELDS])];
      const args = { fields, group, date_from: from, date_to: to };
      if (filters.campaign_id) args.campaign_id = filters.campaign_id;
      if (filters.source_id) args.source_id = filters.source_id;
      const rows = itemsOf(await client.callTool('getAnalyticsReport', args), 'MCP RedTrack › getAnalyticsReport');
      // A tool não pagina: se bateu no teto, o resultado pode estar cortado — melhor refazer pela API.
      if (rows.length >= REPORT_PAGE) throw new Error('relatório MCP no limite de 1000 linhas');
      return rows;
    } : null,
    async () => {
      const all = [];
      for (let page = 1; page <= 500; page++) {
        const rows = itemsOf(await rest('/report', { date_from: from, date_to: to, group: group.join(','), ...filters, page, per: REPORT_PAGE }), 'RedTrack /report');
        all.push(...rows);
        // Página cheia = pode haver mais. Uma página "redonda" (100, 250, 500…) também pode ser um teto menor
        // do servidor, então confirmamos pedindo a próxima; página vazia sempre encerra.
        if (!(rows.length >= REPORT_PAGE || (rows.length > 0 && rows.length % 50 === 0))) break;
      }
      return all;
    },
  );
  lastTransport = r.transport;
  return r.data;
}

/**
 * Relatório nos dias e horas do FUSO DO PAINEL (o da conta de anúncio).
 * Quando o RedTrack já grava nesse fuso (e o período não pega dias gravados num fuso antigo), é o relatório direto.
 * Senão, pedimos hora a hora (um dia a mais de cada lado), convertemos cada hora para o instante real e dele para
 * o fuso do painel, e somamos de novo — assim o "dia" do painel é exatamente o do Gerenciador de Anúncios.
 */
async function panelReport({ from, to, group, filters = {} }) {
  if (directRange(from)) return report({ from, to, group, filters });
  const dst = panelTz.current();
  const rest = group.filter((g) => g !== 'date' && g !== 'hour_of_day');
  const wantDate = group.includes('date'); const wantHour = group.includes('hour_of_day');
  if (rest.length > 3) throw new Error('RedTrack: dimensões demais para converter o fuso (máx. 3 além de dia e hora).');
  const raw = await report({ from: addDays(from, -1), to: addDays(to, 1), group: ['date', 'hour_of_day', ...rest], filters });
  const changes = tzChanges(); const now = localHour(Date.now(), accountTz());
  const cache = new Map();
  const shift = (date, hour) => { const k = `${date}|${hour}`; if (!cache.has(k)) cache.set(k, localHour(zonedToUtc(date, hour, wallTz(date, hour, changes, now)).getTime(), dst)); return cache.get(k); };
  const dimKey = (r) => rest.map((g) => (ID_FIELDS[g] ? r[ID_FIELDS[g][1]] ?? r[g] : r[g]) ?? '').join('\u0001');
  const out = new Map();
  for (const r of raw) {
    const srcDate = String(r.date || '').slice(0, 10); const srcHour = Math.round(num(r.hour_of_day, -1));
    if (!srcDate || srcHour < 0 || srcHour > 23) continue;
    const [date, hour] = shift(srcDate, srcHour);
    if (date < from || date > to) continue;
    const key = `${wantDate ? date : ''}|${wantHour ? hour : ''}|${dimKey(r)}`;
    let acc = out.get(key);
    if (!acc) { acc = { ...r }; for (const m of METRIC_FIELDS) acc[m] = 0; if (wantDate) acc.date = date; else delete acc.date; if (wantHour) acc.hour_of_day = hour; else delete acc.hour_of_day; out.set(key, acc); }
    for (const m of METRIC_FIELDS) acc[m] += num(r[m]);
  }
  return [...out.values()];
}

/**
 * Instante real de um horário de conversão do RedTrack. Vale a hora "de parede" escrita no texto, lida no fuso em
 * que foi gravada (o rótulo de fuso que vem junto é sempre o do fuso ATUAL da conta, mesmo para conversões antigas).
 */
function wallInstant(text, changes, now, known = null) {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(text || ''));
  if (!m) return null;
  const date = m[1]; const hour = Number(m[2]);
  const at = (tz) => new Date(zonedToUtc(date, hour, tz, Number(m[3])).getTime() + Number(m[4] || 0) * 1000);
  const tz = wallTz(date, hour, changes, now);
  let out = at(tz);
  // Dia da troca de fuso, depois da hora da troca: a mesma hora "de parede" existe nos dois fusos.
  const change = tz === accountTz() ? changes.find((c) => c.date === date && hour >= c.hour) : null;
  if (change) {
    const old = at(change.from);
    // no fuso novo esse horário ainda nem aconteceu, ou a conversão já estava gravada aqui com o horário do fuso antigo
    if (out.getTime() > Date.now() + 120000 || (known !== null && Math.abs(known - old.getTime()) < 1000)) out = old;
  }
  return out;
}

async function conversionsPage({ from, to, page, per }) {
  const r = await viaBoth(
    async (client) => client.callTool('getConversions', { date_from: from, date_to: to, page, per }),
    async () => rest('/conversions', { date_from: from, date_to: to, page, per }),
  );
  const body = r.data;
  return { items: itemsOf(body, 'RedTrack /conversions'), total: body && typeof body.total === 'number' ? body.total : null };
}

const ENTITY = {
  campaign: { path: '/campaigns', tool: 'getCampaigns' },
  offer: { path: '/offers', tool: 'getOffers' },
  source: { path: '/sources', tool: 'getSources' },
  network: { path: '/networks', tool: 'getNetworks' },
  landing: { path: '/landings', tool: 'getLandings' },
};
async function entities(kind) {
  const e = ENTITY[kind];
  const r = await viaBoth(async (client) => itemsOf(await client.callTool(e.tool, {}), `MCP RedTrack › ${e.tool}`), async () => itemsOf(await rest(e.path), `RedTrack ${e.path}`));
  return r.data;
}

async function account() {
  // Não existe tool MCP para os dados da conta; isto sempre vai pela API.
  return rest('/auth', { silent: 1 });
}

// ---- sincronização ----------------------------------------------------------
const convKey = (setting) => {
  const t = String(store.getSetting(setting) || '');
  const m = t.match(/^type(\d+)$/);
  return m ? `convtype${m[1]}` : null;
};

function metricsOf(r, icKey, payKey) {
  return {
    clicks: Math.round(num(r.clicks)), unique_clicks: Math.round(num(r.unique_clicks)),
    lp_views: Math.round(num(r.lp_views)), lp_clicks: Math.round(num(r.lp_clicks)),
    purchases: Math.round(num(r.conversions)), ic: icKey ? Math.round(num(r[icKey])) : 0, payinfo: payKey ? Math.round(num(r[payKey])) : 0,
    revenue: num(r.revenue), cost: num(r.cost),
  };
}

const userSet = (key) => !!store.get('SELECT 1 AS x FROM settings WHERE key = ?', key);

async function syncAccount() {
  const a = await account();
  if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error('RedTrack /auth: resposta inesperada.');
  // Fuso da conta do RedTrack: é nele que o RedTrack grava dia e hora do que entra. Se ele mudou desde a última
  // sincronização, anotamos a troca — o que entrou antes continua gravado no fuso antigo (ver wallTz / panelReport).
  if (typeof a.timezone === 'string' && a.timezone && safeTz(a.timezone, '') === a.timezone) {
    const prev = store.getSetting('redtrack.account_timezone');
    if (prev && prev !== a.timezone) {
      const [date, hour] = localHour(Date.now(), a.timezone);
      store.setSetting('redtrack.tz_changes', [...tzChanges(), { date, hour, from: prev, detected_at: new Date().toISOString() }]);
    }
    store.setSetting('redtrack.account_timezone', a.timezone);
  }
  if (a.conversion_types && typeof a.conversion_types === 'object') {
    const types = Object.fromEntries(Object.entries(a.conversion_types).filter(([, v]) => v));
    store.setSetting('redtrack.conversion_types', types);
    const find = (re) => Object.entries(types).find(([k, v]) => k !== 'default_type' && re.test(v));
    // Só adivinha os eventos enquanto você não escolheu em Configurações (ou se o escolhido deixou de existir).
    const keep = (key) => userSet(key) && (store.getSetting(key) === '' || types[store.getSetting(key)]);
    const ic = find(/initiate.?checkout|^ic$/i); const pay = find(/payment.?info/i);
    if (ic && !keep('redtrack.ic_type')) store.setSetting('redtrack.ic_type', ic[0]);
    if (pay && !keep('redtrack.payinfo_type')) store.setSetting('redtrack.payinfo_type', pay[0]);
  }
  store.snapshot('redtrack.account', { email: a.email, currency: a.currency, timezone: a.timezone, plan: a.plan_id, clicks_left: a.clicks_left });
}

/**
 * Código da oferta do H&W embutido no link da oferta: o H&W manda no link um parâmetro em base64 ("hid" no checkout
 * dele, "subid5" no da BuyGoods) com oid=<oferta>&aid=<afiliado>&uid=<link>. A venda do H&W chega com esse mesmo
 * código no SKU — é assim que o painel liga uma venda sem clique às ofertas certas do RedTrack.
 */
function hwOfferCode(url) {
  let u; try { u = new URL(String(url || '').replace(/\{[^}]*\}/g, 'x')); } catch { return ''; }
  for (const k of ['hid', 'subid5']) {
    const v = u.searchParams.get(k); if (!v) continue;
    try { const oid = new URLSearchParams(Buffer.from(v, 'base64').toString('utf8')).get('oid'); if (oid && /^[\w-]{3,40}$/.test(oid)) return oid; } catch { /* não é o formato do H&W */ }
  }
  return '';
}

async function syncEntities() {
  const now = new Date().toISOString();
  let n = 0;
  for (const kind of Object.keys(ENTITY)) {
    const list = await entities(kind);
    const rows = list.filter((x) => x && x.id).map((x) => ({
      kind, id: String(x.id), title: x.title || x.name || '', status: String(x.status ?? ''),
      extra: JSON.stringify(kind === 'campaign' ? { source_id: x.source_id, source_title: x.source_title, cost_model: x.cost_model, cost_update: !!x.integrations?.cost_update, created_at: x.created_at }
        : kind === 'offer' ? { network: x.network_title, program_id: x.program_id, payout: x.payment && x.payment.amount, hw_oid: hwOfferCode(x.url) || undefined }
        : kind === 'network' ? { postback_url: x.postback_url || undefined, clickid: x.clickid || undefined, postback_protected: x.postback_protected || undefined, postback_token: x.postback_protected ? x.postback_token : undefined }
        : kind === 'source' ? { alias: x.alias, currency: x.currency, cost_level: x.cost_level, roles: Object.fromEntries((x.subs || []).map((s,i) => [s.role, `sub${i+1}`]).filter(([role]) => ['cid','gid','aid','rt_campaign','rt_adgroup','rt_ad'].includes(role))) }
        : kind === 'landing' ? { url: x.url } : {}),
      updated_at: now,
    }));
    n += store.upsert('rt_entities', rows);
  }
  return n;
}

async function syncNames(from, to) {
  const now = new Date().toISOString();
  const rows = [];
  // Nomes não dependem do dia: um dia a mais de cada lado cobre a diferença de fuso entre o RedTrack e o painel.
  from = addDays(from, -1); to = addDays(to, 1);
  const c = await report({ from, to, group: ['rt_campaign_id', 'rt_campaign'] });
  for (const r of c) if (r.rt_campaign_id) rows.push({ kind: 'campaign', id: String(r.rt_campaign_id), name: r.rt_campaign || '', parent_id: null, updated_at: now });
  const g = await report({ from, to, group: ['rt_adgroup_id', 'rt_adgroup', 'rt_campaign_id'] });
  for (const r of g) if (r.rt_adgroup_id) rows.push({ kind: 'adgroup', id: String(r.rt_adgroup_id), name: r.rt_adgroup || '', parent_id: String(r.rt_campaign_id || ''), updated_at: now });
  const a = await report({ from, to, group: ['rt_ad_id', 'rt_ad', 'rt_adgroup_id'] });
  for (const r of a) if (r.rt_ad_id) rows.push({ kind: 'ad', id: String(r.rt_ad_id), name: r.rt_ad || '', parent_id: String(r.rt_adgroup_id || ''), updated_at: now });
  // Não sobrescreve um nome bom por um vazio.
  const keep = rows.filter((r) => r.name || !store.get('SELECT 1 AS x FROM rt_names WHERE kind = ? AND id = ?', r.kind, r.id));
  return store.upsert('rt_names', keep);
}

/**
 * Troca o conteúdo de uma tabela diária num intervalo. Se a API devolveu vazio para um intervalo que já tinha
 * dados com gasto/receita, mantém o que existe e avisa — período "sumindo" quase sempre é resposta ruim.
 */
function replaceWindow(table, a, b, rows, warnings) {
  if (!rows.length) {
    const had = store.get(`SELECT COUNT(*) AS n FROM ${table} WHERE date >= ? AND date <= ? AND (cost > 0 OR revenue > 0)`, a, b);
    if (had && had.n > 0) { warnings.push(`${a}→${b}: o RedTrack devolveu vazio para um período que já tinha ${had.n} linha(s) com valor; mantive os dados anteriores`); return 0; }
  }
  store.tx(() => {
    store.run(`DELETE FROM ${table} WHERE date >= ? AND date <= ?`, a, b);
    store.upsert(table, rows);
  });
  return rows.length;
}

/** campanha do RedTrack -> fonte de tráfego, a partir do cadastro sincronizado. */
function campaignSources() {
  const m = new Map();
  for (const r of store.all("SELECT id, extra FROM rt_entities WHERE kind = 'campaign'")) { try { const s = JSON.parse(r.extra || '{}').source_id; if (s) m.set(r.id, String(s)); } catch { /* cadastro sem fonte */ } }
  return m;
}

async function syncDaily(from, to, warnings) {
  const icKey = convKey('redtrack.ic_type'); const payKey = convKey('redtrack.payinfo_type');
  const now = new Date().toISOString();
  let n = 0;
  for (const [a, b] of chunkRange(from, to, 31)) {
    // Convertendo o fuso sobra espaço para 3 dimensões além de dia e hora: a fonte sai do cadastro da campanha
    // (no RedTrack cada campanha tem uma única fonte de tráfego).
    const direct = directRange(a);
    const rows = await panelReport({ from: a, to: b, group: direct ? ['date', 'campaign', 'offer', 'source', 'rt_campaign_id'] : ['date', 'campaign', 'offer', 'rt_campaign_id'] });
    const srcOf = direct ? null : campaignSources();
    const out = new Map();
    for (const r of rows) {
      const date = String(r.date || '').slice(0, 10);
      if (date < a || date > b) continue;
      const row = {
        date, campaign_id: String(r.campaign_id || ''), offer_id: String(r.offer_id || ''),
        source_id: String(direct ? (r.source_id || '') : (srcOf.get(String(r.campaign_id || '')) || '')), rt_campaign_id: String(r.rt_campaign_id || ''),
        ...metricsOf(r, icKey, payKey), impressions: Math.round(num(r.impressions)), total_conversions: Math.round(num(r.total_conversions)), synced_at: now,
      };
      out.set([row.date, row.campaign_id, row.offer_id, row.source_id, row.rt_campaign_id].join('|'), row);
    }
    n += replaceWindow('rt_daily', a, b, [...out.values()], warnings);
  }
  return n;
}

async function syncAdDaily(from, to, warnings) {
  const icKey = convKey('redtrack.ic_type'); const payKey = convKey('redtrack.payinfo_type');
  const now = new Date().toISOString();
  let n = 0;
  for (const [a, b] of chunkRange(from, to, 7)) {
    const rows = await panelReport({ from: a, to: b, group: ['date', 'rt_campaign_id', 'rt_adgroup_id', 'rt_ad_id'] });
    const out = new Map();
    for (const r of rows) {
      const date = String(r.date || '').slice(0, 10);
      if (date < a || date > b) continue;
      const row = { date, rt_campaign_id: String(r.rt_campaign_id || ''), rt_adgroup_id: String(r.rt_adgroup_id || ''),
        rt_ad_id: String(r.rt_ad_id || ''), ...metricsOf(r, icKey, payKey), synced_at: now };
      out.set([row.date, row.rt_campaign_id, row.rt_adgroup_id, row.rt_ad_id].join('|'), row);
    }
    n += replaceWindow('rt_ad_daily', a, b, [...out.values()], warnings);
  }
  return n;
}

async function syncHourly(from, to, warnings) {
  const icKey = convKey('redtrack.ic_type');
  const now = new Date().toISOString();
  const rows = await panelReport({ from, to, group: ['date', 'hour_of_day', 'source', 'rt_campaign_id'] });
  const out = new Map();
  for (const r of rows) {
    const date = String(r.date || '').slice(0, 10);
    const hour = Math.round(num(r.hour_of_day, -1));
    if (date < from || date > to || hour < 0 || hour > 23) continue;
    const row = { date, hour, source_id: String(r.source_id || ''), rt_campaign_id: String(r.rt_campaign_id || ''), clicks: Math.round(num(r.clicks)), lp_clicks: Math.round(num(r.lp_clicks)),
      ic: icKey ? Math.round(num(r[icKey])) : 0, purchases: Math.round(num(r.conversions)), revenue: num(r.revenue), cost: num(r.cost), synced_at: now };
    out.set(`${date}|${hour}|${row.source_id}|${row.rt_campaign_id}`, row);
  }
  return replaceWindow('rt_hourly', from, to, [...out.values()], warnings);
}

function convRow(c, now, tz, changes, wallNow, known = null) {
  const raw = c.conv_time || c.created_at || '';
  // Horário corrigido para o instante real (ISO em UTC); a tela mostra no fuso do painel.
  const ms = (v) => { const t = Date.parse(v || ''); return Number.isNaN(t) ? null : t; };
  const at = wallInstant(raw, changes, wallNow, known ? ms(known.conv_time) : null);
  const tracked = wallInstant(c.track_time, changes, wallNow, known ? ms(known.track_time) : null);
  const convTime = at ? at.toISOString() : raw;
  return {
    ...require('../vturb-key').identify(c.sub12),
    ...require('../checkout-key').identify(c.sub13),
    id: String(c.id), conv_time: convTime, track_time: tracked ? tracked.toISOString() : (c.track_time || ''), date: at ? dateInTz(at, tz) : dateOfInstant(raw, tz),
    type: c.type || (c.default_type ? 'Purchase' : ''), is_purchase: c.default_type ? 1 : 0, status: c.status || '',
    payout: num(c.payout), cost: num(c.cost),
    campaign_id: c.campaign_id || '', campaign: c.campaign || '', offer_id: c.offer_id || '', offer: c.offer || '',
    source_id: c.source_id || '', source: c.source || '', network: c.network || '', landing: c.landing || '',
    rt_campaign_id: c.rt_campaign_id || '', rt_campaign: c.rt_campaign || '', rt_adgroup_id: c.rt_adgroup_id || '', rt_adgroup: c.rt_adgroup || '',
    rt_ad_id: c.rt_ad_id || '', rt_ad: c.rt_ad || '', placement: c.rt_placement || '', country: c.country || '', region: c.region || '', city: c.city || '',
    device: c.device_fullname || c.device || '', os: c.os || '', browser: c.browser || '', clickid: c.clickid || '', order_id: c.order || '', synced_at: now,
    isp: String(c.isp || '').slice(0, 120), conn: String(c.connection_type || '').slice(0, 40), dup: c.duplicate_status === undefined || c.duplicate_status === null ? '' : String(c.duplicate_status).slice(0, 20),
  };
}

/**
 * Conversões de um dia só (a tela "Ao vivo" chama a cada minuto): busca e grava por cima, sem apagar nada.
 * A troca completa do período continua com a sincronização normal (syncConversions).
 */
async function syncConversionsDay(date) {
  const now = new Date().toISOString();
  const tz = panelTz.current();
  const changes = tzChanges(); const wallNow = localHour(Date.now(), accountTz());
  const same = accountTz() === tz && !changes.length;
  const from = same ? date : addDays(date, -1); const to = same ? date : addDays(date, 1);
  const knownById = changes.length ? new Map(store.all('SELECT id, conv_time, track_time FROM rt_conversions WHERE date >= ? AND date <= ?', addDays(date, -1), addDays(date, 1)).map((r) => [r.id, r])) : new Map();
  const per = 1000; const rows = [];
  for (let page = 1; page <= 50; page++) {
    const { items, total } = await conversionsPage({ from, to, page, per });
    for (const c of items) { if (!c || !c.id) continue; const row = convRow(c, now, tz, changes, wallNow, knownById.get(String(c.id)) || null); if (row.date === date) rows.push(row); }
    if (!items.length || (total !== null ? page * per >= total : items.length < per)) break;
  }
  const before = new Set(store.all('SELECT id FROM rt_conversions WHERE date = ?', date).map((r) => r.id));
  if (rows.length) store.upsert('rt_conversions', rows);
  const fresh = rows.filter((r) => !before.has(r.id));
  return { rows: rows.length, added: fresh.length, purchases_added: fresh.filter((r) => r.is_purchase).length };
}

/** Relê apenas a identificação da VSL, sem inserir compras, mudar horários ou enviar postbacks. */
async function backfillVslAttribution(from, to) {
  const valid = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
  if (!valid(from) || !valid(to) || from > to || (Date.parse(to) - Date.parse(from)) / 86400000 > 366) throw new Error('Informe um período válido de até 366 dias.');
  const known = new Set(store.all('SELECT id FROM rt_conversions WHERE date >= ? AND date <= ?', from, to).map((r) => r.id));
  const found = new Map();
  for (const [a, b] of chunkRange(addDays(from, -1), addDays(to, 1), 7)) {
    let seen = 0; const pageIds = new Set();
    for (let page = 1; page <= 500; page++) {
      const { items, total } = await conversionsPage({ from: a, to: b, page, per: 1000 });
      let added = 0;
      for (const c of items) {
        if (!c || !c.id) continue;
        const id = String(c.id);
        if (!pageIds.has(id)) { pageIds.add(id); added++; }
        if (known.has(id)) found.set(id, require('../vturb-key').identify(c.sub12));
      }
      seen += items.length;
      if (!items.length) {
        if (total !== null && seen < total) throw new Error('RedTrack: histórico incompleto; nenhuma identificação foi alterada.');
        break;
      }
      if (!added) throw new Error('RedTrack repetiu uma página; nenhuma identificação foi alterada.');
      if (total !== null ? seen >= total : !(items.length >= 1000 || items.length % 50 === 0)) break;
      if (page === 500) throw new Error('RedTrack excedeu o limite de páginas; nenhuma identificação foi alterada.');
    }
  }
  store.tx(() => { for (const [id, v] of found) store.run('UPDATE rt_conversions SET vsl_player_id = ?, vsl_key_status = ? WHERE id = ?', v.vsl_player_id, v.vsl_key_status, id); });
  return { from, to, existing: known.size, reviewed: found.size, unavailable: known.size - found.size,
    identified: [...found.values()].filter((v) => v.vsl_key_status === 'identified').length };
}

async function syncConversions(from, to, warnings) {
  const now = new Date().toISOString();
  const tz = panelTz.current();
  const changes = tzChanges(); const wallNow = localHour(Date.now(), accountTz());
  const per = 1000;
  const byId = new Map();
  // O que já está gravado aqui (para não trocar o horário de uma conversão antiga depois de uma troca de fuso no RedTrack).
  const knownById = changes.length ? new Map(store.all('SELECT id, conv_time, track_time FROM rt_conversions WHERE date >= ? AND date <= ?', addDays(from, -1), addDays(to, 1)).map((r) => [r.id, r])) : new Map();
  // A lista de conversões é filtrada pelo RedTrack no fuso da conta DELE; pedimos um dia a mais de cada lado e
  // separamos pelo horário exato de cada conversão, já no fuso do painel.
  for (const [a, b] of chunkRange(addDays(from, -1), addDays(to, 1), 7)) {
    let seen = 0;
    for (let page = 1; page <= 500; page++) {
      const { items, total } = await conversionsPage({ from: a, to: b, page, per });
      for (const c of items) { if (!c || !c.id) continue; const row = convRow(c, now, tz, changes, wallNow, knownById.get(String(c.id)) || null); if (row.date >= from && row.date <= to) byId.set(row.id, row); }
      seen += items.length;
      // Com "total" confiamos nele; sem ele, paramos na primeira página incompleta. Página vazia sempre encerra.
      if (!items.length) { if (total !== null && seen < total) throw new Error(`RedTrack /conversions: vieram ${seen} de ${total} conversões (${a}→${b}).`); break; }
      if (total !== null ? seen >= total : !(items.length >= per || items.length % 50 === 0)) break;
    }
  }
  const rows = [...byId.values()];
  if (!rows.length) {
    const had = store.get('SELECT COUNT(*) AS n FROM rt_conversions WHERE date >= ? AND date <= ?', from, to);
    if (had && had.n > 0) { warnings.push(`conversões ${from}→${to}: o RedTrack devolveu vazio para um período que já tinha ${had.n}; mantive as anteriores`); return 0; }
  }
  // Tudo buscado antes de gravar: a troca do período é uma transação só (nada fica pela metade).
  store.tx(() => {
    store.run('DELETE FROM rt_conversions WHERE date >= ? AND date <= ?', from, to);
    store.upsert('rt_conversions', rows);
  });
  return rows.length;
}

// ---- registro de cliques (um por clique) ---------------------------------------------------------
// Para cruzar com a VSL: o VTurb enxerga o click ID do RedTrack na URL da página ("rtkcid"), e o RedTrack sabe de
// qual anúncio, conjunto, campanha, posicionamento, país e aparelho veio cada clique.
const CLICKS_PER = Math.max(10, Number(process.env.RT_CLICKS_PER) || 2000);
const clickFmt = new Map();
function clickRow(c, tz, source) {
  // created_at é o instante real (UTC); track_time é hora "de parede" da conta e muda de sentido quando o fuso dela troca.
  const inst = Date.parse(c.created_at || c.track_time || '');
  if (!c || !c.id || !Number.isFinite(inst)) return null;
  if (!clickFmt.has(tz)) clickFmt.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }));
  const p = Object.fromEntries(clickFmt.get(tz).formatToParts(new Date(inst)).map((x) => [x.type, x.value]));
  const str = (v) => String(v === null || v === undefined ? '' : v).slice(0, 300);
  const dims = require('../traffic-roles').clickDimensions(c, source);
  return {
    id: String(c.id), t: new Date(inst).toISOString(), date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, campaign_id: str(c.campaign_id),
    ...Object.fromEntries(Object.entries(dims).map(([k,v]) => [k,str(v)])),
    country: str(c.country), os: str(c.os), device: str(c.device), browser: str(c.browser),
  };
}

/**
 * Baixa o registro de cliques (do mais novo para o mais antigo) e grava o que ainda não tinha.
 * Na rotina, para assim que chega a um trecho já conhecido; com `full`, relê o período inteiro.
 */
async function syncClicks({ from, to, full = false } = {}) {
  if (!configured()) return { rows: 0 };
  const sources = new Map(); const campaignSources = new Map();
  for (const e of store.all("SELECT id,kind,extra FROM rt_entities WHERE kind IN ('source','campaign')")) {
    let x = {}; try { x = JSON.parse(e.extra || '{}'); } catch {}
    if (e.kind === 'source') sources.set(e.id, x); else campaignSources.set(e.id, x.source_id);
  }
  const tz = panelTz.current();
  const cols = ['id', 't', 'date', 'hour', 'campaign_id', 'rt_campaign_id', 'rt_adgroup_id', 'rt_ad_id', 'rt_campaign', 'rt_adgroup', 'rt_ad', 'placement', 'country', 'os', 'device', 'browser'];
  let added = 0; let seen = 0;
  for (let page = 1; page <= 400; page++) {
    // O filtro de datas do RedTrack usa o dia da conta dele: pedimos um dia a mais de cada lado.
    const res = await rest('/tracks', { date_from: addDays(from, -1), date_to: addDays(to, 1), per: CLICKS_PER, page });
    const items = Array.isArray(res) ? res : ((res && res.items) || []);
    const total = res && !Array.isArray(res) && Number.isFinite(Number(res.total)) ? Number(res.total) : null;
    if (!items.length) break;
    const rows = items.map((c) => clickRow(c, tz, sources.get(c.source_id || campaignSources.get(c.campaign_id)))).filter(Boolean);
    const known = new Set();
    for (let i = 0; i < rows.length; i += 400) {
      const part = rows.slice(i, i + 400);
      for (const r of store.all(`SELECT id FROM rt_clicks WHERE id IN (${part.map(() => '?').join(',')})`, ...part.map((r) => r.id))) known.add(r.id);
    }
    const fresh = rows.filter((r) => !known.has(r.id));
    store.tx(() => { for (const r of (full ? rows : fresh)) store.run(`INSERT OR REPLACE INTO rt_clicks (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, ...cols.map((c) => r[c])); });
    added += fresh.length; seen += items.length;
    const last = rows[rows.length - 1];
    if (!full && last && known.has(last.id)) break; // o mais antigo desta página já estava gravado: daqui para trás, tudo conhecido
    if (items.length < CLICKS_PER || (total !== null && seen >= total)) break;
  }
  store.run('DELETE FROM rt_clicks WHERE date < ?', addDays(dateInTz(new Date(), tz), -60));
  return { rows: added };
}

let lastEntitySync = 0;

/** Sincronização do RedTrack. Sem período explícito, cobre desde a última sincronização boa (mínimo: 3 dias). */
async function sync({ from, to, full = false } = {}) {
  if (!configured()) return { skipped: true, message: 'RedTrack sem chave de API.' };
  // Se o fuso do painel mudou, o que estava gravado por dia no fuso antigo é descartado e tudo é lido de novo.
  if (panelTz.apply()) store.setSetting('redtrack.backfill_pending', true);
  await syncAccount();
  const tz = panelTz.current();
  const today = dateInTz(new Date(), tz);
  const empty = !store.get('SELECT 1 AS x FROM rt_daily LIMIT 1');
  // Carga completa pendente (banco novo ou fuso trocado): vale até UMA carga completa terminar sem erro — se ela
  // cair no meio, a próxima tentativa recomeça em vez de seguir só com os últimos dias.
  if (empty && (!from || !to)) store.setSetting('redtrack.backfill_pending', true);
  const pending = !!store.getSetting('redtrack.backfill_pending');
  if (pending) { full = true; from = undefined; to = undefined; }
  if (!from || !to) {
    const backfill = Math.max(1, Math.round(Number(store.getSetting('sync.backfill_days')) || 60));
    to = today;
    if (full || empty) from = addDays(today, -backfill);
    else {
      // Se o painel ficou fechado alguns dias, a rotina volta até a véspera da última sincronização que deu certo.
      const last = store.get("SELECT MAX(finished_at) AS t FROM sync_log WHERE integration = 'redtrack' AND status IN ('ok', 'partial')");
      const lastDay = last && last.t ? addDays(dateInTz(new Date(last.t), tz), -1) : null;
      from = addDays(today, -2);
      if (lastDay && lastDay < from) from = lastDay;
      if (from < addDays(today, -backfill)) from = addDays(today, -backfill);
    }
  }
  const counts = {}; const warnings = [];
  if (full || empty || Date.now() - lastEntitySync > 30 * 60 * 1000) { counts.entidades = await syncEntities(); lastEntitySync = Date.now(); }
  counts.nomes = await syncNames(from, to);
  counts.diario = await syncDaily(from, to, warnings);
  counts.anuncios = await syncAdDaily(from, to, warnings);
  // Hora a hora por campanha: é o que permite repartir o gasto do DirectAds (dia no fuso da conta de anúncio)
  // pelos dias do fuso do painel. Guardamos até 8 dias por sincronização; o que já foi gravado antes permanece.
  const hFrom = addDays(to, -7) < from ? from : addDays(to, -7);
  counts.horas = await syncHourly(hFrom, to, warnings);
  const known = store.getSetting('redtrack.hourly_from');
  // Voltando de vários dias fechado: os últimos dias em que o painel esteve aberto ficaram com horas incompletas.
  // Relemos os 3 primeiros dias da janela (onde está a última leitura parcial) para a repartição do gasto ficar certa.
  if (known && from < hFrom && from >= known) {
    const end = addDays(from, 2) < addDays(hFrom, -1) ? addDays(from, 2) : addDays(hFrom, -1);
    counts.horas += await syncHourly(from, end, warnings);
  }
  if (!known || hFrom < known) store.setSetting('redtrack.hourly_from', hFrom);
  counts.conversoes = await syncConversions(from, to, warnings);
  if (pending) store.setSetting('redtrack.backfill_pending', false);
  const rows = Object.values(counts).reduce((a, b) => a + b, 0);
  const base = `${from} → ${to} via ${lastTransport === 'mcp' ? 'MCP' : 'API REST'} · ${Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(', ')}`;
  return { rows, message: warnings.length ? `${base} · ATENÇÃO: ${warnings.join(' | ')}` : base, transport: lastTransport, partial: warnings.length > 0, range: { from, to } };
}

// ---- consultas ao vivo (Explorador) ------------------------------------------
const exploreCache = new Map();
async function explore({ from, to, group, filters = {} }) {
  const key = JSON.stringify([from, to, group, filters, panelTz.current(), accountTz(), tzChanges().length]);
  const hit = exploreCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return { rows: hit.rows, cached: true, at: hit.at };
  const icKey = convKey('redtrack.ic_type'); const payKey = convKey('redtrack.payinfo_type');
  const raw = await panelReport({ from, to, group, filters });
  const rows = raw.map((r) => {
    const dims = {};
    for (const g of group) { dims[g] = r[g] ?? ''; if (ID_FIELDS[g]) dims[`${g}_id`] = r[`${g}_id`] ?? ''; }
    return { ...dims, ...metricsOf(r, icKey, payKey) };
  });
  if (exploreCache.size > 200) exploreCache.clear();
  exploreCache.set(key, { at: Date.now(), rows });
  return { rows, cached: false, at: Date.now() };
}

async function test() {
  const a = await account();
  const st = await probeMcp(true);
  return { ok: true, message: `Conectado como ${a.email || 'conta RedTrack'} (${a.currency || 'USD'}, ${a.timezone || ''}). ${st.message}`, mcp: st };
}

module.exports = { configured, sync, syncClicks, syncConversionsDay, backfillVslAttribution, explore, report, entities, account, probeMcp, test, mcp, rest, hwOfferCode, status: () => ({ lastTransport, lastMcpError }) };
