'use strict';
// Transcrição de áudio e vídeo (VSL, criativo) pela API da AssemblyAI, dentro do Estúdio de criativos.
//   1. O navegador manda o arquivo em pedaços; o painel junta num arquivo temporário (data/studio/tmp).
//   2. O painel repassa o arquivo à AssemblyAI (POST /v2/upload), pede a transcrição (POST /v2/transcript) e apaga o temporário.
//   3. O painel consulta o resultado até ficar pronto e guarda o texto em parágrafos.
// Também aceita um endereço público do arquivo (a AssemblyAI baixa direto). A chave fica no segredo assemblyai.api_key.
// Nada aqui mexe em anúncio. As únicas chamadas externas são à AssemblyAI, com a chave do usuário.
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const store = require('./db');
const { HttpError, redact } = require('./util');

const SECRET = 'assemblyai.api_key';
const API = () => (process.env.ASSEMBLYAI_API_URL || 'https://api.assemblyai.com').replace(/\/+$/, '');
const DIR = () => { const d = path.join(config.DATA_DIR, 'studio', 'tmp'); fs.mkdirSync(d, { recursive: true }); return d; };
const MAX_BYTES = 2.2 * 1024 * 1024 * 1024;      // limite do envio de arquivo da AssemblyAI
const CHUNK = 8 * 1024 * 1024;                   // tamanho de cada pedaço enviado pelo navegador
const CHUNK_LIMIT = 12 * 1024 * 1024;
const MODELS = ['assemblyai-stt-3-7', 'universal-2'];
const PRICE_HOUR = { 'assemblyai-stt-3-7': 0.21, 'universal-2': 0.15 };   // tabela pública lida em 24/11/2026
const LANGUAGES = { auto: 'Detectar sozinho', en: 'Inglês', pt: 'Português', es: 'Espanhol', fr: 'Francês', de: 'Alemão', it: 'Italiano' };
const POLL_MS = Number(process.env.TRANSCRIBE_POLL_MS || 8000);
const PENDING = ['sending', 'queued', 'processing'];

const now = () => new Date().toISOString();
const line = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const configured = () => !!store.getSecret(SECRET);
const model = () => { const v = store.getSetting('studio.transcribe_model'); return MODELS.includes(v) ? v : MODELS[0]; };
const tmpFile = (id) => path.join(DIR(), `tr-${Number(id)}.part`);
const drop = (id) => { try { fs.unlinkSync(tmpFile(id)); } catch { /* já não existe */ } };
const sizeOf = (id) => { try { return fs.statSync(tmpFile(id)).size; } catch { return 0; } };
const row = (id) => { const r = store.get('SELECT * FROM studio_transcripts WHERE id = ?', Number(id)); if (!r) throw new HttpError(404, 'Transcrição não encontrada.'); return r; };
const productOf = (code) => { const c = String(code || '').trim().toUpperCase(); const p = store.get('SELECT code, name FROM studio_products WHERE code = ?', c); if (!p) throw new HttpError(404, 'Produto não cadastrado no Estúdio.'); return p; };
const view = (r, full) => ({ id: r.id, product: r.product, name: r.name, source: r.source, origin: r.url, bytes: r.bytes, received: r.status === 'uploading' ? sizeOf(r.id) : r.bytes, language: r.language, detected: r.detected, status: r.status, error: r.error,
  duration: r.duration, model: r.model, chars: (r.text || '').length, words: r.text ? r.text.trim().split(/\s+/).length : 0, cost: r.duration ? Math.round((r.duration / 3600) * (PRICE_HOUR[r.model] || PRICE_HOUR[MODELS[0]]) * 100) / 100 : null,
  created_at: r.created_at, finished_at: r.finished_at, ...(full ? { text: r.text || '' } : { preview: (r.text || '').slice(0, 280) }) });

// ---- AssemblyAI --------------------------------------------------------------------------------------------
async function call(pathname, { method = 'GET', json, timeout = 60000 } = {}) {
  const key = store.getSecret(SECRET);
  if (!key) throw new HttpError(409, 'Cadastre a chave da API da AssemblyAI em Configurações para transcrever.');
  let res; let text;
  try {
    res = await fetch(`${API()}${pathname}`, { method, signal: AbortSignal.timeout(timeout), headers: { authorization: key, ...(json ? { 'Content-Type': 'application/json' } : {}) }, body: json ? JSON.stringify(json) : undefined });
    text = await res.text();
  } catch (e) { throw new Error(`A AssemblyAI não respondeu (${redact(String(e.message || e)).slice(0, 120)}).`); }
  let data = null; try { data = JSON.parse(text); } catch { /* resposta em texto */ }
  if (res.ok && data) return data;
  const msg = redact(String((data && data.error) || text || `HTTP ${res.status}`)).slice(0, 300);
  const err = new Error(res.status === 401 ? 'A AssemblyAI recusou a chave. Confira a chave em Configurações.' : `AssemblyAI: ${msg}`); err.status = res.status; err.detail = msg;
  throw err;
}

