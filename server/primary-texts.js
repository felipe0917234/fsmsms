'use strict';
// Textos principais (primary text) do Estúdio: o texto que vai acima da imagem no anúncio.
//   validados   textos que já deram resultado, colados pelo usuário. Servem de base para variações e de referência de voz.
//   criados     variações de um validado e textos novos escritos para um criativo, sempre no mesmo ângulo da imagem.
// Cada texto pode ser ligado a um criativo do Estúdio (v:<id do validado> ou i:<id da imagem gerada>), o mesmo vínculo
// usado no rastreio de resultados. O texto herda o ângulo e o avatar do criativo quando não são informados.
// Nada aqui cria ou altera anúncio. A única chamada externa é ao modelo de texto da OpenAI, com a chave do usuário.
const store = require('./db');
const { HttpError } = require('./util');

const LIMIT = 600;       // textos por produto
const BODY_MAX = 6000;
const KINDS = {
  reword: { label: 'Mesma ideia, outras palavras', desc: 'Mantém o ângulo, a estrutura e o tamanho; reescreve frase por frase.',
    guide: 'Keep the angle, the structure, the length and the order of ideas of the original; rewrite it sentence by sentence with different wording.' },
  hook: { label: 'Abertura nova', desc: 'Troca as duas ou três primeiras linhas (o gancho) e mantém o resto quase igual.',
    guide: 'Write a different opening (the first two or three lines, the hook that shows before "See more") and keep the rest of the original nearly unchanged.' },
  short: { label: 'Versão curta', desc: 'A mesma mensagem em 40 a 70 palavras.',
    guide: 'Say the same message in 40 to 70 words: the hook, the one idea, the soft call to action.' },
  long: { label: 'Versão longa', desc: 'Desenvolve mais a mesma ideia: mais detalhe, mais cena, mais prova já citada no original.',
    guide: 'Expand the original to roughly 1.5 to 2 times its length by developing the same idea with more scene and detail; do not add new claims, numbers or proof that the original does not have.' },
  story: { label: 'Em forma de história', desc: 'Conta a mesma ideia como um relato em primeira pessoa, com cena e momento concretos.',
    guide: 'Tell the same idea as a first-person story from an ordinary, unnamed person: a concrete moment, a scene, what happened, what changed. Same angle, same promise level as the original.' },
  angle: { label: 'Outro ângulo, mesma voz', desc: 'Mantém a voz, o ritmo e a estrutura que funcionaram e troca a ideia central.',
    guide: 'Keep the voice, rhythm, length and structure of the original and change the central idea to a different hook, pain, desire or curiosity drawn from the offer brief. Put a 2 to 4 word Portuguese name of the new angle in "angle".' },
  avatar: { label: 'Para outro avatar', desc: 'Adapta o texto para outro avatar cadastrado: as palavras e a situação dele.',
    guide: 'Adapt the original to a different customer avatar from the avatar list: same angle and structure, with the words, situation and worries of that avatar. Put the avatar name in "avatar".' },
  close: { label: 'Quase igual', desc: 'Cópia bem próxima com mudanças pequenas. Serve para renovar um anúncio que cansou.',
    guide: 'Stay as close as possible to the original; change only a few words or one sentence.' },
};
const NEW = { key: 'new', label: 'Texto novo para o criativo' };

const text = (v, max) => String(v ?? '').replace(/\r/g, '').trim().slice(0, max);
const line = (v, max) => text(v, max).replace(/\s+/g, ' ');
const now = () => new Date().toISOString();
const studio = () => require('./creative-studio');
const words = (s) => (String(s || '').trim().match(/\S+/g) || []).length;
const rowOf = (id) => { const r = store.get('SELECT * FROM studio_texts WHERE id = ?', Number(id)); if (!r) throw new HttpError(404, 'Texto não encontrado.'); return r; };

