'use strict';
// Padrão de nomes da operação. Só regras: sem banco e sem rede.
// Segunda versão, de 18/11/2026 (a primeira era de 14/11): a conta perde o nome da BM, a estratégia leva o lance,
// e a campanha ganha a fase e a página. O que não cabe num nome (ângulo, gancho, editor, cartão, BM) fica nas
// planilhas do painel: biblioteca de criativos e Organização.
//
//   Conta      CAnn                                                     CA07
//   Campanha   [Produto][País][Estrutura][Estratégia][Fase][Página][Criativos][dd/mm]Conta
//              [PrimeHoney][USA][1-10-3][BIDCAP180][TESTE][ML02][IMG01-03-05][18/11]CA07
//   Conjunto   CJnn-Público-Gênero-Idade-Posicionamento                 CJ03-BROAD-T-45+-AUTO
//   Anúncio    igual ao nome do criativo                                PH-IMG05-V1
//   Criativo   PROD-TIPOnn-Vn, com -Hn quando só o gancho muda          PH-IMG05-V1, CC-VID02-H3-V1
//
// Nomes antigos continuam sendo lidos (parseCampaign é tolerante); a conferência (check*) é que é estrita.

const STRATEGIES = ['BIDCAP', 'COSTCAP', 'CBO', 'ABO'];
const WITH_BID = ['BIDCAP', 'COSTCAP'];
const PHASES = { TESTE: 'Teste', VALID: 'Validação', ESCALA: 'Escala' };
const TYPES = { IMG: 'Imagem', VID: 'Vídeo', CAR: 'Carrossel' };
const GENDERS = { T: 'Todos', H: 'Homens', M: 'Mulheres' };
const PLACEMENTS = { AUTO: 'Automático (Advantage+)', FEED: 'Feed', REELS: 'Reels', STORIES: 'Stories', FB: 'Só Facebook', IG: 'Só Instagram', MIX: 'Seleção manual' };
const ORDER = ['product', 'geo', 'structure', 'strategy', 'phase', 'page', 'creatives', 'date'];
const LABEL = { product: 'produto', geo: 'país', structure: 'estrutura', strategy: 'estratégia', phase: 'fase', page: 'página', creatives: 'criativos', date: 'data (dd/mm)' };
const FORMAT = '[Produto][País][Estrutura][Estratégia][Fase][Página][Criativos][dd/mm]Conta';
const TYPE_RE = Object.keys(TYPES).join('|');
const RE = {
  product: /^[A-Za-z][A-Za-z0-9]{1,29}$/,
  geo: /^[A-Z]{2,3}(\+[A-Z]{2,3})*$/,
  structure: /^\d{1,3}-(\d{1,3}|x)-(\d{1,3}|x)$/i,
  strategy: /^(?:(BIDCAP|COSTCAP)(\d{1,4})|(CBO|ABO))$/,
  page: /^[A-Z]{2,5}\d{2}$/,
  creatives: new RegExp(`^(${TYPE_RE})\\d{2}(-\\d{2})*(\\+(${TYPE_RE})\\d{2}(-\\d{2})*)*$`),
  date: /^(\d{2})\/(\d{2})$/,
  account: /^CA\d{2,3}$/,
  adset: new RegExp(`^CJ(\\d{2})-([A-Z0-9]{2,20})-(${Object.keys(GENDERS).join('|')})-(\\d{2}\\+|\\d{2}-\\d{2})-(${Object.keys(PLACEMENTS).join('|')})$`),
  creative: new RegExp(`^([A-Z]{2,4})-(${TYPE_RE})(\\d{2,3})(?:-H(\\d{1,2}))?-V(\\d{1,2})$`),
};
// Siglas de três letras que não são país.
const NOT_GEO = new Set(['IMG', 'VID', 'CAR', 'CBO', 'ABO', 'BID', 'ADV', 'ASC', 'MIX', 'CR', 'AD']);
const LEGACY_STRATEGY = /^(CBO|ABO|BID\s?CAP|BID$|COST\s?CAP|CR$|ROAS|LOWEST|ASC|ADV\+?)/i;
const LEGACY_PHASE = /^(TESTES?|TEST|TST|VALIDA[CÇ][AÃ]O|VALIDANDO|VAL|ESCALANDO|SCALE|ESC)$/i;