/** Manda o arquivo temporário para a AssemblyAI, em fluxo, com o tamanho declarado. Devolve o endereço do arquivo lá. */
function upload(file, size) {
  const key = store.getSecret(SECRET);
  if (!key) return Promise.reject(new HttpError(409, 'Cadastre a chave da API da AssemblyAI em Configurações para transcrever.'));
  const u = new URL(`${API()}/v2/upload`); const lib = u.protocol === 'http:' ? require('node:http') : require('node:https');
  return new Promise((resolve, reject) => {
    const req = lib.request(u, { method: 'POST', headers: { authorization: key, 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8'); let data = null; try { data = JSON.parse(text); } catch { /* texto */ }
        if (res.statusCode >= 200 && res.statusCode < 300 && data && data.upload_url) return resolve(String(data.upload_url));
        reject(new Error(res.statusCode === 401 ? 'A AssemblyAI recusou a chave. Confira a chave em Configurações.' : `AssemblyAI: ${redact(String((data && data.error) || text || `HTTP ${res.statusCode}`)).slice(0, 300)}`));
      });
      res.on('error', reject);
    });
    req.setTimeout(3600000, () => req.destroy(new Error('A AssemblyAI demorou demais para receber o arquivo.')));
    req.on('error', (e) => reject(new Error(`A AssemblyAI não recebeu o arquivo (${redact(String(e.message || e)).slice(0, 120)}).`)));
    const rs = fs.createReadStream(file); rs.on('error', (e) => req.destroy(e)); rs.pipe(req);
  });
}

async function test() {
  if (!configured()) return { ok: false, message: 'Chave não cadastrada.' };
  try { const r = await call('/v2/transcript?limit=1', { timeout: 20000 }); return { ok: true, message: `Chave válida. Modelo de transcrição: ${model()}.`, listed: !!(r && r.transcripts) }; }
  catch (e) { return { ok: false, message: e.message }; }
}

async function submit(r, audioUrl) {
  const lang = r.language && r.language !== 'auto' ? { language_code: r.language } : { language_detection: true };
  const m = model();
  let out;
  try { out = await call('/v2/transcript', { method: 'POST', json: { audio_url: audioUrl, speech_models: [m], ...lang } }); }
  catch (e) {
    // conta ou versão da API que não aceita a escolha do modelo: pede de novo deixando a AssemblyAI escolher
    if (e.status !== 400 || !/speech_model/i.test(e.detail || '')) throw e;
    out = await call('/v2/transcript', { method: 'POST', json: { audio_url: audioUrl, ...lang } });
  }
  if (!out.id) throw new Error('A AssemblyAI respondeu sem o número da transcrição.');
  return out;
}

// ---- trabalho em segundo plano -----------------------------------------------------------------------------
const running = new Set();
const worker = () => !config.NO_SCHEDULER || process.env.STUDIO_WORKER === '1';
const pause = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });
const fail = (id, e) => { store.run("UPDATE studio_transcripts SET status = 'error', error = ?, finished_at = ? WHERE id = ?", redact(String((e && e.message) || e)).slice(0, 400), now(), id); drop(id); };