/** Criativos do Estúdio (validados e imagens que viraram criativo) de um produto, para ligar o texto. */
function creativesOf(code) { return require('./creative-tracking').creatives().filter((c) => c.product === code); }
/** Aceita o vínculo (v:12, i:40) ou o nome do criativo (PH-IMG05-V1) e devolve o criativo, ou null quando vazio. */
function creativeOf(code, value) {
  const v = line(value, 100); if (!v) return null;
  const list = creativesOf(code); const c = list.find((x) => x.ref === v) || list.find((x) => x.name.toLowerCase() === v.toLowerCase());
  if (!c) throw new HttpError(400, `Criativo não encontrado neste produto: ${v}`);
  return c;
}

const view = (r, byRef, names) => { const c = r.creative && byRef ? byRef.get(r.creative) : null; const k = KINDS[r.vtype] || (r.vtype === NEW.key ? NEW : null);
  return { id: r.id, product: r.product, name: r.name, kind: r.kind, validated: r.kind === 'validated', body: r.body, headline: r.headline, body_pt: r.body_pt, angle: r.angle, avatar: r.avatar,
    creative: c ? r.creative : '', creative_name: c ? c.name : '', creative_url: c ? c.url : '', parent_id: r.parent_id, parent_name: r.parent_id && names ? names.get(r.parent_id) || '' : '',
    vtype: r.vtype, vtype_label: k ? k.label : '', change: r.change_note, note: r.note, learn: !!r.learn, origin: r.origin, words: words(r.body), chars: r.body.length, created_at: r.created_at, updated_at: r.updated_at }; };
const one = (id) => { const r = rowOf(id); const byRef = new Map(creativesOf(r.product).map((c) => [c.ref, c])); const p = r.parent_id ? store.get('SELECT name FROM studio_texts WHERE id = ?', r.parent_id) : null;
  return view(r, byRef, new Map(p ? [[r.parent_id, p.name]] : [])); };

/** Nome padrão: PH-TXT03-V1 para um texto novo; a variação de PH-TXT03-V1 vira PH-TXT03-V2, V3… */
function nextName(code, parent) {
  const all = store.all('SELECT name FROM studio_texts WHERE product = ?', code).map((x) => x.name);
  const m = parent ? /^(.+)-V\d+$/i.exec(parent.name) : null;
  if (parent) { const base = m ? m[1] : parent.name; const esc = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); const re = new RegExp(`^${esc}-V(\\d+)$`, 'i');
    let v = 1; for (const n of all) { const x = re.exec(n); if (x) v = Math.max(v, Number(x[1])); }
    return `${base}-V${v + 1}`.slice(0, 80); }
  let n = 0; const re = new RegExp(`^${code}-TXT(\\d+)`, 'i'); for (const x of all) { const k = re.exec(x); if (k) n = Math.max(n, Number(k[1])); }
  return `${code}-TXT${String(n + 1).padStart(2, '0')}-V1`;
}

