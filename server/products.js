'use strict';
// Produto de cada campanha, sem depender de digitação perfeita.
//
// O produto de uma campanha é a primeira etiqueta do nome dela ("[Neurotamine][USA]..."). Um erro de digitação
// ("[Neurotomine]") criava um produto à parte. Aqui a etiqueta é conferida contra os produtos conhecidos:
//   1. junção manual (configuração products.aliases) — vale antes de tudo;
//   2. igual a um produto conhecido, sem olhar maiúsculas, espaços e acentos — usa a grafia conhecida;
//   3. quase igual a um único produto conhecido (erro de até duas letras) — vira esse produto;
//   4. senão, fica como foi escrito.
// Produtos conhecidos: os das ofertas do RedTrack (cadastradas uma vez, por link) e os do Estúdio.
const store = require('./db');

const TTL = 60_000;
let cache = null;
let rev = 0; let lastSig = '';

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** "PrimeHoney 6 potes - VSL Buygoods" → "PrimeHoney"; "CogniClear - Checkout Novo" → "CogniClear". */
function offerBase(title) {
  const first = String(title || '').split(/\s[-—–]\s/)[0].trim();
  return first.replace(/\s+\d+\s*(potes?|bottles?|frascos?|unidades?|un|x)\b.*$/i, '').trim();
}

function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const m = Array.from({ length: a.length + 1 }, (_, i) => { const row = new Array(b.length + 1).fill(0); row[0] = i; return row; });
  for (let j = 0; j <= b.length; j++) m[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      // troca de duas letras vizinhas conta como um erro só
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) m[i][j] = Math.min(m[i][j], m[i - 2][j - 2] + 1);
    }
  }
  return m[a.length][b.length];
}

function load() {
  const known = new Map(); // forma normalizada → grafia conhecida
  const put = (name) => { const n = norm(name); if (n.length >= 3 && !known.has(n)) known.set(n, String(name).trim()); };
  try { for (const r of store.all("SELECT title FROM rt_entities WHERE kind = 'offer'")) put(offerBase(r.title)); } catch { /* sem ofertas ainda */ }
  try { for (const r of store.all('SELECT name FROM studio_products')) put(r.name); } catch { /* sem Estúdio */ }
  const aliases = new Map();
  try {
    const raw = store.getSetting('products.aliases');
    const obj = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {};
    for (const [from, to] of Object.entries(obj)) if (norm(from) && String(to || '').trim()) { aliases.set(norm(from), String(to).trim()); put(to); }
  } catch { /* configuração inválida: ignora */ }
  // rev só muda quando a lista muda: quem guarda resultado por nome de campanha sabe quando refazer
  const sig = JSON.stringify([[...known], [...aliases]]);
  if (sig !== lastSig) { lastSig = sig; rev++; }
  return { known, aliases, memo: new Map(), at: Date.now(), rev };
}
const state = () => { if (!cache || Date.now() - cache.at > TTL) cache = load(); return cache; };
const reset = () => { cache = null; };

/** Grafia certa do produto escrito no nome da campanha (ou o próprio texto, quando não há produto conhecido parecido). */
function canonical(tag) {
  const text = String(tag || '').trim();
  if (!text) return '';
  const s = state();
  if (s.memo.has(text)) return s.memo.get(text);
  const n = norm(text);
  let out = text;
  if (s.aliases.has(n)) out = s.aliases.get(n);
  else if (s.known.has(n)) out = s.known.get(n);
  else if (n.length >= 5) {
    // erro de digitação: até 1 letra em nomes curtos, até 2 em nomes de 8 letras ou mais, e um único produto parecido
    const max = n.length >= 8 ? 2 : 1;
    let best = max + 1; let hit = null; let tie = false;
    for (const [k, name] of s.known) {
      if (k.length < 5) continue;
      const d = distance(n, k, max);
      if (d < best) { best = d; hit = name; tie = false; } else if (d === best && d <= max && name !== hit) tie = true;
    }
    if (hit && best <= max && !tie) out = hit;
  }
  s.memo.set(text, out);
  return out;
}

/** Produto de uma oferta do RedTrack, para tráfego sem etiqueta de produto no nome da campanha. */
function ofOffer(title) {
  const first = String(title || '').split(/\s[-—–]\s/)[0].trim();
  if (!first) return '';
  const base = offerBase(title);
  const s = state();
  return s.aliases.get(norm(base)) || s.known.get(norm(base)) || first;
}

const list = () => [...new Set(state().known.values())].sort((a, b) => a.localeCompare(b));
const version = () => state().rev;

module.exports = { canonical, ofOffer, offerBase, list, reset, version, norm, distance };
