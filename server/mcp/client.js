'use strict';
// Cliente MCP (Model Context Protocol) — transporte "Streamable HTTP".
// Fala JSON-RPC 2.0 por POST; aceita resposta em JSON puro ou em stream SSE.
const { redact } = require('../util');

const PROTOCOL_VERSION = '2025-06-18';

class McpError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); this.name = 'McpError'; }
}

function parseSse(text) {
  const out = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
    if (!data) continue;
    try { out.push(JSON.parse(data)); } catch { /* ignora keep-alive/comentários */ }
  }
  return out;
}

class McpClient {
  /**
   * @param {{name:string,url:string,headers?:object|(()=>object),timeout?:number}} opts
   */
  constructor(opts) {
    this.name = opts.name;
    this.url = opts.url;
    this.headersFn = typeof opts.headers === 'function' ? opts.headers : () => opts.headers || {};
    this.timeout = opts.timeout || 60000;
    this.sessionId = null;
    this.serverInfo = null;
    this.instructions = null;
    this.initialized = false;
    this.nextId = 1;
    this.toolsCache = null;
    this.toolsAt = 0;
    this._initPromise = null;
  }

  async _post(body, { expectResponse = true } = {}) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': this.protocolVersion || PROTOCOL_VERSION,
      ...this.headersFn(),
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeout);
    let res; let text = ''; let reply = null;
    try {
      res = await fetch(this.url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
      const ct = res.headers.get('content-type') || '';
      if (res.ok && expectResponse && ct.includes('text/event-stream') && res.body) {
        // Lê o stream aos poucos e para assim que a resposta deste pedido chega
        // (alguns servidores deixam o stream aberto depois de responder).
        const dec = new TextDecoder();
        let buf = '';
        const reader = res.body.getReader();
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (value) buf += dec.decode(value, { stream: true });
            const cut = Math.max(buf.lastIndexOf('\n\n'), buf.lastIndexOf('\r\n\r\n'));
            if (cut >= 0 || done) {
              const ready = done ? buf : buf.slice(0, cut);
              buf = done ? '' : buf.slice(cut);
              reply = parseSse(ready).find((m) => m && m.id === body.id && ('result' in m || 'error' in m)) || null;
              if (reply) break;
            }
            if (done) break;
          }
        } finally { reader.cancel().catch(() => {}); }
      } else {
        text = await res.text();
      }
    } catch (e) {
      const why = e.name === 'AbortError' ? `tempo esgotado (${this.timeout / 1000}s)` : (e.cause?.code || e.cause?.message || e.message);
      throw new McpError(`MCP ${this.name}: falha de rede — ${why}`, { network: true });
    } finally { clearTimeout(timer); }

    const sid = res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;

    if (!res.ok) {
      let msg = text.slice(0, 300);
      try { const j = JSON.parse(text); msg = j.message || j.error?.message || j.error || msg; } catch { /* texto */ }
      throw new McpError(`MCP ${this.name}: HTTP ${res.status} — ${redact(typeof msg === 'string' ? msg : JSON.stringify(msg))}`, { status: res.status });
    }
    if (!expectResponse) return null;

    if (!reply) {
      let messages = [];
      if ((res.headers.get('content-type') || '').includes('text/event-stream')) messages = parseSse(text);
      else { try { const j = JSON.parse(text); messages = Array.isArray(j) ? j : [j]; } catch { messages = []; } }
      reply = messages.find((m) => m && m.id === body.id && ('result' in m || 'error' in m));
    }
    if (!reply) throw new McpError(`MCP ${this.name}: resposta sem resultado para "${body.method}"`);
    if (reply.error) throw new McpError(`MCP ${this.name}: ${reply.error.message || JSON.stringify(reply.error)}`, { code: reply.error.code, rpc: true });
    return reply.result;
  }

  async connect(force = false) {
    if (this.initialized && !force) return this;
    if (this._initPromise && !force) return this._initPromise;
    this._initPromise = (async () => {
      this.sessionId = null; this.protocolVersion = null;
      const result = await this._post({
        jsonrpc: '2.0', id: this.nextId++, method: 'initialize',
        params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'controle-dtc', version: '1.0.0' } },
      });
      this.serverInfo = result.serverInfo || null;
      this.instructions = result.instructions || null;
      this.protocolVersion = result.protocolVersion;
      await this._post({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }, { expectResponse: false }).catch(() => {});
      this.initialized = true;
      return this;
    })();
    try { return await this._initPromise; } finally { this._initPromise = null; }
  }

  async _request(method, params) {
    await this.connect();
    const send = () => this._post({ jsonrpc: '2.0', id: this.nextId++, method, params });
    try { return await send(); } catch (e) {
      // Sessão expirada no servidor (404, 400 "session…" ou erro JSON-RPC equivalente): reconecta uma vez e repete.
      const stale = e.status === 404 || (e.status === 400 && /session/i.test(e.message)) || (e.rpc && /session|not initialized|initializ/i.test(e.message));
      if (!stale) throw e;
      this.initialized = false;
      await this.connect(true);
      return send();
    }
  }

  async listTools({ maxAgeMs = 10 * 60 * 1000 } = {}) {
    if (this.toolsCache && Date.now() - this.toolsAt < maxAgeMs) return this.toolsCache;
    const tools = [];
    let cursor;
    do {
      const r = await this._request('tools/list', cursor ? { cursor } : {});
      tools.push(...(r.tools || []));
      cursor = r.nextCursor;
    } while (cursor);
    this.toolsCache = tools;
    this.toolsAt = Date.now();
    return tools;
  }

  /** Chama uma tool e devolve o resultado bruto do protocolo ({content, isError, structuredContent}). */
  async callToolRaw(name, args = {}) {
    return this._request('tools/call', { name, arguments: args });
  }

  /** Chama uma tool e devolve o dado já interpretado (JSON quando possível). Lança erro se isError. */
  async callTool(name, args = {}) {
    const r = await this.callToolRaw(name, args);
    const text = (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    if (r.isError) throw new McpError(`MCP ${this.name} › ${name}: ${text.slice(0, 400) || 'erro sem detalhe'}`, { tool: true, toolText: text });
    if (r.structuredContent !== undefined && r.structuredContent !== null) return r.structuredContent;
    try { return JSON.parse(text); } catch { return text; }
  }

  reset() { this.initialized = false; this.sessionId = null; this.protocolVersion = null; this.toolsCache = null; }
}

module.exports = { McpClient, McpError, parseSse, PROTOCOL_VERSION };
