// Rejeições e restrições: situação dos anúncios na Meta (rejeitados, com problema, ativos), por domínio, conta e
// campanha, com o motivo que a Meta informa. Só leitura: nada aqui altera anúncio ou campanha.
// A aba Domínios bloqueados é a sua blacklist: domínios que você decidiu não usar mais. Fica só no painel.
import { api } from '../api.js';
import { h, card, dataTable, badge, toast, tile, modal, icon, tabs, confirmDialog, field } from '../ui.js';
import { int, pct, dateBr } from '../format.js';
import { cell } from '../sheet.js';

const view = { scope: 'running', tab: 'review' };
const STATUS = { ACTIVE: ['Ativa', 'good'], PAUSED: ['Pausada', ''], ADS_REJECTED: ['Anúncios rejeitados', 'bad'], ACCOUNT_BLOCKED: ['Pausada pela conta', 'warn'], UNKNOWN: ['Sem confirmação', 'warn'], ARCHIVED: ['Arquivada', ''] };
const AD_STATUS = { DISAPPROVED: ['Rejeitado', 'bad'], WITH_ISSUES: ['Com problema', 'warn'] };
const when = (iso) => { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); };
const dayBr = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const rate = (v) => (v === null || v === undefined ? '—' : pct(v, 0));

async function openCampaign(c) {
  const body = h('div', null, h('p', { role: 'status' }, 'Lendo os anúncios…'));
  const done = modal({ title: 'Anúncios rejeitados ou com problema', body, actions: [{ label: 'Fechar', value: null, class: 'ghost' }] });
  try {
    const r = await api.get(`/api/ad-review/campaign/${encodeURIComponent(c.id)}`);
    body.replaceChildren(h('p', { class: 'small muted' }, `${c.name} · ${c.account || 'conta não identificada'}`),
      r.ads.length ? h('div', { class: 'meta-batch-rows' }, r.ads.map((a) => h('section', { class: 'note' },
        h('b', null, a.name || a.ad_id), badge(...(AD_STATUS[a.status] || [a.status, ''])),
        h('small', { class: 'muted' }, [a.domain || 'sem link legível', a.rejected_at ? `rejeitado em ${when(a.rejected_at)}` : null].filter(Boolean).join(' · ')),
        a.reasons.length ? h('small', null, `Motivo: ${a.reasons.join(', ')}`) : null,
        a.reason_text ? h('small', { class: 'muted' }, a.reason_text) : null,
        ...a.issues.map((i) => h('small', { class: 'muted' }, [i.summary, i.message].filter(Boolean).join(' — ')))))) : h('p', null, 'Nenhum anúncio rejeitado ou com problema nesta campanha na última leitura.'));
  } catch (e) { body.replaceChildren(h('p', { class: 'neg', role: 'alert' }, e.message)); }
  await done;
}

