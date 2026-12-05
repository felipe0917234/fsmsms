'use strict';
// Criativos em vídeo na aba Validados do Estúdio.
//   1. O navegador avisa o que vai mandar (nome, tamanho, duração) e o painel abre o envio.
//   2. O arquivo chega em pedaços e é juntado num arquivo temporário (data/studio/tmp).
//   3. No fim o painel confere o tamanho e o começo do arquivo, guarda o vídeo em data/studio/val-<id>.<ext> e a capa
//      (um quadro que o navegador tirou do vídeo) em val-<id>.jpg. A capa é o que as outras telas mostram como imagem.
// O vídeo não é lido pela IA nem vira variação: a aba só guarda, mostra, toca e deixa baixar com o nome certo.
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const store = require('./db');
const { HttpError } = require('./util');

const DIR = () => { const d = path.join(config.DATA_DIR, 'studio'); fs.mkdirSync(d, { recursive: true }); return d; };
const TMP = () => { const d = path.join(DIR(), 'tmp'); fs.mkdirSync(d, { recursive: true }); return d; };
const CHUNK = 8 * 1024 * 1024;
const CHUNK_LIMIT = 12 * 1024 * 1024;
const MAX_BYTES = 600 * 1024 * 1024;
const EXT = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' };
const NAME = /\.(mp4|m4v|mov|webm)$/i;
const now = () => new Date().toISOString();
const text = (v, max) => String(v ?? '').replace(/\r/g, '').trim().slice(0, max);
const line = (v, max) => text(v, max).replace(/\s+/g, ' ');
const num = (v, max) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; };

const row = (id) => { const r = store.get("SELECT * FROM studio_validated WHERE id = ? AND kind = 'video'", Number(id)); if (!r) throw new HttpError(404, 'Vídeo não encontrado.'); return r; };
const part = (id) => path.join(TMP(), `val-${Number(id)}.part`);
const have = (id) => { try { return fs.statSync(part(id)).size; } catch { return 0; } };
const drop = (id) => { try { fs.unlinkSync(part(id)); } catch { /* já não existe */ } };
const view = (r) => require('./creative-studio').validatedView(r);

/** Abre o envio de um vídeo. O nome do criativo é o nome do arquivo sem a extensão, a não ser que venha outro. */
function begin(body = {}) {
  const studio = require('./creative-studio');
  const p = studio._.product(studio._.codeOf(body.product));
  const file = line(body.file || body.name, 200); const m = NAME.exec(file);
  if (!m) throw new HttpError(400, 'Envie o vídeo em MP4, MOV ou WebM.');
  const ext = m[1].toLowerCase();
  const size = Math.round(Number(body.size));
  if (!(size > 1000)) throw new HttpError(400, 'Escolha um arquivo de vídeo.');
  if (size > MAX_BYTES) throw new HttpError(400, 'Cada vídeo precisa ter até 600 MB.');
  const name = line(body.name, 80).replace(NAME, '') || 'Vídeo';
  // o mesmo vídeo que ficou pela metade continua de onde parou
  const old = store.get("SELECT * FROM studio_validated WHERE product = ? AND name = ? COLLATE NOCASE AND kind = 'video' AND status = 'uploading' AND bytes = ?", p.code, name, size);
  if (old) return { ...view(old), chunk: CHUNK, received: have(old.id) };
  if (store.get('SELECT 1 AS x FROM studio_validated WHERE product = ? AND name = ? COLLATE NOCASE', p.code, name)) throw new HttpError(409, `Já existe um criativo chamado "${name}" neste produto.`);
  if ((store.get('SELECT COUNT(*) AS n FROM studio_validated WHERE product = ?', p.code) || {}).n >= 200) throw new HttpError(409, 'Limite de 200 criativos validados por produto. Apague os antigos antes.');
  if ((store.get("SELECT COUNT(*) AS n FROM studio_validated WHERE status = 'uploading'") || {}).n >= 4) throw new HttpError(409, 'Já há envios de vídeo pela metade. Espere terminarem ou apague os que ficaram parados.');
  try { const s = fs.statfsSync(DIR()); if (s.bavail * s.bsize < size + 2 * 1024 * 1024 * 1024) throw new HttpError(507, 'O servidor está sem espaço para receber este vídeo agora.'); } catch (e) { if (e instanceof HttpError) throw e; }
  const id = Number(store.run("INSERT INTO studio_validated(product,name,code,note,bytes,learn,format,angle,avatar,created_at,kind,status,media,duration,width,height,orig) VALUES(?,?,?,?,?,0,'',?,?,?,'video','uploading',?,?,?,?,?)",
    p.code, name, line(body.code, 60), text(body.note, 1200), size, line(body.angle, 140), line(body.avatar, 80), now(), ext, num(body.duration, 36000), Math.round(num(body.width, 20000)), Math.round(num(body.height, 20000)), line(body.orig, 200)).lastInsertRowid);
  drop(id);
  return { ...view(row(id)), chunk: CHUNK };
}

