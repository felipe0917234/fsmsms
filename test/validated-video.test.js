'use strict';
// Criativo em vídeo na aba Validados: envio em pedaços pela rota HTTP, retomada, capa, tocar com Range, baixar com o
// nome do criativo, o que não vale para vídeo (leitura pela IA, variações) e o vínculo pelo nome do anúncio.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');

let dir; let store; let studio; let video; let tracking; let server; let base;
const JPG = `data:image/jpeg;base64,${Buffer.concat([Buffer.from('ffd8ffe000104a46494600', 'hex'), Buffer.alloc(900, 7), Buffer.from('ffd9', 'hex')]).toString('base64')}`;
const mp4 = (size, fill = 3) => { const b = Buffer.alloc(size, fill); b.writeUInt32BE(24, 0); b.write('ftypisom', 4, 'latin1'); b[size - 1] = 9; return b; };
const post = async (p, body, type = 'application/json') => { const res = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': type }, body: type === 'application/json' ? JSON.stringify(body) : body }); return { status: res.status, data: await res.json().catch(() => null) }; };
const files = () => fs.readdirSync(path.join(dir, 'studio')).filter((f) => f.startsWith('val-')).sort();

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-video-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', STUDIO_WORKER: '1' });
  store = require('../server/db'); studio = require('../server/creative-studio'); video = require('../server/validated-video'); tracking = require('../server/creative-tracking');
  ({ server } = require('../server/index'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  studio.saveProduct({ code: 'PH', name: 'PrimeHoney', context: 'Anotações da oferta.' });
});
test.after(async () => { await new Promise((r) => server.close(r)); try { store.close(); } catch { /* já fechado */ } fs.rmSync(dir, { recursive: true, force: true }); });

test('vídeo em pedaços: abre, recebe, retoma de onde parou, fecha com a capa e aparece na lista', async () => {
  const data = mp4(video.CHUNK + 5000);
  assert.equal((await post('/api/studio/validated/video', { product: 'PH', name: 'planilha.xlsx', size: 5000 })).status, 400);        // só vídeo
  assert.equal((await post('/api/studio/validated/video', { product: 'PH', name: 'PH-VID01-V1.mp4', size: video.MAX_BYTES + 1 })).status, 400);
  const c = await post('/api/studio/validated/video', { product: 'PH', name: 'PH-VID01-V1.mp4', size: data.length, duration: 164.1, width: 720, height: 1280, orig: 'ML-P02-VT-AD01-ML-RS' });
  assert.equal(c.status, 200); const v = c.data.validated; const id = v.id;
  assert.equal(v.name, 'PH-VID01-V1'); assert.equal(v.kind, 'video'); assert.equal(v.status, 'uploading'); assert.equal(v.chunk, video.CHUNK); assert.equal(v.learn, false); assert.equal(v.video_url, '');
  assert.equal((await post(`/api/studio/validated/${id}/chunk?offset=0`, { a: 1 })).status, 415);                                      // JSON não entra na rota de arquivo
  const a = await post(`/api/studio/validated/${id}/chunk?offset=0`, data.subarray(0, video.CHUNK), 'application/octet-stream');
  assert.equal(a.data.received, video.CHUNK);
  const again = await post(`/api/studio/validated/${id}/chunk?offset=0`, data.subarray(0, video.CHUNK), 'application/octet-stream'); // pedaço repetido não duplica
  assert.equal(again.data.resync, true); assert.equal(again.data.received, video.CHUNK);
  assert.equal((await post(`/api/studio/validated/${id}/finish`, {})).status, 409);                                                    // incompleto não fecha
  // o navegador recarregou: o mesmo arquivo continua de onde parou, sem criar outro criativo
  const back = await post('/api/studio/validated/video', { product: 'PH', name: 'PH-VID01-V1.mp4', size: data.length });
  assert.equal(back.data.validated.id, id); assert.equal(back.data.validated.received, video.CHUNK);
  assert.equal((await post(`/api/studio/validated/${id}/chunk?offset=${video.CHUNK}`, Buffer.alloc(9000), 'application/octet-stream')).status, 400); // maior que o informado
  const b = await post(`/api/studio/validated/${id}/chunk?offset=${video.CHUNK}`, data.subarray(video.CHUNK), 'application/octet-stream');
  assert.equal(b.data.received, data.length);
  const done = await post(`/api/studio/validated/${id}/finish`, { poster: JPG });
  assert.equal(done.status, 200); const f = done.data.validated;
  assert.equal(f.status, 'ready'); assert.equal(f.has_poster, true); assert.equal(f.video_url, `/api/studio/validated/${id}/video`); assert.equal(f.duration, 164.1); assert.equal(f.width, 720); assert.equal(f.orig, 'ML-P02-VT-AD01-ML-RS');
  assert.deepEqual(files(), [`val-${id}.jpg`, `val-${id}.mp4`]);
  assert.ok(fs.readFileSync(path.join(dir, 'studio', `val-${id}.mp4`)).equals(data));
  assert.equal(fs.existsSync(path.join(dir, 'studio', 'tmp', `val-${id}.part`)), false);
  // nome repetido não entra de novo
  assert.equal((await post('/api/studio/validated/video', { product: 'PH', name: 'ph-vid01-v1.mp4', size: 5000 })).status, 409);
  const list = studio.validated('PH'); assert.equal(list.validated.length, 1); assert.equal(list.video_max, video.MAX_BYTES);
});

test('tocar e baixar: arquivo inteiro, pedaço com Range, fim do arquivo e nome do criativo no download', async () => {
  const id = studio.validated('PH').validated[0].id; const size = video.CHUNK + 5000;
  const whole = await fetch(`${base}/api/studio/validated/${id}/video`);
  assert.equal(whole.status, 200); assert.equal(whole.headers.get('content-type'), 'video/mp4'); assert.equal(whole.headers.get('accept-ranges'), 'bytes'); assert.equal(Number(whole.headers.get('content-length')), size);
  await whole.arrayBuffer();
  const piece = await fetch(`${base}/api/studio/validated/${id}/video`, { headers: { Range: 'bytes=4-11' } });
  assert.equal(piece.status, 206); assert.equal(piece.headers.get('content-range'), `bytes 4-11/${size}`);
  assert.equal(Buffer.from(await piece.arrayBuffer()).toString('latin1'), 'ftypisom');
  const tail = await fetch(`${base}/api/studio/validated/${id}/video`, { headers: { Range: 'bytes=-1' } });
  assert.equal(tail.status, 206); assert.equal(Buffer.from(await tail.arrayBuffer())[0], 9);
  const open = await fetch(`${base}/api/studio/validated/${id}/video`, { headers: { Range: `bytes=${size - 2}-` } });
  assert.equal(open.status, 206); assert.equal(Number(open.headers.get('content-length')), 2); await open.arrayBuffer();
  const past = await fetch(`${base}/api/studio/validated/${id}/video`, { headers: { Range: `bytes=${size}-` } });
  assert.equal(past.status, 416); assert.equal(past.headers.get('content-range'), `bytes */${size}`); await past.arrayBuffer();
  const dl = await fetch(`${base}/api/studio/validated/${id}/video?download=1`, { headers: { Range: 'bytes=0-0' } });
  assert.match(dl.headers.get('content-disposition'), /filename="PH-VID01-V1\.mp4"/); await dl.arrayBuffer();
  // a capa sai pela rota de imagem que as outras telas já usam
  const poster = await fetch(`${base}/api/studio/validated/${id}/file`); assert.equal(poster.status, 200); assert.equal(poster.headers.get('content-type'), 'image/jpeg'); await poster.arrayBuffer();
});

test('vídeo não é lido pela IA nem vira variação, não entra como referência e aceita nome, nome original e observação', async () => {
  const id = studio.validated('PH').validated[0].id;
  assert.equal((await post(`/api/studio/validated/${id}/analyze`, {})).status, 409);
  await assert.rejects(() => studio.variationPrompts({ ref_id: id, kinds: ['copy'], count: 1 }), /só para criativo em imagem/);
  const e = await post('/api/studio/validated', { id, name: 'PH-VID01-V1', orig: 'ML-P02-VT-AD01-ML-RS (Adobe)', note: 'veio de outra operação', learn: true, angle: 'Memória' });
  assert.equal(e.status, 200); assert.equal(e.data.validated.orig, 'ML-P02-VT-AD01-ML-RS (Adobe)'); assert.equal(e.data.validated.angle, 'Memória');
  assert.doesNotMatch(String(studio.knowledge('PH') || ''), /veio de outra operação/);   // referência para a IA é só imagem
});

test('arquivo que não é vídeo é recusado no fim e não deixa nada para trás; apagar tira o vídeo e a capa', async () => {
  const junk = Buffer.alloc(6000, 1);
  const c = await post('/api/studio/validated/video', { product: 'PH', name: 'PH-VID02-V1.mp4', size: junk.length }); const id = c.data.validated.id;
  await post(`/api/studio/validated/${id}/chunk?offset=0`, junk, 'application/octet-stream');
  const bad = await post(`/api/studio/validated/${id}/finish`, {});
  assert.equal(bad.status, 400); assert.match(bad.data.error, /não parece um vídeo/);
  assert.equal(studio.validated('PH').validated.length, 1);
  // envio que ficou pela metade aparece na lista e pode ser apagado
  const h = await post('/api/studio/validated/video', { product: 'PH', name: 'PH-VID03-V1.mov', size: 9000 }); const half = h.data.validated.id;
  await post(`/api/studio/validated/${half}/chunk?offset=0`, mp4(4000), 'application/octet-stream');
  assert.equal(studio.validated('PH').validated.find((x) => x.id === half).status, 'uploading');
  assert.equal((await fetch(`${base}/api/studio/validated/${half}/video`)).status, 404);
  assert.equal((await post(`/api/studio/validated/${half}/delete`, {})).status, 200);
  assert.equal(fs.existsSync(path.join(dir, 'studio', 'tmp', `val-${half}.part`)), false);
  // envio parado há mais de um dia some no início do serviço
  const o = await post('/api/studio/validated/video', { product: 'PH', name: 'PH-VID04-V1.webm', size: 9000 }); const old = o.data.validated.id;
  store.run('UPDATE studio_validated SET created_at = ? WHERE id = ?', new Date(Date.now() - 30 * 3600 * 1000).toISOString(), old);
  video.recover(); assert.equal(studio.validated('PH').validated.some((x) => x.id === old), false);
  const first = studio.validated('PH').validated[0].id;
  assert.equal((await post(`/api/studio/validated/${first}/delete`, {})).status, 200);
  assert.deepEqual(files(), []);
});

test('anúncio com o mesmo nome do criativo é dele, em qualquer produto; vínculo pela imagem e pelo nome combinado continuam na frente', async () => {
  const data = mp4(3000);
  const c = await post('/api/studio/validated/video', { product: 'PH', name: 'PH-VID07-V1.mp4', size: data.length }); const id = c.data.validated.id;
  await post(`/api/studio/validated/${id}/chunk?offset=0`, data, 'application/octet-stream');
  assert.equal((await post(`/api/studio/validated/${id}/finish`, {})).data.validated.has_poster, false);   // sem capa também fecha
  tracking.reset();
  assert.equal(tracking.resolve('900', 'Neurotamine', 'PH-VID07-V1').creative.ref, `v:${id}`);
  assert.equal(tracking.resolve('901', 'PrimeHoney', 'ph-vid07-v1.mp4').creative.ref, `v:${id}`);
  assert.equal(tracking.resolve('902', 'PrimeHoney', 'PH-VID07').creative, null);
  assert.equal(tracking.resolve('903', 'PrimeHoney', '').creative, null);
  // nome combinado à mão (produto + nome do anúncio) vale antes do nome do próprio criativo
  const o = await post('/api/studio/validated/video', { product: 'PH', name: 'PH-VID08-V1.mp4', size: data.length }); const other = o.data.validated.id;
  await post(`/api/studio/validated/${other}/chunk?offset=0`, data, 'application/octet-stream'); await post(`/api/studio/validated/${other}/finish`, {});
  tracking.link({ creative: `v:${other}`, name: 'PH-VID07-V1', product: 'PrimeHoney' });
  assert.equal(tracking.resolve('904', 'PrimeHoney', 'PH-VID07-V1').creative.ref, `v:${other}`);
  assert.equal(tracking.resolve('905', 'Neurotamine', 'PH-VID07-V1').creative.ref, `v:${id}`);
});
