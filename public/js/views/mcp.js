// MCP: os servidores conectados (DirectAds, RedTrack), console para rodar qualquer ferramenta
// e o servidor MCP do próprio painel (para o Claude consultar seus números).
import { api } from '../api.js';
import { h, card, badge, toast, confirmDialog, field, clear } from '../ui.js';
import { ago } from '../format.js';

const view = { server: 'directads', tool: '', filter: '', args: {} };
const isReadOnly = (t) => !!(t.annotations && t.annotations.readOnlyHint) || /^(get|list|search|check)/i.test(t.name);

function exampleArgs(schema) {
  const out = {};
  const props = (schema && schema.properties) || {};
  for (const k of (schema && schema.required) || []) {
    const p = props[k] || {};
    out[k] = p.type === 'array' ? [] : p.type === 'integer' || p.type === 'number' ? 0 : p.type === 'boolean' ? false : (p.enum ? p.enum[0] : '');
  }
  return out;
}

export async function render(root, { refresh }) {
  const info = await api.get('/api/mcp/servers');
  const servers = info.servers;
  if (!servers.find((s) => s.id === view.server)) view.server = servers[0].id;
  const current = servers.find((s) => s.id === view.server);

  root.append(h('div', { class: 'grid cols-2' }, servers.map((s) => card(s.label, { tools: s.configured ? (s.state && s.state.enabled === false ? badge('Chave ok · MCP bloqueado no plano', 'warn') : badge('Conectado por MCP', 'good')) : badge('Sem chave', 'bad') },
    h('div', { class: 'mono small', style: { overflowWrap: 'anywhere' } }, s.url),
    s.id === 'redtrack' && s.state ? h('p', { class: `note ${s.state.enabled ? '' : 'warn'}`, style: { marginBottom: 0 } }, s.state.message, ` (verificado ${ago(s.state.checked_at)})`) : null,
    s.id === 'directads' ? h('p', { class: 'small muted', style: { marginBottom: 0 } }, 'Contas, gasto ao vivo, campanhas, orçamento e status vêm daqui. A chave cadastrada define o que pode ser feito: leitura ou leitura e escrita.') : null,
    !s.configured ? h('p', { style: { marginBottom: 0 } }, h('a', { href: '#/config' }, 'Cadastrar chave →')) : null))));

  // ---- console ----
  const picker = h('div', { class: 'seg' }, servers.map((s) => h('button', { 'aria-pressed': String(s.id === view.server), onclick: () => { view.server = s.id; view.tool = ''; refresh(); } }, s.label)));
  const consoleBody = h('div', { style: { display: 'grid', gap: '12px' } });
  root.append(card('Console MCP', { sub: 'rode qualquer ferramenta dos servidores conectados', tools: picker }, consoleBody));

  if (!current.configured) { consoleBody.append(h('p', { class: 'note', style: { margin: 0 } }, `Cadastre a chave do ${current.label} em Configurações para usar o console.`)); }
  else {
    let tools = [];
    try { const r = await api.get(`/api/mcp/${view.server}/tools`); tools = r.tools; }
    catch (e) { consoleBody.append(h('p', { class: 'note warn', style: { margin: 0 } }, `Não foi possível listar as ferramentas: ${e.message}`)); }
    if (tools.length) {
      if (!tools.find((t) => t.name === view.tool)) view.tool = (tools.find(isReadOnly) || tools[0]).name;
      const out = h('div');
      const desc = h('div', { class: 'small', style: { whiteSpace: 'pre-wrap' } });
      const argsBox = h('textarea', { rows: 6, spellcheck: false, 'aria-label': 'Argumentos em JSON' });
      const schemaBox = h('pre', { class: 'json', style: { maxHeight: '220px' } });
      const select = h('select', { style: { minWidth: '260px' }, onchange: (e) => { view.tool = e.target.value; load(); } });
      const filter = h('input', { type: 'search', placeholder: `Filtrar ${tools.length} ferramentas…`, value: view.filter, oninput: (e) => { view.filter = e.target.value; fill(); } });
      const kind = h('span');
      const fill = () => {
        clear(select);
        const q = view.filter.toLowerCase();
        const list = tools.filter((t) => !q || t.name.toLowerCase().includes(q) || (t.description || '').toLowerCase().includes(q));
        for (const t of list) select.append(h('option', { value: t.name, selected: t.name === view.tool }, `${isReadOnly(t) ? '' : '✎ '}${t.name}`));
        if (list.length && !list.find((t) => t.name === view.tool)) { view.tool = list[0].name; load(); }
      };
      const load = () => {
        const t = tools.find((x) => x.name === view.tool); if (!t) return;
        desc.textContent = (t.description || '').trim();
        schemaBox.textContent = JSON.stringify(t.inputSchema || {}, null, 2);
        argsBox.value = JSON.stringify(view.args[`${view.server}/${t.name}`] || exampleArgs(t.inputSchema), null, 2);
        clear(kind).append(isReadOnly(t) ? badge('Somente leitura', 'good') : badge('Altera dados reais', 'warn'));
        clear(out);
      };
      const run = async (btn) => {
        const t = tools.find((x) => x.name === view.tool);
        let args;
        try { args = argsBox.value.trim() ? JSON.parse(argsBox.value) : {}; } catch (e) { toast(`JSON inválido nos argumentos: ${e.message}`, { error: true }); return; }
        view.args[`${view.server}/${t.name}`] = args;
        let confirm = false;
        if (!isReadOnly(t)) {
          confirm = await confirmDialog('Executar ferramenta que altera dados?', `"${t.name}" pode mudar campanhas, orçamentos ou configurações de verdade no ${current.label}. Confira os argumentos antes de continuar.`, 'Executar', true);
          if (!confirm) return;
        }
        btn.disabled = true; clear(out).append(h('span', { class: 'row' }, h('span', { class: 'spin' }), 'Executando…'));
        try {
          const r = await api.post(`/api/mcp/${view.server}/call`, { tool: t.name, arguments: args, confirm });
          clear(out).append(h('div', { class: 'row', style: { marginBottom: '6px' } }, r.isError ? badge('A ferramenta devolveu erro', 'bad') : badge('OK', 'good'), h('span', { class: 'small muted' }, `${r.ms} ms`)),
            h('pre', { class: 'json' }, r.data !== null && r.data !== undefined ? JSON.stringify(r.data, null, 2) : (r.text || '(sem conteúdo)')));
        } catch (e) { clear(out).append(h('p', { class: 'note warn', style: { margin: 0 } }, e.message)); }
        btn.disabled = false;
      };
      fill(); load();
      consoleBody.append(
        h('div', { class: 'row' }, filter, select, kind, h('span', { class: 'spacer' }), h('button', { class: 'btn primary', onclick: (e) => run(e.currentTarget) }, 'Executar')),
        desc,
        h('div', { class: 'grid cols-2' }, field('Argumentos (JSON)', argsBox), field('O que a ferramenta aceita', schemaBox)),
        out);
    }
  }

  // ---- servidor MCP do painel ----
  const own = info.own;
  const copyText = async (text) => { try { await navigator.clipboard.writeText(text); toast('Copiado.'); } catch { toast('Não consegui copiar; selecione e copie manualmente.', { error: true }); } };

  // Conector do Claude (painel publicado): o Claude conversa com o painel de qualquer lugar, sem o seu computador.
  if (own.connector_url) {
    const shown = h('code', { class: 'block', style: { overflowWrap: 'anywhere' } }, own.connector_url.replace(/token=.*/, 'token=••••••••'));
    let revealed = false;
    root.prepend(card('Conector para Claude e ChatGPT', { sub: 'análises e ações por IA, de qualquer lugar (inclusive celular)', tools: badge(`${own.tools.length} ferramentas`, 'good') },
      h('p', { style: { marginTop: 0 } }, 'No Claude: Configurações › Conectores › Adicionar conector personalizado. Nome: FSFY. URL: o endereço abaixo (copie com o botão). Esse endereço funciona como uma senha: quem tiver ele consulta seus números e pode pausar campanhas.'),
      h('p', null, 'No ChatGPT: com o modo desenvolvedor ativado nas configurações de conectores, crie um conector com o mesmo endereço e escolha a opção sem autenticação (a senha já está no endereço). O modo desenvolvedor depende do seu plano no ChatGPT.'),
      h('p', { class: 'small muted' }, 'Na primeira conversa, peça para a IA chamar a ferramenta "guia": ela explica os números do painel e qual ferramenta usar em cada análise. Depois, "briefing" resume o dia numa chamada só.'),
      shown,
      h('div', { class: 'row', style: { marginTop: '8px' } },
        h('button', { class: 'btn primary', onclick: () => copyText(own.connector_url) }, 'Copiar endereço do conector'),
        h('button', { class: 'btn', onclick: () => { revealed = !revealed; shown.textContent = revealed ? own.connector_url : own.connector_url.replace(/token=.*/, 'token=••••••••'); } }, 'Mostrar/ocultar'),
        h('button', { class: 'btn ghost danger', onclick: async () => {
          if (!(await confirmDialog('Gerar um endereço novo?', 'O endereço atual para de funcionar na hora: o conector do Claude (e qualquer outro programa ligado a este painel por MCP) precisa ser cadastrado de novo com o endereço novo.', 'Gerar novo', true))) return;
          try { await api.post('/api/mcp/token/rotate', {}); toast('Endereço novo gerado. Atualize o conector no Claude.'); refresh(); } catch (e) { toast(e.message, { error: true }); }
        } }, 'Gerar endereço novo')),
      h('p', { class: 'small muted', style: { marginBottom: 0 } }, 'As ferramentas que mexem no Meta (pausar/ativar, orçamento, lance) aparecem marcadas como alteração: o Claude pede sua confirmação antes, e tudo fica registrado em "Ações feitas pelo Claude", logo abaixo, com botão de desfazer.')));
  }

  // Histórico das ações (Claude/painel) com desfazer.
  try {
    const hist = await api.get('/api/actions?limit=60');
    const KIND = { status: 'Status', 'orçamento': 'Orçamento', lance: 'Lance' };
    const val = (a, v) => (v === null || v === undefined ? '—' : a.tipo === 'status' ? (v === 'PAUSED' ? 'pausada' : v === 'ACTIVE' ? 'ativa' : String(v)) : `US$ ${Number(v).toFixed(2)}`);
    const body = hist.actions.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'data' },
      h('thead', null, h('tr', null, ['Quando', 'Origem', 'O quê', 'Alvo', 'Antes → depois', 'Resultado', ''].map((x) => h('th', null, x)))),
      h('tbody', null, hist.actions.map((a) => h('tr', null,
        h('td', { class: 'small' }, ago(a.quando)), h('td', { class: 'small' }, a.origem === 'mcp' ? 'Claude' : a.origem),
        h('td', null, `${KIND[a.tipo] || a.tipo} · ${a.nivel}`), h('td', { class: 'small', title: a.motivo || '' }, a.alvo || a.alvo_id),
        h('td', { class: 'small' }, `${val(a, a.antes)} → ${val(a, a.depois)}`),
        h('td', null, a.resultado === 'ok' ? (a.desfeita_em ? badge('desfeita', '') : a.desfaz ? badge('desfazer de #' + a.desfaz, '') : badge('ok', 'good')) : h('span', { title: a.erro || '' }, badge('falhou', 'bad'))),
        h('td', null, a.pode_desfazer ? h('button', { class: 'btn sm', onclick: async (e) => {
          if (!(await confirmDialog('Desfazer esta ação?', `${KIND[a.tipo] || a.tipo} de "${a.alvo || a.alvo_id}" volta para ${val(a, a.antes)}.`, 'Desfazer', true))) return;
          e.currentTarget.disabled = true;
          try { await api.post(`/api/actions/${a.id}/undo`, {}); toast('Desfeito.'); refresh(); } catch (err) { toast(err.message, { error: true }); e.currentTarget.disabled = false; }
        } }, 'Desfazer') : null)))))) : h('p', { class: 'muted', style: { margin: 0 } }, 'Nenhuma ação ainda. Quando o Claude (ou você, por aqui) pausar, ativar ou mudar orçamento/lance, aparece aqui.');
    root.append(card('Ações feitas pelo Claude', { sub: `travas: até ${hist.limits.targets} alvos por vez · orçamento ±${hist.limits.budgetPct}% · lance ±${hist.limits.bidPct}% de uma vez` }, body));
  } catch (e) { root.append(card('Ações feitas pelo Claude', {}, h('p', { class: 'note warn', style: { margin: 0 } }, e.message))); }

  const cfg = JSON.stringify({ mcpServers: { 'controle-dtc': { type: 'http', url: own.url, headers: { Authorization: `Bearer ${own.token}` } } } }, null, 2);
  const desktop = JSON.stringify({ mcpServers: { 'controle-dtc': { command: 'node', args: [own.stdio] } } }, null, 2);
  const cli = `claude mcp add --transport http controle-dtc ${own.url} --header "Authorization: Bearer ${own.token}"`;
  const copy = (text) => async () => { try { await navigator.clipboard.writeText(text); toast('Copiado.'); } catch { toast('Não consegui copiar; selecione e copie manualmente.', { error: true }); } };
  root.append(card('Este painel também é um servidor MCP', { sub: 'conecte o Claude e pergunte sobre seus números em linguagem natural' },
    h('p', { style: { marginTop: 0 } }, own.connector_url ? 'Outras formas de ligar um agente MCP a este painel (para o Claude no navegador, no app ou no celular, use o "Conector do Claude", lá em cima).' : 'Com o painel aberto, um agente compatível com MCP (Claude Code, por exemplo) pode consultar lucro, campanhas, vendas, contas e lançar despesas. Funciona só no seu computador e exige o token abaixo.'),
    h('div', { class: 'grid cols-2' },
      h('div', null, h('div', { class: 'row', style: { marginBottom: '6px' } }, h('h3', null, 'Claude Code (terminal)'), h('span', { class: 'spacer' }), h('button', { class: 'btn sm', onclick: copy(cli) }, 'Copiar')), h('code', { class: 'block' }, cli)),
      h('div', null, h('div', { class: 'row', style: { marginBottom: '6px' } }, h('h3', null, 'Arquivo .mcp.json'), h('span', { class: 'spacer' }), h('button', { class: 'btn sm', onclick: copy(cfg) }, 'Copiar')), h('code', { class: 'block' }, cfg))),
    h('div', { style: { marginTop: '12px' } }, h('div', { class: 'row', style: { marginBottom: '6px' } }, h('h3', null, 'Claude Desktop (claude_desktop_config.json)'), h('span', { class: 'spacer' }), h('button', { class: 'btn sm', onclick: copy(desktop) }, 'Copiar')), h('code', { class: 'block' }, desktop),
      h('p', { class: 'small muted', style: { marginBottom: 0 } }, 'O app de desktop conversa por um programa-ponte (mcp-stdio.js, nesta pasta) que repassa as perguntas ao painel. O painel precisa estar aberto.')),
    h('h3', { style: { margin: '14px 0 6px' } }, `Ferramentas oferecidas (${own.tools.length})`),
    h('div', { style: { display: 'grid', gap: '6px' } }, own.tools.map((t) => h('div', { class: 'row', style: { alignItems: 'flex-start', flexWrap: 'nowrap' } }, h('code', { style: { flex: 'none', minWidth: '170px' } }, t.name), h('span', { class: 'small' }, t.description), t.readOnly ? null : badge(t.destructive ? 'mexe no Meta' : 'escreve', t.destructive ? 'bad' : 'warn'))))));
}