function splitTags(name) {
  const tags = []; let rest = String(name || '');
  const re = /^\s*\[([^\]]*)\]/; let m;
  while ((m = re.exec(rest))) { tags.push(m[1].trim()); rest = rest.slice(m[0].length); }
  return { tags, rest: rest.trim().replace(/^[-–—\s]+/, '') };
}

const validDate = (t) => { const m = RE.date.exec(t); return !!m && Number(m[1]) >= 1 && Number(m[1]) <= 31 && Number(m[2]) >= 1 && Number(m[2]) <= 12; };

/** De que tipo é uma etiqueta, pelo formato. `exact` diz se está no padrão ou só parece (nome antigo). */
function kindOf(tag, index) {
  if (RE.structure.test(tag) || /^\d+\s*-\s*[\dxX]+\s*-\s*[\dxX]+$/.test(tag)) return { kind: 'structure', exact: RE.structure.test(tag) };
  if (RE.strategy.test(tag)) return { kind: 'strategy', exact: true };
  if (WITH_BID.includes(tag)) return { kind: 'strategy', exact: false }; // falta o lance
  if (PHASES[tag]) return { kind: 'phase', exact: true };
  if (RE.creatives.test(tag)) return { kind: 'creatives', exact: true };
  if (RE.date.test(tag)) return { kind: 'date', exact: validDate(tag) };
  // A primeira etiqueta é sempre o produto (mesmo que o nome contenha IMG, VID ou pareça sigla de país).
  if (index === 0) return { kind: 'product', exact: RE.product.test(tag) };
  if (LEGACY_STRATEGY.test(tag)) return { kind: 'strategy', exact: false };
  if (LEGACY_PHASE.test(tag)) return { kind: 'phase', exact: false };
  if (/IMG|VID/i.test(tag) || /^CAR\d/i.test(tag) || /^(AD|CRIATIVO)\s?\d/i.test(tag)) return { kind: 'creatives', exact: false };
  if (RE.page.test(tag)) return { kind: 'page', exact: true };
  if (RE.geo.test(tag) && !NOT_GEO.has(tag)) return { kind: 'geo', exact: true };
  return { kind: 'unknown', exact: false };
}

/** Tipo de criativo indicado no nome da campanha: Imagem, Vídeo, Carrossel, ou os tipos juntos. */
function creativeTypeOf(tag) {
  const found = Object.keys(TYPES).filter((t) => (t === 'CAR' ? /CAR\d/i : new RegExp(t, 'i')).test(tag)).map((t) => TYPES[t]);
  return found.length > 1 ? found.map((x, i) => (i ? x.toLowerCase() : x)).join(' + ') : found[0] || '';
}

/** Estratégia e lance de uma etiqueta: BIDCAP180 → BIDCAP e 180. Etiquetas antigas ficam inteiras, sem lance. */
function strategyOf(tag) {
  const m = RE.strategy.exec(tag);
  return m ? { strategy: m[1] || m[3], bid: m[2] ? String(Number(m[2])) : '' } : { strategy: String(tag).toUpperCase(), bid: '' };
}

/** Leitura tolerante do nome da campanha (aceita nomes antigos): serve para agrupar e filtrar. */
function parseCampaign(name) {
  const { tags, rest } = splitTags(name);
  const out = { product: '', geo: '', structure: '', strategy: '', bid: '', phase: '', page: '', creatives: '', creative_type: '', date: '', account: rest, extras: [] };
  tags.forEach((t, i) => {
    const k = kindOf(t, i);
    if (k.kind === 'unknown') out.extras.push(t);
    else if (out[k.kind]) out.extras.push(t);
    else if (k.kind === 'strategy') Object.assign(out, strategyOf(t));
    else if (k.kind === 'phase') out.phase = k.exact ? t : '';
    else out[k.kind] = t;
  });
  out.creative_type = creativeTypeOf(out.creatives);
  return out;
}