function kick(id) { if (!worker() || running.has(id)) return; running.add(id); setImmediate(() => work(id).catch(() => {}).finally(() => running.delete(id))); }
async function work(id) {
  try {
    let r = row(id);
    if (r.status === 'sending') {
      let url = r.source === 'url' ? r.send_url : '';
      if (r.source === 'file') {
        const size = sizeOf(id); if (!size) throw new Error('O arquivo enviado não está mais no servidor. Envie de novo.');
        url = await upload(tmpFile(id), size);
      }
      const out = await submit(r, url);
      store.run("UPDATE studio_transcripts SET status = 'queued', aai_id = ?, model = ?, send_url = '' WHERE id = ?", String(out.id), (out.speech_model_used || (Array.isArray(out.speech_models) && out.speech_models[0]) || model()), id);
      drop(id);
    }
    for (let i = 0; i < 3000; i++) {
      r = row(id); if (!PENDING.includes(r.status) || !r.aai_id) return;
      const t = await call(`/v2/transcript/${encodeURIComponent(r.aai_id)}`);
      if (t.status === 'error') { fail(id, new Error(t.error || 'A AssemblyAI não conseguiu transcrever este arquivo.')); return; }
      if (t.status === 'completed') {
        let text = String(t.text || '');
        try { const p = await call(`/v2/transcript/${encodeURIComponent(r.aai_id)}/paragraphs`); const parts = (p.paragraphs || []).map((x) => String(x.text || '').trim()).filter(Boolean); if (parts.length) text = parts.join('\n\n'); } catch { /* fica o texto corrido */ }
        if (!text.trim()) { fail(id, new Error('A AssemblyAI não encontrou fala neste arquivo.')); return; }
        store.run("UPDATE studio_transcripts SET status = 'completed', text = ?, duration = ?, detected = ?, model = ?, error = '', finished_at = ? WHERE id = ?", text, Number(t.audio_duration) || null, line(t.language_code, 20), t.speech_model_used || r.model, now(), id);
        return;
      }
      if (r.status !== t.status && PENDING.includes(t.status)) store.run('UPDATE studio_transcripts SET status = ? WHERE id = ?', t.status, id);
      await pause(POLL_MS);
    }
    fail(id, new Error('A transcrição passou do tempo de espera. Tente de novo.'));
  } catch (e) {
    try { fail(id, e); } catch { /* registro apagado no meio */ }
  }
}
/** Espera os trabalhos terminarem (testes). */
async function drain(ms = 20000) { const until = Date.now() + ms; while (Date.now() < until) { if (!running.size && !store.get("SELECT 1 AS x FROM studio_transcripts WHERE status IN ('sending','queued','processing') LIMIT 1")) return true; await pause(20); } return false; }
/** No início do serviço: retoma o que estava no meio e limpa envios abandonados. */
function recover() {
  const old = new Date(Date.now() - 24 * 3600000).toISOString();
  for (const r of store.all("SELECT id FROM studio_transcripts WHERE status = 'uploading' AND created_at < ?", old)) fail(r.id, new Error('Envio do arquivo interrompido. Envie de novo.'));
  for (const r of store.all("SELECT id FROM studio_transcripts WHERE status IN ('sending','queued','processing')")) kick(r.id);
}

// ---- ações da tela -----------------------------------------------------------------------------------------
const langOf = (v) => (LANGUAGES[v] ? v : 'auto');
function guard() { if (!configured()) throw new HttpError(409, 'Cadastre a chave da API da AssemblyAI em Configurações para transcrever.'); }

