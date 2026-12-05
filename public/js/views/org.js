// Organização: as planilhas da contingência (contas, cartões, BMs, perfis, páginas e domínios).
// O cartão e a BM dona de cada conta vêm da Meta (só leitura). O resto você preenche aqui, clicando na célula.
// Nada desta tela renomeia, pausa ou altera conta, cartão, BM ou campanha na Meta nem no DirectAds.
import { api } from '../api.js';
import { h, card, dataTable, badge, toast, tabs, modal, confirmDialog, icon, field, downloadLink } from '../ui.js';
import { money, int, ago, dateBr } from '../format.js';
import { cell, choice } from '../sheet.js';

let tab = 'accounts';
let scopeView = 'operation';
let statusView = 'all';
let query = '';
const sorts = {};

const STATUS_KIND = { active: 'good', disabled: 'bad', payment: 'warn', unknown: '' };
const SOURCE = { meta: 'lido da Meta', manual: 'informado por você', last_seen: 'último visto na Meta' };

const chips = (list) => (list.length ? h('div', { class: 'sheet-chips' }, list.map((a) => h('span', { class: `badge ${STATUS_KIND[a.status_group] || ''}`, title: a.source ? SOURCE[a.source] : null }, a.name))) : h('span', { class: 'muted' }, 'nenhuma'));
const sub = (text) => h('span', { class: 'sub' }, text);
const matches = (row, fields) => !query || fields.some((v) => String(v || '').toLowerCase().includes(query));