/** Conferência estrita do nome de uma campanha. issues vazio = no padrão. */
function checkCampaign(name) {
  const { tags, rest } = splitTags(name); const issues = [];
  const kinds = tags.map((t, i) => ({ tag: t, ...kindOf(t, i) }));
  const first = new Map(); for (const k of kinds) if (k.kind !== 'unknown' && !first.has(k.kind)) first.set(k.kind, k);
  const missing = ORDER.filter((k) => !first.has(k));
  if (!tags.length) issues.push(`Sem etiquetas entre colchetes. Use ${FORMAT}.`);
  else if (missing.length) issues.push(`Falta ${missing.map((k) => LABEL[k]).join(', ')}.`);
  for (const k of kinds) {
    if (k.kind === 'unknown') issues.push(`Etiqueta [${k.tag}] não faz parte do padrão.`);
    else if (first.get(k.kind) !== k) issues.push(`Etiqueta [${k.tag}] repetida (${LABEL[k.kind]} já informado).`);
    else if (!k.exact) {
      if (k.kind === 'strategy') issues.push(WITH_BID.includes(k.tag) ? `Estratégia [${k.tag}]: junte o lance, como ${k.tag}180.` : `Estratégia [${k.tag}]: use BIDCAP ou COSTCAP com o lance (BIDCAP180), CBO ou ABO.`);
      else if (k.kind === 'phase') issues.push(`Fase [${k.tag}]: use ${Object.keys(PHASES).join(', ')}.`);
      else if (k.kind === 'creatives') issues.push(`Criativos [${k.tag}]: informe o tipo e os números, como IMG01-03-05 ou VID02.`);
      else if (k.kind === 'structure') issues.push(`Estrutura [${k.tag}]: use campanhas-conjuntos-anúncios, como 1-10-3.`);
      else if (k.kind === 'date') issues.push(`Data [${k.tag}] inválida: use dd/mm.`);
      else if (k.kind === 'product') issues.push(`Produto [${k.tag}]: uma palavra só, sem espaço, como PrimeHoney.`);
    }
  }
  if (!missing.length && !kinds.some((k) => k.kind === 'unknown') && kinds.length === ORDER.length && kinds.some((k, i) => k.kind !== ORDER[i]))
    issues.push(`Etiquetas fora de ordem: use ${FORMAT}.`);
  if (!rest) issues.push('Falta a conta no fim do nome, como CA07.');
  else if (!RE.account.test(rest)) issues.push(`Conta "${rest}": use CA e o número, como CA07.`);
  return { ok: issues.length === 0, issues, parts: parseCampaign(name) };
}

/** Conjunto: CJnn-Público-Gênero-Idade-Posicionamento. */
function parseAdset(name) {
  const m = RE.adset.exec(String(name || '').trim());
  return m ? { number: m[1], audience: m[2], gender: m[3], age: m[4], placement: m[5], targeting: `${m[2]}-${m[3]}-${m[4]}-${m[5]}` } : null;
}
function checkAdset(name) {
  const n = String(name || '').trim();
  return parseAdset(n) ? { ok: true, issues: [] } : { ok: false, issues: [`Conjunto "${n || '(vazio)'}": use CJnn-Público-Gênero-Idade-Posicionamento, como CJ03-BROAD-T-45+-AUTO (gênero T, H ou M; posicionamento ${Object.keys(PLACEMENTS).join(', ')}).`] };
}
/** Segmentação do conjunto para comparar entre campanhas: o nome sem o número (CJ03-BROAD-T-45+-AUTO → BROAD-T-45+-AUTO). */
function targetingOf(name) {
  const n = String(name ?? '').trim(); const p = parseAdset(n);
  if (p) return p.targeting;
  const m = /^CJ\d{2}-(.+)$/.exec(n);
  return m ? m[1] : '(fora do padrão)';
}

/** Nome de criativo (e de anúncio): PROD-TIPOnn-Vn, com -Hn opcional para variação de gancho. */
function parseCreative(name) {
  const m = RE.creative.exec(String(name || '').trim());
  return m ? { product_code: m[1], type: m[2], number: m[3], hook: m[4] ? Number(m[4]) : null, version: Number(m[5]), base: `${m[1]}-${m[2]}${m[3]}` } : null;
}
function checkCreative(name) {
  const n = String(name || '').trim();
  return parseCreative(n) ? { ok: true, issues: [] } : { ok: false, issues: [`Criativo "${n || '(vazio)'}": use PROD-TIPOnn-Vn, como PH-IMG05-V1 ou CC-VID02-H3-V1.`] };
}
/** Código-base do criativo: ganchos e versões (H2, V3…) somam nele. Nome fora do padrão fica como está. */
const creativeBase = (name) => { const p = parseCreative(name); return p ? p.base : String(name ?? ''); };