/** Guarda um texto (sem id) ou altera (com id). validated=true marca como texto que já deu resultado. */
function save(body = {}) {
  const S = studio();
  if (body.id) {
    const r = rowOf(body.id); const v = (k, max, fn = line) => (body[k] !== undefined ? fn(body[k], max) : r[k]);
    const name = v('name', 80); if (!name) throw new HttpError(400, 'Dê um nome ao texto.');
    if (name !== r.name && store.get('SELECT 1 AS x FROM studio_texts WHERE product = ? AND name = ? AND id != ?', r.product, name, r.id)) throw new HttpError(409, `Já existe um texto chamado "${name}" neste produto.`);
    const b = v('body', BODY_MAX, text); if (b.length < 20) throw new HttpError(400, 'O texto principal ficou curto demais.');
    const c = body.creative !== undefined ? creativeOf(r.product, body.creative) : undefined;
    const kind = body.validated !== undefined ? (body.validated ? 'validated' : 'made') : r.kind;
    const learn = body.learn !== undefined ? (body.learn ? 1 : 0) : (kind === 'validated' && r.kind !== 'validated' ? 1 : r.learn);
    store.run('UPDATE studio_texts SET name=?, kind=?, body=?, headline=?, body_pt=?, angle=?, avatar=?, creative=?, change_note=?, note=?, learn=?, updated_at=? WHERE id=?',
      name, kind, b, v('headline', 200), body.body !== undefined && body.body_pt === undefined && b !== r.body ? '' : v('body_pt', BODY_MAX, text),
      body.angle !== undefined ? line(body.angle, 140) : (c && !r.angle ? c.angle : r.angle), body.avatar !== undefined ? line(body.avatar, 80) : (c && !r.avatar ? c.avatar : r.avatar),
      c === undefined ? r.creative : (c ? c.ref : ''), body.change !== undefined ? line(body.change, 300) : r.change_note, v('note', 1200, text), learn, now(), r.id);
    return one(r.id);
  }
  const p = S._.product(S._.codeOf(body.product));
  const b = text(body.body, BODY_MAX); if (b.length < 20) throw new HttpError(400, 'Cole o texto principal (pelo menos uma frase inteira).');
  if ((store.get('SELECT COUNT(*) AS n FROM studio_texts WHERE product = ?', p.code) || {}).n >= LIMIT) throw new HttpError(409, `Limite de ${LIMIT} textos por produto. Apague os que não usa.`);
  const parent = body.parent_id ? rowOf(body.parent_id) : null;
  if (parent && parent.product !== p.code) throw new HttpError(400, 'O texto de origem é de outro produto.');
  const c = body.creative !== undefined ? creativeOf(p.code, body.creative) : (parent && parent.creative ? creativesOf(p.code).find((x) => x.ref === parent.creative) || null : null);
  const kind = body.validated ? 'validated' : 'made';
  let name = line(body.name, 80) || nextName(p.code, parent);
  if (store.get('SELECT 1 AS x FROM studio_texts WHERE product = ? AND name = ?', p.code, name)) { if (line(body.name, 80)) throw new HttpError(409, `Já existe um texto chamado "${name}" neste produto.`); name = nextName(p.code, null); }
  const vtype = KINDS[body.vtype] || body.vtype === NEW.key ? String(body.vtype) : '';
  const t = now();
  const id = Number(store.run('INSERT INTO studio_texts(product,name,kind,body,headline,body_pt,angle,avatar,creative,parent_id,vtype,change_note,note,learn,origin,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    p.code, name, kind, b, line(body.headline, 200), text(body.body_pt, BODY_MAX), line(body.angle, 140) || (c ? c.angle : '') || (parent && vtype !== 'angle' ? parent.angle : ''), line(body.avatar, 80) || (c ? c.avatar : '') || (parent && vtype !== 'avatar' ? parent.avatar : ''),
    c ? c.ref : '', parent ? parent.id : 0, vtype, line(body.change, 300), text(body.note, 1200), body.learn !== undefined ? (body.learn ? 1 : 0) : (kind === 'validated' ? 1 : 0), line(body.origin, 20) || 'painel', t, t).lastInsertRowid);
  return one(id);
}
/** Vários de uma vez (colados juntos, revisados na tela ou escritos pelo conector). Tudo ou nada. */
function saveMany({ product, items, validated, origin } = {}) {
  const list = (Array.isArray(items) ? items : []).filter((x) => x && typeof x === 'object');
  if (!list.length) throw new HttpError(400, 'Nenhum texto para guardar.');
  if (list.length > 40) throw new HttpError(400, 'Máximo de 40 textos por vez.');
  return { saved: store.tx(() => list.map((x) => save({ ...x, id: undefined, product: x.product || product, validated: x.validated !== undefined ? x.validated : validated, origin: x.origin || origin }))) };
}
function remove(id) {
  const r = rowOf(id);
  store.tx(() => { store.run('UPDATE studio_texts SET parent_id = 0 WHERE parent_id = ?', r.id); store.run('DELETE FROM studio_texts WHERE id = ?', r.id); });
  return { removed: true };
}
/** Quando um criativo é apagado do Estúdio, os textos dele ficam, sem o vínculo. */
function forget(ref) { store.run("UPDATE studio_texts SET creative = '' WHERE creative = ?", String(ref || '')); }

