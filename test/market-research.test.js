'use strict';
// Pesquisa de mercado do Estúdio com simulador do GetHookd e da OpenAI: busca com filtros, erros da API, arquivo de
// referências (com a imagem guardada), leitura pela IA e uso das referências na pesquisa da oferta e nos ângulos.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const http = require('node:http');

const TOKEN = 'token-de-teste-gethookd-0123456789';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082', 'hex');
const seen = { explore: [], chats: [], mode: 'ok' };
let fake; let dir; let store; let mk; let studio; let origin;

const ad = (id, over = {}) => ({ id, external_id: `x${id}`, platform: 'facebook', display_format: 'image', title: `Headline ${id}`, body: `Doctors hate this honey trick number ${id}.`, landing_page: `https://www.loja${id}.com/vsl?x=1`, page_type: 'vsl_page',
  cta_type: 'LEARN_MORE', cta_text: 'Learn More', start_date: '2026-09-01', days_active: 80 + id, active_in_library: 1, used_count: 12, performance_score_title: 'Winning', ad_spend_range_score_title: '$2,001 - $5,000', share_url: `https://app.gethookd.ai/share/${id}`,
  brand: { external_id: `b${id}`, name: `Marca ${id}` }, media: [{ type: 'image', url: `${origin}/img/${id}.png`, resized_url: null }], ad_cards: [], ...over });