/** Sigla do produto para os criativos: as maiúsculas do nome (PrimeHoney → PH); sem maiúsculas internas, as duas primeiras letras. */
function productCode(product, overrides = {}) {
  const p = String(product || '').trim();
  if (overrides[p]) return String(overrides[p]).toUpperCase();
  const caps = p.replace(/[^A-Z]/g, ''); // só letras: a sigla entra no nome do criativo (PH-IMG05-V1)
  return (caps.length >= 2 ? caps.slice(0, 4) : p.replace(/[^A-Za-z]/g, '').slice(0, 2)).toUpperCase();
}

const pad2 = (v) => String(Number(v)).padStart(2, '0');

/**
 * Monta os nomes de um lançamento. Devolve também o modelo para o preset de nomes do DirectAds, que troca a conta
 * pela variável {{conta_apelido}}.
 */
function build(input = {}) {
  const issues = [];
  const product = String(input.product || '').trim();
  if (!RE.product.test(product)) issues.push('Produto: uma palavra só, sem espaço, como PrimeHoney.');
  const geo = String(input.geo || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!RE.geo.test(geo) || NOT_GEO.has(geo)) issues.push('País: siglas em maiúsculas, como USA ou USA+CA.');
  const part = (v, label, allowX) => {
    const s = String(v ?? '').trim().toLowerCase();
    if (allowX && s === 'x') return 'x';
    const n = Number(s);
    if (!Number.isInteger(n) || n < 1 || n > 999) { issues.push(`${label}: número inteiro de 1 a 999${allowX ? ', ou x quando variar' : ''}.`); return null; }
    return String(n);
  };
  const campaigns = part(input.campaigns ?? 1, 'Campanhas', false); const adsets = part(input.adsets, 'Conjuntos', true); const ads = part(input.ads, 'Anúncios por conjunto', true);
  const strategy = String(input.strategy || '').trim().toUpperCase();
  if (!STRATEGIES.includes(strategy)) issues.push(`Estratégia: ${STRATEGIES.join(', ')}.`);
  let bid = '';
  if (WITH_BID.includes(strategy)) {
    const n = Number(String(input.bid ?? '').replace(',', '.'));
    if (!Number.isInteger(n) || n < 1 || n > 9999) issues.push(`Lance: valor inteiro em dólares, como 180 (entra no nome como ${strategy}180).`); else bid = String(n);
  }
  const phase = String(input.phase || '').trim().toUpperCase();
  if (!PHASES[phase]) issues.push(`Fase: ${Object.keys(PHASES).join(', ')}.`);
  const page = String(input.page || '').trim().toUpperCase();
  if (!RE.page.test(page) || new RegExp(`^(${TYPE_RE})`).test(page)) issues.push('Página: letras e dois dígitos, como ML02 ou LP01.');
  const type = String(input.creative_type || '').trim().toUpperCase();
  if (!TYPES[type]) issues.push(`Tipo de criativo: ${Object.keys(TYPES).join(', ')}.`);
  const numbers = [...new Set((Array.isArray(input.creative_numbers) ? input.creative_numbers : String(input.creative_numbers || '').split(/[^0-9]+/)).map((x) => Number(x)).filter((n) => Number.isInteger(n) && n >= 1 && n <= 99))].sort((a, b) => a - b);
  if (!numbers.length) issues.push('Criativos: informe os números, como 1, 3, 5.');
  if (numbers.length > 30) issues.push('Criativos: no máximo 30 por campanha.');
  const date = String(input.date || '').trim();
  if (!validDate(date)) issues.push('Data: dd/mm.');
  const account = String(input.account || '').trim().toUpperCase();
  if (!RE.account.test(account)) issues.push('Conta: CA e o número, como CA07.');
  const audience = String(input.audience || 'BROAD').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z0-9]{2,20}$/.test(audience)) issues.push('Público: letras e números sem espaço, como BROAD ou LAL1.');
  const gender = String(input.gender || 'T').trim().toUpperCase();
  if (!GENDERS[gender]) issues.push('Gênero: T (todos), H (homens) ou M (mulheres).');
  const age = String(input.age || '18+').trim().replace(/\s+/g, '');
  if (!/^(\d{2}\+|\d{2}-\d{2})$/.test(age)) issues.push('Idade: como 45+ ou 35-64.');
  const placement = String(input.placement || 'AUTO').trim().toUpperCase();
  if (!PLACEMENTS[placement]) issues.push(`Posicionamento: ${Object.keys(PLACEMENTS).join(', ')}.`);
  const version = Number(input.version ?? 1);
  if (!Number.isInteger(version) || version < 1 || version > 99) issues.push('Versão: número inteiro de 1 a 99.');
  const hook = input.hook === undefined || input.hook === null || input.hook === '' ? null : Number(input.hook);
  if (hook !== null && (!Number.isInteger(hook) || hook < 1 || hook > 99)) issues.push('Gancho: número inteiro de 1 a 99, ou vazio.');
  const code = String(input.product_code || productCode(product)).trim().toUpperCase();
  if (!/^[A-Z]{2,4}$/.test(code)) issues.push('Sigla do produto: 2 a 4 letras, como PH.');
  if (issues.length) return { ok: false, issues };
  const creatives = `${type}${numbers.map(pad2).join('-')}`;
  const head = `[${product}][${geo}][${campaigns}-${adsets}-${ads}][${strategy}${bid}][${phase}][${page}][${creatives}][${date}]`;
  const count = adsets === 'x' ? 1 : Math.min(Number(adsets), 60);
  return { ok: true, issues: [], campaign: `${head}${account}`, directads_template: `${head}{{conta_apelido}}`,
    adsets: Array.from({ length: count }, (_, i) => `CJ${pad2(i + 1)}-${audience}-${gender}-${age}-${placement}`), adsets_note: adsets === 'x' ? 'Quantidade variável: siga a numeração CJ01, CJ02…' : Number(adsets) > 60 ? 'Lista limitada a 60; siga a numeração.' : '',
    ads: numbers.map((n) => `${code}-${type}${pad2(n)}${hook ? `-H${hook}` : ''}-V${version}`), product_code: code };
}