function list(code) {
  const S = studio(); const c = S._.codeOf(code); const rows = store.all('SELECT * FROM studio_texts WHERE product = ? ORDER BY id DESC', c);
  const cs = creativesOf(c); const byRef = new Map(cs.map((x) => [x.ref, x])); const names = new Map(rows.map((r) => [r.id, r.name]));
  const made = new Map(); for (const r of rows) if (r.parent_id) made.set(r.parent_id, (made.get(r.parent_id) || 0) + 1);
  return { texts: rows.map((r) => ({ ...view(r, byRef, names), variations: made.get(r.id) || 0 })), kinds: Object.entries(KINDS).map(([key, k]) => ({ key, label: k.label, desc: k.desc })),
    creatives: cs.map((x) => ({ ref: x.ref, name: x.name, origin: x.origin, format_label: x.format_label, angle: x.angle, avatar: x.avatar, url: x.url })),
    counts: { validated: rows.filter((r) => r.kind === 'validated').length, made: rows.filter((r) => r.kind !== 'validated').length, learning: rows.filter((r) => r.kind === 'validated' && r.learn).length } };
}
function counts(code) { const n = store.get("SELECT SUM(kind = 'validated') AS validated, SUM(kind != 'validated') AS made FROM studio_texts WHERE product = ?", code) || {}; return { validated: n.validated || 0, made: n.made || 0 }; }

// ---- o que vai para a IA -----------------------------------------------------------------------------------
/** O criativo em texto: o que a imagem mostra e diz, e o ângulo dela. */
function creativeBlock(c) {
  const S = studio(); const bits = [c.format_label && `format: ${c.format_label}`, c.angle && `angle: ${c.angle}`, c.avatar && `avatar: ${c.avatar}`];
  if (c.origin === 'validated') { const r = store.get('SELECT * FROM studio_validated WHERE id = ?', c.id); const a = r ? S._.analysisOf(r) : {};
    bits.push(a.summary && `what the image shows: ${a.summary}`, a.text_in_image && `text in the image: "${line(a.text_in_image, 900)}"`, a.hook && `hook: ${a.hook}`, a.idea && `idea behind it: ${a.idea}`, r && r.note && `advertiser's note: ${line(r.note, 500)}`);
  } else { const r = store.get('SELECT i.prompt, g.name, g.hook, g.headline FROM studio_images i LEFT JOIN studio_angles g ON g.id = i.angle_id WHERE i.id = ?', c.id) || {};
    bits.push(r.hook && `hook: ${r.hook}`, r.headline && `headline: ${r.headline}`, r.prompt && `image description: ${line(r.prompt, 900)}`); }
  return `CREATIVE "${c.name}" (the image this text runs with; the text must follow the same angle, so image and text tell one story):\n${bits.filter(Boolean).map((b) => `- ${b}`).join('\n') || '- (no reading of this image yet)'}`;
}
/** Os textos validados marcados como referência, para a IA pegar a voz, o ritmo e o tamanho. */
function block(code, { skip = 0, max = 6 } = {}) {
  const rows = store.all("SELECT * FROM studio_texts WHERE product = ? AND kind = 'validated' AND learn = 1 AND id != ? ORDER BY id DESC LIMIT ?", code, Number(skip) || 0, max);
  if (!rows.length) return '';
  const names = new Map(creativesOf(code).map((c) => [c.ref, c.name]));
  return `VALIDATED PRIMARY TEXTS (already profitable for this offer; match their voice, rhythm, length, structure and promise level, without copying sentences):\n${rows.map((r) => `--- ${r.name}${[r.angle && `angle: ${r.angle}`, r.avatar && `avatar: ${r.avatar}`, names.get(r.creative) && `runs with creative ${names.get(r.creative)}`].filter(Boolean).length ? ` (${[r.angle && `angle: ${r.angle}`, r.avatar && `avatar: ${r.avatar}`, names.get(r.creative) && `runs with creative ${names.get(r.creative)}`].filter(Boolean).join('; ')})` : ''}\n${r.body.slice(0, 2200)}`).join('\n\n')}`.slice(0, 14000);
}
const JSON_ITEM = '{"type": "variation type key", "variation": 1, "headline": "short headline in the ad language, max 60 characters", "primary_text": "the full primary text in the ad language, with line breaks between short paragraphs", "primary_text_pt": "faithful Brazilian Portuguese translation of primary_text, same paragraphs", "change": "one short sentence in Brazilian Portuguese: what changes compared with the original", "angle": "only for the angle type", "avatar": "only for the avatar type"}';
const GUARD = 'Stay inside what the original text says and what the creative shows: do not add new claims, numbers, studies, names, prices or guarantees that are not in the original, in the creative or in the offer brief. The Portuguese fields are only for the advertiser to review.';
const pick = (x, extra) => ({ headline: line(x.headline, 200), body: text(x.primary_text, BODY_MAX), body_pt: text(x.primary_text_pt, BODY_MAX), change: line(x.change, 300), ...extra });

