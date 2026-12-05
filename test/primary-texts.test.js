'use strict';
// Textos principais (primary text) do Estúdio, com simulador da OpenAI: validados colados, nome padrão, vínculo com o criativo
// (herda ângulo e avatar), variações e textos novos (só rascunho, nada gravado sem o usuário guardar), o que vai para a IA,
// rotas do painel e ferramentas do conector.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const http = require('node:http');

const KEY = 'sk-teste-textos-1234567890abcdef';
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(600, 7)]);
const seen = { chat: [] };
let fake; let dir; let store; let studio; let texts; let app; let base;
const BODY = 'My dad kept asking the same question at dinner.\n\nThen a neighbor showed us a simple morning habit with honey.\n\nThree weeks later he told the whole story of his wedding day without stopping once.';

test.before(async () => {
  fake = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const json = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.headers.authorization !== `Bearer ${KEY}`) return json(401, { error: { message: 'Incorrect API key', code: 'invalid_api_key' } });
      if (req.url !== '/chat/completions') return json(404, { error: { message: 'not found' } });
      const b = JSON.parse(Buffer.concat(chunks).toString('utf8')); const user = b.messages[1].content; seen.chat.push(b);
      let out;
      if (user.includes('VARIATION TYPES:')) out = { texts: [
        { type: 'hook', variation: 1, headline: 'The dinner question', primary_text: 'He asked what day it was. Four times before dessert.\n\nThen a neighbor showed us a simple morning habit with honey.', primary_text_pt: 'Ele perguntou que dia era. Quatro vezes antes da sobremesa.\n\nEntão um vizinho mostrou um hábito simples.', change: 'Só a abertura muda.' },
        { type: 'short', variation: 1, primary_text: 'Dad kept repeating himself at dinner. A neighbor showed us a morning habit with honey. See what changed.', primary_text_pt: 'Meu pai se repetia no jantar.', change: 'Versão curta.' },
        { type: 'short', variation: 2, primary_text: 'Segunda curta que passa do pedido e deve ficar de fora da lista.', change: 'x' },
        { type: 'inventado', variation: 1, primary_text: 'Tipo que não existe deve ficar de fora da lista de variações.' },
        { type: 'angle', variation: 1, primary_text: 'curto' }] };
      else if (user.includes('different primary texts for this creative')) out = { texts: [
        { headline: 'Written on a chalkboard', primary_text: 'My grandmother wrote this on the kitchen chalkboard every morning.\n\nOne spoon before coffee. That was the whole rule.', primary_text_pt: 'Minha avó escrevia isto na lousa da cozinha.', change: 'Conta a regra da lousa como lembrança de família.' },
        { headline: '', primary_text: 'One spoon before coffee. I thought it was silly until I tried it for a month.', primary_text_pt: 'Uma colher antes do café.', change: 'Curto, em primeira pessoa.' }] };
      else out = { angles: [{ name: 'Do teste', hook: 'h', headline: 'h', primary_text: 'Texto do ângulo', note: 'n' }] };
      return json(200, { choices: [{ message: { content: JSON.stringify(out) } }] });
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-textos-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', OPENAI_API_URL: `http://127.0.0.1:${fake.address().port}` });
  store = require('../server/db'); studio = require('../server/creative-studio'); texts = require('../server/primary-texts');
  app = require('../server/index').server; await new Promise((r) => app.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${app.address().port}`;
});
test.after(async () => { await new Promise((r) => app.close(r)); try { store.close(); } catch { /* já fechado */ } await new Promise((r) => fake.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });
const call = async (method, url, body) => { const res = await fetch(`${base}${url}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, body: await res.json().catch(() => null) }; };