export async function render(root, { refresh }) {
  const d = await api.get('/api/ad-review');
  const s = d.summary;
  const blocked = d.blacklist || [];
  const nb = d.newsbreak && d.newsbreak.configured ? d.newsbreak : null;
  if (view.tab === 'newsbreak' && !nb) view.tab = 'review';
  root.append(tabs([{ id: 'review', label: 'Rejeições' }, nb ? { id: 'newsbreak', label: `NewsBreak (${int(nb.totals ? nb.totals.rejected : 0)})` } : null, { id: 'blacklist', label: `Domínios bloqueados (${int(blocked.length)})` }].filter(Boolean), view.tab, (id) => { if (view.tab !== id) { view.tab = id; refresh(); } }));
  if (view.tab === 'blacklist') return renderBlacklist(root, d, refresh);
  if (view.tab === 'newsbreak') return renderNewsbreak(root, nb, refresh);
  const reload = h('button', { class: 'btn sm', title: 'Lê de novo a situação dos anúncios na Meta (leva cerca de um minuto)', onclick: async () => {
    reload.disabled = true; reload.textContent = 'Lendo na Meta…';
    try { const r = await api.post('/api/ad-review/sync', {}); toast(r.errors && r.errors.length ? `Leitura feita com ${r.errors.length} conta(s) com erro.` : 'Leitura atualizada.'); refresh(); }
    catch (e) { toast(e.message, { error: true, ms: 10000 }); reload.disabled = false; reload.textContent = 'Ler agora'; }
  } }, icon('sync', 14), 'Ler agora');

  if (!d.read) {
    root.append(card('Rejeições e restrições', { tools: reload }, h('div', { class: 'empty' }, h('strong', null, 'Ainda não há leitura dos anúncios na Meta'), 'A primeira leitura roda sozinha junto com a rotina de gastos; você também pode pedir agora.')));
    return;
  }
  const read = `${d.read.ok} de ${d.read.accounts} contas lidas · ${when(d.read.at)}${d.read.errors && d.read.errors.length ? ` · ${d.read.errors.length} com erro` : ''}`;
  root.append(card('Rejeições e restrições', { sub: `Situação dos anúncios na Meta · ${read}`, tools: reload },
    h('div', { class: 'kpis' },
      tile({ label: 'Anúncios rejeitados', value: int(s.rejected), hint: 'Anúncios com a situação "Rejeitado" na Meta, em todas as contas lidas.', }),
      tile({ label: 'Rejeitados hoje', value: int(s.rejected_today), hint: 'Rejeições com data de hoje no fuso do painel. Em anúncio que o painel já viu rejeitado na primeira leitura, a data é a da última atualização dele na Meta.' }),
      tile({ label: 'Com problema', value: int(s.issues), hint: 'Anúncios que a Meta marca como "com problemas": não veiculam por causa da conta, do pagamento, de um objeto removido etc.' }),
      tile({ label: 'Anúncios ativos', value: int(s.active), hint: 'Anúncios com a situação "Ativo" na Meta.' }),
      tile({ label: 'Campanhas sem anúncio veiculando', value: int(s.campaigns_dead), hint: 'Campanhas que constam ativas na Meta, mas com todos os anúncios rejeitados ou com problema. No painel elas saem das Ativas.', })),
    d.days.length ? h('p', { class: 'small muted', style: { marginTop: '12px' } }, 'Rejeições por dia: ', d.days.map((x) => `${dayBr(x.date)}: ${int(x.count)}`).join(' · ')) : null,
    h('p', { class: 'small muted' }, 'A Meta não informa quando um domínio é marcado. O sinal é a concentração de rejeições nos anúncios de um mesmo domínio, na tabela abaixo.')));

  root.append(card('Por domínio do anúncio', { flush: true, sub: 'link de destino do criativo' }, dataTable({
    rows: d.domains, sort: { key: 'rejected', dir: 'desc' }, emptyText: 'Nenhum anúncio lido.',
    columns: [
      { key: 'domain', label: 'Domínio', align: 'l', class: 'name', render: (r) => h('span', null, r.domain, r.blocked ? h('span', null, ' ', badge('Na blacklist', 'bad')) : null) },
      { key: 'total', label: 'Anúncios', render: (r) => int(r.total) },
      { key: 'rejected', label: 'Rejeitados', render: (r) => h('span', { class: r.rejected ? 'neg' : 'muted' }, int(r.rejected)) },
      { key: 'rejection_rate', label: 'Taxa de rejeição', render: (r) => rate(r.rejection_rate) },
      { key: 'issues', label: 'Com problema', render: (r) => int(r.issues) },
      { key: 'active', label: 'Ativos', render: (r) => h('span', { class: r.active ? (r.blocked ? 'neg' : 'pos') : 'muted' }, int(r.active)) },
      { key: 'block', label: '', sortable: false, render: (r) => (r.blocked || r.domain.startsWith('(') ? null : h('button', { class: 'btn sm ghost', title: 'Marca este domínio como bloqueado: não usar mais', onclick: () => blockDialog(r.domain, refresh) }, 'Pôr na blacklist')) },
    ] })));

  const chips = (title, list, empty) => card(title, {}, list.length ? h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } }, list.map((x) => badge(`${x.label} · ${int(x.count)}`, ''))) : h('p', { class: 'small muted', style: { margin: 0 } }, empty));
  root.append(h('div', { class: 'grid cols-2' }, chips('Motivos de rejeição', d.reasons, 'Nenhuma rejeição com motivo informado.'), chips('Problemas de veiculação', d.issue_kinds, 'Nenhum problema de veiculação informado.')));

  root.append(card('Por conta de anúncios', { flush: true }, dataTable({
    rows: d.accounts, sort: { key: 'rejected', dir: 'desc' }, emptyText: 'Nenhuma conta lida.',
    columns: [
      { key: 'name', label: 'Conta', align: 'l', class: 'name', render: (r) => r.name },
      { key: 'account_status', label: 'Status da conta', align: 'l', value: (r) => r.account_status || '', render: (r) => (r.account_status ? badge(r.account_status, r.blocked ? 'bad' : r.account_status === 'Ativa' ? 'good' : 'warn') : h('span', { class: 'muted' }, 'Sem confirmação')) },
      { key: 'total', label: 'Anúncios', render: (r) => int(r.total) },
      { key: 'rejected', label: 'Rejeitados', render: (r) => h('span', { class: r.rejected ? 'neg' : 'muted' }, int(r.rejected)) },
      { key: 'issues', label: 'Com problema', render: (r) => int(r.issues) },
      { key: 'active', label: 'Ativos', render: (r) => h('span', { class: r.active ? 'pos' : 'muted' }, int(r.active)) },
    ] })));

  const running = d.campaigns.filter((c) => c.running);
  const rows = view.scope === 'running' ? running : d.campaigns;
  const pill = (id, label, n) => h('button', { 'aria-pressed': String(view.scope === id), onclick: () => { view.scope = id; refresh(); } }, label, h('small', null, n));
  root.append(card('Por campanha', { flush: true, sub: 'clique numa campanha para ver os anúncios e o motivo',
    tools: h('div', { class: 'pills', role: 'group', 'aria-label': 'Campanhas' }, pill('running', 'Ligadas na Meta', running.length), pill('all', 'Todas com rejeição', d.campaigns.length)) }, dataTable({
    rows, sort: { key: 'rejected', dir: 'desc' }, onRowClick: openCampaign, maxHeight: '70vh', sticky: true,
    emptyText: view.scope === 'running' ? 'Nenhuma campanha ligada com anúncio rejeitado ou com problema.' : 'Nenhuma campanha com anúncio rejeitado ou com problema.',
    columns: [
      { key: 'name', label: 'Campanha', align: 'l', class: 'name', pin: true, render: (r) => h('span', { title: r.name }, r.name, h('span', { class: 'sub' }, r.account)) },
      { key: 'status', label: 'Status', align: 'l', value: (r) => r.status || '', render: (r) => (r.status ? badge(...(STATUS[r.status] || [r.status, ''])) : h('span', { class: 'muted' }, '—')) },
      { key: 'rejected', label: 'Rejeitados', value: (r) => r.rejected, render: (r) => h('span', { class: r.rejected ? 'neg' : 'muted' }, `${int(r.rejected)} de ${int(r.total)}`) },
      { key: 'issues', label: 'Com problema', render: (r) => int(r.issues) },
      { key: 'active', label: 'Ativos', render: (r) => h('span', { class: r.active ? 'pos' : 'muted' }, int(r.active)) },
      { key: 'reason', label: 'Motivo', align: 'l', value: (r) => r.reason || '', render: (r) => r.reason || '—' },
      { key: 'domain', label: 'Domínio', align: 'l', value: (r) => r.domain || '', render: (r) => r.domain || '—' },
      { key: 'last_rejected_at', label: 'Última rejeição', value: (r) => r.last_rejected_at || '', render: (r) => when(r.last_rejected_at) },
    ] })));
  if (d.campaigns_total > d.campaigns.length) root.append(h('div', { class: 'small muted' }, `Mostrando ${d.campaigns.length} de ${d.campaigns_total} campanhas.`));
}