/** Um pedaço do arquivo. Só entra se começar exatamente onde o arquivo parou; senão devolve onde parou. */
function chunk(id, offset, buf) {
  const r = row(id); if (r.status !== 'uploading') throw new HttpError(409, 'Este envio já foi encerrado.');
  const got = have(r.id); const at = Math.round(Number(offset));
  if (at !== got) return { received: got, resync: true };
  if (!buf.length || got + buf.length > r.bytes) throw new HttpError(400, 'Pedaço do arquivo fora do tamanho informado.');
  fs.appendFileSync(part(r.id), buf);
  return { received: got + buf.length };
}

/** O arquivo começa como um vídeo de verdade? MP4 e MOV trazem "ftyp" (ou outra caixa conhecida) logo no início; WebM começa com a marca do Matroska. */
function looksLikeVideo(file) {
  const b = Buffer.alloc(12); let fd;
  try { fd = fs.openSync(file, 'r'); fs.readSync(fd, b, 0, 12, 0); } catch { return false; } finally { if (fd !== undefined) fs.closeSync(fd); }
  if (b.readUInt32BE(0) === 0x1a45dfa3) return true;
  return ['ftyp', 'moov', 'mdat', 'free', 'wide', 'skip'].includes(b.toString('latin1', 4, 8));
}

/** Fecha o envio: confere o tamanho, guarda o vídeo e a capa. */
function finish(id, body = {}) {
  const r = row(id); if (r.status !== 'uploading') return view(r);
  const got = have(r.id);
  if (got !== r.bytes) throw new HttpError(409, `O vídeo chegou incompleto (${got} de ${r.bytes} bytes).`);
  if (!looksLikeVideo(part(r.id))) { drop(r.id); store.run('DELETE FROM studio_validated WHERE id = ?', r.id); throw new HttpError(400, 'O arquivo não parece um vídeo MP4, MOV ou WebM.'); }
  const media = `val-${r.id}.${EXT[r.media] ? r.media : 'mp4'}`;
  fs.renameSync(part(r.id), path.join(DIR(), media));
  let poster = '';
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(body.poster || ''));
  if (m) { const buf = Buffer.from(m[1], 'base64'); if (buf.length > 500 && buf.length <= 2 * 1024 * 1024) { poster = `val-${r.id}.jpg`; fs.writeFileSync(path.join(DIR(), poster), buf); } }
  store.run("UPDATE studio_validated SET status = 'ready', media = ?, file = ?, duration = CASE WHEN ? > 0 THEN ? ELSE duration END, width = CASE WHEN ? > 0 THEN ? ELSE width END, height = CASE WHEN ? > 0 THEN ? ELSE height END WHERE id = ?",
    media, poster, num(body.duration, 36000), num(body.duration, 36000), Math.round(num(body.width, 20000)), Math.round(num(body.width, 20000)), Math.round(num(body.height, 20000)), Math.round(num(body.height, 20000)), r.id);
  require('./creative-tracking').reset();
  return view(row(r.id));
}

/** Onde está o arquivo do vídeo, para tocar ou baixar. */
function media(id) {
  const r = row(id);
  if (r.status !== 'ready' || !/^val-\d+\.(mp4|m4v|mov|webm)$/.test(r.media)) throw new HttpError(404, 'O vídeo ainda não terminou de chegar.');
  const file = path.join(DIR(), r.media); const ext = path.extname(r.media).slice(1);
  if (!fs.existsSync(file)) throw new HttpError(404, 'O arquivo deste vídeo não está mais no servidor.');
  return { file, type: EXT[ext] || 'video/mp4', name: `${r.name.replace(/[^\w.+-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || `video-${r.id}`}.${ext}` };
}

/** Apaga os arquivos de um vídeo (chamado ao apagar o criativo). */
function forget(r) {
  drop(r.id);
  if (/^val-\d+\.(mp4|m4v|mov|webm)$/.test(r.media || '')) { try { fs.unlinkSync(path.join(DIR(), r.media)); } catch { /* já não existe */ } }
}

/** No início do serviço: envio parado há mais de um dia some (o arquivo pela metade ocupa disco à toa). */
function recover() {
  const limit = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  for (const r of store.all("SELECT id FROM studio_validated WHERE kind = 'video' AND status = 'uploading' AND created_at < ?", limit)) { drop(r.id); store.run('DELETE FROM studio_validated WHERE id = ?', r.id); }
}

module.exports = { CHUNK, CHUNK_LIMIT, MAX_BYTES, begin, chunk, finish, media, forget, recover };
