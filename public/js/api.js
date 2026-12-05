// Chamadas à API do painel.
export class ApiError extends Error { constructor(message, status, body) { super(message); this.status = status; this.body = body; } }

async function request(method, path, body) {
  let res;
  try {
    res = await fetch(path, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  } catch {
    throw new ApiError(/^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'Sem conexão com o painel. Confira se a janela do "Iniciar" continua aberta.' : 'Sem conexão com o painel. Confira a internet e tente de novo.', 0);
  }
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    if (res.status === 401 && data && data.login_required) window.dispatchEvent(new CustomEvent('login-required'));
    throw new ApiError((data && data.error) || `Erro ${res.status}`, res.status, data);
  }
  return data;
}
export const api = {
  get: (path, params) => request('GET', params ? `${path}?${qs(params)}` : path),
  post: (path, body = {}) => request('POST', path, body),
  put: (path, body = {}) => request('PUT', path, body),
  del: (path) => request('DELETE', path),
};
export function qs(params) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== '') u.set(k, v);
  return u.toString();
}