const SPEC = {
  conta: { formato: 'CAnn', exemplo: 'CA07', regra: 'CA e o número, em sequência. A BM, o cartão e a situação de cada conta ficam na planilha de Organização. É apelido no DirectAds: não muda nada na Meta.' },
  campanha: { formato: FORMAT, exemplo: '[PrimeHoney][USA][1-10-3][BIDCAP180][TESTE][ML02][IMG01-03-05][18/11]CA07',
    regra: `Oito etiquetas nessa ordem. Estratégia: BIDCAP ou COSTCAP com o lance inicial em dólares (BIDCAP180), CBO ou ABO. Fase: ${Object.keys(PHASES).join(', ')}. Página: código da VSL ou página (ML02). Criativos: tipo e números (IMG01-03-05, VID02).` },
  conjunto: { formato: 'CJnn-Público-Gênero-Idade-Posicionamento', exemplo: 'CJ03-BROAD-T-45+-AUTO', regra: `Número de dois dígitos, público (BROAD, LAL1…), gênero (T, H ou M), idade (45+ ou 35-64) e posicionamento (${Object.keys(PLACEMENTS).join(', ')}).` },
  anuncio: { formato: 'igual ao nome do criativo', exemplo: 'PH-IMG05-V1', regra: 'É o que faz o mesmo criativo somar em todas as campanhas, contas e estruturas.' },
  criativo: { formato: 'PROD-TIPOnn-Vn', exemplo: 'PH-IMG05-V1 · CC-VID02-H3-V1', regra: 'Sigla do produto, tipo (IMG, VID ou CAR), número do conceito e versão. -Hn entra quando só o gancho muda. Ângulo, gancho, formato e editor ficam na biblioteca de criativos.' },
};

module.exports = { STRATEGIES, WITH_BID, PHASES, TYPES, GENDERS, PLACEMENTS, FORMAT, RE, SPEC, splitTags, parseCampaign, checkCampaign, parseAdset, checkAdset, targetingOf, parseCreative, checkCreative, creativeBase, creativeTypeOf, strategyOf, productCode, build };
