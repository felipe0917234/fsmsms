'use strict';
// Notificações push do próprio painel (Web Push), sem serviço de terceiros.
// O navegador/iPhone entrega um "endereço de entrega" (subscription); o painel cifra a mensagem (RFC 8291,
// aes128gcm), assina com a chave do painel (VAPID, RFC 8292) e envia ao serviço de push do aparelho
// (Apple, Google, Mozilla, Microsoft). Tudo com node:crypto, sem dependências.
const crypto = require('node:crypto');
const config = require('./config');
const store = require('./db');
const { HttpError, redact } = require('./util');

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(String(s || ''), 'base64url');

// Só serviços de push conhecidos: o endereço vem do navegador, e o painel nunca deve ser usado para chamar outro lugar.
const PUSH_HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.services\.mozilla\.com$/];
const EXTRA_HOST = process.env.PUSH_TEST_HOST || ''; // usado só nos testes automáticos (serviço de push simulado)
function endpointAllowed(endpoint) {
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  if (EXTRA_HOST && u.host === EXTRA_HOST) return true;
  return u.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(u.hostname));
}

// ---- chave do painel (VAPID) ------------------------------------------------------------------
let cachedKeys = null;
function vapid() {
  if (cachedKeys) return cachedKeys;
  let jwk = null;
  try { jwk = JSON.parse(store.getSecret('push.vapid_private') || 'null'); } catch { jwk = null; }
  if (!jwk || !jwk.d) {
    const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    jwk = pair.privateKey.export({ format: 'jwk' });
    store.setSecret('push.vapid_private', JSON.stringify(jwk));
  }
  const privateKey = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
  const publicRaw = Buffer.concat([Buffer.from([4]), fromB64u(jwk.x), fromB64u(jwk.y)]); // ponto não comprimido (65 bytes)
  cachedKeys = { privateKey, publicKey: b64u(publicRaw) };
  return cachedKeys;
}
const subject = () => (config.PUBLIC_HOST ? `https://${config.PUBLIC_HOST}` : 'https://localhost');