/** Começa uma transcrição: por endereço público (url) ou por arquivo (size em bytes; os pedaços vêm depois). */
function create(body = {}) {
  guard();
  const p = productOf(body.product); const language = langOf(body.language);
  if (body.url) {
    let u; try { u = new URL(String(body.url).trim()); } catch { throw new HttpError(400, 'Endereço inválido. Cole o link direto do arquivo de áudio ou vídeo.'); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new HttpError(400, 'O endereço precisa começar com https://.');
    const name = line(body.name, 120) || decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || u.host).slice(0, 120);
    const id = Number(store.run("INSERT INTO studio_transcripts(product,name,source,url,send_url,language,status,created_at) VALUES(?,?,'url',?,?,?,'sending',?)", p.code, name, u.host, u.href, language, now()).lastInsertRowid);
    kick(id); return view(row(id));
  }
  const size = Math.round(Number(body.size));
  if (!(size > 0)) throw new HttpError(400, 'Escolha um arquivo de áudio ou vídeo.');
  if (size > MAX_BYTES) throw new HttpError(400, 'O arquivo passa de 2,2 GB, o limite da AssemblyAI. Envie só o áudio ou um vídeo menor.');
  try { const s = fs.statfsSync(DIR()); if (s.bavail * s.bsize < size + 2 * 1024 * 1024 * 1024) throw new HttpError(507, 'O servidor está sem espaço para receber este arquivo agora.'); } catch (e) { if (e instanceof HttpError) throw e; }
  if ((store.get("SELECT COUNT(*) AS n FROM studio_transcripts WHERE status = 'uploading'") || {}).n >= 4) throw new HttpError(409, 'Já há envios em andamento. Espere terminarem ou apague os que ficaram pela metade.');
  const name = line(body.name, 120) || 'Arquivo enviado';
  const id = Number(store.run("INSERT INTO studio_transcripts(product,name,source,bytes,language,status,created_at) VALUES(?,?,'file',?,?,'uploading',?)", p.code, name, size, language, now()).lastInsertRowid);
  drop(id);
  return { ...view(row(id)), chunk: CHUNK };
}
/** Um pedaço do arquivo. O pedaço só entra se começar exatamente onde o arquivo parou; senão devolve onde parou. */
function chunk(id, offset, buf) {
  const r = row(id); if (r.status !== 'uploading') throw new HttpError(409, 'Este envio já foi encerrado.');
  const have = sizeOf(r.id); const at = Math.round(Number(offset));
  if (at !== have) return { received: have, resync: true };
  if (!buf.length || have + buf.length > r.bytes) throw new HttpError(400, 'Pedaço do arquivo fora do tamanho informado.');
  fs.appendFileSync(tmpFile(r.id), buf);
  return { received: have + buf.length };
}
function finish(id) {
  const r = row(id); if (r.status !== 'uploading') return view(r);
  const have = sizeOf(r.id);
  if (have !== r.bytes) throw new HttpError(409, `O arquivo chegou incompleto (${have} de ${r.bytes} bytes).`);
  store.run("UPDATE studio_transcripts SET status = 'sending' WHERE id = ?", r.id);
  kick(r.id); return view(row(r.id));
}
function remove(id) {
  const r = row(id); drop(r.id);
  store.run('DELETE FROM studio_transcripts WHERE id = ?', r.id);
  return { removed: true };
}
function rename(id, name) { const r = row(id); const n = line(name, 120); if (!n) throw new HttpError(400, 'Dê um nome à transcrição.'); store.run('UPDATE studio_transcripts SET name = ? WHERE id = ?', n, r.id); return view(row(r.id)); }
function list(code) {
  const p = productOf(code);
  return { transcripts: store.all('SELECT * FROM studio_transcripts WHERE product = ? ORDER BY id DESC LIMIT 100', p.code).map((r) => view(r)), configured: configured(), languages: LANGUAGES, model: model(), models: MODELS,
    price_hour: PRICE_HOUR[model()], max_bytes: MAX_BYTES, chunk: CHUNK };
}
const get = (id) => view(row(id), true);
function file(id) { const r = row(id); if (r.status !== 'completed') throw new HttpError(409, 'A transcrição ainda não está pronta.'); return { data: Buffer.from(r.text, 'utf8'), name: `${r.name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[^\w.-]+/g, '-').slice(0, 80) || 'transcricao'}.txt` }; }

/** Põe o texto no contexto da oferta do produto: no fim do que já existe (append) ou no lugar (replace). */
function toContext(id, mode) {
  const r = row(id); if (r.status !== 'completed') throw new HttpError(409, 'A transcrição ainda não está pronta.');
  const p = store.get('SELECT code, context FROM studio_products WHERE code = ?', r.product); if (!p) throw new HttpError(404, 'Produto não cadastrado no Estúdio.');
  const block = `[Transcrição: ${r.name}]\n${r.text}`;
  const next = mode === 'replace' || !String(p.context || '').trim() ? block : `${p.context.trim()}\n\n${block}`;
  const LIMIT = require('./creative-studio').CONTEXT_MAX;
  if (next.length > LIMIT) throw new HttpError(400, `O contexto ficaria com ${next.length} caracteres e o limite é ${LIMIT}. Use "Substituir o contexto" ou apague parte do que já está lá.`);
  store.run('UPDATE studio_products SET context = ?, updated_at = ? WHERE code = ?', next, now(), p.code);
  return { product: p.code, chars: next.length, mode: mode === 'replace' ? 'replace' : 'append' };
}
function saveConfig(body = {}) { if (body.model !== undefined) { if (!MODELS.includes(body.model)) throw new HttpError(400, 'Modelo de transcrição desconhecido.'); store.setSetting('studio.transcribe_model', body.model); } return { model: model(), models: MODELS }; }

module.exports = { SECRET, CHUNK, CHUNK_LIMIT, MAX_BYTES, MODELS, LANGUAGES, configured, test, create, chunk, finish, remove, rename, list, get, file, toContext, saveConfig, recover, drain };