let creative; let t1;
test('texto validado: nome padrão, vínculo com o criativo e herança de ângulo e avatar', () => {
  studio.saveProduct({ code: 'PH', name: 'PrimeHoney', context: 'x'.repeat(200) });
  const v = studio.saveValidated({ product: 'PH', name: 'PH-IMG05-V1', image: `data:image/png;base64,${PNG.toString('base64')}`, format: 'chalkboard', angle: 'Receita da lousa', avatar: 'Filha que cuida do pai', note: 'Rodou em 46 contas' });
  creative = `v:${v.id}`;
  assert.throws(() => texts.save({ product: 'PH', body: 'curto' }), /Cole o texto principal/);
  assert.throws(() => texts.save({ product: 'PH', body: BODY, creative: 'PH-IMG99-V1' }), /Criativo não encontrado/);
  t1 = texts.save({ product: 'PH', body: BODY, validated: true, creative: 'ph-img05-v1', headline: 'What changed at dinner' });
  assert.equal(t1.name, 'PH-TXT01-V1'); assert.equal(t1.validated, true); assert.equal(t1.learn, true);
  assert.equal(t1.creative, creative); assert.equal(t1.creative_name, 'PH-IMG05-V1'); assert.equal(t1.angle, 'Receita da lousa'); assert.equal(t1.avatar, 'Filha que cuida do pai');
  assert.equal(t1.words, 35);
  const t2 = texts.save({ product: 'PH', body: `${BODY} Second one.`, validated: true, angle: 'Ângulo próprio' });
  assert.equal(t2.name, 'PH-TXT02-V1'); assert.equal(t2.creative, ''); assert.equal(t2.angle, 'Ângulo próprio');
  assert.throws(() => texts.save({ id: t2.id, name: 'PH-TXT01-V1' }), /Já existe um texto/);
  const e = texts.save({ id: t2.id, creative, note: 'Rodou na CA07' }); assert.equal(e.creative, creative); assert.equal(e.angle, 'Ângulo próprio', 'ângulo informado não é trocado pelo do criativo'); assert.equal(e.avatar, 'Filha que cuida do pai');
  const l = texts.list('PH'); assert.equal(l.counts.validated, 2); assert.equal(l.creatives[0].name, 'PH-IMG05-V1'); assert.equal(l.kinds.length, 8);
  assert.deepEqual(studio.state('PH').texts, { validated: 2, made: 0 });
});