// ---- blacklist de domínios ----
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Janela para pôr um domínio na blacklist, já com o domínio preenchido quando vem da tabela de rejeições. */
async function blockDialog(domain, refresh) {
  const f = { domain: domain || '', reason: '', blocked_at: todayIso() };
  const ok = await modal({ title: 'Pôr domínio na blacklist', body: h('div', { class: 'grid' },
    field('Domínio', h('input', { type: 'text', value: f.domain, placeholder: 'exemplo.com', oninput: (e) => { f.domain = e.target.value; } }), 'vale também para os subdomínios dele: exemplo.com cobre ph.exemplo.com'),
    field('Motivo', h('input', { type: 'text', value: '', placeholder: 'ex.: marcado pela Meta, rejeições por Spam', oninput: (e) => { f.reason = e.target.value; } })),
    field('Bloqueado em', h('input', { type: 'date', value: f.blocked_at, oninput: (e) => { f.blocked_at = e.target.value; } }))),
  actions: [{ label: 'Cancelar', value: false, class: 'ghost' }, { label: 'Pôr na blacklist', class: 'primary', onclick: async () => {
    try { await api.post('/api/domains/block', f); return true; } catch (e) { toast(e.message, { error: true }); return false; } } }] });
  if (ok) { toast('Domínio na blacklist.'); view.tab = 'blacklist'; refresh(); }
}