/** Variações de um texto validado. Não grava nada: a tela mostra para revisar. */
async function variations({ text_id: textId, kinds, count, note, creative } = {}) {
  const S = studio(); const r = rowOf(textId); const p = S._.product(r.product);
  const ks = [...new Set((Array.isArray(kinds) ? kinds : []).filter((k) => KINDS[k]))]; const n = Math.min(3, Math.max(1, Math.round(Number(count)) || 1));
  if (!ks.length) throw new HttpError(400, 'Escolha ao menos um tipo de variação.');
  const c = line(creative, 100) ? creativeOf(p.code, creative) : (r.creative ? creativesOf(p.code).find((x) => x.ref === r.creative) || null : null);
  const avatars = store.all('SELECT * FROM studio_avatars WHERE product = ? ORDER BY id LIMIT 8', p.code);
  if (ks.includes('avatar') && !avatars.length) throw new HttpError(400, 'Para adaptar a outro avatar, cadastre antes os avatares do produto.');
  const brief = S._.briefText(p); const extra = text(note, 800); const others = block(p.code, { skip: r.id, max: 4 });
  const out = await S.ask(S._.instr('texts'),
    `Product: ${p.name}\nAd language: ${S._.langOf(p)}\n\n${brief.startsWith('(') ? '' : `OFFER BRIEF:\n${brief}\n\n`}ORIGINAL PRIMARY TEXT "${r.name}" (validated; this is the text to vary)${[r.angle && `angle: ${r.angle}`, r.avatar && `avatar: ${r.avatar}`].filter(Boolean).length ? ` — ${[r.angle && `angle: ${r.angle}`, r.avatar && `avatar: ${r.avatar}`].filter(Boolean).join('; ')}` : ''}:\n${r.headline ? `Headline: ${r.headline}\n` : ''}${r.body}\n\n`
    + `${c ? `${creativeBlock(c)}\n\n` : ''}${others ? `${others}\n\n` : ''}${ks.includes('avatar') ? `AVATARS:\n${avatars.map((x) => { const d = S._.avatarView(x); return `- ${x.name}: ${[d.demographics, d.pain].filter(Boolean).join('; ')}`; }).join('\n')}\n\n` : ''}`
    + `VARIATION TYPES:\n${ks.map((k) => `- ${k}: ${KINDS[k].guide}`).join('\n')}\n${extra ? `\nWhat the advertiser asked for in these variations: ${extra}\n` : ''}\nWrite ${n} text(s) for each variation type; texts of the same type must differ from each other. ${GUARD}\nReturn JSON: {"texts": [${JSON_ITEM}]}`, null, { maxTokens: 24000 });
  const seen = new Map(); const items = [];
  for (const x of Array.isArray(out.texts) ? out.texts : []) {
    if (!x || !ks.includes(x.type) || text(x.primary_text, 30).length < 20) continue;
    const k = (seen.get(x.type) || 0) + 1; if (k > n) continue; seen.set(x.type, k);
    items.push(pick(x, { parent_id: r.id, parent: r.name, vtype: x.type, vtype_label: KINDS[x.type].label, variation: k, creative: c ? c.ref : '', creative_name: c ? c.name : '',
      angle: x.type === 'angle' ? line(x.angle, 140) : (r.angle || (c ? c.angle : '')), avatar: x.type === 'avatar' ? line(x.avatar, 80) : (r.avatar || (c ? c.avatar : '')) }));
  }
  if (!items.length) throw new HttpError(502, 'A OpenAI não devolveu nenhum texto aproveitável. Tente de novo.');
  return { items, text: one(r.id) };
}

