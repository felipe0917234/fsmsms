'use strict';
// Estúdio de criativos com simulador da API da OpenAI: pesquisa (resumo + avatares), ângulos, prompts, fila de imagens,
// custo pelo uso devolvido, erro que não derruba a fila, limite diário, código do criativo e ficha na Biblioteca.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const http = require('node:http');

const KEY = 'sk-teste-estudio-1234567890abcdef';
const JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
const seen = { chat: [], images: [], edits: 0, fail: null };
let fake; let dir; let store; let studio;

test.before(async () => {
  fake = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const json = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.headers.authorization !== `Bearer ${KEY}`) return json(401, { error: { message: 'Incorrect API key', code: 'invalid_api_key' } });
      if (req.url === '/models') return json(200, { data: [{ id: 'gpt-image-2.6-sunburst' }, { id: 'gpt-6.2-sol' }] });
      if (req.url === '/chat/completions') {
        const b = JSON.parse(raw.toString('utf8')); const c = b.messages[1].content; const user = typeof c === 'string' ? c : c[0].text; seen.chat.push(b);
        let out;
        if (user.includes('"text_in_image"')) out = { format: 'chalkboard', summary: 'Lousa com frase a giz', text_in_image: 'One spoon before coffee', hook: 'Hábito simples', idea: 'Ritual da manhã', layout: 'Frase central', style: 'Foto amadora', why: 'Parece bilhete de gente comum', keep: 'A lousa e a letra a giz' };
        else if (user.includes('VARIATION TYPES:')) out = { prompts: [{ type: 'copy', variation: 1, format: 'chalkboard', prompt: 'Keep the chalkboard and the chalk handwriting; change the words to "Before coffee, one spoon".', image_text: 'Before coffee, one spoon', image_text_pt: 'Antes do café, uma colher', prompt_pt: 'Mantenha a lousa e a letra a giz; troque as palavras para "Before coffee, one spoon" (Antes do café, uma colher).', change: 'Só a frase muda.' },
          { type: 'format', variation: 1, format: 'bold_text', prompt: 'Bold white statement on a flat dark green background: "One spoon before coffee".' }, { type: 'inventado', variation: 1, prompt: 'tipo que não existe deve ficar de fora da lista' }] };
        else if (user.includes('MATERIAL:')) out = { brief: { offer: 'Mel com própolis, 6 potes', language: 'English (United States)', big_ideas: ['Ritual da manhã', 'Receita do apicultor'], ump: 'Rotina corrida' },
          avatars: [{ name: 'Aposentada ativa', demographics: 'Mulher, 62 anos', pain: 'I keep forgetting names', desires: 'Stay sharp' }, { name: 'Filho cuidador', demographics: 'Homem, 45', pain: 'Worried about mom' }] };
        else if (user.includes('Write ') && user.includes('different angles')) out = { angles: [{ name: 'Receita do apicultor', hook: 'My grandfather kept bees', headline: 'The morning honey ritual', primary_text: 'Texto principal A', note: 'História de descoberta' },
          { name: 'Ritual da manhã', hook: 'One spoon before coffee', headline: 'Before coffee', primary_text: 'Texto principal B', note: 'Hábito simples' }] };
        else out = { prompts: [{ format: 'chalkboard', variation: 1, prompt: 'A classroom chalkboard with the words "One spoon before coffee" written in white chalk, photographed straight on.' },
          { format: 'native', variation: 1, prompt: 'Amateur phone photo of a jar of honey on a kitchen counter in morning light, no text, slightly tilted framing.' },
          { format: 'inventado', variation: 1, prompt: 'formato que não existe deve ser ignorado pelo painel' }] };
        return json(200, { choices: [{ message: { content: JSON.stringify(out) } }] });
      }
      if (req.url === '/images/generations') {
        const b = JSON.parse(raw.toString('utf8')); seen.images.push(b);
        if (seen.fail && b.prompt.includes(seen.fail)) return json(400, { error: { message: 'Your request was rejected by the safety system.', code: 'moderation_blocked' } });
        return json(200, { data: [{ b64_json: JPEG.toString('base64') }], usage: { input_tokens: 200, input_tokens_details: { text_tokens: 200, image_tokens: 0 }, output_tokens: 1000, total_tokens: 1200 } });
      }
      if (req.url === '/images/edits') { seen.edits++; seen.editParts = raw.toString('latin1').split('name="image[]"').length - 1; assert.match(String(req.headers['content-type']), /multipart\/form-data/); assert.ok(raw.includes('image[]')); return json(200, { data: [{ b64_json: JPEG.toString('base64') }] }); }
      return json(404, { error: { message: 'not found' } });
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-studio-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', STUDIO_WORKER: '1', OPENAI_API_URL: `http://127.0.0.1:${fake.address().port}` });
  store = require('../server/db'); studio = require('../server/creative-studio');
});
test.after(async () => { try { store.close(); } catch { /* já fechado */ } await new Promise((r) => fake.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

test('sem a chave: cadastro à mão funciona, IA e geração avisam o que falta', async () => {
  const p = studio.saveProduct({ code: 'ph', name: 'PrimeHoney', context: 'x'.repeat(200) });
  assert.equal(p.code, 'PH');
  assert.throws(() => studio.saveProduct({ code: 'P1', name: 'x' }), /2 a 4 letras/);
  assert.equal(studio.state().config.configured, false);
  await assert.rejects(studio.research('PH'), /chave da API da OpenAI/);
  const a = studio.saveAvatar({ product: 'PH', name: 'Manual', pain: 'dor' });
  const g = studio.saveAngle({ avatar_id: a.id, name: 'Manual', primary_text: 'texto' });
  assert.throws(() => studio.enqueue({ items: [{ angle_id: g.id, format: 'native', prompt: 'um prompt comprido o bastante para valer' }] }), /chave da API/);
  studio.removeAngle(g.id); studio.removeAvatar(a.id);
});

test('pesquisa cria o resumo e os avatares; ângulos e prompts saem do modelo de texto com as regras de conteúdo', async () => {
  store.setSecret('openai.api_key', KEY);
  assert.equal((await studio.test()).ok, true);
  const r = await studio.research('PH');
  assert.equal(r.added, 2);
  assert.equal(r.product.brief.offer, 'Mel com própolis, 6 potes');
  assert.match(r.product.brief.big_ideas, /Ritual da manhã\nReceita do apicultor/);
  assert.match(seen.chat[0].messages[0].content, /never name or depict real people/);
  assert.equal(seen.chat[0].response_format.type, 'json_object');
  const st = studio.state('PH'); assert.equal(st.avatars.length, 2);
  const ang = await studio.generateAngles(st.avatars[0].id, 6);
  assert.equal(ang.added, 2); assert.equal(ang.angles[0].primary_text, 'Texto principal A');
  const pr = await studio.buildPrompts({ angle_ids: [ang.angles[0].id], formats: ['chalkboard', 'native'], variations: 1 });
  assert.deepEqual(pr.items.map((x) => x.format).sort(), ['chalkboard', 'native']); // formato inventado fica de fora
  await assert.rejects(studio.buildPrompts({ angle_ids: [], formats: ['native'] }), /ao menos um ângulo/);
});

test('fila: gera, grava arquivo e custo, erro de uma imagem não derruba as outras, tentar de novo', async () => {
  const st = studio.state('PH'); const g = st.angles[0];
  seen.fail = 'BLOQUEAR';
  const q = studio.enqueue({ items: [{ angle_id: g.id, format: 'chalkboard', prompt: 'A chalkboard that says "One spoon before coffee" in chalk.' },
    { angle_id: g.id, format: 'native', prompt: 'BLOQUEAR esta imagem pelo sistema de segurança do simulador.' }], size: '4:5', quality: 'low' });
  assert.equal(q.queued, 2);
  assert.ok(await studio.drain(15000));
  const list = studio.images({ product: 'PH', rating: 'all' }).images;
  const ok = list.find((i) => i.format === 'chalkboard'); const bad = list.find((i) => i.format === 'native');
  assert.equal(ok.status, 'done'); assert.equal(ok.ratio, '4:5'); assert.equal(ok.cost, 0.031); // 200 × 5 + 1000 × 30 por milhão
  assert.equal(seen.images[0].size, '1024x1280'); assert.equal(seen.images[0].output_format, 'jpeg'); assert.match(seen.images[0].prompt, /Constraints: never name or depict real people/);
  assert.deepEqual(studio.file(ok.id).data, JPEG);
  assert.equal(bad.status, 'error'); assert.match(bad.error, /política de conteúdo/);
  assert.throws(() => studio.file(bad.id), /não está pronta/);
  seen.fail = null; studio.retry(bad.id); assert.ok(await studio.drain(15000));
  assert.equal(studio.images({ product: 'PH', rating: 'all' }).images.find((i) => i.id === bad.id).status, 'done');
  assert.throws(() => studio.retry(ok.id), /que falhou/);
});

test('foto do produto vai pela rota de edição só no formato de produto; limite diário barra o excesso', async () => {
  const g = studio.state('PH').angles[0];
  studio.saveRef('PH', `data:image/png;base64,${Buffer.alloc(900, 7).toString('base64')}`);
  assert.equal(studio.state('PH').product.has_ref, true);
  studio.enqueue({ items: [{ angle_id: g.id, format: 'product', prompt: 'The product jar on a kitchen counter with the line "Morning ritual".' }] });
  assert.ok(await studio.drain(15000)); assert.equal(seen.edits, 1);
  studio.saveConfig({ daily_limit: 4 });
  assert.throws(() => studio.enqueue({ items: [1, 2].map(() => ({ angle_id: g.id, format: 'native', prompt: 'mais uma imagem além do limite do dia' })) }), /Limite de 4 imagens por dia/);
  assert.throws(() => studio.saveConfig({ daily_limit: 0 }), /de 1 a 2000/);
  studio.saveConfig({ daily_limit: 150 });
});

test('virar criativo: próximo código livre, ficha na Biblioteca, nome do arquivo e aprendizados', () => {
  const lib = require('../server/creative-library'); lib.save('PH-IMG07', { angle: 'antigo' });
  const imgs = studio.images({ product: 'PH', rating: 'all' }).images.filter((i) => i.status === 'done');
  const a = studio.promote(imgs[0].id); const b = studio.promote(imgs[1].id);
  assert.deepEqual([a.code, b.code].sort(), ['PH-IMG08', 'PH-IMG09']);
  assert.equal(studio.promote(imgs[0].id).already, true);
  const card = lib.all().get(a.code); assert.equal(card.status, 'Testando'); assert.equal(card.editor, 'Estúdio IA'); assert.equal(card.angle, 'Receita do apicultor');
  assert.equal(studio.file(imgs[0].id).name, `${a.code}-V1.jpg`);
  assert.throws(() => studio.removeImage(imgs[0].id), /virou o criativo/);
  studio.rate(imgs[2].id, 'discarded');
  assert.ok(!studio.images({ product: 'PH' }).images.some((i) => i.id === imgs[2].id)); // descartada some da lista padrão
  const l = studio.learnings('PH'); assert.equal(l.creatives.length, 2); assert.ok(l.by_format.length >= 1); assert.equal(l.by_angle[0].label, 'Receita do apicultor');
  const s = studio.state('PH'); assert.equal(s.counts.promoted, 2); assert.ok(s.counts.cost > 0);
});

test('reinício: imagem que estava no meio vira erro (não é cobrada de novo sozinha); conector lê e devolve a imagem', async () => {
  const g = studio.state('PH').angles[0];
  store.run("INSERT INTO studio_images(product,avatar_id,angle_id,format,prompt,size,ratio,quality,model,status,created_at) VALUES('PH',?,?,'native','p','1024x1024','1:1','low','m','running',?)", g.avatar_id, g.id, new Date().toISOString());
  const calls = seen.images.length; studio.recover(); await studio.drain(3000);
  assert.equal(seen.images.length, calls);
  assert.match(studio.images({ product: 'PH', rating: 'all' }).images[0].error, /Interrompida/);
  const tools = require('../server/mcp/server').TOOLS; const read = tools.find((t) => t.name === 'estudio_criativos');
  const out = await read.run({ produto: 'PH' }); assert.equal(out.produto.codigo, 'PH'); assert.ok(out.imagens.length >= 3); assert.ok(out.formatos.some((f) => f.formato === 'chalkboard'));
  const done = out.imagens.find((i) => i.status === 'done'); const pic = await read.run({ imagem: done.id }); assert.equal(pic.__image.mimeType, 'image/jpeg');
  const saved = await tools.find((t) => t.name === 'estudio_salvar').run({ angulos: [{ avatar_id: g.avatar_id, nome: 'Do conector', texto_principal: 'Texto' }] }); assert.equal(saved.angulos[0].nome, 'Do conector');
  const gen = await tools.find((t) => t.name === 'estudio_gerar_imagens').run({ imagens: [{ angulo_id: saved.angulos[0].id, formato: 'bold_text', prompt: 'Bold white text on a solid dark background: "One spoon before coffee".' }] });
  assert.equal(gen.na_fila, 1); assert.ok(await studio.drain(15000));
});

test('instruções da IA: texto de cada etapa e guia de formato editáveis, gerais em tudo, regras padrão presentes', async () => {
  const st = studio.state('PH'); const g = st.angles[0];
  const ins = studio.instructions();
  assert.deepEqual(ins.items.map((i) => i.key), ['general', 'research', 'angles', 'prompts', 'analyze', 'core', 'rules', 'variations', 'texts']);
  assert.ok(ins.items.every((i) => !i.custom)); assert.match(ins.rules, /never name or depict real people/); assert.equal(ins.formats.length, 25);
  const saved = studio.saveInstructions({ values: { general: 'Sempre fale de rotina da manhã.', angles: 'Você escreve ângulos curtos e diretos para anúncios em imagem, um por ideia, sem enrolação.' }, formats: { chalkboard: 'Lousa verde antiga, letra de forma a giz amarelo, no máximo 9 palavras.' } });
  assert.equal(saved.items.find((i) => i.key === 'angles').custom, true); assert.equal(saved.formats.find((x) => x.key === 'chalkboard').custom, true); assert.equal(saved.items.find((i) => i.key === 'prompts').custom, false);
  let n = seen.chat.length; await studio.generateAngles(st.avatars[0].id, 5);
  const sys = seen.chat[n].messages[0].content;
  assert.match(sys, /^Você escreve ângulos curtos e diretos/); assert.match(sys, /Additional instructions from the advertiser[^]*rotina da manhã/); assert.match(sys, /never name or depict real people/); assert.ok(!sys.includes('direct-response copywriter'));
  n = seen.chat.length; await studio.buildPrompts({ angle_ids: [g.id], formats: ['chalkboard'], variations: 1 });
  assert.match(seen.chat[n].messages[1].content, /- chalkboard: Lousa verde antiga/); assert.match(seen.chat[n].messages[0].content, /^You write prompts for an image-generation model/);
  assert.throws(() => studio.saveInstructions({ values: { prompts: 'curto' } }), /curta demais/); assert.throws(() => studio.saveInstructions({ values: { inventada: 'x' } }), /desconhecida/);
  const back = studio.saveInstructions({ values: { general: '', angles: '' }, formats: { chalkboard: null } });   // vazio volta ao padrão
  assert.ok(back.items.every((i) => !i.custom)); assert.ok(back.formats.every((x) => !x.custom)); assert.equal(store.getSetting('studio.instructions').angles, undefined);
});

test('criativo validado: envio, leitura pela IA com a imagem, vira referência nos pedidos e dá para desligar', async () => {
  const PNG = `data:image/png;base64,${Buffer.alloc(1200, 9).toString('base64')}`;
  assert.throws(() => studio.saveValidated({ product: 'PH', image: 'data:text/plain;base64,AAAA' }), /PNG, JPEG ou WebP/);
  const v = studio.saveValidated({ product: 'PH', name: 'lousa-vencedora.png', image: PNG });
  assert.equal(v.name, 'lousa-vencedora'); assert.equal(v.analyzed, false); assert.equal(v.learn, true);
  assert.equal(studio.validatedFile(v.id).type, 'image/png'); assert.equal(studio.state('PH').validated.total, 1); assert.equal(studio.state('PH').validated.learning, 0);
  const e = studio.saveValidated({ id: v.id, code: 'limpa_AD05', note: 'Gastou mais de mil dólares no Canadá.' }); assert.equal(e.code, 'limpa_AD05');
  let n = seen.chat.length; const a = await studio.analyzeValidated(v.id);
  assert.equal(a.analyzed, true); assert.equal(a.analysis.format, 'chalkboard'); assert.equal(a.format_label, 'Lousa'); assert.equal(a.analysis.text_in_image, 'One spoon before coffee');
  const msg = seen.chat[n].messages[1].content; assert.equal(msg[1].type, 'image_url');
  assert.match(seen.chat[n].messages[0].content, /description task[^]*exactly as written[^]*brand names/); assert.ok(!seen.chat[n].messages[0].content.includes('Hard rules'), 'a leitura copia o que está na imagem; as regras valem para o que é criado'); assert.match(msg[1].image_url.url, /^data:image\/png;base64,/); assert.match(msg[0].text, /Gastou mais de mil dólares/);
  assert.equal(studio.state('PH').validated.learning, 1);
  const st = studio.state('PH');
  n = seen.chat.length; await studio.generateAngles(st.avatars[0].id, 5);
  assert.match(seen.chat[n].messages[1].content, /VALIDATED ADS[^]*lousa-vencedora: format chalkboard[^]*One spoon before coffee[^]*Gastou mais de mil/);
  n = seen.chat.length; await studio.generateAngles(st.avatars[0].id, 5, { validated: false });
  assert.ok(!seen.chat[n].messages[1].content.includes('VALIDATED ADS'));                       // modo limpo: sem o contexto dos validados
  n = seen.chat.length; await studio.buildPrompts({ angle_ids: [st.angles[0].id], formats: ['native'], variations: 1 }); assert.match(seen.chat[n].messages[1].content, /VALIDATED ADS/);
  studio.saveValidated({ id: v.id, learn: false }); assert.equal(studio.knowledge('PH'), '');     // desligado no próprio criativo
  studio.saveValidated({ id: v.id, learn: true });
  const list = studio.validated('PH'); assert.equal(list.validated.length, 1); assert.equal(list.kinds.length, 7);
});

test('variações de um validado e modo livre: prompts por tipo, imagem original como referência, galeria e código', async () => {
  const v = studio.validated('PH').validated[0];
  await assert.rejects(studio.variationPrompts({ ref_id: v.id, kinds: [] }), /ao menos um tipo/);
  const n = seen.chat.length; const pr = await studio.variationPrompts({ ref_id: v.id, kinds: ['copy', 'format'], count: 1, note: 'testar fundo verde' });
  assert.deepEqual(pr.items.map((x) => [x.kind, x.format, x.use_ref]), [['copy', 'chalkboard', true], ['format', 'bold_text', false]]);   // tipo inventado fica de fora
  const asked = seen.chat[n].messages[1].content; assert.equal(asked[1].type, 'image_url'); assert.match(asked[0].text, /- copy: Keep the layout[^]*- format: Express the same idea[^]*testar fundo verde/); assert.match(asked[0].text, /FORMAT LIST:/); assert.match(asked[0].text, /"prompt_pt"[^]*"change"/); assert.equal(seen.chat[n].max_completion_tokens, 20000);
  assert.equal(pr.items[0].image_text_pt, 'Antes do café, uma colher'); assert.match(pr.items[0].prompt_pt, /^Mantenha a lousa/); assert.equal(pr.items[0].change, 'Só a frase muda.'); assert.equal(pr.items[1].prompt_pt, '', 'sem tradução devolvida: campo vazio, não quebra');
  const edits = seen.edits; const calls = seen.images.length;
  const q = studio.enqueue({ items: pr.items.map((x) => ({ ref_id: x.ref_id, kind: x.kind, format: x.format, variation: x.variation, prompt: x.prompt, use_ref: x.use_ref })), size: '1:1', quality: 'low' });
  const fr = studio.enqueue({ items: [{ free: true, product: 'PH', prompt: 'A plain photo of a honey jar on a wooden table, soft daylight.' }], quality: 'low' });
  assert.equal(q.queued, 2); assert.equal(fr.queued, 1); assert.ok(await studio.drain(15000));
  assert.equal(seen.edits, edits + 1); assert.equal(seen.editParts, 1); assert.equal(seen.images.length, calls + 2);          // só a variação "texto novo" parte da imagem original
  assert.match(seen.images.at(-1).prompt, /Constraints: never name or depict real people/);
  const vars = studio.images({ product: 'PH', source: 'variation' }).images; assert.equal(vars.length, 2);
  const copy = vars.find((i) => i.kind === 'copy'); assert.equal(copy.angle, 'Variação de lousa-vencedora'); assert.equal(copy.kind_label, 'Texto novo, mesmo visual'); assert.equal(copy.use_ref, true); assert.equal(copy.source, 'variation');
  const free = studio.images({ product: 'PH', source: 'free' }).images; assert.equal(free.length, 1); assert.equal(free[0].angle, 'Livre'); assert.equal(free[0].format_label, 'Livre');
  assert.equal(studio.validated('PH').validated[0].variations, 2);
  studio.again(copy.id); studio.again(free[0].id); assert.ok(await studio.drain(15000));
  assert.equal(studio.images({ product: 'PH', source: 'variation' }).images.length, 3); assert.equal(studio.images({ product: 'PH', source: 'free' }).images.length, 2); assert.equal(seen.edits, edits + 2);
  const won = studio.promote(copy.id); const card = require('../server/creative-library').all().get(won.code);
  assert.equal(card.angle, 'Variação de lousa-vencedora'); assert.match(card.note, /texto novo, mesmo visual/);
  const tools = require('../server/mcp/server').TOOLS; const out = await tools.find((t) => t.name === 'estudio_criativos').run({ produto: 'PH' });
  assert.equal(out.validados[0].nome, 'lousa-vencedora'); assert.equal(out.validados[0].leitura_da_ia.format, 'chalkboard'); assert.equal(out.tipos_de_variacao.length, 7); assert.equal(out.instrucoes_da_ia.length, 9);
  assert.equal((await tools.find((t) => t.name === 'estudio_criativos').run({ validado: v.id })).__image.mimeType, 'image/png');
  studio.removeValidated(v.id); assert.equal(studio.validated('PH').validated.length, 0);
  assert.equal(studio.images({ product: 'PH', source: 'variation' }).images[0].angle, 'Variação de criativo apagado');     // as variações ficam na galeria
});

test('regras de conteúdo: editar e restaurar as regras principais preserva as complementares e atualiza os próximos pedidos', async () => {
  const st = studio.state('PH'); const g = st.angles[0];
  assert.match(studio.instructions().rules, /never name or depict real people[^]*real media outlets[^]*cure, treat or prevent/); assert.ok(!studio.instructions().rules.includes('5th-grade'));
  studio.saveInstructions({ values: { rules: 'Linguagem de adulto, frases curtas.' } });
  studio.saveInstructions({ values: { core: 'Use fundo neutro.' } });
  assert.equal(studio.instructions().rules, 'Use fundo neutro.');
  let n = seen.chat.length; await studio.generateAngles(st.avatars[0].id, 5);
  const sys = seen.chat[n].messages[0].content;
  assert.doesNotMatch(sys, /never name or depict real people/);
  assert.match(sys, /Use fundo neutro\. Linguagem de adulto, frases curtas\./); assert.ok(!sys.includes('fake interface buttons'));
  n = seen.images.length; studio.enqueue({ items: [{ angle_id: g.id, format: 'native', prompt: 'Amateur phone photo of a kitchen table in the morning.' }], quality: 'low' }); assert.ok(await studio.drain(15000));
  assert.match(seen.images[n].prompt, /Use fundo neutro\. Linguagem de adulto/); assert.doesNotMatch(seen.images[n].prompt, /never name or depict real people/); assert.ok(!seen.images[n].prompt.includes('5th-grade'));
  studio.saveInstructions({ values: { core: '' } });
  assert.match(studio.instructions().rules, /never name or depict real people/);
  assert.equal(studio.instructions().items.find((i) => i.key === 'rules').custom, true);
  studio.saveInstructions({ values: { rules: '' } });
  assert.equal(studio.instructions().items.find((i) => i.key === 'rules').custom, false);
});