function vapidHeader(endpoint, now = Date.now()) {
  const { privateKey, publicKey } = vapid();
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject() }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${publicKey}`;
}

// ---- cifra da mensagem (RFC 8291) -------------------------------------------------------------
const hkdf = (salt, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));
/** Cifra `plaintext` para a subscription { p256dh, auth }. `opts.salt/localKey` existem só para os testes. */
function encrypt(plaintext, sub, opts = {}) {
  const uaPublic = fromB64u(sub.p256dh); const authSecret = fromB64u(sub.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length < 16) throw new Error('Chaves do aparelho inválidas.');
  const local = opts.localKey || crypto.createECDH('prime256v1');
  if (!opts.localKey) local.generateKeys();
  const asPublic = local.getPublicKey();
  const shared = local.computeSecret(uaPublic);
  const ikm = hkdf(authSecret, shared, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32);
  const salt = opts.salt || crypto.randomBytes(16);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(plaintext), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21); salt.copy(header, 0); header.writeUInt32BE(4096, 16); header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, body]);
}

// ---- aparelhos cadastrados -----------------------------------------------------------------------
const idOf = (endpoint) => crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 16);
function deviceName(ua) {
  const s = String(ua || '');
  const what = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : /Macintosh|Mac OS X/.test(s) ? 'Mac' : /Windows/.test(s) ? 'Windows' : /Linux/.test(s) ? 'Linux' : 'Aparelho';
  const browser = /Edg\//.test(s) ? 'Edge' : /Firefox\//.test(s) ? 'Firefox' : /Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : '';
  return [what, browser].filter(Boolean).join(' · ');
}
function subscribe(subscription, userAgent) {
  const s = subscription || {}; const keys = s.keys || {};
  if (typeof s.endpoint !== 'string' || !endpointAllowed(s.endpoint)) throw new HttpError(400, 'Este navegador entregou um endereço de notificação que o painel não reconhece.');
  if (fromB64u(keys.p256dh).length !== 65 || fromB64u(keys.auth).length < 16) throw new HttpError(400, 'Chaves de notificação inválidas.');
  const now = new Date().toISOString();
  const existing = store.get('SELECT created_at FROM push_subs WHERE endpoint = ?', s.endpoint);
  store.run('INSERT OR REPLACE INTO push_subs (endpoint, p256dh, auth, label, created_at, last_ok, last_error, fails) VALUES (?, ?, ?, ?, ?, NULL, NULL, 0)',
    s.endpoint, keys.p256dh, keys.auth, deviceName(userAgent), existing ? existing.created_at : now);
  return { ok: true, id: idOf(s.endpoint) };
}
function unsubscribe({ endpoint, id }) {
  if (endpoint) store.run('DELETE FROM push_subs WHERE endpoint = ?', String(endpoint));
  else if (id) for (const r of store.all('SELECT endpoint FROM push_subs')) if (idOf(r.endpoint) === id) store.run('DELETE FROM push_subs WHERE endpoint = ?', r.endpoint);
  return { ok: true };
}
const devices = () => store.all('SELECT endpoint, label, created_at, last_ok, last_error, fails FROM push_subs ORDER BY created_at').map((r) => ({
  id: idOf(r.endpoint), label: r.label || 'Aparelho', service: (() => { try { return new URL(r.endpoint).hostname; } catch { return ''; } })(),
  created_at: r.created_at, last_ok: r.last_ok, last_error: r.last_error, fails: r.fails || 0,
}));

// ---- envio --------------------------------------------------------------------------------------
async function sendOne(sub, message) {
  const body = encrypt(JSON.stringify(message), sub);
  const res = await fetch(sub.endpoint, {
    method: 'POST', body, signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', TTL: '86400', Urgency: 'high', Authorization: vapidHeader(sub.endpoint) },
  });
  let detail = '';
  if (!res.ok) { try { detail = (await res.text()).slice(0, 200); } catch { detail = ''; } }
  return { status: res.status, ok: res.ok, detail };
}

// Falha de rede ou serviço de push sobrecarregado (429/5xx) é passageira: tenta de novo depois de 3 s, 15 s e 60 s.
const RETRY_MS = String(process.env.PUSH_RETRY_MS || '3000,15000,60000').split(',').map(Number).filter((x) => x >= 0);
const transient = (status) => status === 429 || status >= 500;
const why = (e) => `${e.message}${e.cause && (e.cause.code || e.cause.message) ? ` (${e.cause.code || e.cause.message})` : ''}`;

async function sendWithRetry(sub, message, delays = RETRY_MS) {
  let last = null;
  for (let i = 0; i <= delays.length; i++) {
    if (i) await new Promise((r) => setTimeout(r, delays[i - 1]));
    try {
      const r = await sendOne(sub, message);
      if (r.ok || !transient(r.status)) return { ...r, attempts: i + 1 };
      last = { ...r, attempts: i + 1 };
    } catch (e) {
      last = { error: e, attempts: i + 1 };
    }
  }
  if (last.error) { last.error.attempts = last.attempts; throw last.error; }
  return last;
}

/**
 * Envia `message` ({ title, body, url, tag }) para todos os aparelhos. Nunca lança: devolve o resultado de cada um.
 * `retry: false` (botão de teste): uma tentativa só, para a tela responder na hora.
 */
async function sendAll(message, { retry = true, deviceId } = {}) {
  const subs = store.all('SELECT * FROM push_subs').filter(s => !deviceId || idOf(s.endpoint) === deviceId);
  const out = [];
  await Promise.all(subs.map(async (sub) => {
    try {
      const r = await sendWithRetry(sub, message, retry ? RETRY_MS : []);
      const now = new Date().toISOString();
      if (r.ok) store.run('UPDATE push_subs SET last_ok = ?, last_error = NULL, fails = 0 WHERE endpoint = ?', now, sub.endpoint);
      else if (r.status === 404 || r.status === 410) store.run('DELETE FROM push_subs WHERE endpoint = ?', sub.endpoint); // aparelho cancelou a inscrição
      else store.run('UPDATE push_subs SET last_error = ?, fails = fails + 1 WHERE endpoint = ?', `${now} · resposta ${r.status} ${redact(r.detail)}`.trim(), sub.endpoint);
      out.push({ id: idOf(sub.endpoint), label: sub.label, ok: r.ok, status: r.status, attempts: r.attempts, removed: r.status === 404 || r.status === 410, detail: r.ok ? '' : redact(r.detail) });
    } catch (e) {
      const now = new Date().toISOString();
      const msg = `${why(e)}${e.attempts > 1 ? ` · ${e.attempts} tentativas` : ''}`;
      store.run('UPDATE push_subs SET last_error = ?, fails = fails + 1 WHERE endpoint = ?', `${now} · ${redact(msg)}`, sub.endpoint);
      out.push({ id: idOf(sub.endpoint), label: sub.label, ok: false, status: 0, attempts: e.attempts || 1, detail: redact(msg) });
    }
  }));
  return out;
}

async function sendDevice(deviceId, message) {
  const [result] = await sendAll(message, { retry: false, deviceId });
  return result || { ok: false, status: 410, removed: true, detail: 'Aparelho removido.' };
}

module.exports = { vapid, vapidHeader, encrypt, subscribe, unsubscribe, devices, sendAll, sendDevice, endpointAllowed, deviceName, idOf };