test.before(async () => {
  fake = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const u = new URL(req.url, 'http://x'); const json = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (u.pathname.startsWith('/img/')) { if (u.pathname.endsWith('.txt')) { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>'); } res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(PNG); }
      if (u.pathname === '/oai/chat/completions') {
        const b = JSON.parse(Buffer.concat(chunks).toString('utf8')); seen.chats.push(b);
        const user = b.messages[1].content; const txt = typeof user === 'string' ? user : user[0].text;
        const fmt = { label: 'Recibo de farmácia', desc: 'Foto de um recibo com um item circulado à caneta.', guide: 'A close smartphone photo of a paper pharmacy receipt on a kitchen counter, one line circled in red pen, with a short handwritten note beside it. Maximum 12 words of handwriting. Amateur lighting.' };
        if (/Return JSON: \{"formats"/.test(txt)) return json(200, { choices: [{ message: { content: JSON.stringify({ formats: [fmt, { label: 'Curto', guide: 'x' }] }) } }], usage: {} });
        if (/extract its FORMAT/.test(b.messages[0].content)) return json(200, { choices: [{ message: { content: JSON.stringify(fmt) } }], usage: {} });
        const out = /Return JSON: \{"brief"/.test(txt) ? { brief: { offer: 'Mel para memória', market: 'Todos falam do truque do mel', swipes: 'Marca 1 é a melhor referência' }, avatars: [{ name: 'Filha cuidadora', pain: 'Minha mãe esquece meu nome' }] }
          : { summary: 'Lousa com receita', text_in_image: 'HONEY TRICK', hook: 'Truque do mel', idea: 'Receita caseira', layout: 'Texto no centro', style: 'Giz', why: 'Curiosidade' };
        return json(200, { choices: [{ message: { content: JSON.stringify(out) } }], usage: {} });
      }
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { errors: true, message: 'Unauthenticated.' });
      if (u.pathname === '/api/v1/authcheck') return json(200, { errors: false, data: { ok: true } });
      if (u.pathname === '/api/v1/explore') {
        seen.explore.push(Object.fromEntries(u.searchParams));
        if (seen.mode === 'credits') return json(402, { errors: true, code: 'insufficient_credits', message: 'Not enough credits' });
        if (seen.mode === 'scope') return json(403, { errors: true, message: 'Forbidden. Missing scope: explore:read' });
        return json(200, { errors: false, data: [ad(1), ad(2, { page_type: 'quiz_page', media: [{ type: 'video', url: 'https://cdn.exemplo/v.mp4', thumbnail_url: `${origin}/img/2.png` }] }), ad(3, { media: [], page_type: 'product_page' })], used_credits: 0.03, remaining_credits: 49.97 });
      }
      const m = /^\/api\/v1\/ads\/(\d+)$/.exec(u.pathname);
      if (m) return Number(m[1]) === 404 ? json(404, { errors: true, message: 'Ad not found.' }) : json(200, { errors: false, data: ad(Number(m[1])) });
      return json(404, { errors: true, message: 'not found' });
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${fake.address().port}`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-market-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', GETHOOKD_API_URL: origin, GETHOOKD_ALLOW_LOCAL: '1', OPENAI_API_URL: `${origin}/oai` });
  store = require('../server/db'); mk = require('../server/market-research'); studio = require('../server/creative-studio');
  studio.saveProduct({ code: 'PH', name: 'PrimeHoney', context: '' });
});
test.after(async () => { store.close(); await new Promise((r) => fake.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

test('sem token a busca explica o que falta; com token, os filtros vão no formato da API e os anúncios voltam prontos', async () => {
  await assert.rejects(mk.search({ query: 'honey' }), /Cadastre o token/);
  store.setSecret(mk.SECRET, 'token-errado-0000000000000');
  await assert.rejects(mk.search({ query: 'honey' }), /recusou a chave/);
  store.setSecret(mk.SECRET, TOKEN);
  assert.equal((await mk.test()).ok, true);
  const r = await mk.search({ query: '  memory   loss ', format: 'image', scores: 'winning,scaling,inventado', min_days: 30, country: 'us', sort: 'days_active', per_page: 500 });
  const sent = seen.explore.at(-1);
  assert.deepEqual({ q: sent.query, n: sent.niche, f: sent['ad-format'], s: sent.performance_scores, d: sent['run-time'], l: sent.location, sort: sent.sort_column, per: sent.per_page, st: sent.status },
    { q: 'memory loss', n: '30', f: 'image', s: 'winning,scaling', d: '30', l: 'US', sort: 'days_active', per: '40', st: 'active' });
  assert.equal(r.ads.length, 3); assert.equal(r.remaining_credits, 49.97);
  const [a, b, c] = r.ads;
  assert.equal(a.brand, 'Marca 1'); assert.equal(a.landing_host, 'loja1.com'); assert.equal(a.image, '/api/studio/market/ad/1/image'); assert.equal(a.category_guess, 'vsl'); assert.equal(a.media_url, undefined);
  assert.equal(b.category_guess, 'leadgen'); assert.ok(b.has_image, 'vídeo usa a miniatura'); assert.equal(c.has_image, false); assert.equal(c.category_guess, 'ecom');
  assert.equal((await mk.adImage(1)).type, 'image/png');
  assert.equal(store.getSetting('gethookd.credits').remaining, 49.97);
});

test('falta de crédito e token sem permissão viram mensagens claras', async () => {
  seen.mode = 'credits'; await assert.rejects(mk.search({}), /créditos do GetHookd acabaram/);
  seen.mode = 'scope'; await assert.rejects(mk.search({}), /explore:read/);
  seen.mode = 'ok';
});

test('arquivo de referências: guarda com a imagem, não duplica, separa geral de produto, altera e apaga', async () => {
  const s1 = await mk.saveSwipe({ ad_id: 1, product: 'PH', note: 'gancho forte', query: 'honey' });
  assert.equal(s1.product, 'PH'); assert.equal(s1.category, 'vsl'); assert.ok(s1.image); assert.equal(mk.swipeFile(s1.id).type, 'image/png');
  const again = await mk.saveSwipe({ ad_id: 1, product: 'PH', category: 'ecom' });
  assert.equal(again.id, s1.id); assert.equal(again.category, 'ecom'); assert.equal(again.note, 'gancho forte');
  const s2 = await mk.saveSwipe({ ad_id: 2 }); assert.equal(s2.product, ''); assert.equal(s2.category, 'leadgen');
  const s3 = await mk.saveSwipe({ ad_id: 3, product: 'PH' }); assert.equal(s3.image, null, 'sem mídia fica só o texto');
  const s9 = await mk.saveSwipe({ ad_id: 9 }); assert.equal(s9.brand, 'Marca 9', 'anúncio fora da última busca é lido na API');
  await assert.rejects(mk.saveSwipe({ ad_id: 404 }), /não encontrado/);
  await assert.rejects(mk.saveSwipe({ ad_id: 5, product: 'ZZ' }), /não cadastrado/);
  assert.equal(mk.swipes({ product: 'PH' }).length, 4); assert.equal(mk.swipes({ product: 'PH', scope: 'product' }).length, 2); assert.equal(mk.swipes({ product: 'PH', category: 'leadgen' }).length, 1);
  assert.equal((await mk.search({})).ads.filter((x) => x.saved).length, 3);
  assert.equal(mk.updateSwipe(s3.id, { learn: false, note: 'fraco' }).learn, false);
  const g1 = await mk.saveSwipe({ ad_id: 1 }); assert.throws(() => mk.updateSwipe(g1.id, { product: 'PH' }), /já está guardado/); mk.removeSwipe(g1.id);
  const file = path.join(dir, 'studio', `swipe-${s9.id}.png`); assert.ok(fs.existsSync(file));
  mk.removeSwipe(s9.id); assert.ok(!fs.existsSync(file)); assert.throws(() => mk.swipeFile(s9.id), /não encontrada/);
});

test('imagem de endereço interno ou que não é imagem é recusada', async () => {
  process.env.GETHOOKD_ALLOW_LOCAL = '0';
  await assert.rejects(mk.saveSwipe({ ad_id: 77 }).then((s) => { if (s.image) throw new Error('guardou'); throw new Error('Endereço de imagem não permitido.'); }), /não permitido/);
  assert.equal(store.get('SELECT file FROM studio_swipes WHERE ad_id = 77').file, '', 'a referência fica, sem imagem');
  process.env.GETHOOKD_ALLOW_LOCAL = '1';
});

test('a IA lê a referência; as referências entram na pesquisa da oferta e nos pedidos de ângulos', async () => {
  store.setSecret(studio.SECRET, 'sk-teste-0123456789012345678901');
  const id = mk.swipes({ product: 'PH', scope: 'product' }).find((x) => x.ad_id === 1).id;
  const read = await mk.analyzeSwipe(id); assert.equal(read.analysis.hook, 'Truque do mel'); assert.equal(read.analyzed, true);
  const sent = seen.chats.at(-1); assert.ok(Array.isArray(sent.messages[1].content), 'a imagem vai junto'); assert.match(sent.messages[0].content, /description task/);
  const block = mk.researchBlock('PH'); assert.match(block, /MARKET ADS/); assert.match(block, /Marca 1/); assert.match(block, /Truque do mel/); assert.ok(!/Marca 3/.test(block), 'referência desligada fica fora');
  assert.match(studio.knowledge('PH'), /MARKET SWIPES/);
  const out = await studio.research('PH'); // contexto vazio: vale porque há referências do mercado
  assert.ok(out.market_ads >= 2); assert.equal(out.product.brief.market, 'Todos falam do truque do mel'); assert.equal(out.product.brief.swipes, 'Marca 1 é a melhor referência'); assert.equal(out.added, 1);
  assert.match(seen.chats.at(-1).messages[1].content, /MARKET ADS[\s\S]*Doctors hate this honey trick number 1/);
  assert.equal(mk.state('PH').counts.total, 4); assert.equal(mk.state('PH').counts.read, 1);
});

test('formatos próprios: criar, usar como os de fábrica, inventar com a IA, extrair de uma referência e apagar', async () => {
  const before = studio.state('PH').formats.length;
  assert.ok(studio.state('PH').formats.some((f) => f.key === 'story_photo'), 'formato novo de fábrica');
  assert.throws(() => studio.saveFormat({ label: 'Curto', guide: 'pouco' }), /mais detalhe/);
  const f = studio.saveFormat({ label: 'Bilhete na geladeira', desc: 'Bilhete preso com ímã.', guide: 'A smartphone photo of a handwritten note held by a magnet on a fridge door, short message in blue pen, maximum 14 words, real kitchen.' });
  assert.equal(f.key, 'c_bilhete_na_geladeira'); assert.equal(studio.FORMATS[f.key].label, 'Bilhete na geladeira');
  assert.throws(() => studio.saveFormat({ label: 'bilhete na geladeira', guide: f.guide }), /Já existe/);
  const st = studio.state('PH').formats; assert.equal(st.length, before + 1); assert.equal(st.at(-1).custom, true); assert.match(st.at(-1).guide, /fridge/);
  assert.ok(studio.instructions().formats.some((x) => x.key === f.key), 'o guia aparece em IA e ajustes');
  assert.equal(studio.saveFormat({ key: f.key, label: 'Bilhete', guide: f.guide }).label, 'Bilhete');
  const inv = await studio.inventFormats({ product: 'PH', count: 3, note: 'algo com papel' });
  assert.equal(inv.formats.length, 1, 'proposta sem guia é descartada'); assert.equal(inv.formats[0].label, 'Recibo de farmácia');
  const sent = seen.chats.at(-1).messages[1].content; assert.match(sent, /FORMATS WE ALREADY HAVE[\s\S]*Bilhete/); assert.match(sent, /algo com papel/); assert.match(sent, /MARKET SWIPES/);
  const sw = mk.swipes({ product: 'PH', scope: 'product' }).find((x) => x.ad_id === 1);
  const from = await studio.formatFrom({ swipe_id: sw.id }); assert.equal(from.format.label, 'Recibo de farmácia'); assert.ok(Array.isArray(seen.chats.at(-1).messages[1].content), 'a imagem da referência vai junto');
  await assert.rejects(studio.formatFrom({}), /Escolha/);
  assert.throws(() => studio.removeFormat('native'), /formato próprio/);
  studio.removeFormat(f.key); assert.equal(studio.state('PH').formats.length, before); assert.equal(studio.FORMATS[f.key], undefined);
});

test('criativo validado guarda formato, ângulo e avatar, não repete nome e reserva o número para os criativos novos', () => {
  const png = `data:image/png;base64,${Buffer.concat([PNG, Buffer.alloc(600)]).toString('base64')}`;
  const a = studio.saveValidated({ product: 'PH', name: 'PH-IMG07-V2.png', image: png, format: 'old_book', angle: 'Removido da internet', avatar: 'Filha que cuida do pai' });
  assert.equal(a.name, 'PH-IMG07-V2'); assert.equal(a.format_label, 'Livro antigo'); assert.equal(a.angle, 'Removido da internet'); assert.equal(a.avatar, 'Filha que cuida do pai');
  const b = studio.saveValidated({ product: 'PH', name: 'outro.png', image: png });
  assert.throws(() => studio.saveValidated({ id: b.id, name: 'PH-IMG07-V2' }), /Já existe/);
  assert.throws(() => studio.saveValidated({ id: b.id, format: 'inventado' }), /Formato desconhecido/);
  const c = studio.saveValidated({ id: b.id, name: 'PH-IMG09-V1', format: 'chalkboard', angle: 'Receita completa' });
  assert.equal(c.format, 'chalkboard'); assert.equal(c.format_set, true); assert.equal(c.avatar, '');
  assert.match(studio.knowledge('PH'), /format old_book \| angle: Removido da internet \| avatar: Filha que cuida do pai/);
  store.run("INSERT INTO studio_images(product,angle_id,avatar_id,format,variation,prompt,size,ratio,quality,status,created_at,day) VALUES('PH',0,0,'native',1,'p','1024x1024','1:1','low','done',?,'2026-11-30')", new Date().toISOString());
  const img = store.get('SELECT id FROM studio_images ORDER BY id DESC LIMIT 1').id;
  assert.equal(studio.promote(img).code, 'PH-IMG10', 'continua depois do maior número já usado nos validados');
});
