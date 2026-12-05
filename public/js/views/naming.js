// Nomes: o padrão combinado e o gerador de nomes de um lançamento. Não há conferência: o nome que o usuário dá fica como está.
// As regras ficam no servidor (server/naming.js); esta tela só mostra. Nada aqui renomeia campanha ou conta.
import { api } from '../api.js';
import { h, card, toast, icon } from '../ui.js';
import { dateBr } from '../format.js';
import { store } from '../app.js';

const copyText = async (text, what = 'Copiado.') => { try { await navigator.clipboard.writeText(text); toast(what); } catch { toast('Não consegui copiar; selecione e copie manualmente.', { error: true }); } };
const copyBtn = (text, label = 'Copiar') => h('button', { type: 'button', class: 'btn sm', onclick: () => copyText(text) }, icon('check', 13), label);
const todayTag = () => { const d = new Date(); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`; };

export async function render(root) {
  const d = await api.get('/api/naming');
  const v = d.vocabulary;

  // ---- o padrão ----
  const SPEC = [['Conta', d.spec.conta], ['Campanha', d.spec.campanha], ['Conjunto', d.spec.conjunto], ['Anúncio', d.spec.anuncio], ['Criativo', d.spec.criativo]];
  root.append(card('Padrão de nomes', { sub: `vale para campanhas criadas a partir de ${dateBr(d.since)} · as anteriores continuam como estão` },
    h('div', { class: 'naming-spec' }, SPEC.map(([what, x]) => h('div', { class: 'naming-spec-row' }, h('b', null, what), h('code', null, x.formato), h('code', { title: 'Exemplo' }, x.exemplo), h('span', { class: 'small muted' }, x.regra)))),
    h('p', { class: 'small muted', style: { margin: '12px 0 0' } }, 'O nome guarda o que você decide no lançamento. O que não cabe nele fica nas planilhas: ', h('a', { href: '#/criativos' }, 'biblioteca de criativos'), ' (ângulo, gancho, formato, editor) e ', h('a', { href: '#/organizacao' }, 'Organização'), ' (cartão, BM e situação de cada conta).')));

  // ---- gerador ----
  const saved = store.get('naming.form2', {});
  const accounts = d.accounts.list.map((a) => ({ value: a.ok ? a.name : a.suggestion || '', label: a.ok ? a.name : a.suggestion ? `${a.suggestion} · hoje "${a.name}"` : '' })).filter((a) => a.value)
    .sort((a, b) => a.value.localeCompare(b.value, 'pt-BR', { numeric: true }));
  const products = v.products; const opt = (o) => Object.entries(o).map(([value, label]) => ({ value, label: `${value} · ${label}` }));
  const f = {
    product: saved.product && products.some((p) => p.name === saved.product) ? saved.product : (products[0] || {}).name || '', product_other: '',
    geo: saved.geo || 'USA', adsets: saved.adsets || '10', ads: saved.ads || '3', strategy: v.strategies.includes(saved.strategy) ? saved.strategy : 'BIDCAP', bid: saved.bid || '180',
    phase: v.phases[saved.phase] ? saved.phase : 'TESTE', page: saved.page && v.pages.includes(saved.page) ? saved.page : v.pages[0] || '__other', page_other: saved.page && !v.pages.includes(saved.page) ? saved.page : '',
    creative_type: v.types[saved.creative_type] ? saved.creative_type : 'IMG', creative_numbers: saved.creative_numbers || '1, 3, 5', version: saved.version || '1', hook: saved.hook || '',
    audience: saved.audience || 'BROAD', gender: v.genders[saved.gender] ? saved.gender : 'T', age: saved.age || '18+', placement: v.placements[saved.placement] ? saved.placement : 'AUTO',
    date: todayTag(), account: accounts.some((a) => a.value === saved.account) ? saved.account : (accounts[0] || {}).value || '', account_other: '',
  };
  const out = h('div', { class: 'naming-out', 'aria-live': 'polite' });
  let timer = null; let seq = 0;
  const pick = (key) => (f[key] === '__other' ? f[`${key}_other`] : f[key]);
  const build = async () => {
    const mine = ++seq;
    const body = { product: pick('product'), geo: f.geo, adsets: f.adsets, ads: f.ads, strategy: f.strategy, bid: f.bid, phase: f.phase, page: pick('page'), creative_type: f.creative_type,
      creative_numbers: f.creative_numbers, version: Number(f.version), hook: f.hook, audience: f.audience, gender: f.gender, age: f.age, placement: f.placement, date: f.date, account: pick('account') };
    store.set('naming.form2', { ...body, product: f.product === '__other' ? '' : f.product, account: f.account === '__other' ? '' : f.account, version: f.version });
    let r; try { r = await api.post('/api/naming/build', body); } catch (e) { r = { ok: false, issues: [e.message] }; }
    if (mine !== seq) return;
    if (!r.ok) { out.replaceChildren(h('div', { class: 'note warn' }, h('b', null, 'Falta acertar: '), h('ul', { class: 'naming-issues' }, r.issues.map((x) => h('li', null, x))))); return; }
    const block = (title, text, hint, label) => h('div', { class: 'naming-block' },
      h('div', { class: 'row' }, h('h3', null, title), hint ? h('span', { class: 'small muted' }, hint) : null, h('span', { class: 'spacer' }), copyBtn(text, label)),
      h('code', { class: 'block' }, text));
    out.replaceChildren(
      block('Campanha', r.campaign),
      block('Modelo para o DirectAds', r.directads_template, 'para o preset de nomes: a conta vira o apelido de cada conta'),
      block(`Conjuntos (${r.adsets.length})`, r.adsets.join('\n'), r.adsets_note, 'Copiar todos'),
      block(`Anúncios e criativos (${r.ads.length})`, r.ads.join('\n'), 'o anúncio leva o mesmo nome do arquivo do criativo', 'Copiar todos'));
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(build, 180); };
  const field = (label, el, hint) => h('label', { class: 'field' }, label, el, hint ? h('span', { class: 'hint' }, hint) : null);
  const text = (key, attrs = {}) => h('input', { type: 'text', value: f[key], ...attrs, oninput: (e) => { f[key] = e.target.value; later(); } });
  const bidField = h('label', { class: 'field', hidden: !v.with_bid.includes(f.strategy) }, 'Lance inicial (US$)', text('bid', { inputMode: 'numeric', placeholder: '180' }), h('span', { class: 'hint' }, 'entra no nome: BIDCAP180'));
  const select = (key, options, other, onpick) => {
    const extra = h('input', { type: 'text', hidden: f[key] !== '__other', placeholder: other, value: f[`${key}_other`], style: { marginTop: '6px' }, oninput: (e) => { f[`${key}_other`] = e.target.value; later(); } });
    const el = h('select', { onchange: (e) => { f[key] = e.target.value; extra.hidden = f[key] !== '__other'; if (!extra.hidden) extra.focus(); if (onpick) onpick(); later(); } },
      options.map((o) => h('option', { value: o.value, selected: o.value === f[key] }, o.label)), other ? h('option', { value: '__other', selected: f[key] === '__other' }, 'Outro…') : null);
    return [el, extra];
  };
  if (!products.length) f.product = '__other';
  if (!accounts.length) f.account = '__other';
  const group = (title, ...fields) => h('div', { class: 'naming-group' }, h('h3', null, title), h('div', { class: 'grid cols-3 naming-form' }, fields));
  root.append(card('Gerador de nomes', { sub: 'preencha uma vez e copie os nomes prontos de campanha, conjuntos e anúncios' },
    group('Campanha',
      field('Produto', select('product', products.map((p) => ({ value: p.name, label: `${p.name} · criativos ${p.code}` })), 'Nome do produto, uma palavra')),
      field('País', text('geo', { placeholder: 'USA ou USA+CA' })),
      field('Conta', select('account', accounts, 'Código, como CA07'), accounts.length ? 'código das contas em operação (planilha de Organização)' : 'nenhuma conta com código; digite, como CA07'),
      field('Conjuntos', text('adsets', { inputMode: 'numeric' }), 'quantidade, ou x quando variar'),
      field('Anúncios por conjunto', text('ads', { inputMode: 'numeric' }), 'quantidade, ou x'),
      field('Data do lançamento', text('date', { placeholder: 'dd/mm' })),
      field('Estratégia', select('strategy', v.strategies.map((s) => ({ value: s, label: s })), null, () => { bidField.hidden = !v.with_bid.includes(f.strategy); })[0]),
      bidField,
      field('Fase', select('phase', opt(v.phases))[0], 'teste de criativo ou estrutura, validação, ou escala'),
      field('Página', select('page', v.pages.map((p) => ({ value: p, label: p })), 'Código, como ML02'), 'código da VSL ou página para onde o anúncio leva')),
    group('Conjuntos',
      field('Público', text('audience', { placeholder: 'BROAD' }), 'sem espaço: BROAD, LAL1…'),
      field('Gênero', select('gender', opt(v.genders))[0]),
      field('Idade', text('age', { placeholder: '45+' }), 'como 45+ ou 35-64'),
      field('Posicionamento', select('placement', opt(v.placements))[0])),
    group('Criativos',
      field('Tipo de criativo', select('creative_type', opt(v.types))[0]),
      field('Números dos criativos', text('creative_numbers', { placeholder: '1, 3, 5' }), 'separados por vírgula'),
      field('Versão', text('version', { inputMode: 'numeric' }), 'sobe quando o criativo é editado'),
      field('Gancho (opcional)', text('hook', { inputMode: 'numeric', placeholder: 'vazio' }), 'número, quando só o gancho muda: vira -H2')),
    out));
  build();

  return () => clearTimeout(timer);
}