export async function render(root, { refresh }) {
  const d = await api.get('/api/org');
  const s = d.summary;
  const tile = (label, value, foot) => h('div', { class: 'tile' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'foot' }, foot));
  root.append(h('div', { class: 'kpis' },
    tile('Contas em operação', int(s.operation), `${int(s.active)} ativas · ${int(s.disabled)} desabilitadas · ${int(s.payment)} com pagamento pendente${s.unknown ? ` · ${int(s.unknown)} sem confirmação` : ''}`),
    tile('Código novo (CA01…)', `${int(s.coded)} de ${int(s.operation)}`, `${int(s.renamed)} já com o nome trocado · ${int(d.numbering.plan.length)} aguardando número`),
    tile('Cartões', int(s.cards), s.without_card ? badge(`${int(s.without_card)} conta(s) ativa(s) sem cartão identificado`, 'warn') : 'toda conta ativa com cartão identificado'),
    tile('BM principal', s.main_bm || 'Não definida', s.main_bm ? `${int(s.shared_main)} de ${int(s.operation)} contas marcadas como compartilhadas` : 'marque o papel "Principal" na planilha de BMs')));

  const sheetTabs = [['accounts', `Contas (${int(d.accounts.length)})`], ['cards', `Cartões (${int(d.cards.length)})`], ['bms', `BMs (${int(d.bms.length)})`], ['profiles', `Perfis (${int(d.profiles.length)})`], ['pages', `Páginas (${int(d.pages.length)})`], ['domains', `Domínios (${int(d.domains.length)})`]];
  root.append(tabs(sheetTabs.map(([id, label]) => ({ id, label })), tab, (id) => { if (tab !== id) { tab = id; query = ''; refresh(); } }));

  const search = h('input', { type: 'search', placeholder: 'Buscar na planilha', value: query, 'aria-label': 'Buscar na planilha', style: { flex: '1 1 200px', maxWidth: '320px' },
    onkeydown: (e) => { if (e.key === 'Enter') { query = search.value.trim().toLowerCase(); refresh(); } }, onsearch: () => { query = search.value.trim().toLowerCase(); refresh(); } });
  const exportBtn = downloadLink(`/api/org/export?sheet=${tab}`, 'Exportar planilha (CSV)');
  const sort = (key, dflt) => (sorts[key] = sorts[key] || dflt);

  // ---- contas ----
  if (tab === 'accounts') {
    const cardOptions = d.cards.map((c) => ({ value: c.id, label: c.label }));
    const suggest = new Map(d.numbering.plan.map((p) => [p.key, p.code]));
    const patch = (a, body) => api.post('/api/org/account', { key: a.key, patch: body }).then((r) => { Object.assign(a, r.account); return r.account; });
    const rows = d.accounts.filter((a) => (scopeView === 'all' || (scopeView === 'historical') === (a.scope === 'historical')) && (statusView === 'all' || a.status_group === statusView)
      && matches(a, [a.name, a.code, a.account_id, a.note, a.supplier, a.card && a.card.label, a.bm && a.bm.name, a.stage]));
    const number = h('button', { class: 'btn sm primary', disabled: !d.numbering.plan.length, title: 'Dá o próximo número livre às contas em operação que ainda não têm código. Contas desabilitadas ficam de fora.',
      onclick: async () => {
        const list = d.numbering.plan.map((p) => `${p.code} ← ${p.name}`).join('\n');
        const ok = await modal({ title: 'Numerar as contas', body: h('div', null, h('p', { style: { marginTop: 0 } }, `${d.numbering.plan.length} conta(s) em operação recebem código. Os códigos já dados continuam iguais. É só o plano de nomes no painel: nada é renomeado no DirectAds nem na Meta.`), h('pre', { class: 'sheet-plan' }, list),
          d.numbering.taken.length ? h('p', { class: 'small muted', style: { marginBottom: 0 } }, `Códigos já em uso, que o plano pula: ${d.numbering.taken.map((t) => (t.by === 'nome' ? `${t.code} (nome de uma conta${t.historical ? ' histórica' : ''})` : `${t.code} (${t.name})`)).join(', ')}.`) : null),
          actions: [{ label: 'Cancelar', value: false, class: 'ghost' }, { label: 'Numerar', value: true, class: 'primary' }] });
        if (!ok) return;
        try { const r = await api.post('/api/org/numbering', {}); toast(`${r.applied} conta(s) numerada(s).`); refresh(); } catch (e) { toast(e.message, { error: true }); }
      } }, d.numbering.plan.length ? `Numerar ${d.numbering.plan.length} conta(s)` : 'Contas numeradas');
    const sync = h('button', { class: 'btn sm', disabled: !d.funding.configured || d.funding.running, title: 'Lê de novo na Meta o cartão e a BM dona de cada conta', onclick: async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = 'Lendo…';
      try { const r = await api.post('/api/org/sync', {}); toast(r.message || 'Leitura concluída.'); refresh(); } catch (err) { toast(err.message, { error: true }); b.disabled = false; b.textContent = 'Ler cartões na Meta'; }
    } }, 'Ler cartões na Meta');
    root.append(h('div', { class: 'toolbar sheet-tools' },
      h('select', { 'aria-label': 'Organização das contas', onchange: (e) => { scopeView = e.target.value; refresh(); } }, [['operation', `Em operação (${int(s.operation)})`], ['historical', `Históricas (${int(s.historical)})`], ['all', `Todas (${int(s.accounts)})`]].map(([v, l]) => h('option', { value: v, selected: v === scopeView }, l))),
      h('select', { 'aria-label': 'Situação na Meta', onchange: (e) => { statusView = e.target.value; refresh(); } }, [['all', 'Todas as situações'], ['active', 'Ativas'], ['disabled', 'Desabilitadas'], ['payment', 'Pagamento pendente'], ['unknown', 'Sem confirmação']].map(([v, l]) => h('option', { value: v, selected: v === statusView }, l))),
      search, h('span', { class: 'spacer' }), number, sync, exportBtn));
    root.append(card('Planilha de contas', { flush: true, sub: `clique numa célula para preencher · cartão e BM lidos da Meta ${d.funding.last_sync ? ago(d.funding.last_sync.at) : '(ainda não lidos)'}` }, dataTable({
      rows, sort: sort('accounts', { key: 'code', dir: 'asc' }), sticky: true, maxHeight: '70vh', emptyText: 'Nenhuma conta neste filtro.',
      columns: [
        { key: 'name', label: 'Conta', align: 'l', class: 'name', pin: true, render: (a) => h('span', { title: a.account_id || '' }, a.name, a.scope === 'historical' ? h('span', null, ' ', badge('Histórica')) : null, sub(a.account_id ? `ID ${a.account_id}` : 'sem ID da Meta')) },
        { key: 'code', label: 'Código novo', align: 'l', value: (a) => a.code || (a.named ? a.name : ''), title: 'O nome que a conta passa a ter (CA01, CA02…). O apelido se troca no DirectAds; aqui fica o plano.',
          render: (a) => (a.named ? h('span', null, badge('Já renomeada', 'good'))
            : h('div', null, cell(a.code, { save: (v) => patch(a, { code: v }).then((r) => r.code), placeholder: suggest.get(a.key) ? `sugestão ${suggest.get(a.key)}` : 'CA…', width: '96px', label: `código de ${a.name}` }), a.code ? sub('falta trocar o apelido') : null)) },
        { key: 'status', label: 'Situação na Meta', align: 'l', class: 'wrap', value: (a) => ({ disabled: 3, payment: 2, unknown: 1, active: 0 }[a.status_group]),
          render: (a) => h('div', { style: { minWidth: '170px', maxWidth: '250px' } }, badge(a.status_label, STATUS_KIND[a.status_group]), a.reason_label ? sub(a.reason_label) : null,
            a.status_group !== 'active' && a.status_since ? sub(`observado em ${dateBr(a.status_since)}`) : null, !a.status_confirmed && a.status !== null ? sub('última leitura, sem confirmação agora') : null) },
        { key: 'stage', label: 'Fase', align: 'l', render: (a) => choice(a.stage, d.stages, (v) => patch(a, { stage: v }), { label: `fase de ${a.name}` }), title: 'Controle seu: aquecendo, rodando, reserva, em recurso ou descartada.' },
        { key: 'card', label: 'Cartão', align: 'l', class: 'wrap', value: (a) => (a.card ? a.card.label : ''), title: 'A Meta informa o cartão das contas ativas. Onde ela não informa, escolha o cartão na lista.',
          render: (a) => h('div', { style: { minWidth: '180px' } }, a.card ? h('b', null, a.card.label) : a.status_group === 'active' ? badge('Não identificado', 'warn') : h('span', { class: 'muted' }, 'não informado'),
            a.card ? sub(a.card.source === 'last_seen' && a.card.seen_at ? `último visto na Meta em ${dateBr(a.card.seen_at)}` : SOURCE[a.card.source]) : null,
            !(a.card && a.card.source === 'meta') ? choice(a.card_manual_id, cardOptions, (v) => patch(a, { card_id: v === '' ? null : Number(v) }).then(() => refresh()), { empty: 'Informar cartão…', label: `cartão de ${a.name}`, width: '160px' }) : null) },
        { key: 'bm', label: 'BM dona', align: 'l', class: 'wrap', value: (a) => (a.bm ? a.bm.name : ''), render: (a) => (a.bm ? h('span', null, a.bm.name, a.bm.external_id ? sub(`ID ${a.bm.external_id}`) : null) : h('span', { class: 'muted' }, 'não informada')) },
        { key: 'shared_main', label: 'Na BM principal', align: 'l', value: (a) => (a.shared_main ? 1 : 0), title: 'Marque quando a conta já estiver compartilhada com a BM principal.',
          render: (a) => h('input', { type: 'checkbox', checked: a.shared_main, 'aria-label': `${a.name} compartilhada com a BM principal`, onchange: async (e) => { try { await patch(a, { shared_main: e.target.checked }); } catch (err) { toast(err.message, { error: true }); e.target.checked = !e.target.checked; } } }) },
        { key: 'limit', label: 'Limite diário', render: (a) => (a.limit ? money(a.limit, a.currency, 0) : '—'), title: 'Informado em Contas de anúncio.' },
        { key: 'spend_today', label: 'Gasto hoje', value: (a) => a.spend.today, render: (a) => money(a.spend.today, a.currency) },
        { key: 'spend_7d', label: '7 dias', value: (a) => a.spend.d7, render: (a) => money(a.spend.d7, a.currency, 0) },
        { key: 'spend_30d', label: '30 dias', value: (a) => a.spend.d30, render: (a) => money(a.spend.d30, a.currency, 0) },
        { key: 'amount_spent', label: 'Gasto total', render: (a) => money(a.amount_spent, a.currency, 0) },
        { key: 'balance', label: 'A faturar', render: (a) => money(a.balance, a.currency), title: 'Saldo devedor da conta na Meta, lido pelo DirectAds.' },
        { key: 'created', label: 'Criada em', align: 'l', render: (a) => (a.created ? dateBr(a.created) : '—') },
        { key: 'supplier', label: 'Fornecedor', align: 'l', render: (a) => cell(a.supplier, { save: (v) => patch(a, { supplier: v }).then((r) => r.supplier), label: `fornecedor de ${a.name}` }) },
        { key: 'acquired_at', label: 'Comprada em', align: 'l', render: (a) => cell(a.acquired_at, { type: 'date', display: dateBr, save: (v) => patch(a, { acquired_at: v }).then((r) => r.acquired_at), label: `data de compra de ${a.name}` }) },
        { key: 'cost', label: 'Custo', value: (a) => a.cost, render: (a) => cell(a.cost, { type: 'number', display: (v) => money(Number(v), 'USD'), save: (v) => patch(a, { cost: v }).then((r) => r.cost), width: '90px', label: `custo de ${a.name}` }) },
        { key: 'note', label: 'Observações', align: 'l', class: 'wrap', sortable: false, render: (a) => cell(a.note, { save: (v) => patch(a, { note: v }).then((r) => r.note), width: '220px', label: `observações de ${a.name}` }) },
      ],
    })));
    root.append(h('div', { class: 'small muted' }, 'Situação: última consulta oficial da Meta. Cartão: a Meta só informa bandeira e final, e só nas contas ativas; nas demais fica o último visto ou o que você marcar. "Na BM principal" e fase são marcações suas. Para tirar uma conta das listas do dia a dia, mova-a para históricas em ', h('a', { href: '#/contas' }, 'Contas de anúncio'), '.'));
    return;
  }

  // ---- cadastros (cartões, BMs, perfis, páginas, domínios) ----
  const kind = { cards: 'card', bms: 'bm', profiles: 'profile', pages: 'page', domains: 'domain' }[tab];
  const def = d.kinds[kind];
  const saveRow = (r, body) => api.post('/api/org/asset', { kind, row: { id: r.id, ...body } }).then((x) => { Object.assign(r, { ...x.asset, data: x.asset.data }); return x.asset; });
  const fromMeta = (r) => r.origin === 'meta';
  const add = h('button', { class: 'btn sm primary', onclick: async () => {
    const f = {}; const inp = (key, attrs = {}) => h('input', { type: 'text', ...attrs, oninput: (e) => { f[key] = e.target.value; } });
    const body = kind === 'card'
      ? h('div', { class: 'grid cols-2' }, field('Bandeira', inp('brand', { placeholder: 'VISA' })), field('Final (4 últimos dígitos)', inp('last4', { placeholder: '1234', maxLength: 4, inputMode: 'numeric' })), field('Apelido', inp('name', { placeholder: 'Etherfi 1' })), field('Banco / emissor', inp('issuer', { placeholder: 'Etherfi' })),
        h('p', { class: 'small muted', style: { gridColumn: '1 / -1', margin: 0 } }, 'Só a bandeira e o final. O número completo, a validade e o código nunca entram aqui.'))
      : h('div', { class: 'grid cols-2' }, field(def.name, inp('name', { placeholder: kind === 'domain' ? 'exemplo.com' : '' })), field(def.id_label, inp('external_id')));
    const ok = await modal({ title: `Adicionar ${def.one}`, body, actions: [{ label: 'Cancelar', value: false, class: 'ghost' }, { label: 'Adicionar', class: 'primary', onclick: async () => {
      try { await api.post('/api/org/asset', { kind, row: kind === 'card' ? { name: f.name, status: 'Ativo', data: { brand: f.brand, last4: f.last4, issuer: f.issuer } } : { name: f.name, external_id: f.external_id } }); return true; }
      catch (e) { toast(e.message, { error: true }); return false; }
    } }] });
    if (ok) { toast(`${def.one[0].toUpperCase()}${def.one.slice(1)} adicionad${['página', 'BM'].includes(def.one) ? 'a' : 'o'}.`); refresh(); }
  } }, icon('plus', 14), `Adicionar ${def.one}`);
  root.append(h('div', { class: 'toolbar sheet-tools' }, search, h('span', { class: 'spacer' }), add, exportBtn));

  const remove = (r) => h('button', { class: 'btn sm ghost icon-only', title: 'Apagar esta linha', 'aria-label': `Apagar ${r.name || r.external_id}`, onclick: async () => {
    if (!(await confirmDialog('Apagar linha', `${r.label || r.name || r.external_id} sai da planilha.${fromMeta(r) ? ' Se a Meta continuar informando, volta na próxima leitura.' : ''} Nada muda na Meta.`, 'Apagar', true))) return;
    try { await api.post('/api/org/asset/delete', { id: r.id }); toast('Linha apagada.'); refresh(); } catch (e) { toast(e.message, { error: true }); }
  } }, icon('trash', 14));
  const dataCell = (r, f) => (f.type === 'select'
    ? choice(r.data[f.key], f.options, (v) => saveRow(r, { data: { [f.key]: v } }), { label: f.label })
    : cell(r.data[f.key], { type: f.type === 'number' || f.type === 'day' ? 'number' : f.type === 'date' ? 'date' : 'text', width: f.type === 'text' ? '130px' : '90px', label: f.label,
      display: f.type === 'date' ? dateBr : f.type === 'number' ? (v) => money(Number(v), 'USD', 0) : null, save: (v) => saveRow(r, { data: { [f.key]: v } }).then((a) => a.data[f.key]) }));
  const fieldCol = (f) => ({ key: `d_${f.key}`, label: f.label, align: f.type === 'number' || f.type === 'day' ? null : 'l', value: (r) => r.data[f.key], render: (r) => dataCell(r, f) });
  const statusCol = { key: 'status', label: 'Situação', align: 'l', render: (r) => choice(r.status, def.statuses, (v) => saveRow(r, { status: v }), { label: 'situação' }) };
  const noteCol = { key: 'note', label: 'Observações', align: 'l', class: 'wrap', sortable: false, render: (r) => cell(r.note, { save: (v) => saveRow(r, { note: v }).then((a) => a.note), width: '220px', label: 'observações' }) };
  const delCol = { key: 'del', label: '', sortable: false, render: remove };
  const nameCell = (r, placeholder) => cell(r.name, { save: (v) => saveRow(r, { name: v }).then((a) => a.name), placeholder, width: '140px', label: def.name.toLowerCase() });
  const fields = Object.fromEntries(def.fields.map((f) => [f.key, f]));
  let columns; let rows; let title; let foot;

  if (kind === 'card') {
    rows = d.cards.filter((c) => matches(c, [c.name, c.label, c.data.issuer, c.data.holder, c.note, ...c.accounts.map((a) => a.name)]));
    title = 'Planilha de cartões';
    columns = [
      { key: 'label', label: 'Cartão', align: 'l', class: 'name', pin: true, value: (c) => `${c.data.brand || ''} ${c.data.last4 || ''}`, render: (c) => h('span', null, [c.data.brand, c.data.last4 ? `*${c.data.last4}` : ''].filter(Boolean).join(' ') || '(sem final)', sub(fromMeta(c) ? 'lido da Meta' : 'cadastrado por você')) },
      { key: 'name', label: 'Apelido', align: 'l', render: (c) => nameCell(c, 'dar apelido') },
      fieldCol(fields.issuer), fieldCol(fields.holder), statusCol,
      { key: 'accounts', label: 'Contas em que está', align: 'l', class: 'wrap', value: (c) => c.accounts.length, render: (c) => h('div', { style: { minWidth: '200px', maxWidth: '360px' } }, chips(c.accounts)) },
      { key: 'active', label: 'Ativas', render: (c) => int(c.active) }, { key: 'blocked', label: 'Bloqueadas', render: (c) => (c.blocked ? h('span', { class: 'neg' }, int(c.blocked)) : '0'), title: 'Contas desabilitadas ou com pagamento pendente em que este cartão está ou estava.' },
      { key: 'spend_today', label: 'Gasto hoje', render: (c) => money(c.spend_today, 'USD') }, { key: 'spend_7d', label: '7 dias', render: (c) => money(c.spend_7d, 'USD', 0) }, { key: 'spend_30d', label: '30 dias', render: (c) => money(c.spend_30d, 'USD', 0) },
      fieldCol(fields.limit), fieldCol(fields.due_day), noteCol, delCol];
    foot = 'O gasto é o das contas em que o cartão está, no fuso de cada conta; não é a fatura do cartão. Cores das contas: verde ativa, vermelho desabilitada, amarelo com pagamento pendente. Só bandeira e final ficam guardados.';
  } else if (kind === 'bm') {
    rows = d.bms.filter((b) => matches(b, [b.name, b.external_id, b.data.role, b.data.supplier, b.note, ...b.accounts.map((a) => a.name)]));
    title = 'Planilha de BMs';
    columns = [
      { key: 'name', label: 'BM', align: 'l', class: 'name', pin: true, render: (b) => h('div', null, nameCell(b, 'nome da BM'), sub(b.external_id ? `ID ${b.external_id}` : 'sem ID')) },
      fieldCol(fields.role), statusCol,
      { key: 'accounts', label: 'Contas', align: 'l', class: 'wrap', value: (b) => b.total, render: (b) => h('div', { style: { minWidth: '200px', maxWidth: '360px' } }, chips(b.accounts)) },
      { key: 'active', label: 'Ativas', render: (b) => int(b.active) }, { key: 'disabled', label: 'Desabilitadas', render: (b) => (b.disabled ? h('span', { class: 'neg' }, int(b.disabled)) : '0') },
      { key: 'spend_30d', label: 'Gasto 30 dias', render: (b) => money(b.spend_30d, 'USD', 0) },
      fieldCol(fields.supplier), fieldCol(fields.acquired_at), fieldCol(fields.cost), noteCol, delCol];
    foot = 'A BM dona de cada conta vem da Meta. A BM principal (a que recebe as contas compartilhadas) você adiciona e marca com o papel "Principal". A situação da BM é marcação sua: a Meta não informa restrição de BM por aqui.';
  } else {
    rows = d[tab].filter((r) => matches(r, [r.name, r.external_id, r.note, ...Object.values(r.data)]));
    title = `Planilha de ${def.label.toLowerCase()}`;
    columns = [
      { key: 'name', label: def.name, align: 'l', class: 'name', pin: true, render: (r) => nameCell(r, def.name.toLowerCase()) },
      { key: 'external_id', label: def.id_label, align: 'l', render: (r) => cell(r.external_id, { save: (v) => saveRow(r, { external_id: v }).then((a) => a.external_id), label: def.id_label.toLowerCase() }) },
      statusCol, ...def.fields.map(fieldCol),
      ...(kind === 'domain' ? [{ key: 'ads', label: 'Anúncios', render: (r) => int(r.ads), title: 'Anúncios lidos na Meta que apontam para este domínio.' }, { key: 'rejected', label: 'Rejeitados', render: (r) => (r.rejected ? h('span', { class: 'neg' }, int(r.rejected)) : '0') }] : []),
      noteCol, delCol];
    foot = kind === 'domain' ? 'Anúncios e rejeitados vêm da leitura de anúncios da Meta (tela Rejeições), quando o domínio do anúncio é legível. A Meta não avisa pela API que um domínio foi marcado: a situação é marcação sua.' : 'Cadastro seu, guardado só no painel.';
  }
  root.append(card(title, { flush: true, sub: 'clique numa célula para preencher' }, dataTable({ rows, columns, sort: sort(tab, { key: columns[0].key, dir: 'asc' }), sticky: true, maxHeight: '70vh',
    emptyText: query ? 'Nada encontrado nesta busca.' : `Nenhum${['página', 'BM'].includes(def.one) ? 'a' : ''} ${def.one} cadastrad${['página', 'BM'].includes(def.one) ? 'a' : 'o'} ainda.` })));
  root.append(h('div', { class: 'small muted' }, foot));
}