function renderBlacklist(root, d, refresh) {
  const list = d.blacklist || [];
  const inUse = list.filter((x) => x.active > 0);
  const f = { domain: '', reason: '' };
  const domain = h('input', { type: 'text', placeholder: 'exemplo.com', 'aria-label': 'Domínio', style: { flex: '1 1 220px' }, oninput: (e) => { f.domain = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') add(); } });
  const reason = h('input', { type: 'text', placeholder: 'Motivo (opcional)', 'aria-label': 'Motivo', style: { flex: '2 1 280px' }, oninput: (e) => { f.reason = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') add(); } });
  async function add() {
    try { await api.post('/api/domains/block', { domain: f.domain, reason: f.reason }); toast('Domínio na blacklist.'); refresh(); }
    catch (e) { toast(e.message, { error: true }); }
  }
  root.append(card('Domínios bloqueados', { sub: 'sua blacklist: domínios que não devem mais ser usados em anúncio' },
    h('div', { class: 'row', style: { gap: '8px' } }, domain, reason, h('button', { class: 'btn primary', onclick: add }, icon('plus', 14), 'Pôr na blacklist')),
    h('p', { class: 'small muted', style: { margin: '10px 0 0' } }, 'Bloquear um domínio cobre também os subdomínios dele (exemplo.com cobre ph.exemplo.com). É uma marcação sua, guardada só no painel: não muda nada na Meta. Se um domínio bloqueado ainda tiver anúncio ativo, aparece um aviso em Alertas.')));
  if (inUse.length) root.append(h('div', { class: 'note warn', role: 'status' }, h('strong', null, `${inUse.length} domínio(s) bloqueado(s) ainda em uso: `), inUse.map((x) => `${x.name} (${int(x.active)} anúncio(s) ativo(s) em ${int(x.active_campaigns)} campanha(s))`).join(' · ')));
  const save = (r, body) => api.post('/api/org/asset', { kind: 'domain', row: { id: r.id, ...body } }).then((x) => { Object.assign(r, x.asset); return x.asset; });
  root.append(card(`Blacklist (${int(list.length)})`, { flush: true, sub: 'clique no motivo, na data ou nas observações para editar' }, dataTable({
    rows: list, sort: { key: 'blocked_at', dir: 'desc' }, emptyText: 'Nenhum domínio na blacklist. Adicione acima, ou use "Pôr na blacklist" na tabela Por domínio da aba Rejeições.',
    columns: [
      { key: 'name', label: 'Domínio', align: 'l', class: 'name', render: (r) => h('span', null, r.name, h('span', null, ' ', badge('Não usar', 'bad')), r.hosts.length && (r.hosts.length > 1 || r.hosts[0] !== r.name) ? h('span', { class: 'sub' }, `visto em: ${r.hosts.join(', ')}`) : null) },
      { key: 'blocked_at', label: 'Bloqueado em', align: 'l', value: (r) => r.data.blocked_at || '', render: (r) => cell(r.data.blocked_at, { type: 'date', display: dateBr, width: '110px', label: `data do bloqueio de ${r.name}`, save: (v) => save(r, { data: { blocked_at: v } }).then((a) => a.data.blocked_at) }) },
      { key: 'reason', label: 'Motivo', align: 'l', class: 'wrap', value: (r) => r.data.reason || '', render: (r) => cell(r.data.reason, { width: '220px', label: `motivo de ${r.name}`, save: (v) => save(r, { data: { reason: v } }).then((a) => a.data.reason) }) },
      { key: 'ads', label: 'Anúncios lidos', render: (r) => int(r.ads), title: 'Anúncios que a leitura da Meta encontrou apontando para este domínio.' },
      { key: 'rejected', label: 'Rejeitados', render: (r) => h('span', { class: r.rejected ? 'neg' : 'muted' }, int(r.rejected)) },
      { key: 'active', label: 'Ativos agora', render: (r) => (r.active ? badge(`${int(r.active)} em ${int(r.active_campaigns)} campanha(s)`, 'bad') : h('span', { class: 'muted' }, '0')), title: 'Anúncios ativos na Meta que ainda apontam para este domínio.' },
      { key: 'note', label: 'Observações', align: 'l', class: 'wrap', sortable: false, render: (r) => cell(r.note, { width: '200px', label: `observações de ${r.name}`, save: (v) => save(r, { note: v }).then((a) => a.note) }) },
      { key: 'out', label: '', sortable: false, render: (r) => h('button', { class: 'btn sm ghost', title: 'O domínio sai da blacklist e continua na planilha de domínios da Organização', onclick: async () => {
        if (!(await confirmDialog('Tirar da blacklist', `${r.name} deixa de constar como bloqueado. O motivo e a data ficam guardados na planilha de domínios da Organização.`, 'Tirar da blacklist'))) return;
        try { await api.post('/api/domains/unblock', { id: r.id }); toast(`${r.name} saiu da blacklist.`); refresh(); } catch (e) { toast(e.message, { error: true }); } } }, 'Tirar') },
    ] })));
  root.append(h('div', { class: 'small muted' }, 'Anúncios lidos, rejeitados e ativos vêm da leitura de anúncios da Meta (a mesma da aba Rejeições). A Meta não informa que um domínio foi marcado: quem decide o que entra aqui é você. Os mesmos domínios aparecem na planilha Domínios da ', h('a', { href: '#/organizacao' }, 'Organização'), ', com a situação "Bloqueado".'));
}

// NewsBreak: anúncios rejeitados, em análise ou com aviso, lidos da API do NewsBreak junto com o gasto (a cada 5 minutos).
const NB_AUDIT = { REJECTED: ['Rejeitado', 'bad'], PENDING: ['Em análise', 'info'], APPROVED: ['Aprovado', 'good'] };
function renderNewsbreak(root, nb, refresh) {
  if (nb.error) { root.append(card('NewsBreak', {}, h('p', { class: 'neg' }, nb.error))); return; }
  const t = nb.totals || {};
  root.append(card('Anúncios do NewsBreak', { sub: `Lido do NewsBreak ${when(nb.read_at)}${nb.errors && nb.errors.length ? ` · ${nb.errors.length} conta(s) com erro` : ''}` },
    h('div', { class: 'kpis' },
      tile({ label: 'Anúncios rejeitados', value: int(t.rejected), hint: 'Anúncios com a revisão "Rejeitado" no NewsBreak (inclui os desligados).' }),
      tile({ label: 'Anúncios entregando', value: int(t.active), hint: 'Anúncios ligados e com a situação "Ativo" no NewsBreak.' }),
      tile({ label: 'Anúncios lidos', value: int(t.ads), hint: 'Todos os anúncios das contas do NewsBreak, menos os excluídos.' }),
      tile({ label: 'Campanhas ligadas sem anúncio aprovado', value: int(t.campaigns_rejected), hint: 'Campanha ligada no NewsBreak com todos os anúncios ligados rejeitados. No Gerenciador ela aparece como "Anúncios rejeitados".' })),
    h('p', { class: 'small muted' }, 'O NewsBreak informa o motivo da rejeição em texto. Nada aqui altera anúncio ou campanha.')));
  root.append(card('Rejeitados, em análise ou com aviso', { flush: true }, dataTable({
    rows: nb.ads || [], sort: { key: 'rejected_at', dir: 'desc' }, emptyText: 'Nenhum anúncio rejeitado, em análise ou com aviso no NewsBreak.',
    columns: [
      { key: 'name', label: 'Anúncio', align: 'l', class: 'name', render: (r) => h('span', { title: r.campaign }, r.name || r.id, h('span', { class: 'sub' }, `${r.campaign}${r.campaign_on ? '' : ' · campanha desligada'}`)) },
      { key: 'audit_status', label: 'Revisão', align: 'l', render: (r) => h('span', null, badge(...(NB_AUDIT[r.audit_status] || [r.online_status === 'WARNING' ? 'Com aviso' : r.audit_status || '—', 'warn'])), r.status === 'OFF' ? h('div', { class: 'small muted' }, 'desligado') : null) },
      { key: 'reason', label: 'Motivo do NewsBreak', align: 'l', render: (r) => (r.reason ? h('span', { class: 'small', style: { whiteSpace: 'normal', display: 'block', maxWidth: '520px' } }, r.reason) : h('span', { class: 'muted' }, 'sem texto')) },
      { key: 'domain', label: 'Domínio', align: 'l', render: (r) => r.domain || '—' },
      { key: 'rejected_at', label: 'Visto rejeitado', align: 'l', render: (r) => when(r.rejected_at) },
    ] })));
  root.append(card('Por domínio do anúncio · NewsBreak', { flush: true, sub: 'link de destino do criativo' }, dataTable({
    rows: nb.domains || [], sort: { key: 'ads', dir: 'desc' }, emptyText: 'Nenhum anúncio lido.',
    columns: [
      { key: 'domain', label: 'Domínio', align: 'l', class: 'name', render: (r) => h('span', null, r.domain, r.blocked ? h('span', null, ' ', badge('Na blacklist', 'bad')) : null) },
      { key: 'ads', label: 'Anúncios', render: (r) => int(r.ads) },
      { key: 'rejected', label: 'Rejeitados', render: (r) => h('span', { class: r.rejected ? 'neg' : 'muted' }, int(r.rejected)) },
      { key: 'active', label: 'Entregando', render: (r) => h('span', { class: r.active ? (r.blocked ? 'neg' : 'pos') : 'muted' }, int(r.active)) },
      { key: 'block', label: '', sortable: false, render: (r) => (r.blocked ? null : h('button', { class: 'btn sm ghost', title: 'Marca este domínio como bloqueado: não usar mais', onclick: () => blockDialog(r.domain, refresh) }, 'Pôr na blacklist')) },
    ] })));
}
