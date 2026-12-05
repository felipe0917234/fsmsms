'use strict';
// Transcrição pela AssemblyAI com simulador: arquivo em pedaços pela rota HTTP, repasse com o tamanho certo, pedido de
// transcrição, acompanhamento até o texto em parágrafos, link direto, erros, modelo recusado, contexto da oferta.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const http = require('node:http');

const KEY = 'chave-de-teste-assembly-0123456789';
const seen = { uploads: [], submits: [], gets: 0, rejectModel: false, failNext: false };
let fake; let dir; let store; let tr; let studio; let server; let base;

test.before(async () => {
  fake = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const json = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.headers.authorization !== KEY) return json(401, { error: 'Authentication error, API token missing/invalid' });
      if (req.method === 'POST' && req.url === '/v2/upload') { seen.uploads.push({ bytes: raw.length, declared: Number(req.headers['content-length']), type: req.headers['content-type'], first: raw[0], last: raw[raw.length - 1] }); return json(200, { upload_url: `https://cdn.exemplo/upload/${seen.uploads.length}` }); }
      if (req.method === 'POST' && req.url === '/v2/transcript') {
        const b = JSON.parse(raw.toString('utf8')); seen.submits.push(b);
        if (seen.rejectModel && b.speech_models) return json(400, { error: 'speech_models is not available for this account' });
        return json(200, { id: `t${seen.submits.length}`, status: 'queued' });
      }
      if (req.method === 'GET' && req.url.startsWith('/v2/transcript?')) return json(200, { page_details: { limit: 1 }, transcripts: [] });
      const m = /^\/v2\/transcript\/(t\d+)(\/paragraphs)?$/.exec(req.url);
      if (req.method === 'GET' && m) {
        if (m[2]) return json(200, { id: m[1], paragraphs: [{ text: 'My grandfather kept bees for forty years.' }, { text: 'Every morning he took one spoon before coffee.' }] });
        seen.gets++;
        if (seen.failNext) { seen.failNext = false; return json(200, { id: m[1], status: 'error', error: 'Download error, unable to download the file' }); }
        if (seen.gets % 2 === 1) return json(200, { id: m[1], status: 'processing' });
        return json(200, { id: m[1], status: 'completed', text: 'My grandfather kept bees for forty years. Every morning he took one spoon before coffee.', audio_duration: 3600, language_code: 'en_us', speech_model_used: 'assemblyai-stt-3-7' });
      }
      return json(404, { error: 'not found' });
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-transcribe-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', STUDIO_WORKER: '1', TRANSCRIBE_POLL_MS: '5', ASSEMBLYAI_API_URL: `http://127.0.0.1:${fake.address().port}` });
  store = require('../server/db'); tr = require('../server/transcribe'); studio = require('../server/creative-studio');
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  studio.saveProduct({ code: 'PH', name: 'PrimeHoney', context: 'Anotações da oferta.' });
});
test.after(async () => { await new Promise((r) => server.close(r)); try { store.close(); } catch { /* já fechado */ } await new Promise((r) => fake.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

const post = async (p, body, type = 'application/json') => { const res = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': type }, body: type === 'application/json' ? JSON.stringify(body) : body }); return { status: res.status, data: await res.json().catch(() => null) }; };

test('sem a chave avisa o que falta; chave errada é recusada no teste', async () => {
  assert.equal((await tr.test()).ok, false);
  assert.throws(() => tr.create({ product: 'PH', name: 'vsl.mp4', size: 100 }), /chave da API da AssemblyAI/);
  store.setSecret('assemblyai.api_key', 'chave-errada-0000000000000000');
  const bad = await tr.test(); assert.equal(bad.ok, false); assert.match(bad.message, /recusou a chave/);
  store.setSecret('assemblyai.api_key', KEY);
  assert.equal((await tr.test()).ok, true);
});

test('arquivo em pedaços pela rota: junta, repassa com o tamanho certo, transcreve e guarda em parágrafos', async () => {
  const data = Buffer.alloc(tr.CHUNK + 1234, 5); data[0] = 9; data[data.length - 1] = 7;
  const c = await post('/api/studio/transcripts', { product: 'PH', name: 'vsl-primehoney.mp4', size: data.length, language: 'auto' });
  assert.equal(c.status, 200); const id = c.data.transcript.id; assert.equal(c.data.transcript.status, 'uploading'); assert.equal(c.data.transcript.chunk, tr.CHUNK);
  assert.equal((await post(`/api/studio/transcripts/${id}/chunk?offset=0`, { a: 1 })).status, 415);                  // JSON não entra na rota de arquivo
  const a = await post(`/api/studio/transcripts/${id}/chunk?offset=0`, data.subarray(0, tr.CHUNK), 'application/octet-stream');
  assert.equal(a.status, 200); assert.equal(a.data.received, tr.CHUNK);
  const again = await post(`/api/studio/transcripts/${id}/chunk?offset=0`, data.subarray(0, tr.CHUNK), 'application/octet-stream');   // pedaço repetido não duplica
  assert.equal(again.data.resync, true); assert.equal(again.data.received, tr.CHUNK);
  assert.equal((await post(`/api/studio/transcripts/${id}/finish`, {})).status, 409);                                // incompleto
  const b = await post(`/api/studio/transcripts/${id}/chunk?offset=${tr.CHUNK}`, data.subarray(tr.CHUNK), 'application/octet-stream');
  assert.equal(b.data.received, data.length);
  const f = await post(`/api/studio/transcripts/${id}/finish`, {}); assert.equal(f.status, 200);
  assert.ok(await tr.drain(15000));
  const t = tr.get(id);
  assert.equal(t.status, 'completed'); assert.equal(t.text, 'My grandfather kept bees for forty years.\n\nEvery morning he took one spoon before coffee.');
  assert.equal(t.duration, 3600); assert.equal(t.detected, 'en_us'); assert.equal(t.cost, 0.21); assert.equal(t.words, 15);
  assert.deepEqual(seen.uploads[0], { bytes: data.length, declared: data.length, type: 'application/octet-stream', first: 9, last: 7 });
  assert.deepEqual(seen.submits[0], { audio_url: 'https://cdn.exemplo/upload/1', speech_models: ['assemblyai-stt-3-7'], language_detection: true });
  assert.ok(!fs.existsSync(path.join(dir, 'studio', 'tmp', `tr-${id}.part`)), 'o arquivo temporário é apagado depois do repasse');
  const list = tr.list('PH'); assert.equal(list.transcripts[0].id, id); assert.equal(list.transcripts[0].text, undefined); assert.match(list.transcripts[0].preview, /^My grandfather/);
  const file = await fetch(`${base}/api/studio/transcripts/${id}/file`); assert.match(file.headers.get('content-disposition'), /vsl-primehoney\.txt/); assert.match(await file.text(), /one spoon before coffee/);
});

test('link direto com idioma escolhido; erro da AssemblyAI fica registrado; modelo recusado cai no padrão dela', async () => {
  assert.throws(() => tr.create({ product: 'PH', url: 'nao é link' }), /Endereço inválido/);
  const u = tr.create({ product: 'PH', url: 'https://videos.exemplo.com/criativos/ad05.mp3?token=segredo', language: 'pt' });
  assert.equal(u.name, 'ad05.mp3'); assert.equal(u.origin, 'videos.exemplo.com'); assert.equal(u.status, 'sending');
  assert.ok(await tr.drain(15000));
  assert.deepEqual(seen.submits[1], { audio_url: 'https://videos.exemplo.com/criativos/ad05.mp3?token=segredo', speech_models: ['assemblyai-stt-3-7'], language_code: 'pt' });
  assert.equal(tr.get(u.id).status, 'completed');
  assert.equal(store.get('SELECT send_url FROM studio_transcripts WHERE id = ?', u.id).send_url, '', 'o link completo não fica guardado depois do envio');
  seen.failNext = true;
  const e = tr.create({ product: 'PH', url: 'https://videos.exemplo.com/quebrado.mp4' }); assert.ok(await tr.drain(15000));
  assert.equal(tr.get(e.id).status, 'error'); assert.match(tr.get(e.id).error, /unable to download/);
  seen.rejectModel = true; const n = seen.submits.length;
  const m = tr.create({ product: 'PH', url: 'https://videos.exemplo.com/outro.mp4' }); assert.ok(await tr.drain(15000));
  assert.equal(seen.submits.length, n + 2); assert.equal(seen.submits[n + 1].speech_models, undefined); assert.equal(tr.get(m.id).status, 'completed');
  seen.rejectModel = false;
  assert.throws(() => tr.create({ product: 'PH', name: 'gigante.mp4', size: tr.MAX_BYTES + 1 }), /2,2 GB/);
});

test('usar no contexto da oferta: acrescenta ou substitui; apagar; conector lê o texto', async () => {
  const id = tr.list('PH').transcripts.find((t) => t.name === 'vsl-primehoney.mp4').id;
  const a = tr.toContext(id, 'append');
  assert.equal(a.mode, 'append'); assert.match(studio.state('PH').product.context, /^Anotações da oferta\.\n\n\[Transcrição: vsl-primehoney\.mp4\]\nMy grandfather/);
  tr.toContext(id, 'replace'); assert.match(studio.state('PH').product.context, /^\[Transcrição: vsl-primehoney\.mp4\]/);
  const bad = tr.list('PH').transcripts.find((t) => t.status === 'error'); assert.throws(() => tr.toContext(bad.id), /ainda não está pronta/);
  assert.equal(tr.rename(id, 'VSL ML02').name, 'VSL ML02');
  const tools = require('../server/mcp/server').TOOLS; const read = tools.find((t) => t.name === 'estudio_criativos');
  const out = await read.run({ produto: 'PH' }); assert.ok(out.transcricoes.some((t) => t.nome === 'VSL ML02' && t.status === 'completed'));
  assert.match((await read.run({ transcricao: id })).texto, /forty years/);
  tr.remove(bad.id); assert.ok(!tr.list('PH').transcripts.some((t) => t.id === bad.id));
  assert.equal(tr.saveConfig({ model: 'universal-2' }).model, 'universal-2'); assert.throws(() => tr.saveConfig({ model: 'inventado' }), /desconhecido/);
});