test('variações de um texto validado: só rascunho, com o criativo e os outros validados no pedido', async () => {
  await assert.rejects(texts.variations({ text_id: t1.id, kinds: ['hook'] }), /chave da API da OpenAI/);
  store.setSecret(studio.SECRET, KEY);
  await assert.rejects(texts.variations({ text_id: t1.id, kinds: ['nada'] }), /ao menos um tipo/);
  await assert.rejects(texts.variations({ text_id: t1.id, kinds: ['avatar'] }), /cadastre antes os avatares/);
  const out = await texts.variations({ text_id: t1.id, kinds: ['hook', 'short', 'angle'], count: 1, note: 'falar de jantar em família' });
  assert.deepEqual(out.items.map((x) => x.vtype), ['hook', 'short'], 'tipo desconhecido, texto curto demais e excedente ficam de fora');
  assert.equal(out.items[0].parent_id, t1.id); assert.equal(out.items[0].creative, creative); assert.equal(out.items[0].angle, 'Receita da lousa'); assert.match(out.items[0].body_pt, /Quatro vezes/); assert.equal(out.items[0].change, 'Só a abertura muda.');
  const sent = seen.chat.at(-1); const user = sent.messages[1].content; const sys = sent.messages[0].content;
  assert.match(sys, /primary texts \(the text above the image/); assert.match(sys, /never name or depict real people/);
  assert.match(user, /ORIGINAL PRIMARY TEXT "PH-TXT01-V1"[^]*angle: Receita da lousa/); assert.ok(user.includes(BODY));
  assert.match(user, /CREATIVE "PH-IMG05-V1"[^]*angle: Receita da lousa[^]*Rodou em 46 contas/); assert.match(user, /VALIDATED PRIMARY TEXTS[^]*PH-TXT02-V1/); assert.ok(!/VALIDATED PRIMARY TEXTS[^]*--- PH-TXT01-V1/.test(user), 'o original não entra de novo como referência');
  assert.match(user, /- hook: Write a different opening/); assert.match(user, /falar de jantar em família/);
  assert.equal(texts.list('PH').counts.made, 0, 'nada é gravado antes de o usuário guardar');
  const kept = texts.saveMany({ product: 'PH', items: out.items, origin: 'ia' }).saved;
  assert.deepEqual(kept.map((x) => x.name), ['PH-TXT01-V2', 'PH-TXT01-V3']); assert.equal(kept[0].validated, false); assert.equal(kept[0].learn, false); assert.equal(kept[0].parent_name, 'PH-TXT01-V1'); assert.equal(kept[0].vtype_label, 'Abertura nova'); assert.equal(kept[0].origin, 'ia');
  assert.equal(texts.list('PH').texts.find((x) => x.id === t1.id).variations, 2);
});

test('textos novos para um criativo seguem o ângulo dele; virar validado liga a referência', async () => {
  await assert.rejects(texts.forCreative({ product: 'PH' }), /Escolha o criativo/);
  const out = await texts.forCreative({ product: 'PH', creative, count: 2 });
  assert.equal(out.items.length, 2); assert.equal(out.items[0].vtype, 'new'); assert.equal(out.items[0].angle, 'Receita da lousa'); assert.equal(out.items[0].creative_name, 'PH-IMG05-V1');
  const user = seen.chat.at(-1).messages[1].content;
  assert.match(user, /Write 2 different primary texts for this creative/); assert.match(user, /VALIDATED PRIMARY TEXTS[^]*PH-TXT01-V1/); assert.match(user, /Primary texts this creative already has[^]*PH-TXT01-V3/);
  const [n] = texts.saveMany({ product: 'PH', items: [out.items[0]], origin: 'ia' }).saved;
  assert.equal(n.name, 'PH-TXT03-V1'); assert.equal(n.parent_id, 0);
  const up = texts.save({ id: n.id, validated: true }); assert.equal(up.validated, true); assert.equal(up.learn, true);
  const edited = texts.save({ id: n.id, body: `${n.body} Edited.` }); assert.equal(edited.body_pt, '', 'tradução antiga sai quando o texto muda');
  // os textos validados também entram no pedido de ângulos da etapa 2
  const av = studio.saveAvatar({ product: 'PH', name: 'Filha que cuida do pai', pain: 'dor' });
  await studio.generateAngles(av.id, 1); assert.match(seen.chat.at(-1).messages[1].content, /VALIDATED PRIMARY TEXTS/);
  await studio.generateAngles(av.id, 1, { validated: false }); assert.ok(!seen.chat.at(-1).messages[1].content.includes('VALIDATED PRIMARY TEXTS'));
});

test('rotas do painel e conector: listar, guardar em lote, apagar; criativo apagado solta o vínculo', async () => {
  const l = await call('GET', '/api/studio/texts?product=PH'); assert.equal(l.status, 200); assert.equal(l.body.counts.validated, 3);
  const b = await call('POST', '/api/studio/texts/bulk', { product: 'PH', validated: true, items: [{ body: `${BODY} A.` }, { body: `${BODY} B.`, creative }] });
  assert.equal(b.status, 200); assert.deepEqual(b.body.saved.map((x) => x.name), ['PH-TXT04-V1', 'PH-TXT05-V1']); assert.equal(b.body.saved[1].angle, 'Receita da lousa');
  const bad = await call('POST', '/api/studio/texts/bulk', { product: 'PH', items: [{ body: `${BODY} C.` }, { body: 'x' }] }); assert.equal(bad.status, 400);
  assert.equal(texts.list('PH').texts.some((x) => x.body.endsWith('C.')), false, 'lote com erro não grava pela metade');
  const w = await call('POST', '/api/studio/texts/write', { product: 'PH', creative, count: 2 }); assert.equal(w.status, 200); assert.equal(w.body.items.length, 2);
  const del = await call('POST', `/api/studio/texts/${b.body.saved[0].id}/delete`, {}); assert.equal(del.body.removed, true);

  const tools = require('../server/mcp/server').TOOLS;
  const read = await tools.find((t) => t.name === 'estudio_criativos').run({ produto: 'PH' });
  assert.equal(read.tipos_de_variacao_de_texto.length, 8); const first = read.textos_principais.find((t) => t.nome === 'PH-TXT01-V1');
  assert.equal(first.validado, true); assert.equal(first.criativo, 'PH-IMG05-V1'); assert.equal(first.angulo, 'Receita da lousa'); assert.ok(first.texto.includes('wedding day'));
  const saved = await tools.find((t) => t.name === 'estudio_salvar').run({ textos: [{ produto: 'PH', texto: `${BODY} Do conector.`, traducao: 'Tradução.', variacao_de: t1.id, tipo_de_variacao: 'reword', o_que_muda: 'Outras palavras.' }, { id: t1.id, observacao: 'Melhor texto da conta' }] });
  assert.equal(saved.textos[0].nome, 'PH-TXT01-V4'); assert.equal(saved.textos[0].validado, false); assert.equal(saved.textos[0].criativo, 'PH-IMG05-V1');
  assert.equal(texts.list('PH').texts.find((x) => x.id === t1.id).note, 'Melhor texto da conta');
  const gone = await tools.find((t) => t.name === 'estudio_salvar').run({ textos: [{ id: saved.textos[0].id, apagar: true }] }); assert.equal(gone.textos[0].apagado, true);

  texts.remove(t1.id); assert.equal(texts.list('PH').texts.find((x) => x.name === 'PH-TXT01-V2').parent_id, 0, 'variação fica, sem a origem');
  studio.removeValidated(Number(creative.slice(2)));
  assert.ok(texts.list('PH').texts.every((x) => x.creative === ''), 'texto fica guardado sem o criativo apagado'); assert.equal(texts.list('PH').texts.find((x) => x.name === 'PH-TXT01-V2').angle, 'Receita da lousa');
});