/** Textos novos para um criativo, no ângulo dele, com a voz dos textos validados. Não grava nada. */
async function forCreative({ product, creative, count, note } = {}) {
  const S = studio(); const p = S._.product(S._.codeOf(product)); const c = creativeOf(p.code, creative);
  if (!c) throw new HttpError(400, 'Escolha o criativo para o qual o texto será escrito.');
  const n = Math.min(6, Math.max(1, Math.round(Number(count)) || 3)); const brief = S._.briefText(p); const refs = block(p.code, { max: 6 }); const extra = text(note, 800);
  const own = store.all("SELECT name, body FROM studio_texts WHERE product = ? AND creative = ? ORDER BY id DESC LIMIT 4", p.code, c.ref);
  const out = await S.ask(S._.instr('texts'),
    `Product: ${p.name}\nAd language: ${S._.langOf(p)}\n\n${brief.startsWith('(') ? '' : `OFFER BRIEF:\n${brief}\n\n`}${creativeBlock(c)}\n\n${refs ? `${refs}\n\n` : ''}`
    + `${own.length ? `Primary texts this creative already has (write different ones):\n${own.map((x) => `--- ${x.name}\n${x.body.slice(0, 700)}`).join('\n')}\n\n` : ''}${extra ? `What the advertiser asked for: ${extra}\n\n` : ''}`
    + `Write ${n} different primary texts for this creative. All of them carry the creative's angle; they differ in the opening line, in length (mix a short one of 40 to 70 words with longer ones) and in how the idea is told.${refs ? ' Use the validated primary texts as the model for voice, rhythm and promise level.' : ''} Do not add claims, numbers, names or guarantees that are not in the creative, in the validated texts or in the offer brief. The Portuguese fields are only for the advertiser to review.\nReturn JSON: {"texts": [{"headline": "short headline in the ad language, max 60 characters", "primary_text": "the full primary text in the ad language, with line breaks between short paragraphs", "primary_text_pt": "faithful Brazilian Portuguese translation of primary_text, same paragraphs", "change": "one short sentence in Brazilian Portuguese: how this text tells the angle"}]}`, null, { maxTokens: 24000 });
  const items = (Array.isArray(out.texts) ? out.texts : []).filter((x) => x && text(x.primary_text, 30).length >= 20).slice(0, n)
    .map((x, i) => pick(x, { parent_id: 0, parent: '', vtype: NEW.key, vtype_label: NEW.label, variation: i + 1, creative: c.ref, creative_name: c.name, angle: c.angle, avatar: c.avatar }));
  if (!items.length) throw new HttpError(502, 'A OpenAI não devolveu nenhum texto aproveitável. Tente de novo.');
  return { items, creative: { ref: c.ref, name: c.name } };
}

module.exports = { KINDS, NEW, LIMIT, list, counts, save, saveMany, remove, forget, variations, forCreative, block, creativeBlock, nextName };
