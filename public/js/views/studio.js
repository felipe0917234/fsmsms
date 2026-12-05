// Estúdio de criativos: anúncios em imagem pelo método conceito = avatar + ângulo + formato.
//   1 Oferta e avatares   contexto colado → resumo da oferta e avatares (IA ou à mão)
//   + Mercado             anúncios dos concorrentes (biblioteca do GetHookd) e arquivo de referências que alimenta a IA
//   2 Ângulos e formatos  ângulos por avatar, escolha dos formatos, prompts revisados e geração
//   + Validados           criativos que já deram resultado: a IA lê, faz variações e usa como referência
//   + Textos              textos principais (primary text): validados, variações e textos novos no ângulo de cada criativo
//   + Transcrição         áudio ou vídeo (VSL, criativo) vira texto pela AssemblyAI; o texto vai para o contexto da oferta
//   + Livre               só o seu prompt, sem contexto nenhum
//   + IA e ajustes        instruções da IA editáveis, guia de cada formato, modelos e limite diário
//   3 Galeria             imagens geradas: aprovar, descartar, baixar, repetir, virar criativo (código PH-IMG12)
//   4 Aprendizados        desempenho dos criativos que nasceram aqui, por formato, ângulo e avatar
//   + Resultados          cada criativo com tudo o que rodou dele, ligado pela imagem da Meta (não pelo nome do anúncio)
// As imagens são feitas pela API da OpenAI com a sua chave. Nada aqui cria ou altera anúncio.
import { api } from '../api.js';
import { h, card, dataTable, badge, toast, tabs, modal, confirmDialog, icon, field } from '../ui.js';
import { money, int, roas, pct, dateBr, ago } from '../format.js';

const ui = { mk: { q: '', niche: '30', format: 'image', scores: 'top', min_days: 30, country: 'US', sort: 'popularity', page: 1, results: null, cat: '' }, product: null, tab: 'offer', avatar: 0, angles: new Set(), formats: new Set(['native', 'chalkboard', 'bold_text']), variations: 1, size: '1:1', quality: 'medium', draft: null, gal: { rating: '', format: '', angle: '' },
  res: { days: 0, product: '', all: false }, txt: { days: 30, id: 0, kinds: new Set(['reword', 'hook']), count: 1, note: '', creative: '', draft: null, all: false, wc: { creative: '', count: 3, note: '' } }, useVal: true, val: { id: 0, kinds: new Set(['copy', 'scene', 'format']), count: 1, note: '', draft: null, kind: '', up: null }, free: { prompt: '', n: 1 } };
try { ui.product = JSON.parse(localStorage.getItem('controle.studio.product') || 'null'); } catch { /* sem armazenamento */ }
const usd = (v) => money(v, 'USD');

/** Botão que fica "trabalhando" enquanto a chamada demora (as respostas da IA levam de 10 s a 1 min). */
function work(label, fn, { cls = 'btn', ico, title } = {}) {
  const b = h('button', { class: cls, title: title || null }, ico ? icon(ico, 14) : null, h('span', null, label));
  b.addEventListener('click', async () => {
    if (b.disabled) return; b.disabled = true; b.dataset.editing = '1'; const old = b.lastChild.textContent; b.lastChild.textContent = 'Trabalhando…'; b.prepend(h('span', { class: 'spin' }));
    try { await fn(); } catch (e) { toast(e.message, { error: true, ms: 9000 }); }
    b.disabled = false; delete b.dataset.editing; b.lastChild.textContent = old; const sp = b.querySelector('.spin'); if (sp) sp.remove();
  });
  return b;
}
const area = (value, rows, placeholder) => h('textarea', { rows, placeholder: placeholder || '', style: { fontFamily: 'inherit', fontSize: '13px' } }, value || '');
const text = (value, placeholder) => h('input', { type: 'text', value: value || '', placeholder: placeholder || '' });

export async function render(root, ctx) {
  const { refresh, softRefresh, navigate } = ctx;
  const d = await api.get('/api/studio', ui.product ? { product: ui.product } : {});
  const p = d.product; ui.product = p ? p.code : null;
  try { localStorage.setItem('controle.studio.product', JSON.stringify(ui.product)); } catch { /* segue */ }

  // ---- topo: produto e chave ----
  const pick = h('select', { 'aria-label': 'Produto', onchange: (e) => { ui.product = e.target.value; ui.angles.clear(); ui.draft = null; ui.avatar = 0; ui.val.id = 0; ui.val.draft = null; ui.txt.id = 0; ui.txt.draft = null; ui.txt.creative = ''; ui.txt.wc.creative = ''; refresh(); } }, d.products.map((x) => h('option', { value: x.code, selected: p && x.code === p.code }, `${x.name} (${x.code})`)));
  const newProduct = h('button', { class: 'btn sm', onclick: async () => {
    const f = { code: text('', 'PH'), name: text('', 'PrimeHoney') };
    const ok = await modal({ title: 'Novo produto', body: h('div', { class: 'grid cols-2' }, field('Nome', f.name), field('Código', f.code, '2 a 4 letras; é o começo do código dos criativos (PH-IMG12)')),
      actions: [{ label: 'Cancelar', value: false, class: 'ghost' }, { label: 'Criar', class: 'primary', onclick: async () => { try { const r = await api.post('/api/studio/product', { code: f.code.value, name: f.name.value }); ui.product = r.product.code; return true; } catch (e) { toast(e.message, { error: true }); return false; } } }] });
    if (ok) { ui.tab = 'offer'; refresh(); }
  } }, icon('plus', 14), 'Novo produto');
  root.append(h('div', { class: 'toolbar' }, d.products.length ? pick : null, newProduct, h('span', { class: 'spacer' }),
    h('span', { class: 'small muted' }, `Imagens hoje: ${int(d.config.used_today)} de ${int(d.config.daily_limit)}`)));
  if (!d.config.configured) root.append(h('div', { class: 'note warn' }, 'Falta a chave da API da OpenAI. Sem ela dá para cadastrar oferta, avatares e ângulos à mão, mas não para gerar com IA. ',
    h('a', { href: '#/config' }, 'Cadastrar em Configurações › OpenAI')));

  if (!p) {
    root.append(card('Como funciona', {}, h('div', { class: 'studio-how' },
      [['1', 'Pesquisa', 'Você cola o script da VSL, o advertorial ou suas anotações. A IA monta o resumo da oferta e de 4 a 8 avatares de cliente.'],
        ['2', 'Hipóteses', 'Cada avatar ganha ângulos (o que dizer). Cada ângulo tem um texto principal e vira prompts de imagem nos formatos que você escolher.'],
        ['3', 'Geração', 'As imagens saem pela API de imagens da OpenAI. Você aprova, descarta, pede outra versão ou ajusta o prompt.'],
        ['4', 'Teste', 'A imagem aprovada ganha um código (PH-IMG12) e uma ficha na Biblioteca de criativos. É esse o nome do anúncio.'],
        ['5', 'Aprendizado', 'O resultado de cada código volta para cá, somado por formato e por ângulo, e entra na próxima rodada de ângulos.']]
        .map(([n, t, s]) => h('div', { class: 'studio-step' }, h('b', null, n), h('div', null, h('strong', null, t), h('span', null, s))))),
    h('p', { class: 'small muted', style: { marginTop: '12px' } }, 'Um conceito é a soma de avatar, ângulo e formato. A ideia é achar o maior número possível de conceitos que funcionam, trocando uma peça de cada vez. Comece criando o produto.')));
    return undefined;
  }

  const tile = (label, value, foot) => h('div', { class: 'tile' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'foot' }, foot));
  root.append(h('div', { class: 'kpis' },
    tile('Avatares', int(d.avatars.length), 'para quem falamos'), tile('Ângulos', int(d.angles.length), 'o que dizemos'),
    tile('Imagens', int(d.counts.images), d.counts.pending ? `${int(d.counts.pending)} sendo geradas agora` : `${int(d.counts.approved)} aprovadas`),
    tile('Viraram criativo', int(d.counts.promoted), `custo das imagens até aqui: ${usd(d.counts.cost)}`)));
  root.append(tabs([{ id: 'offer', label: '1 · Oferta e avatares' }, { id: 'market', label: 'Mercado' }, { id: 'concepts', label: '2 · Ângulos e formatos' }, { id: 'validated', label: `Validados${d.validated.total ? ` (${d.validated.total})` : ''}` }, { id: 'texts', label: `Textos${d.texts.validated + d.texts.made ? ` (${d.texts.validated + d.texts.made})` : ''}` }, { id: 'free', label: 'Livre' }, { id: 'transcribe', label: 'Transcrição' },
    { id: 'gallery', label: `3 · Galeria${d.counts.pending ? ` (${d.counts.pending})` : ''}` }, { id: 'learn', label: '4 · Aprendizados' }, { id: 'results', label: 'Resultados' }, { id: 'setup', label: 'IA e ajustes' }],
    ui.tab, (id) => { if (ui.tab !== id) { ui.tab = id; refresh(); } }));

  if (ui.tab === 'offer') return renderOffer(root, d, ctx);
  if (ui.tab === 'market') return renderMarket(root, d, ctx);
  if (ui.tab === 'concepts') return renderConcepts(root, d, ctx);
  if (ui.tab === 'validated') return renderValidated(root, d, ctx);
  if (ui.tab === 'texts') return renderTexts(root, d, ctx);
  if (ui.tab === 'free') return renderFree(root, d, ctx);
  if (ui.tab === 'transcribe') return renderTranscribe(root, d, ctx);
  if (ui.tab === 'gallery') return renderGallery(root, d, { refresh, softRefresh, navigate });
  if (ui.tab === 'learn') return renderLearn(root, d);
  if (ui.tab === 'results') return renderResults(root, d, ctx);
  return renderSetup(root, d, ctx);
}

// ---- 1 · oferta e avatares ---------------------------------------------------------------------------------
function renderOffer(root, d, { refresh }) {
  const p = d.product;
  const ctxBox = area(p.context, 9, 'Cole aqui o script da VSL, o advertorial, a página de vendas, um anúncio que funciona ou as suas anotações sobre a oferta. Quanto mais contexto, melhor a pesquisa. Se só tem o vídeo, a aba Transcrição tira o texto dele.');
  ctxBox.dataset.editing = '';
  const saveCtx = () => api.post('/api/studio/product', { code: p.code, context: ctxBox.value });
  root.append(card('Contexto da oferta', { sub: 'a IA só é boa em reconhecer padrões do que já existe: ela precisa do material antes de escrever qualquer coisa' },
    ctxBox, h('div', { class: 'toolbar', style: { marginTop: '10px' } },
      h('button', { class: 'btn', onclick: async () => { try { await saveCtx(); toast('Contexto salvo.'); } catch (e) { toast(e.message, { error: true }); } } }, 'Salvar contexto'),
      work('Montar resumo e avatares com IA', async () => { await saveCtx(); const r = await api.post('/api/studio/research', { code: p.code }); toast(`Resumo da oferta atualizado e ${r.added} avatar(es) criado(s).`); refresh(); }, { cls: 'btn primary', ico: 'spark', title: 'Lê o contexto e escreve o resumo da oferta e de 4 a 8 avatares. Leva até um minuto.' }),
      h('span', { class: 'small muted' }, `${int(ctxBox.value.length)} caracteres`))));

  // resumo da oferta
  const inputs = Object.fromEntries(Object.entries(d.brief_fields).map(([k]) => [k, area(p.brief[k], k === 'language' || k === 'awareness' || k === 'guru' ? 2 : 4)]));
  root.append(card('Resumo da oferta', { sub: 'as peças que os ângulos e as imagens usam; edite à vontade', tools: h('button', { class: 'btn sm primary', onclick: async () => {
    try { await api.post('/api/studio/product', { code: p.code, brief: Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value])) }); toast('Resumo salvo.'); refresh(); } catch (e) { toast(e.message, { error: true }); } } }, 'Salvar resumo') },
  h('div', { class: 'grid cols-2' }, Object.entries(d.brief_fields).map(([k, label]) => field(label, inputs[k])))));

  // foto de referência do produto
  const fileIn = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, onchange: () => {
    const f = fileIn.files[0]; if (!f) return; if (f.size > 8 * 1024 * 1024) { toast('A foto precisa ter até 8 MB.', { error: true }); return; }
    const rd = new FileReader(); rd.onload = async () => { try { await api.post('/api/studio/product/ref', { code: p.code, image: rd.result }); toast('Foto do produto guardada.'); refresh(); } catch (e) { toast(e.message, { error: true }); } }; rd.readAsDataURL(f);
  } });
  root.append(card('Foto do produto', { sub: 'opcional · usada no formato "Produto em destaque" para o frasco sair igual ao de verdade' },
    h('div', { class: 'row', style: { gap: '14px', alignItems: 'center', flexWrap: 'wrap' } },
      p.has_ref ? h('img', { class: 'studio-ref', src: `/api/studio/product/${p.code}/ref?t=${encodeURIComponent(p.updated_at)}`, alt: 'Foto de referência do produto' }) : h('div', { class: 'studio-ref empty-ref' }, 'sem foto'),
      fileIn, h('button', { class: 'btn', onclick: () => fileIn.click() }, p.has_ref ? 'Trocar foto' : 'Enviar foto'),
      p.has_ref ? h('button', { class: 'btn ghost danger', onclick: async () => { try { await api.post('/api/studio/product/ref', { code: p.code, image: '' }); refresh(); } catch (e) { toast(e.message, { error: true }); } } }, 'Remover') : null)));

  // avatares
  const editAvatar = async (a) => {
    const f = { name: text(a ? a.name : '', 'ex.: Aposentada que cuida do marido') }; for (const k of Object.keys(d.avatar_fields)) f[k] = area(a ? a[k] : '', 2);
    const ok = await modal({ title: a ? 'Editar avatar' : 'Novo avatar', wide: true, body: h('div', { class: 'grid', style: { gap: '10px', minWidth: 0 } }, field('Nome do avatar', f.name), h('div', { class: 'grid cols-2' }, Object.entries(d.avatar_fields).map(([k, l]) => field(l, f[k])))),
      actions: [{ label: 'Cancelar', value: false, class: 'ghost' }, { label: 'Salvar', class: 'primary', onclick: async () => {
        try { await api.post('/api/studio/avatar', { id: a ? a.id : undefined, product: p.code, ...Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value])) }); return true; } catch (e) { toast(e.message, { error: true }); return false; } } }] });
    if (ok) refresh();
  };
  const avatars = d.avatars.length ? h('div', { class: 'studio-cards' }, d.avatars.map((a) => h('div', { class: 'studio-card' },
    h('header', null, h('strong', null, a.name), h('span', { class: 'spacer' }),
      h('button', { class: 'btn sm ghost icon-only', title: 'Editar', 'aria-label': `Editar ${a.name}`, onclick: () => editAvatar(a) }, icon('edit', 14)),
      h('button', { class: 'btn sm ghost icon-only', title: 'Apagar', 'aria-label': `Apagar ${a.name}`, onclick: async () => {
        if (!(await confirmDialog('Apagar avatar', `Apaga "${a.name}" e os ângulos dele.`, 'Apagar', true))) return;
        try { await api.post('/api/studio/avatar/delete', { id: a.id }); refresh(); } catch (e) { toast(e.message, { error: true }); } } }, icon('trash', 14))),
    h('dl', null, [['demographics', 'Quem é'], ['pain', 'Dor'], ['desires', 'Desejo'], ['objections', 'Objeções']].filter(([k]) => a[k]).map(([k, l]) => [h('dt', null, l), h('dd', null, a[k])])),
    h('footer', null, h('span', { class: 'small muted' }, `${int(d.angles.filter((g) => g.avatar_id === a.id).length)} ângulo(s)`),
      h('button', { class: 'btn sm', onclick: () => { ui.avatar = a.id; ui.tab = 'concepts'; refresh(); } }, 'Ver ângulos')))))
    : h('div', { class: 'empty' }, h('strong', null, 'Nenhum avatar ainda'), 'Gere pelo contexto acima ou crie um à mão.');
  root.append(card('Avatares', { sub: 'cada campanha de teste representa um avatar', tools: h('button', { class: 'btn sm', onclick: () => editAvatar(null) }, icon('plus', 14), 'Novo avatar') }, avatars));
  return undefined;
}

// ---- 2 · ângulos e formatos --------------------------------------------------------------------------------
function renderConcepts(root, d, { refresh }) {
  const p = d.product;
  if (!d.avatars.length) { root.append(card('Ângulos', {}, h('div', { class: 'empty' }, h('strong', null, 'Crie os avatares primeiro'), 'Os ângulos são escritos para um avatar de cada vez.', h('div', { style: { marginTop: '10px' } }, h('button', { class: 'btn', onclick: () => { ui.tab = 'offer'; refresh(); } }, 'Ir para Oferta e avatares'))))); return undefined; }
  if (!d.avatars.some((a) => a.id === ui.avatar)) ui.avatar = d.avatars[0].id;
  const av = d.avatars.find((a) => a.id === ui.avatar); const angles = d.angles.filter((g) => g.avatar_id === av.id);
  for (const id of [...ui.angles]) if (!d.angles.some((g) => g.id === id)) ui.angles.delete(id);

  const editAngle = async (g) => {
    const f = { name: text(g ? g.name : '', 'ex.: Descoberta do apicultor'), hook: text(g ? g.hook : '', 'primeira linha do anúncio'), headline: text(g ? g.headline : '', 'título curto'), primary_text: area(g ? g.primary_text : '', 10, 'texto principal do anúncio'), note: text(g ? g.note : '', 'por que esse ângulo') };
    const ok = await modal({ title: g ? 'Editar ângulo' : 'Novo ângulo', wide: true, body: h('div', { class: 'grid', style: { gap: '10px', minWidth: 0 } }, h('div', { class: 'grid cols-2' }, field('Nome do ângulo', f.name), field('Título', f.headline)), field('Gancho', f.hook), field('Texto principal', f.primary_text), field('Observação', f.note)),
      actions: [{ label: 'Cancelar', value: false, class: 'ghost' }, { label: 'Salvar', class: 'primary', onclick: async () => {
        try { await api.post('/api/studio/angle', { id: g ? g.id : undefined, avatar_id: av.id, ...Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value])) }); return true; } catch (e) { toast(e.message, { error: true }); return false; } } }] });
    if (ok) refresh();
  };
  const count = h('select', { 'aria-label': 'Quantos ângulos gerar' }, [5, 6, 8, 10].map((n) => h('option', { value: n, selected: n === 6 }, `${n} ângulos`)));
  root.append(h('div', { class: 'toolbar' }, h('div', { class: 'seg', role: 'group', 'aria-label': 'Avatar' }, d.avatars.map((a) => h('button', { 'aria-pressed': String(a.id === av.id), onclick: () => { ui.avatar = a.id; refresh(); } }, a.name))), h('span', { class: 'spacer' }), knowToggle(d)));

  const list = angles.length ? h('div', { class: 'studio-angles' }, angles.map((g) => {
    const cb = h('input', { type: 'checkbox', checked: ui.angles.has(g.id), 'aria-label': `Usar o ângulo ${g.name}`, onchange: () => { if (cb.checked) ui.angles.add(g.id); else ui.angles.delete(g.id); paintBar(); } });
    return h('div', { class: 'studio-angle' }, h('label', { class: 'pick' }, cb),
      h('div', { class: 'body' }, h('div', { class: 'head' }, h('strong', null, g.name), g.images ? badge(`${g.images} imagem(ns)`, 'plain') : null),
        g.hook ? h('div', { class: 'hook' }, g.hook) : null, g.note ? h('div', { class: 'small muted' }, g.note) : null,
        g.primary_text ? h('details', null, h('summary', null, 'Texto principal'), h('pre', null, g.primary_text),
          h('button', { class: 'btn sm ghost', onclick: () => { navigator.clipboard.writeText(g.primary_text).then(() => toast('Texto copiado.'), () => toast('Não deu para copiar.', { error: true })); } }, 'Copiar texto')) : null),
      h('div', { class: 'acts' }, h('button', { class: 'btn sm ghost icon-only', title: 'Editar', 'aria-label': `Editar ${g.name}`, onclick: () => editAngle(g) }, icon('edit', 14)),
        h('button', { class: 'btn sm ghost icon-only', title: 'Apagar', 'aria-label': `Apagar ${g.name}`, onclick: async () => {
          if (!(await confirmDialog('Apagar ângulo', `Apaga o ângulo "${g.name}".`, 'Apagar', true))) return;
          try { await api.post('/api/studio/angle/delete', { id: g.id }); ui.angles.delete(g.id); refresh(); } catch (e) { toast(e.message, { error: true }); } } }, icon('trash', 14))));
  })) : h('div', { class: 'empty' }, h('strong', null, 'Nenhum ângulo para este avatar'), 'Gere com IA ou escreva o seu.');
  root.append(card(`Ângulos de ${av.name}`, { sub: 'cada ângulo é um conjunto de anúncios no teste e tem um texto principal', tools: h('div', { class: 'row', style: { gap: '8px' } }, count,
    work('Gerar com IA', async () => { const r = await api.post('/api/studio/angles/generate', { avatar_id: av.id, count: Number(count.value), use_validated: ui.useVal }); toast(`${r.added} ângulo(s) novo(s).`); refresh(); }, { cls: 'btn sm primary', ico: 'spark' }),
    h('button', { class: 'btn sm', onclick: () => editAngle(null) }, icon('plus', 14), 'Novo')) }, list));

  // formatos
  const editFormat = async (f, seed) => {
    const v = f || seed || {}; const fl = text(v.label, 'Ex.: Recibo de farmácia'); const fd = text(v.desc, 'Uma frase: como é esse formato'); const fg = area(v.guide, 7, 'Em inglês rende mais. O que aparece na imagem, a arrumação, onde e como o texto entra (e o tamanho máximo), o estilo. Só o formato: sem produto e sem a frase do anúncio.');
    const ok = await modal({ title: f ? 'Editar formato' : 'Novo formato', wide: true, body: h('div', { class: 'grid', style: { gap: '10px', minWidth: 0 } }, h('div', { class: 'grid cols-2' }, field('Nome', fl), field('Descrição curta', fd)), field('Guia para a IA de imagem', fg)),
      actions: [...(f ? [{ label: 'Apagar formato', class: 'ghost', onclick: async () => { await api.post('/api/studio/format/delete', { key: f.key }); ui.formats.delete(f.key); return 'gone'; } }] : []), { label: 'Cancelar', value: false, class: 'ghost' },
        { label: 'Salvar', class: 'primary', onclick: async () => { try { const o = await api.post('/api/studio/format', { key: f && f.key, label: fl.value, desc: fd.value, guide: fg.value, origin: seed && seed.origin }); ui.formats.add(o.format.key); return true; } catch (e) { toast(e.message, { error: true, ms: 8000 }); return false; } } }] });
    if (ok) refresh();
  };
  const invent = async () => {
    const note = area('', 3, 'Opcional: o que você quer. Ex.: formatos que pareçam documento oficial; formatos para público acima de 60; algo que ninguém do nicho usa.');
    const go = await modal({ title: 'Inventar formatos novos', wide: true, body: h('div', { class: 'grid', style: { gap: '10px', minWidth: 0 } }, h('p', { class: 'small muted', style: { margin: 0 } }, 'A IA propõe formatos que ainda não estão na sua lista, usando o resumo da oferta, os seus validados e as referências do mercado. Você escolhe quais guardar.'), field('Pedido', note)), actions: [{ label: 'Cancelar', value: false, class: 'ghost' }, { label: 'Propor 4 formatos', value: true, class: 'primary' }] });
    if (!go) return; let out; try { toast('Pensando em formatos novos…'); out = await api.post('/api/studio/formats/invent', { product: p.code, count: 4, note: note.value }); } catch (e) { toast(e.message, { error: true, ms: 9000 }); return; }
    const picks = new Set(out.formats.map((_, i) => i));
    const ok = await modal({ title: 'Formatos propostos', wide: true, body: h('div', { class: 'grid', style: { gap: '10px', minWidth: 0 } }, out.formats.map((f, i) => { const cb = h('input', { type: 'checkbox', checked: true, onchange: () => { if (cb.checked) picks.add(i); else picks.delete(i); } });
      return h('label', { class: 'studio-angle', style: { cursor: 'pointer' } }, h('span', { class: 'pick' }, cb), h('span', { class: 'body' }, h('strong', null, f.label), h('span', { class: 'hook' }, f.desc), h('span', { class: 'small muted', style: { overflowWrap: 'anywhere' } }, f.guide))); })),
      actions: [{ label: 'Descartar', value: false, class: 'ghost' }, { label: 'Guardar os marcados', value: true, class: 'primary' }] });
    if (!ok) return; let n = 0;
    for (const i of picks) { try { const o = await api.post('/api/studio/format', { ...out.formats[i], origin: 'ia' }); ui.formats.add(o.format.key); n++; } catch (e) { toast(`${out.formats[i].label}: ${e.message}`, { error: true, ms: 8000 }); } }
    if (n) toast(`${n} formato(s) novo(s) guardado(s) e marcado(s).`); refresh();
  };
  const fromRef = async () => {
    let val; let mk; try { [val, mk] = await Promise.all([api.get('/api/studio/validated', { product: p.code }), api.get('/api/studio/market', { product: p.code })]); } catch (e) { toast(e.message, { error: true }); return; }
    const opts = [...val.validated.map((x) => [`v:${x.id}`, `Validado · ${x.name}`]), ...mk.swipes.filter((x) => x.image || x.analyzed).map((x) => [`s:${x.id}`, `Mercado · ${x.brand || 'anunciante'}${x.days_active ? ` · ${x.days_active} dias` : ''}`])];
    if (!opts.length) { toast('Envie um criativo em Validados ou guarde uma referência na aba Mercado primeiro.', { error: true, ms: 8000 }); return; }
    const pick = h('select', null, opts.map(([v, l]) => h('option', { value: v }, l)));
    const go = await modal({ title: 'Formato a partir de uma referência', body: h('div', { class: 'grid', style: { gap: '10px' } }, h('p', { class: 'small muted', style: { margin: 0 } }, 'A IA olha o anúncio e separa o formato (o tipo de imagem, a arrumação, o estilo) do produto e da frase. O formato fica na sua lista para usar com qualquer ângulo.'), field('Anúncio de referência', pick)), actions: [{ label: 'Cancelar', value: false, class: 'ghost' }, { label: 'Extrair o formato', value: true, class: 'primary' }] });
    if (!go) return; const [kind, id] = pick.value.split(':');
    try { toast('Lendo o anúncio…'); const o = await api.post('/api/studio/formats/from', kind === 'v' ? { validated_id: Number(id) } : { swipe_id: Number(id) }); await editFormat(null, { ...o.format, origin: 'referencia' }); } catch (e) { toast(e.message, { error: true, ms: 9000 }); }
  };
  const fmtGrid = h('div', { class: 'studio-formats' }, d.formats.map((f) => {
    const b = h('button', { class: 'studio-format', 'aria-pressed': String(ui.formats.has(f.key)), title: f.desc, onclick: () => { if (ui.formats.has(f.key)) ui.formats.delete(f.key); else ui.formats.add(f.key); b.setAttribute('aria-pressed', String(ui.formats.has(f.key))); paintBar(); } },
      h('strong', null, f.label), h('span', null, f.desc), f.caution ? badge('risco de rejeição', 'warn') : null, f.product && !p.has_ref ? badge('sem foto do produto', 'plain') : null, f.custom ? badge(f.origin === 'ia' ? 'novo · IA' : f.origin === 'referencia' ? 'de referência' : 'seu', 'info') : null);
    if (f.custom) b.addEventListener('contextmenu', (e) => { e.preventDefault(); editFormat(f); });
    return b;
  }));
  const sel = (key, options) => h('select', { onchange: (e) => { ui[key] = key === 'variations' ? Number(e.target.value) : e.target.value; paintBar(); } }, options.map(([v, l]) => h('option', { value: v, selected: String(ui[key]) === String(v) }, l)));
  root.append(card('Formatos', { sub: 'como a ideia é apresentada · o formato é a peça que mais muda o resultado; a recomendação é 3 formatos com 3 variações por ângulo', tools: h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } },
    d.config.configured ? h('button', { class: 'btn sm', onclick: invent, title: 'A IA propõe formatos que ainda não existem na sua lista' }, icon('spark', 14), 'Inventar formatos') : null,
    d.config.configured ? h('button', { class: 'btn sm', onclick: fromRef, title: 'Transforma um criativo validado ou um anúncio do mercado num formato reutilizável' }, icon('copy', 14), 'De uma referência') : null,
    h('button', { class: 'btn sm', onclick: () => editFormat(null) }, icon('plus', 14), 'Novo formato')) }, fmtGrid,
    d.formats.some((f) => f.custom) ? h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap', marginTop: '8px' } }, h('span', { class: 'small muted' }, 'Seus formatos:'), ...d.formats.filter((f) => f.custom).map((f) => h('button', { class: 'btn sm ghost', onclick: () => editFormat(f) }, icon('edit', 13), f.label))) : null,
    h('div', { class: 'toolbar', style: { marginTop: '12px', alignItems: 'flex-end' } },
      field('Variações por formato', sel('variations', [[1, '1'], [2, '2'], [3, '3']])),
      ...pickers(d, () => paintBar()))));

  // barra de ação
  const bar = h('div', { class: 'studio-bar' });
  function paintBar() {
    const n = ui.angles.size * ui.formats.size * ui.variations;
    bar.replaceChildren(h('div', null, h('strong', null, `${int(n)} imagem(ns)`), h('span', { class: 'small muted' }, ` · ${ui.angles.size} ângulo(s) × ${ui.formats.size} formato(s) × ${ui.variations} variação(ões) · cerca de ${usd(n * d.estimate[ui.quality])}`)),
      work('Escrever os prompts', async () => {
        if (!ui.angles.size || !ui.formats.size) throw new Error('Marque ao menos um ângulo e um formato.');
        const r = await api.post('/api/studio/prompts', { angle_ids: [...ui.angles], formats: [...ui.formats], variations: ui.variations, use_validated: ui.useVal });
        ui.draft = r.items.map((x) => ({ ...x, on: true })); refresh();
      }, { cls: 'btn primary', ico: 'spark', title: 'A IA escreve um prompt de imagem para cada ângulo, formato e variação. Você revisa antes de gerar.' }));
  }
  paintBar(); root.append(bar);

  if (ui.draft && ui.draft.length) {
    const boxes = ui.draft.map((x) => { const t = area(x.prompt, 5); t.addEventListener('input', () => { x.prompt = t.value; }); return t; });
    const total = h('span', { class: 'small muted' });
    const paintTotal = () => { const n = ui.draft.filter((x) => x.on).length; total.textContent = `${int(n)} marcada(s) · cerca de ${usd(n * d.estimate[ui.quality])}`; };
    root.append(card('Prompts para revisar', { sub: 'ajuste o texto que aparece na imagem e a cena; desmarque o que não quiser gerar', tools: h('button', { class: 'btn sm ghost', onclick: () => { ui.draft = null; refresh(); } }, 'Descartar prompts') },
      h('div', { class: 'studio-prompts' }, ui.draft.map((x, i) => { const cb = h('input', { type: 'checkbox', checked: x.on, 'aria-label': 'Gerar esta imagem', onchange: () => { x.on = cb.checked; paintTotal(); } });
        return h('div', { class: 'studio-prompt' }, h('div', { class: 'head' }, h('label', { class: 'row', style: { gap: '8px' } }, cb, h('strong', null, (d.formats.find((f) => f.key === x.format) || {}).label || x.format), h('span', { class: 'muted small' }, `· ${x.angle} · variação ${x.variation}`))), boxes[i]); })),
      h('div', { class: 'toolbar', style: { marginTop: '12px' } }, work('Gerar as imagens marcadas', async () => {
        const items = ui.draft.filter((x) => x.on).map((x) => ({ angle_id: x.angle_id, format: x.format, variation: x.variation, prompt: x.prompt }));
        if (!items.length) throw new Error('Nenhum prompt marcado.');
        const r = await api.post('/api/studio/generate', { items, size: ui.size, quality: ui.quality });
        toast(`${r.queued} imagem(ns) na fila. Custo estimado: ${usd(r.estimate)}.`); ui.draft = null; ui.tab = 'gallery'; ui.gal = { rating: '', format: '', angle: '' }; refresh();
      }, { cls: 'btn primary', title: 'Envia os prompts para a API de imagens da OpenAI. Cada imagem é cobrada na sua conta da OpenAI.' }), total)));
    paintTotal();
  }
  return undefined;
}

// ---- 3 · galeria -------------------------------------------------------------------------------------------
async function renderGallery(root, d, { refresh, softRefresh, navigate }) {
  const p = d.product; const g = ui.gal;
  const r = await api.get('/api/studio/images', { product: p.code, ...(g.rating ? { rating: g.rating } : {}), ...(g.format ? { format: g.format } : {}), ...(g.angle === 'variation' || g.angle === 'free' ? { source: g.angle } : g.angle ? { angle_id: g.angle } : {}) });
  const sel = (key, options, label) => h('select', { 'aria-label': label, onchange: (e) => { g[key] = e.target.value; refresh(); } }, options.map(([v, l]) => h('option', { value: v, selected: String(g[key]) === String(v) }, l)));
  root.append(h('div', { class: 'toolbar' },
    sel('rating', [['', 'Sem as descartadas'], ['open', 'Ainda sem avaliação'], ['approved', 'Aprovadas'], ['promoted', 'Viraram criativo'], ['discarded', 'Descartadas'], ['all', 'Todas']], 'Avaliação'),
    sel('format', [['', 'Todos os formatos'], ...d.formats.map((f) => [f.key, f.label])], 'Formato'),
    sel('angle', [['', 'Todas as origens'], ['variation', 'Variações de validados'], ['free', 'Livres'], ...d.angles.map((a) => [a.id, `Ângulo: ${a.name}`])], 'Origem'),
    h('span', { class: 'spacer' }), r.pending ? h('span', { class: 'small' }, h('span', { class: 'spin' }), ` ${int(r.pending)} sendo gerada(s)…`) : null));
  if (!r.images.length) { root.append(card('Galeria', {}, h('div', { class: 'empty' }, h('strong', null, 'Nenhuma imagem aqui'), 'Gere as primeiras pela etapa 2 (ângulos e formatos), pelas variações de um criativo validado ou pelo modo livre.'))); }
  const act = async (fn, msg) => { try { const out = await fn(); if (msg) toast(typeof msg === 'function' ? msg(out) : msg); refresh(); } catch (e) { toast(e.message, { error: true, ms: 8000 }); } };
  const promptModal = async (im) => {
    const t = area(im.prompt, 10);
    const go = await modal({ title: `Prompt · ${im.format_label}`, wide: true, body: h('div', { style: { minWidth: 0 } }, t, h('p', { class: 'small muted' }, `${im.source === 'angle' ? `Ângulo ${im.angle} · avatar ${im.avatar}` : im.angle}${im.kind_label ? ` · ${im.kind_label}` : ''}${im.use_ref ? ' · partiu da imagem original' : ''} · ${im.ratio} · ${im.model}${im.cost != null ? ` · custou ${usd(im.cost)}` : ''}`)),
      actions: [{ label: 'Fechar', value: false, class: 'ghost' }, { label: 'Gerar outra com este prompt', value: true, class: 'primary' }] });
    if (go) act(() => api.post(`/api/studio/images/${im.id}/again`, { prompt: t.value }), 'Mais uma imagem na fila.');
  };
  const view = (im) => modal({ title: `${im.code || im.format_label} · ${im.angle}`, body: h('img', { src: im.url, alt: `Criativo ${im.format_label}`, style: { maxWidth: 'min(86vw, 760px)', maxHeight: '74vh', display: 'block', margin: '0 auto', borderRadius: '8px' } }), actions: [{ label: 'Fechar', value: false, class: 'ghost' }] });
  root.append(h('div', { class: 'studio-gallery' }, r.images.map((im) => {
    const media = im.status === 'done' ? h('button', { class: 'shot', onclick: () => view(im), 'aria-label': 'Ampliar imagem' }, h('img', { src: im.url, loading: 'lazy', alt: `${im.format_label}, ângulo ${im.angle}` }))
      : im.status === 'error' ? h('div', { class: 'shot state err' }, icon('alert', 22), h('span', null, im.error || 'Falhou'))
        : h('div', { class: 'shot state' }, h('span', { class: 'spin' }), h('span', null, im.status === 'running' ? 'Gerando…' : 'Na fila'));
    const b = (label, ico, onclick, cls = 'ghost', title) => h('button', { class: `btn sm ${cls}`, title: title || label, onclick }, icon(ico, 14), label);
    return h('div', { class: `studio-shot${im.rating === 'discarded' ? ' off' : ''}${im.code ? ' won' : ''}` }, media,
      h('div', { class: 'meta' }, h('div', { class: 'tags' }, im.code ? badge(`${im.code}-V1`, 'good') : im.rating === 'approved' ? badge('aprovada', 'info') : im.rating === 'discarded' ? badge('descartada', 'plain') : null, badge(im.format_label, 'plain'), im.kind_label ? badge(im.kind_label, 'info') : null, h('span', { class: 'small muted' }, im.ratio)),
        h('div', { class: 'small', title: im.avatar ? `Avatar ${im.avatar}` : null }, im.angle), h('div', { class: 'small muted' }, `${ago(im.created_at)}${im.cost != null ? ` · ${usd(im.cost)}` : ''}`)),
      h('div', { class: 'acts' },
        im.status === 'done' && !im.code ? b('Virar criativo', 'check', () => act(() => api.post(`/api/studio/images/${im.id}/promote`, {}), (o) => `Criativo ${o.name} criado e registrado na Biblioteca.`), 'primary', 'Dá o próximo código do produto (ex.: PH-IMG12) e cria a ficha na Biblioteca de criativos') : null,
        im.status === 'done' ? h('a', { class: 'btn sm ghost', href: `${im.url}?download=1`, download: '', title: 'Baixar o arquivo' }, icon('download', 14), 'Baixar') : null,
        im.status === 'done' && !im.code && im.rating !== 'approved' ? b('Aprovar', 'check', () => act(() => api.post(`/api/studio/images/${im.id}/rate`, { rating: 'approved' }))) : null,
        im.status === 'done' && !im.code && im.rating !== 'discarded' ? b('Descartar', 'x', () => act(() => api.post(`/api/studio/images/${im.id}/rate`, { rating: 'discarded' }))) : null,
        im.rating === 'discarded' ? b('Recuperar', 'refresh', () => act(() => api.post(`/api/studio/images/${im.id}/rate`, { rating: '' }))) : null,
        im.status === 'error' ? b('Tentar de novo', 'refresh', () => act(() => api.post(`/api/studio/images/${im.id}/retry`, {}), 'De volta na fila.')) : null,
        im.status !== 'running' ? b('Prompt', 'edit', () => promptModal(im), 'ghost', 'Ver e ajustar o prompt; gerar outra versão') : null,
        im.status !== 'running' && !im.code ? h('button', { class: 'btn sm ghost icon-only', title: 'Apagar a imagem', 'aria-label': 'Apagar a imagem', onclick: async () => { if (await confirmDialog('Apagar imagem', 'A imagem é apagada do servidor.', 'Apagar', true)) act(() => api.post(`/api/studio/images/${im.id}/delete`, {})); } }, icon('trash', 14)) : null));
  })));
  if (d.counts.promoted) root.append(h('div', { class: 'small muted' }, 'O nome do arquivo baixado já é o nome do criativo (ex.: PH-IMG12-V1). Use esse nome no anúncio para o desempenho aparecer em Aprendizados e na ', h('a', { href: '#/criativos', onclick: (e) => { e.preventDefault(); navigate('/criativos'); } }, 'Biblioteca de criativos'), '.'));
  if (r.pending) { const t = setTimeout(() => softRefresh(), 5000); return () => clearTimeout(t); }
  return undefined;
}

// ---- 4 · aprendizados --------------------------------------------------------------------------------------
async function renderLearn(root, d) {
  const l = await api.get('/api/studio/learnings', { product: d.product.code });
  if (!l.creatives.length) { root.append(card('Aprendizados', {}, h('div', { class: 'empty' }, h('strong', null, 'Ainda não há criativos do Estúdio em teste'), 'Quando uma imagem vira criativo e o anúncio roda com o nome dela (ex.: PH-IMG12-V1), o resultado aparece aqui somado por formato, ângulo e avatar.'))); return undefined; }
  const cols = (first) => [{ key: 'label', label: first, align: 'l', class: 'name' }, { key: 'creatives', label: 'Criativos', render: (r) => `${int(r.with_spend)} de ${int(r.creatives)} com gasto` },
    { key: 'spend', label: 'Gasto', render: (r) => usd(r.spend) }, { key: 'revenue', label: 'Comissão', render: (r) => usd(r.revenue) },
    { key: 'profit', label: 'Resultado', render: (r) => h('span', { class: r.profit >= 0 ? 'pos' : 'neg' }, usd(r.profit)) }, { key: 'roas', label: 'ROAS', render: (r) => roas(r.roas) }, { key: 'purchases', label: 'Compras', render: (r) => int(r.purchases) }];
  const sub = `criativos nascidos no Estúdio · ${dateBr(l.from)} a ${dateBr(l.to)}`;
  root.append(h('div', { class: 'grid cols-2' },
    card('Por formato', { flush: true, sub }, dataTable({ rows: l.by_format, columns: cols('Formato'), sort: { key: 'spend', dir: 'desc' }, tight: true })),
    card('Por ângulo', { flush: true, sub }, dataTable({ rows: l.by_angle, columns: cols('Ângulo'), sort: { key: 'spend', dir: 'desc' }, tight: true }))));
  root.append(card('Por avatar', { flush: true, sub }, dataTable({ rows: l.by_avatar, columns: cols('Avatar'), sort: { key: 'spend', dir: 'desc' }, tight: true })));
  root.append(card('Criativos', { flush: true, sub: 'um conceito é avatar + ângulo + formato' }, dataTable({ rows: l.creatives, sort: { key: 'spend', dir: 'desc' }, tight: true, columns: [
    { key: 'code', label: 'Criativo', align: 'l', class: 'name', render: (r) => h('span', { class: 'row', style: { gap: '8px', flexWrap: 'nowrap' } }, h('img', { src: r.url, loading: 'lazy', alt: '', style: { width: '34px', height: '34px', objectFit: 'cover', borderRadius: '6px' } }), r.code) },
    { key: 'format_label', label: 'Formato', align: 'l' }, { key: 'angle', label: 'Ângulo', align: 'l' }, { key: 'avatar', label: 'Avatar', align: 'l' },
    { key: 'spend', label: 'Gasto', render: (r) => usd(r.spend) }, { key: 'revenue', label: 'Comissão', render: (r) => usd(r.revenue) }, { key: 'roas', label: 'ROAS', render: (r) => roas(r.roas) }, { key: 'purchases', label: 'Compras', render: (r) => int(r.purchases) }] })));
  root.append(h('div', { class: 'small muted' }, 'Gasto e compras são os mesmos da aba Criativos do Gerenciador (o gasto de cada anúncio é a divisão do total oficial da campanha). Com pouco gasto a comparação não prova nada: o Jordan considera vencedora a imagem que passa de US$ 1.000 de gasto, e isso acontece em menos de 1 a cada 100. Esses resultados entram sozinhos no pedido de novos ângulos.'));
  return undefined;
}

// ---- resultados: cada criativo com tudo o que rodou dele, ligado pela imagem -------------------------------
// O vínculo é o código que a Meta dá à imagem: vale para todo anúncio com ela, em qualquer conta e com qualquer nome.
const PERIODS = [[0, 'Tudo'], [90, '90 dias'], [30, '30 dias'], [14, '14 dias'], [7, '7 dias'], [1, 'Hoje']];
/** Tela própria "Resultado por criativo" (menu Tráfego): o mesmo conteúdo da aba Resultados, sem o resto do Estúdio. */
export async function renderResultsPage(root, ctx) {
  const d = await api.get('/api/studio', ui.product ? { product: ui.product } : {});
  if (!d.product) {
    root.append(card('Resultado por criativo', {}, h('p', { class: 'muted' }, 'Aqui aparece o resultado de cada criativo que já rodou (gasto, compras, ROAS, CTR), ligado pela imagem do anúncio na Meta. Para começar, crie o produto no Estúdio e envie os criativos na aba Validados.'),
      h('a', { class: 'btn primary', href: '#/estudio' }, 'Abrir o Estúdio')));
    return undefined;
  }
  root.append(h('div', { class: 'row small muted', style: { gap: '10px', marginBottom: '2px' } }, h('span', null, 'Cada criativo com o que gastou e vendeu, somando todos os anúncios e contas em que rodou.'), h('span', { class: 'spacer' }),
    h('a', { href: '#/estudio' }, 'Enviar ou editar criativos no Estúdio')));
  return renderResults(root, d, ctx);
}

async function renderResults(root, d, { refresh }) {
  const st = ui.res; const r = await api.get('/api/studio/results', { days: st.days });
  const one = (v, d2 = 2) => (v == null ? '—' : pct(v, d2));
  const peek = (src, title) => modal({ title, body: h('img', { src, alt: title, style: { maxWidth: 'min(86vw, 760px)', maxHeight: '74vh', display: 'block', margin: '0 auto', borderRadius: '8px' } }), actions: [{ label: 'Fechar', value: false, class: 'ghost' }] });
  const thumb = (src, title, size = 40) => h('img', { src, loading: 'lazy', alt: '', title: 'Ver a imagem', onclick: (e) => { e.stopPropagation(); peek(src, title); }, style: { width: `${size}px`, height: `${size}px`, objectFit: 'cover', borderRadius: '6px', cursor: 'zoom-in', flex: 'none' } });
  const list = st.product ? r.creatives.filter((c) => c.product === st.product) : r.creatives;
  const products = [...new Set(r.creatives.map((c) => c.product))];

  // barra: período, produto e leitura
  const syncBtn = work('Ler anúncios agora', async () => { const s = await api.post('/api/studio/results/sync', {}); toast(`${int(s.ads || 0)} anúncio(s) lido(s) em ${int(s.accounts || 0)} conta(s); ${int(s.images)} imagem(ns) nova(s)${s.auto_linked ? `; ${int(s.auto_linked)} vínculo(s) feito(s) sozinho(s)` : ''}${s.errors && s.errors.length ? `. Aviso: ${s.errors[0]}` : '.'}`, { ms: 9000 }); refresh(); }, { cls: 'btn sm', title: 'Relê na Meta os anúncios e as imagens de cada conta (só leitura). Sozinho, isso acontece a cada 15 a 30 minutos.' });
  root.append(h('div', { class: 'toolbar' },
    h('div', { class: 'seg', role: 'group', 'aria-label': 'Período' }, PERIODS.map(([n, l]) => h('button', { 'aria-pressed': String(st.days === n), onclick: () => { st.days = n; refresh(); } }, l))),
    products.length > 1 ? h('select', { onchange: (e) => { st.product = e.target.value; refresh(); } }, [['', 'Todos os produtos'], ...products.map((p) => [p, `Só ${p}`])].map(([v, l]) => h('option', { value: v, selected: st.product === v }, l))) : null,
    h('span', { class: 'spacer' }), h('span', { class: 'small muted' }, `${dateBr(r.from)} a ${dateBr(r.to)}${r.last_sync ? ` · imagens lidas ${ago(r.last_sync.at)}` : ''}`), syncBtn));

  const tile = (label, value, foot) => h('div', { class: 'tile' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'foot' }, foot));
  root.append(h('div', { class: 'kpis' },
    tile('Gasto no período', usd(r.total.spend), `${int(r.total.purchases)} compra(s) · ROAS ${roas(r.total.roas)}`),
    tile('Com criativo identificado', r.linked.share == null ? '—' : pct(r.linked.share, 0), `${usd(r.linked.spend)} do gasto está ligado a um criativo`),
    tile('Criativos com tráfego', `${int(r.linked.creatives)} de ${int(r.counts.creatives)}`, `${int(r.counts.with_link)} com vínculo feito`),
    tile('Sem criativo', int(r.counts.unlinked_images + r.counts.unlinked_names), `${int(r.counts.unlinked_images)} imagem(ns) e ${int(r.counts.unlinked_names)} nome(s) que rodaram`)));

  // 1 · resultado por criativo
  const linkBadge = (c) => (c.links.some((l) => l.kind === 'hash') ? badge(`${c.links.filter((l) => l.kind === 'hash').length} imagem(ns)`, 'ok') : c.links.length ? badge('pelo nome', 'warn') : c.own ? badge('pelo nome do anúncio', 'ok') : c.kind === 'video' ? badge('vale o nome do anúncio', 'plain') : badge('sem vínculo', ''));
  const num = (k) => (c) => (c.perf ? c.perf[k] : null);
  root.append(card('Resultado por criativo', { flush: true, sub: 'soma todo anúncio ligado ao criativo, em qualquer conta, campanha ou nome de anúncio · clique numa linha para abrir' },
    dataTable({ rows: list, sort: { key: 'spend', dir: 'desc' }, tight: true, sticky: true, maxHeight: '70vh', emptyText: 'Nenhum criativo no Estúdio ainda. Envie os seus na aba Validados.', onRowClick: (c) => openCreative(c, r, st, refresh, peek, thumb), columns: [
      { key: 'name', label: 'Criativo', align: 'l', class: 'name', render: (c) => h('span', { class: 'row', style: { gap: '8px', flexWrap: 'nowrap' } }, thumb(c.url, c.name), h('span', { style: { display: 'grid' } }, h('strong', null, c.name, c.kind === 'video' ? h('span', { class: 'small muted', style: { fontWeight: 400 } }, ' · vídeo') : null), h('span', { class: 'small muted' }, c.ad_names.length ? `roda como ${c.ad_names.slice(0, 3).join(', ')}` : c.alias ? `antes: ${c.alias}` : 'sem tráfego ligado'))) },
      { key: 'format_label', label: 'Formato', align: 'l', render: (c) => c.format_label || '—' }, { key: 'angle', label: 'Ângulo', align: 'l', render: (c) => h('span', { class: 'studio-clamp', style: { maxWidth: '220px' }, title: c.angle }, c.angle || '—') }, { key: 'avatar', label: 'Avatar', align: 'l', render: (c) => c.avatar || '—' },
      { key: 'spend', label: 'Gasto', value: num('spend'), render: (c) => (c.perf ? usd(c.perf.spend) : '—') }, { key: 'revenue', label: 'Comissão', value: num('revenue'), render: (c) => (c.perf ? usd(c.perf.revenue) : '—') },
      { key: 'profit', label: 'Resultado', value: num('profit'), render: (c) => (c.perf ? h('span', { class: c.perf.profit >= 0 ? 'pos' : 'neg' }, usd(c.perf.profit)) : '—') },
      { key: 'roas', label: 'ROAS', value: num('roas'), render: (c) => (c.perf ? roas(c.perf.roas) : '—') }, { key: 'purchases', label: 'Compras', value: num('purchases'), render: (c) => (c.perf ? int(c.perf.purchases) : '—') },
      { key: 'cpa', label: 'CPA', value: num('cpa'), render: (c) => (c.perf && c.perf.cpa != null ? usd(c.perf.cpa) : '—') },
      { key: 'ctr', label: 'CTR (link)', title: 'Cliques no link ÷ impressões, dos anúncios deste criativo (Meta).', value: num('ctr'), render: (c) => (c.perf ? one(c.perf.ctr) : '—') }, { key: 'cpm', label: 'CPM', value: num('cpm'), render: (c) => (c.perf && c.perf.cpm != null ? usd(c.perf.cpm) : '—') },
      { key: 'ads', label: 'Anúncios', render: (c) => (c.ads ? h('span', { title: `${int(c.campaigns)} campanha(s)` }, `${int(c.ads)} em ${int(c.accounts)} conta(s)`) : '—') },
      { key: 'rejected', label: 'Rejeitados', title: 'Anúncios deste criativo que estão rejeitados agora na Meta, entre os que a Meta ainda lista.', render: (c) => (c.in_meta ? h('span', { class: c.rejected ? 'neg' : '' }, `${int(c.rejected)} de ${int(c.in_meta)}`) : '—') },
      { key: 'last', label: 'Rodou', render: (c) => (c.first ? `${dateBr(c.first).slice(0, 5)} a ${dateBr(c.last).slice(0, 5)}` : '—') },
      { key: 'links', label: 'Vínculo', value: (c) => c.links.length, render: linkBadge }] })));

  // 2 · o que rodou e ainda não tem criativo
  const options = () => [h('option', { value: '' }, 'Escolha o criativo…'), ...r.creatives.slice().sort((a, b) => a.name.localeCompare(b.name)).map((c) => h('option', { value: c.ref }, `${c.name}${c.format_label ? ` · ${c.format_label}` : ''}`))];
  const linkTo = async (u, ref) => { if (!ref) { toast('Escolha o criativo.', { error: true }); return; } try { const x = await api.post('/api/studio/results/link', u.kind === 'hash' ? { creative: ref, hash: u.hash } : { creative: ref, name: u.name, product: u.product }); toast(`Ligado a ${x.name}. Tudo o que rodou com ${u.kind === 'hash' ? 'esta imagem' : 'este nome'} passa a contar nele.`); refresh(); } catch (e) { toast(e.message, { error: true }); } };
  const adopt = async (u) => {
    const f = { name: text('', `ex.: ${d.product.code}-IMG19-V1`), format: h('select', null, [['', 'Não definido'], ...d.formats.map((o) => [o.key, o.label])].map(([v, l]) => h('option', { value: v }, l))), angle: text('', 'ex.: Removido da internet (repost)'), avatar: text('', 'ex.: Filha que cuida do pai') };
    const ok = await modal({ title: 'Criar criativo com esta imagem', wide: true, body: h('div', { class: 'studio-read' }, h('aside', null, h('img', { src: `/api/studio/results/image/${u.hash}`, alt: '' }), h('span', { class: 'small muted' }, `roda como ${u.names.join(', ')}`)),
      h('div', { class: 'grid', style: { gap: '10px', minWidth: 0 } }, field('Nome do criativo', f.name, `entra nos Validados do produto ${d.product.code}, já ligado a esta imagem`), field('Formato', f.format), field('Ângulo', f.angle), field('Avatar', f.avatar))),
    actions: [{ label: 'Cancelar', value: false, class: 'ghost' }, { label: 'Criar e vincular', class: 'primary', onclick: async () => { try { await api.post('/api/studio/results/adopt', { hash: u.hash, product: d.product.code, name: f.name.value, format: f.format.value, angle: f.angle.value, avatar: f.avatar.value }); return true; } catch (e) { toast(e.message, { error: true }); return false; } } }] });
    if (ok) { toast('Criativo criado e vinculado.'); refresh(); }
  };
  const shown = st.all ? r.unlinked : r.unlinked.slice(0, 24);
  root.append(card('Rodou e ainda não tem criativo', { sub: 'cada cartão é uma imagem (ou, sem imagem lida, um nome de anúncio) que já gastou; ligue ao criativo certo uma vez e todo anúncio com ela entra na conta',
    tools: r.unlinked.length > 24 ? h('button', { class: 'btn sm', onclick: () => { st.all = !st.all; refresh(); } }, st.all ? 'Mostrar só os 24 maiores' : `Mostrar todos (${int(r.unlinked.length)})`) : null },
  !r.unlinked.length ? h('div', { class: 'empty' }, h('strong', null, 'Tudo o que rodou no período está ligado a um criativo'), 'Quando um anúncio novo rodar com uma imagem que o painel ainda não conhece, ela aparece aqui.')
    : h('div', { class: 'studio-gallery' }, shown.map((u) => {
      const sel = h('select', { style: { minWidth: 0, flex: '1 1 100%' } }, options());
      const src = u.kind === 'hash' && u.has_image ? `/api/studio/results/image/${u.hash}` : null;
      return h('div', { class: 'studio-shot' },
        src ? h('button', { class: 'shot', title: 'Ver a imagem', onclick: () => peek(src, u.names.join(', ')) }, h('img', { src, loading: 'lazy', alt: '' }))
          : h('div', { class: 'shot state' }, icon('eye', 22), h('span', null, u.kind === 'hash' ? 'A cópia da imagem ainda não chegou. Clique em "Ler anúncios agora".' : 'Sem imagem lida na Meta (conta sem acesso, anúncio antigo ou vídeo). O vínculo aqui é pelo nome.')),
        h('div', { class: 'meta' }, h('strong', { class: 'small', style: { overflowWrap: 'anywhere' } }, u.kind === 'hash' ? u.names.join(', ') : u.name || '(sem nome)'),
          h('span', { class: 'small muted' }, `${u.products.join(', ')} · ${int(u.ads)} anúncio(s) em ${int(u.accounts)} conta(s) · ${dateBr(u.first).slice(0, 5)} a ${dateBr(u.last).slice(0, 5)}`),
          h('span', { class: 'small' }, `${usd(u.spend)} · ${int(u.purchases)} compra(s) · ROAS `, h('b', { class: u.roas != null && u.roas >= 1 ? 'pos' : u.spend > 0 ? 'neg' : '' }, roas(u.roas))),
          u.file_name ? h('span', { class: 'small muted', title: 'Nome do arquivo na biblioteca de imagens da conta' }, `arquivo: ${u.file_name}${u.size ? ` · ${u.size}` : ''}`) : null),
        h('div', { class: 'acts' }, sel, h('button', { class: 'btn sm primary', onclick: () => linkTo(u, sel.value) }, 'Vincular'), src ? h('button', { class: 'btn sm', title: 'Cria um criativo novo nos Validados com esta imagem e já vincula', onclick: () => adopt(u) }, 'Criar criativo') : null,
          u.kind === 'hash' ? h('button', { class: 'btn sm ghost', title: 'Para a imagem que acompanha vários anúncios e não é um criativo (por exemplo, uma segunda imagem igual em todos). Os anúncios passam a valer pela outra imagem deles.', onclick: async () => { if (!(await confirmDialog('Imagem de apoio', 'Esta imagem deixa de contar como criativo. Os anúncios que têm outra imagem junto passam a valer por ela. Dá para desfazer no fim desta aba.', 'Marcar como apoio'))) return; try { await api.post('/api/studio/results/ignore', { hash: u.hash }); refresh(); } catch (e) { toast(e.message, { error: true }); } } }, 'Não é criativo') : null));
    }))));

  if (r.ignored.length) root.append(card('Imagens de apoio', { sub: 'acompanham vários anúncios e não contam como criativo' }, h('div', { class: 'row', style: { gap: '12px', flexWrap: 'wrap' } }, r.ignored.map((g) => h('div', { class: 'row', style: { gap: '8px', flexWrap: 'nowrap', alignItems: 'center' } }, g.has_image ? thumb(`/api/studio/results/image/${g.hash}`, g.file_name || 'Imagem de apoio', 44) : null, h('span', { class: 'small' }, `${g.file_name || 'imagem'} · ${int(g.ads)} anúncio(s)`), h('button', { class: 'btn sm ghost', onclick: async () => { try { await api.post('/api/studio/results/ignore', { hash: g.hash, on: false }); refresh(); } catch (e) { toast(e.message, { error: true }); } } }, 'Voltar a considerar'))))));
  // 3 · as três peças do conceito
  const cols = (first) => [{ key: 'label', label: first, align: 'l', class: 'name' }, { key: 'spend', label: 'Gasto', render: (x) => usd(x.spend) }, { key: 'revenue', label: 'Comissão', render: (x) => usd(x.revenue) },
    { key: 'profit', label: 'Resultado', render: (x) => h('span', { class: x.profit >= 0 ? 'pos' : 'neg' }, usd(x.profit)) }, { key: 'roas', label: 'ROAS', render: (x) => roas(x.roas) }, { key: 'purchases', label: 'Compras', render: (x) => int(x.purchases) }, { key: 'cpa', label: 'CPA', render: (x) => (x.cpa != null ? usd(x.cpa) : '—') }, { key: 'ctr', label: 'CTR (link)', render: (x) => one(x.ctr) }];
  const sub = 'soma dos criativos vinculados';
  root.append(h('div', { class: 'grid cols-2' },
    card('Por formato', { flush: true, sub }, dataTable({ rows: r.by_format, columns: cols('Formato'), sort: { key: 'spend', dir: 'desc' }, tight: true, emptyText: 'Aparece quando houver criativo vinculado com gasto.' })),
    card('Por avatar', { flush: true, sub }, dataTable({ rows: r.by_avatar, columns: cols('Avatar'), sort: { key: 'spend', dir: 'desc' }, tight: true, emptyText: 'Aparece quando houver criativo vinculado com gasto.' }))));
  root.append(card('Por ângulo', { flush: true, sub }, dataTable({ rows: r.by_angle, columns: cols('Ângulo'), sort: { key: 'spend', dir: 'desc' }, tight: true, emptyText: 'Aparece quando houver criativo vinculado com gasto.' })));
  root.append(h('div', { class: 'small muted' }, 'Como o vínculo funciona: a Meta dá um código a cada imagem, igual em todas as contas. O painel lê esse código em cada anúncio e você diz uma vez de qual criativo é a imagem; daí em diante todo anúncio com ela conta no criativo, com qualquer nome. Para anúncio que a Meta não mostra mais a imagem (conta sem acesso, vídeo) vale o nome do anúncio dentro do produto. O gasto é o mesmo do Gerenciador (divisão do total oficial da campanha entre os anúncios). Nada aqui altera anúncio.'));
  return undefined;
}

async function openCreative(c, r, st, refresh, peek, thumb) {
  let det = null; try { det = await api.get('/api/studio/results/creative', { ref: c.ref, days: st.days }); } catch (e) { toast(e.message, { error: true }); return; }
  const cols = (first) => [{ key: 'label', label: first, align: 'l', class: 'name' }, { key: 'spend', label: 'Gasto', render: (x) => usd(x.spend) }, { key: 'revenue', label: 'Comissão', render: (x) => usd(x.revenue) },
    { key: 'profit', label: 'Resultado', render: (x) => h('span', { class: x.profit >= 0 ? 'pos' : 'neg' }, usd(x.profit)) }, { key: 'roas', label: 'ROAS', render: (x) => roas(x.roas) }, { key: 'purchases', label: 'Compras', render: (x) => int(x.purchases) }];
  const table = (title, rows, first, sort = { key: 'spend', dir: 'desc' }) => (rows.length ? h('section', { class: 'big' }, h('h4', null, title), dataTable({ rows, columns: cols(first), sort, tight: true, maxHeight: '260px' })) : null);
  let changed = false;
  const unlink = async (l, el) => { try { await api.post('/api/studio/results/unlink', l.kind === 'hash' ? { hash: l.hash } : { name: l.name, product: l.product }); el.remove(); changed = true; toast('Vínculo desfeito.'); } catch (e) { toast(e.message, { error: true }); } };
  const p = c.perf;
  await modal({ title: c.name, wide: true, body: h('div', { class: 'studio-read' },
    h('aside', null, h('img', { src: c.url, alt: c.name, style: { cursor: 'zoom-in' }, onclick: () => peek(c.url, c.name) }),
      h('div', { class: 'tags' }, c.format_label ? badge(c.format_label, 'ok') : null, c.avatar ? badge(c.avatar, '') : null), c.angle ? h('span', { class: 'small' }, c.angle) : null,
      h('h4', { style: { marginTop: '8px' } }, 'Ligado a'),
      c.links.length ? c.links.map((l) => { const row = h('div', { class: 'row', style: { gap: '8px', flexWrap: 'nowrap', alignItems: 'center' } },
        l.kind === 'hash' ? (l.has_image ? thumb(`/api/studio/results/image/${l.hash}`, l.file_name || 'Imagem na Meta', 44) : h('span', { class: 'small muted' }, 'imagem')) : icon('layers', 16),
        h('span', { class: 'small', style: { flex: '1', overflowWrap: 'anywhere' } }, l.kind === 'hash' ? `${l.file_name || 'imagem na Meta'}${l.origin === 'auto' ? ' · ligado sozinho' : ''}` : `nome "${l.name}" em ${l.product}`),
        h('button', { class: 'btn sm ghost', title: 'Desfazer este vínculo', onclick: () => unlink(l, row) }, 'Tirar')); return row; }) : h('span', { class: 'small muted' }, 'Ainda sem vínculo. Ligue uma imagem ou um nome na lista "Rodou e ainda não tem criativo".')),
    h('div', { class: 'cols' },
      h('section', { class: 'big' }, h('h4', null, `Resultado · ${dateBr(det.from)} a ${dateBr(det.to)}`), p ? h('p', null, `${usd(p.spend)} de gasto · ${usd(p.revenue)} de comissão · `, h('b', { class: p.profit >= 0 ? 'pos' : 'neg' }, usd(p.profit)), ` · ROAS ${roas(p.roas)} · ${int(p.purchases)} compra(s)${p.cpa != null ? ` · CPA ${usd(p.cpa)}` : ''}${p.ctr != null ? ` · CTR ${pct(p.ctr, 2)}` : ''}${p.cpm != null ? ` · CPM ${usd(p.cpm)}` : ''}`) : h('p', { class: 'muted' }, 'Sem tráfego ligado a este criativo no período.'),
        c.ads ? h('p', { class: 'small muted' }, `${int(c.ads)} anúncio(s) em ${int(c.accounts)} conta(s) e ${int(c.campaigns)} campanha(s)${c.in_meta ? ` · na Meta agora: ${int(c.active)} ativo(s), ${int(c.rejected)} rejeitado(s) de ${int(c.in_meta)}` : ''}`) : null),
      table('Por produto', det.by_product, 'Produto'), table('Por estrutura', det.by_structure, 'Estrutura'), table('Por nome de anúncio', det.by_ad_name, 'Nome usado no anúncio'), table('Por conta', det.by_account, 'Conta'), table('Por campanha', det.by_campaign, 'Campanha'), table('Por dia', det.by_day, 'Dia', { key: 'label', dir: 'desc' }))),
  actions: [{ label: 'Fechar', value: false, class: 'ghost' }] });
  if (changed) refresh();
}

// Liga e desliga o uso dos criativos validados como referência nos pedidos de ângulos e de prompts.
function knowToggle(d) {
  if (!d.validated.total) return h('span', { class: 'small muted', title: 'Envie criativos que já deram resultado na aba Validados para a IA aprender com eles.' }, 'Sem validados: a IA usa só a oferta e o avatar');
  const cb = h('input', { type: 'checkbox', checked: ui.useVal && d.validated.learning > 0, disabled: !d.validated.learning, onchange: () => { ui.useVal = cb.checked; } });
  return h('label', { class: 'row small', style: { gap: '6px', cursor: 'pointer' }, title: 'Ligado: o que a IA leu nos seus criativos validados (e as suas observações) entra no pedido de ângulos e de prompts. Desligado: ela trabalha só com a oferta e o avatar, como antes.' },
    cb, d.validated.learning ? `Usar o que funciona (${int(d.validated.learning)} validado(s))` : 'Validados ainda sem leitura da IA');
}
const RATIOS = { '1:1': '1:1 quadrada (feed)', '4:5': '4:5 vertical (feed)', '2:3': '2:3 vertical', '9:16': '9:16 stories e reels', '3:2': '3:2 horizontal' };
const pickers = (d, repaint) => { const sel = (key, options) => h('select', { onchange: (e) => { ui[key] = e.target.value; if (repaint) repaint(); } }, options.map(([v, l]) => h('option', { value: v, selected: String(ui[key]) === String(v) }, l)));
  return [field('Proporção', sel('size', d.sizes.map((s) => [s, RATIOS[s] || s]))), field('Qualidade', sel('quality', Object.entries(d.qualities).map(([k, l]) => [k, `${l} (cerca de ${usd(d.estimate[k])} cada)`])))]; };

// ---- validados: criativos que já deram resultado -----------------------------------------------------------
const VIDEO = /\.(mp4|m4v|mov|webm)$/i;
const mmss = (sec) => { const t = Math.round(sec || 0); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const rawPost = async (path, body) => { const res = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body }); const data = await res.json().catch(() => ({})); if (!res.ok) throw new Error(data.error || `Falha no envio (${res.status}).`); return data; };
/** Lê duração e tamanho do vídeo e tira um quadro para servir de capa. Se o navegador não conseguir abrir o vídeo, segue sem a capa. */
function probeVideo(file) {
  return new Promise((done) => {
    const out = { duration: 0, width: 0, height: 0, poster: '' }; const url = URL.createObjectURL(file);
    const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; v.playsInline = true; let over = false;
    const end = () => { if (over) return; over = true; clearTimeout(timer); URL.revokeObjectURL(url); v.removeAttribute('src'); try { v.load(); } catch { /* sem efeito */ } done(out); };
    const timer = setTimeout(end, 20000);
    v.onerror = end;
    v.onloadedmetadata = () => { out.duration = Number.isFinite(v.duration) ? v.duration : 0; out.width = v.videoWidth; out.height = v.videoHeight; try { v.currentTime = Math.min(1.5, (out.duration || 3) / 2); } catch { end(); } };
    v.onseeked = () => { try { const k = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight, 1)); const c = document.createElement('canvas'); c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k); c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); out.poster = c.toDataURL('image/jpeg', 0.8); } catch { /* sem capa */ } end(); };
    v.src = url;
  });
}
async function renderValidated(root, d, { refresh }) {
  const p = d.product; const v = ui.val;
  const r = await api.get('/api/studio/validated', { product: p.code });
  const list = r.validated; const cur = list.find((x) => x.id === v.id) || null; if (!cur) { v.id = 0; v.draft = null; }
  const act = async (fn, msg) => { try { const out = await fn(); if (msg) toast(typeof msg === 'function' ? msg(out) : msg); refresh(); } catch (e) { toast(e.message, { error: true, ms: 9000 }); } };

  const upBox = h('div', { id: 'studio-up', class: 'studio-up', hidden: !v.up }, h('span', { class: 'small' }, v.up ? `Enviando vídeo ${v.up.i} de ${v.up.n}: ${v.up.name}` : ''), h('div', { class: 'bar' }, h('i', { style: { width: v.up && v.up.size ? `${(v.up.at / v.up.size) * 100}%` : '0%' } }))); if (v.up) upBox.dataset.editing = '1';
  const sendVideos = async (files) => {
    if (v.up) { toast('Já há um envio de vídeos em andamento.', { error: true }); return; }
    const up = (v.up = { i: 0, n: files.length, name: '', at: 0, size: 0, ok: 0 });
    const show = () => { const el = document.getElementById('studio-up'); if (!el) return; el.hidden = false; el.dataset.editing = '1'; el.firstChild.textContent = `Enviando vídeo ${up.i} de ${up.n}: ${up.name} · ${sizeText(up.at)} de ${sizeText(up.size)} (${up.size ? Math.floor((up.at / up.size) * 100) : 0}%). Não feche esta aba.`; el.lastChild.firstChild.style.width = `${up.size ? (up.at / up.size) * 100 : 0}%`; };
    for (const f of files) {
      up.i++; up.name = f.name; up.at = 0; up.size = f.size; show();
      try {
        if (f.size > r.video_max) throw new Error(`precisa ter até ${sizeText(r.video_max)}`);
        const meta = await probeVideo(f);
        const c = await api.post('/api/studio/validated/video', { product: p.code, name: f.name, file: f.name, size: f.size, duration: meta.duration, width: meta.width, height: meta.height });
        const id = c.validated.id; const step = c.validated.chunk; let at = c.validated.received || 0; let tries = 0;
        while (at < f.size) { up.at = at; show(); try { const out = await rawPost(`/api/studio/validated/${id}/chunk?offset=${at}`, f.slice(at, Math.min(f.size, at + step))); at = out.received; tries = 0; } catch (e) { if (++tries > 4) throw e; await new Promise((ok) => setTimeout(ok, 1500 * tries)); } }
        up.at = f.size; show();
        await api.post(`/api/studio/validated/${id}/finish`, { poster: meta.poster, duration: meta.duration, width: meta.width, height: meta.height }); up.ok++;
      } catch (e) { toast(`${f.name}: ${e.message}`, { error: true, ms: 10000 }); }
    }
    v.up = null; const el = document.getElementById('studio-up'); if (el) { el.hidden = true; delete el.dataset.editing; }
    if (up.ok) toast(`${up.ok} vídeo(s) guardado(s).`); refresh();
  };
  const fileIn = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm,.mp4,.m4v,.mov,.webm', multiple: true, hidden: true, onchange: async () => {
    const all = [...fileIn.files]; if (!all.length) return; let ok = 0;
    const isVideo = (f) => /^video\//.test(f.type) || VIDEO.test(f.name); const videos = all.filter(isVideo); const files = all.filter((f) => !isVideo(f));
    for (const f of files) {
      if (f.size > 8 * 1024 * 1024) { toast(`${f.name}: precisa ter até 8 MB.`, { error: true }); continue; }
      try { const image = await new Promise((res, rej) => { const rd = new FileReader(); rd.onload = () => res(rd.result); rd.onerror = () => rej(new Error('não deu para ler o arquivo')); rd.readAsDataURL(f); });
        await api.post('/api/studio/validated', { product: p.code, name: f.name, image }); ok++; } catch (e) { toast(`${f.name}: ${e.message}`, { error: true, ms: 8000 }); }
    }
    if (ok) toast(`${ok} criativo(s) guardado(s). Use "Ler com IA" para ela entender cada um.`);
    if (videos.length) { if (ok) refresh(); await sendVideos(videos); } else refresh();
  } });
  const edit = async (x) => {
    const vid = x.kind === 'video';
    const f = { name: text(x.name, vid ? 'ex.: PH-VID03-V1' : 'ex.: PH-IMG05-V1'), orig: text(x.orig, 'como o arquivo se chamava antes'), code: text(x.code, 'ex.: limpa_AD05 ou PH-IMG05'), note: area(x.note, 5, 'O que você sabe sobre ele: onde rodou, quanto já gastou, para quem funciona, por que você acha que funciona.'),
      format: h('select', null, [['', x.analysis && x.analysis.format ? 'Pela leitura da IA' : 'Não definido'], ...d.formats.map((o) => [o.key, o.label])].map(([v, l]) => h('option', { value: v, selected: (x.format_set ? x.format : '') === v }, l))),
      angle: text(x.angle, 'ex.: Removido da internet (repost)'), avatar: text(x.avatar, 'ex.: Filha que cuida do pai') };
    const avList = h('datalist', { id: 'studio-avatars' }, d.avatars.map((a) => h('option', { value: a.name }))); f.avatar.setAttribute('list', 'studio-avatars');
    const ok = await modal({ title: 'Criativo validado', wide: true, body: h('div', { class: 'grid', style: { gap: '10px', minWidth: 0 } }, h('div', { class: 'grid cols-2' }, field('Nome', f.name, vid ? 'padrão: PRODUTO-VIDnn-Vn · use este mesmo nome no anúncio' : 'padrão: PRODUTO-IMGnn-Vn'), field('Código do criativo no anúncio', f.code, 'opcional · o nome do anúncio na Meta, se for diferente do nome acima')), vid ? h('div', { class: 'grid cols-3' }, field('Nome original do arquivo', f.orig), field('Ângulo', f.angle), field('Avatar', f.avatar)) : h('div', { class: 'grid cols-3' }, field('Formato', f.format), field('Ângulo', f.angle), field('Avatar', f.avatar)), avList, field('Suas observações', f.note, vid ? 'de onde veio, onde já rodou, o que você sabe dele' : 'a IA lê isto junto com a imagem')),
      actions: [{ label: 'Cancelar', value: false, class: 'ghost' }, { label: 'Salvar', class: 'primary', onclick: async () => { try { await api.post('/api/studio/validated', { id: x.id, name: f.name.value, code: f.code.value, note: f.note.value, format: vid ? '' : f.format.value, angle: f.angle.value, avatar: f.avatar.value, ...(vid ? { orig: f.orig.value } : {}) }); return true; } catch (e) { toast(e.message, { error: true }); return false; } } }] });
    if (ok) refresh();
  };
  const reading = (x) => {
    const A = x.analysis; const sec = (k, big) => (A[k] ? h('section', { class: big ? 'big' : null }, h('h4', null, r.analysis_fields[k]), k === 'text_in_image' ? h('pre', null, A[k]) : h('p', null, A[k])) : null);
    const all = [x.format_label ? `Formato: ${x.format_label}` : '', ...Object.entries(r.analysis_fields).filter(([k]) => A[k]).map(([k, l]) => `${l}:\n${A[k]}`)].filter(Boolean).join('\n\n');
    return modal({ title: `Leitura da IA · ${x.name}`, wide: true, body: h('div', { class: 'studio-read' },
      h('aside', null, h('img', { src: x.url, alt: x.name }), h('div', { class: 'tags' }, x.format_label ? badge(x.format_label, 'plain') : null, x.code ? badge(x.code, 'info') : null),
        x.analyzed_at ? h('div', { class: 'small muted' }, `lida ${ago(x.analyzed_at)}`) : null, x.note ? h('div', { class: 'small' }, h('b', null, 'Suas observações: '), x.note) : null),
      h('div', { class: 'cols' }, sec('summary', true), sec('why', true), sec('hook'), sec('idea'), sec('text_in_image', true), sec('layout'), sec('style'), sec('keep', true))),
    actions: [{ label: 'Fechar', value: false, class: 'ghost' }, { label: 'Copiar leitura', class: 'primary', onclick: async () => { await navigator.clipboard.writeText(all).then(() => toast('Leitura copiada.'), () => toast('Não deu para copiar.', { error: true })); return false; } }] });
  };
  const view = (x) => modal({ title: x.name, body: h('img', { src: x.url, alt: x.name, style: { maxWidth: 'min(86vw, 760px)', maxHeight: '74vh', display: 'block', margin: '0 auto', borderRadius: '8px' } }), actions: [{ label: 'Fechar', value: false, class: 'ghost' }] });

  const play = (x) => { const el = h('video', { src: x.video_url, controls: true, playsinline: true, preload: 'metadata', poster: x.has_poster ? x.url : null, style: { maxWidth: 'min(86vw, 760px)', maxHeight: '72vh', display: 'block', margin: '0 auto', borderRadius: '8px', background: '#000' } });
    return modal({ title: x.name, wide: true, body: el, actions: [{ label: 'Fechar', value: false, class: 'ghost' }] }).then(() => { try { el.pause(); el.removeAttribute('src'); el.load(); } catch { /* já saiu da tela */ } }); };
  const del = (x, msg) => h('button', { class: 'btn sm ghost icon-only', title: 'Apagar', 'aria-label': `Apagar ${x.name}`, onclick: async () => { if (await confirmDialog('Apagar criativo', msg, 'Apagar', true)) act(() => api.post(`/api/studio/validated/${x.id}/delete`, {})); } }, icon('trash', 14));
  const videoCard = (x) => (x.status !== 'ready'
    ? h('div', { class: 'studio-shot off' }, h('div', { class: 'shot state' }, icon('play', 20), 'Envio pela metade', h('span', null, `${sizeText(x.bytes)} · envie o mesmo arquivo de novo para continuar de onde parou`)),
      h('div', { class: 'meta' }, h('div', { class: 'tags' }, badge('Vídeo', 'info')), h('strong', { class: 'small', style: { overflowWrap: 'anywhere' } }, x.name)), h('div', { class: 'acts' }, del(x, `Apaga o envio de "${x.name}" que ficou pela metade.`)))
    : h('div', { class: 'studio-shot' },
      h('button', { class: 'shot vid', onclick: () => play(x), 'aria-label': `Tocar ${x.name}` }, x.has_poster ? h('img', { src: x.url, loading: 'lazy', alt: x.name }) : null, h('span', { class: 'vid-tag' }, icon('play', 12), x.duration ? mmss(x.duration) : 'vídeo')),
      h('div', { class: 'meta' }, h('div', { class: 'tags' }, badge('Vídeo', 'info'), x.code ? badge(x.code, 'plain') : null),
        h('strong', { class: 'small', style: { overflowWrap: 'anywhere' } }, x.name),
        h('div', { class: 'small muted' }, [x.duration ? mmss(x.duration) : '', x.width ? `${x.width}×${x.height}` : '', sizeText(x.bytes)].filter(Boolean).join(' · ')),
        h('div', { class: 'small', style: { display: 'grid', gap: '1px', overflowWrap: 'anywhere' } }, x.orig ? h('span', null, h('span', { class: 'muted' }, 'Nome original: '), x.orig) : null, x.angle ? h('span', null, h('span', { class: 'muted' }, 'Ângulo: '), x.angle) : null, x.avatar ? h('span', null, h('span', { class: 'muted' }, 'Avatar: '), x.avatar) : null),
        x.perf ? h('div', { class: 'small' }, `30 dias: ${usd(x.perf.spend)} de gasto · ROAS ${roas(x.perf.roas)} · ${int(x.perf.purchases)} compra(s)`) : null,
        x.note ? h('div', { class: 'small muted studio-clamp' }, x.note) : null),
      h('div', { class: 'acts' }, h('button', { class: 'btn sm primary', onclick: () => play(x) }, icon('play', 14), 'Tocar'), h('a', { class: 'btn sm ghost', href: `${x.video_url}?download=1`, download: '', title: 'Baixa o vídeo com o nome padronizado, pronto para subir no anúncio' }, 'Baixar'),
        h('button', { class: 'btn sm ghost icon-only', title: 'Nome, nome original e observações', 'aria-label': `Editar ${x.name}`, onclick: () => edit(x) }, icon('edit', 14)), del(x, `Apaga o vídeo "${x.name}" da dash. O arquivo no seu computador não é tocado.`))));
  const nVid = list.filter((x) => x.kind === 'video').length; const nImg = list.length - nVid; if (!nVid || !nImg) v.kind = '';
  const shown = v.kind ? list.filter((x) => x.kind === v.kind) : list;
  const kindTabs = nVid && nImg ? h('div', { class: 'row', style: { gap: '6px', marginBottom: '12px' } }, [['', `Todos ${int(list.length)}`], ['image', `Imagens ${int(nImg)}`], ['video', `Vídeos ${int(nVid)}`]].map(([k, l]) => h('button', { class: `btn sm ${v.kind === k ? 'primary' : 'ghost'}`, 'aria-pressed': String(v.kind === k), onclick: () => { v.kind = k; refresh(); } }, l))) : null;
  const grid = list.length ? h('div', { class: 'studio-gallery' }, shown.map((x) => {
    if (x.kind === 'video') return videoCard(x);
    const learn = h('input', { type: 'checkbox', checked: x.learn, onchange: () => act(() => api.post('/api/studio/validated', { id: x.id, learn: learn.checked })) });
    const analyze = work(x.analyzed ? 'Ler de novo' : 'Ler com IA', async () => { await api.post(`/api/studio/validated/${x.id}/analyze`, {}); toast('Leitura pronta.'); refresh(); }, { cls: `btn sm ${x.analyzed ? 'ghost' : ''}`, ico: 'spark', title: 'A IA olha a imagem e descreve o formato, o texto, o gancho e por que funciona. Uma chamada ao modelo de texto.' });
    return h('div', { class: `studio-shot${cur && cur.id === x.id ? ' won' : ''}` },
      h('button', { class: 'shot', onclick: () => view(x), 'aria-label': `Ampliar ${x.name}` }, h('img', { src: x.url, loading: 'lazy', alt: x.name })),
      h('div', { class: 'meta' }, h('div', { class: 'tags' }, x.format_label ? badge(x.format_label, 'plain') : badge('sem leitura', 'warn'), x.code ? badge(x.code, 'info') : null),
        h('strong', { class: 'small', style: { overflowWrap: 'anywhere' } }, x.name),
        h('div', { class: 'small', style: { display: 'grid', gap: '1px', overflowWrap: 'anywhere' } }, h('span', null, h('span', { class: 'muted' }, 'Formato: '), x.format_label || '—'), h('span', null, h('span', { class: 'muted' }, 'Ângulo: '), x.angle || '—'), h('span', null, h('span', { class: 'muted' }, 'Avatar: '), x.avatar || '—')),
        x.perf ? h('div', { class: 'small' }, `30 dias: ${usd(x.perf.spend)} de gasto · ROAS ${roas(x.perf.roas)} · ${int(x.perf.purchases)} compra(s)`) : null,
        x.analyzed ? h('div', { class: 'small muted studio-clamp' }, x.analysis.why || x.analysis.summary) : null,
        h('label', { class: 'row small', style: { gap: '6px', cursor: 'pointer' }, title: 'Ligado: a leitura deste criativo e as suas observações entram como referência quando a IA escreve ângulos e prompts novos.' }, learn, 'Usar como referência'),
        x.variations ? h('div', { class: 'small muted' }, `${int(x.variations)} variação(ões) gerada(s)`) : null),
      h('div', { class: 'acts' },
        h('button', { class: 'btn sm primary', onclick: () => { v.id = x.id; v.draft = null; refresh(); } }, icon('spark', 14), 'Fazer variações'), analyze,
        x.analyzed ? h('button', { class: 'btn sm ghost', onclick: () => reading(x) }, 'Ver leitura') : null,
        h('button', { class: 'btn sm ghost icon-only', title: 'Nome, código e observações', 'aria-label': `Editar ${x.name}`, onclick: () => edit(x) }, icon('edit', 14)),
        h('button', { class: 'btn sm ghost icon-only', title: 'Apagar', 'aria-label': `Apagar ${x.name}`, onclick: async () => { if (await confirmDialog('Apagar criativo validado', `Apaga "${x.name}" daqui. As variações já geradas continuam na Galeria.`, 'Apagar', true)) act(() => api.post(`/api/studio/validated/${x.id}/delete`, {})); } }, icon('trash', 14))));
  })) : h('div', { class: 'empty' }, h('strong', null, 'Nenhum criativo validado ainda'), 'Envie as imagens e os vídeos dos seus anúncios. A IA lê cada imagem, faz variações e passa a usar o que elas têm em comum nos próximos criativos. Vídeo fica guardado para tocar, baixar e acompanhar o resultado.');
  root.append(card('Criativos validados', { sub: 'o que já funcionou · serve para fazer variações e para a IA saber o que está dando certo agora', tools: h('div', { class: 'row', style: { gap: '8px' } }, fileIn, h('button', { class: 'btn sm primary', onclick: () => fileIn.click() }, icon('plus', 14), 'Enviar criativos')) }, upBox, kindTabs, grid,
    list.length ? h('p', { class: 'small muted', style: { marginTop: '10px' } }, 'Imagem em PNG, JPEG ou WebP até 8 MB; vídeo em MP4, MOV ou WebM até 600 MB. O nome do arquivo vira o nome do criativo. Vídeo fica guardado para tocar, baixar e acompanhar o resultado; leitura pela IA e variações são só para imagem. "Usar como referência" vale para a etapa 2 (ângulos e prompts), onde dá para desligar tudo de uma vez e trabalhar sem esse contexto.') : null));

  if (!cur) return undefined;
  const kinds = h('div', { class: 'studio-formats' }, r.kinds.map((k) => { const b = h('button', { class: 'studio-format', 'aria-pressed': String(v.kinds.has(k.key)), title: k.desc, onclick: () => { if (v.kinds.has(k.key)) v.kinds.delete(k.key); else v.kinds.add(k.key); b.setAttribute('aria-pressed', String(v.kinds.has(k.key))); paint(); } },
    h('strong', null, k.label), h('span', null, k.desc), k.ref ? badge('parte da imagem original', 'plain') : null); return b; }));
  const note = area(v.note, 2, 'Opcional: o que você quer nessas variações. Ex.: "testar com homem de 60 anos", "fundo verde", "falar de memória em vez de foco".'); note.addEventListener('input', () => { v.note = note.value; });
  const count = h('select', { onchange: (e) => { v.count = Number(e.target.value); paint(); } }, [1, 2, 3].map((n) => h('option', { value: n, selected: n === v.count }, String(n))));
  const total = h('span', { class: 'small muted' });
  function paint() { const n = v.kinds.size * v.count; total.textContent = `${int(n)} variação(ões) · cerca de ${usd(n * d.estimate[ui.quality])}`; }
  root.append(card(`Variações de ${cur.name}`, { sub: 'escolha o que muda; o resto do criativo é mantido', tools: h('button', { class: 'btn sm ghost', onclick: () => { v.id = 0; v.draft = null; refresh(); } }, 'Fechar') },
    h('div', { class: 'row', style: { gap: '14px', alignItems: 'flex-start', flexWrap: 'wrap', marginBottom: '12px' } }, h('img', { class: 'studio-ref', src: cur.url, alt: cur.name }),
      h('div', { class: 'small', style: { flex: '1', minWidth: '220px' } }, cur.analyzed ? [h('div', null, cur.analysis.summary), cur.analysis.keep ? h('div', { class: 'muted', style: { marginTop: '4px' } }, `Manter: ${cur.analysis.keep}`) : null] : h('span', { class: 'muted' }, 'Ainda sem leitura da IA: ela será feita junto, antes de escrever as variações.'))),
    kinds, h('div', { style: { marginTop: '12px' } }, field('Pedido para estas variações', note)),
    h('div', { class: 'toolbar', style: { marginTop: '12px', alignItems: 'flex-end' } }, field('Quantas de cada tipo', count), ...pickers(d, paint), h('span', { class: 'spacer' }), total,
      work('Escrever as variações', async () => {
        if (!v.kinds.size) throw new Error('Escolha ao menos um tipo de variação.');
        const out = await api.post('/api/studio/variations', { ref_id: cur.id, kinds: [...v.kinds], count: v.count, note: v.note });
        v.draft = out.items.map((x) => ({ ...x, on: true })); refresh();
      }, { cls: 'btn primary', ico: 'spark', title: 'A IA olha o criativo e escreve um prompt para cada variação. Você revisa antes de gerar.' }))));
  paint();

  if (v.draft && v.draft.length) {
    const sum = h('span', { class: 'small muted' }); const boxes = [];
    const paintSum = () => { const n = v.draft.filter((x) => x.on).length; sum.textContent = `${int(n)} de ${int(v.draft.length)} marcada(s) · cerca de ${usd(n * d.estimate[ui.quality])}`; };
    const setAll = (on) => { v.draft.forEach((x, i) => { x.on = on; boxes[i].cb.checked = on; boxes[i].node.classList.toggle('off', !on); }); paintSum(); };
    const cards = v.draft.map((x, i) => {
      const t = area(x.prompt, 7); t.addEventListener('input', () => { x.prompt = t.value; stale.hidden = t.value.trim() === String(x.original || x.prompt).trim(); });
      if (x.original === undefined) x.original = x.prompt;
      const stale = h('span', { class: 'small muted', hidden: true }, 'Você editou o inglês; a tradução ao lado é do texto original.');
      const cb = h('input', { type: 'checkbox', checked: x.on, 'aria-label': 'Gerar esta variação', onchange: () => { x.on = cb.checked; node.classList.toggle('off', !x.on); paintSum(); } });
      const from = h('input', { type: 'checkbox', checked: x.use_ref, onchange: () => { x.use_ref = from.checked; } });
      const fmt = x.format ? (d.formats.find((f) => f.key === x.format) || {}).label || x.format : '';
      const node = h('article', { class: `studio-var${x.on ? '' : ' off'}` },
        h('header', null, h('label', { class: 'row', style: { gap: '8px', cursor: 'pointer' } }, cb, h('span', { class: 'num' }, String(i + 1)), h('strong', null, x.kind_label)),
          fmt ? badge(fmt, 'plain') : null, x.avatar ? badge(x.avatar, 'info') : null, h('span', { class: 'spacer' }),
          h('label', { class: 'row small', style: { gap: '6px', cursor: 'pointer' }, title: 'Ligado: a imagem original vai junto para o modelo de imagem, e o resultado fica bem parecido com ela. Desligado: a imagem é criada do zero só pelo texto.' }, from, 'Partir da imagem original')),
        x.change ? h('p', { class: 'what' }, h('b', null, 'O que muda: '), x.change) : null,
        x.image_text || x.image_text_pt ? h('div', { class: 'texts' },
          h('div', null, h('h5', null, 'Texto que aparece na imagem'), h('pre', null, x.image_text || '(sem texto)')),
          h('div', null, h('h5', null, 'Tradução'), h('pre', null, x.image_text_pt || '(sem tradução)'))) : null,
        h('div', { class: 'texts' },
          h('div', null, h('h5', null, 'Prompt em inglês (é o que vai para a IA de imagem; pode editar)'), t, stale),
          h('div', null, h('h5', null, 'Tradução do prompt'), h('div', { class: 'pt' }, x.prompt_pt || 'Sem tradução para este prompt.'))));
      boxes.push({ cb, node }); return node;
    });
    root.append(card('Variações para revisar', { sub: `${int(v.draft.length)} variação(ões) de ${cur.name} · nada foi gerado ainda`, tools: h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } },
      h('button', { class: 'btn sm ghost', onclick: () => setAll(true) }, 'Marcar todas'), h('button', { class: 'btn sm ghost', onclick: () => setAll(false) }, 'Desmarcar todas'), h('button', { class: 'btn sm ghost', onclick: () => { v.draft = null; refresh(); } }, 'Descartar')) },
    h('div', { class: 'studio-vars' }, cards),
    h('div', { class: 'studio-bar', style: { marginTop: '14px' } }, h('div', null, sum), work('Gerar as variações marcadas', async () => {
      const items = v.draft.filter((x) => x.on).map((x) => ({ ref_id: x.ref_id, kind: x.kind, format: x.format, variation: x.variation, prompt: x.prompt, use_ref: x.use_ref }));
      if (!items.length) throw new Error('Nenhuma variação marcada.');
      const out = await api.post('/api/studio/generate', { items, size: ui.size, quality: ui.quality });
      toast(`${out.queued} imagem(ns) na fila. Custo estimado: ${usd(out.estimate)}.`); v.draft = null; ui.tab = 'gallery'; ui.gal = { rating: '', format: '', angle: 'variation' }; refresh();
    }, { cls: 'btn primary', title: 'Envia para a API de imagens da OpenAI. Cada imagem é cobrada na sua conta da OpenAI.' }))));
    paintSum();
  }
  return undefined;
}

// ---- textos principais (primary text): validados, variações e textos novos para um criativo ------------------
async function renderTexts(root, d, { refresh }) {
  const p = d.product; const t = ui.txt;
  const r = await api.get('/api/studio/texts', { product: p.code });
  const val = r.texts.filter((x) => x.validated); const made = r.texts.filter((x) => !x.validated);
  const cur = val.find((x) => x.id === t.id) || null; if (!cur) t.id = 0;
  const act = async (fn, msg) => { try { await fn(); if (msg) toast(msg); refresh(); } catch (e) { toast(e.message, { error: true, ms: 9000 }); } };
  const copy = (s) => navigator.clipboard.writeText(s).then(() => toast('Texto copiado.'), () => toast('Não deu para copiar.', { error: true }));
  const creativeSel = (value, empty) => h('select', null, [['', empty], ...r.creatives.map((c) => [c.ref, `${c.name}${c.angle ? ` · ${c.angle}` : ''}`])].map(([v, l]) => h('option', { value: v, selected: v === (value || '') }, l)));
  const avList = () => h('datalist', { id: 'studio-text-avatars' }, d.avatars.map((a) => h('option', { value: a.name })));

  const add = async () => {
    const f = { body: area('', 14, 'Cole aqui o texto principal do anúncio, como está na Meta.\n\nPara colar vários de uma vez, separe um do outro com uma linha contendo só ---'), headline: text('', 'opcional'), creative: creativeSel('', 'Nenhum (texto solto)'),
      angle: text('', 'vazio = o ângulo do criativo escolhido'), avatar: text('', 'vazio = o avatar do criativo'), note: area('', 2, 'Opcional: onde rodou e com qual resultado.') };
    f.avatar.setAttribute('list', 'studio-text-avatars');
    const ok = await modal({ title: 'Textos validados', wide: true, body: h('div', { class: 'grid', style: { gap: '10px', minWidth: 0 } }, field('Texto principal (primary text)', f.body, 'no idioma do anúncio, com as quebras de linha'),
      h('div', { class: 'grid cols-2' }, field('Criativo em que ele roda', f.creative, 'o texto segue o ângulo deste criativo'), field('Título (headline)', f.headline, 'só quando for um texto; em lote fica vazio')), h('div', { class: 'grid cols-2' }, field('Ângulo', f.angle), field('Avatar', f.avatar)), avList(), field('Suas observações', f.note)),
    actions: [{ label: 'Cancelar', value: false, class: 'ghost' }, { label: 'Guardar', class: 'primary', onclick: async () => {
      const parts = f.body.value.split(/^\s*-{3,}\s*$/m).map((s) => s.trim()).filter(Boolean);
      if (!parts.length) { toast('Cole o texto.', { error: true }); return false; }
      try { const out = await api.post('/api/studio/texts/bulk', { product: p.code, validated: true, items: parts.map((body) => ({ body, headline: parts.length === 1 ? f.headline.value : '', creative: f.creative.value, angle: f.angle.value, avatar: f.avatar.value, note: f.note.value })) });
        toast(`${int(out.saved.length)} texto(s) guardado(s).`); return true; } catch (e) { toast(e.message, { error: true, ms: 8000 }); return false; } } }] });
    if (ok) refresh();
  };
  const edit = async (x) => {
    const f = { name: text(x.name), body: area(x.body, 12), body_pt: area(x.body_pt, 12, 'Tradução, só para você revisar'), headline: text(x.headline, 'opcional'), creative: creativeSel(x.creative, 'Nenhum (texto solto)'), angle: text(x.angle), avatar: text(x.avatar), note: area(x.note, 2) };
    f.avatar.setAttribute('list', 'studio-text-avatars');
    const ok = await modal({ title: x.name, wide: true, body: h('div', { class: 'grid', style: { gap: '10px', minWidth: 0 } }, h('div', { class: 'grid cols-2' }, field('Nome', f.name), field('Título (headline)', f.headline)),
      h('div', { class: 'grid cols-2' }, field('Texto principal', f.body), field('Tradução', f.body_pt, 'se você mudar o texto e não mexer aqui, a tradução antiga é apagada')),
      h('div', { class: 'grid cols-3' }, field('Criativo', f.creative), field('Ângulo', f.angle), field('Avatar', f.avatar)), avList(), field('Observações', f.note)),
    actions: [{ label: 'Cancelar', value: false, class: 'ghost' }, { label: 'Salvar', class: 'primary', onclick: async () => {
      const changed = f.body.value.trim() !== x.body; const same = f.body_pt.value.trim() === x.body_pt;
      try { await api.post('/api/studio/texts', { id: x.id, name: f.name.value, body: f.body.value, body_pt: changed && same ? undefined : f.body_pt.value, headline: f.headline.value, creative: f.creative.value, angle: f.angle.value, avatar: f.avatar.value, note: f.note.value }); return true; } catch (e) { toast(e.message, { error: true }); return false; } } }] });
    if (ok) refresh();
  };
  const textCard = (x) => {
    const learn = x.validated ? h('input', { type: 'checkbox', checked: x.learn, onchange: () => act(() => api.post('/api/studio/texts', { id: x.id, learn: learn.checked })) }) : null;
    return h('article', { class: `studio-var${cur && cur.id === x.id ? ' sel' : ''}` },
      h('header', null, h('strong', null, x.name), x.creative_name ? badge(x.creative_name, 'info') : null, x.angle ? badge(x.angle, 'plain') : null, x.avatar ? badge(x.avatar, 'plain') : null, !x.validated && x.vtype_label ? badge(x.vtype_label, 'plain') : null,
        h('span', { class: 'spacer' }), h('span', { class: 'small muted' }, `${int(x.words)} palavras${x.parent_name ? ` · variação de ${x.parent_name}` : ''}${x.variations ? ` · ${int(x.variations)} variação(ões)` : ''}`)),
      x.change ? h('p', { class: 'what' }, h('b', null, 'O que muda: '), x.change) : null,
      x.headline ? h('p', { class: 'what' }, h('b', null, 'Título: '), x.headline) : null,
      h('div', { class: x.body_pt ? 'texts' : 'texts one' }, h('div', null, h('h5', null, 'Texto principal'), h('pre', { class: 'long' }, x.body)), x.body_pt ? h('div', null, h('h5', null, 'Tradução'), h('div', { class: 'pt long' }, x.body_pt)) : null),
      x.note ? h('div', { class: 'small muted', style: { overflowWrap: 'anywhere' } }, `Observações: ${x.note}`) : null,
      h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap', alignItems: 'center' } },
        x.validated ? h('button', { class: 'btn sm primary', onclick: () => { t.id = x.id; t.draft = null; t.creative = x.creative; refresh(); } }, icon('spark', 14), 'Fazer variações') : null,
        h('button', { class: 'btn sm', onclick: () => copy(x.body) }, icon('copy', 14), 'Copiar'),
        !x.validated ? h('button', { class: 'btn sm ghost', title: 'Use quando este texto rodar e der resultado: ele passa a servir de base para variações e de referência para a IA.', onclick: () => act(() => api.post('/api/studio/texts', { id: x.id, validated: true }), `${x.name} agora é um texto validado.`) }, 'Marcar como validado') : null,
        h('button', { class: 'btn sm ghost icon-only', title: 'Editar', 'aria-label': `Editar ${x.name}`, onclick: () => edit(x) }, icon('edit', 14)),
        h('button', { class: 'btn sm ghost icon-only', title: 'Apagar', 'aria-label': `Apagar ${x.name}`, onclick: async () => { if (await confirmDialog('Apagar texto', `Apaga "${x.name}" daqui.${x.variations ? ' As variações dele continuam guardadas.' : ''}`, 'Apagar', true)) act(() => api.post(`/api/studio/texts/${x.id}/delete`, {})); } }, icon('trash', 14)),
        learn ? h('label', { class: 'row small', style: { gap: '6px', cursor: 'pointer', marginLeft: '6px' }, title: 'Ligado: a IA usa este texto como modelo de voz, ritmo e tamanho quando escreve textos novos e ângulos.' }, learn, 'Usar como referência') : null));
  };

  // 1 · validados
  root.append(card('Textos validados', { sub: 'textos principais que já deram resultado · base das variações e modelo de voz para a IA', tools: h('button', { class: 'btn sm primary', onclick: add }, icon('plus', 14), 'Adicionar textos') },
    val.length ? h('div', { class: 'studio-vars' }, val.map(textCard)) : h('div', { class: 'empty' }, h('strong', null, 'Nenhum texto validado ainda'), 'Cole aqui os textos principais dos anúncios que já funcionaram e diga em qual criativo cada um roda. As variações saem deles, sempre no ângulo do criativo.')));

  // 2 · variações do texto escolhido
  if (cur) {
    const kinds = h('div', { class: 'studio-formats' }, r.kinds.map((k) => { const b = h('button', { class: 'studio-format', 'aria-pressed': String(t.kinds.has(k.key)), title: k.desc, onclick: () => { if (t.kinds.has(k.key)) t.kinds.delete(k.key); else t.kinds.add(k.key); b.setAttribute('aria-pressed', String(t.kinds.has(k.key))); paint(); } }, h('strong', null, k.label), h('span', null, k.desc)); return b; }));
    const note = area(t.note, 2, 'Opcional: o que você quer nessas variações. Ex.: "abrir com uma pergunta", "falar com a filha, não com o pai", "tirar a parte do preço".'); note.addEventListener('input', () => { t.note = note.value; });
    const count = h('select', { onchange: (e) => { t.count = Number(e.target.value); paint(); } }, [1, 2, 3].map((n) => h('option', { value: n, selected: n === t.count }, String(n))));
    const follow = creativeSel(t.creative, 'Nenhum (só o texto)'); follow.addEventListener('change', () => { t.creative = follow.value; });
    const total = h('span', { class: 'small muted' }); function paint() { total.textContent = `${int(t.kinds.size * t.count)} texto(s)`; }
    root.append(card(`Variações de ${cur.name}`, { sub: 'escolha o que muda; o ângulo é o do criativo escolhido', tools: h('button', { class: 'btn sm ghost', onclick: () => { t.id = 0; t.draft = null; refresh(); } }, 'Fechar') },
      kinds, h('div', { style: { marginTop: '12px' } }, field('Pedido para estas variações', note)),
      h('div', { class: 'toolbar', style: { marginTop: '12px', alignItems: 'flex-end' } }, field('Quantas de cada tipo', count), field('Seguir o ângulo do criativo', follow), h('span', { class: 'spacer' }), total,
        work('Escrever as variações', async () => {
          if (!t.kinds.size) throw new Error('Escolha ao menos um tipo de variação.');
          const out = await api.post('/api/studio/texts/variations', { text_id: cur.id, kinds: [...t.kinds], count: t.count, note: t.note, creative: t.creative });
          t.draft = { title: `Variações de ${cur.name}`, items: out.items.map((x) => ({ ...x, on: true })) }; toast(`${int(out.items.length)} texto(s) para revisar, logo abaixo.`); refresh();
        }, { cls: 'btn primary', ico: 'spark', title: 'A IA escreve as variações com tradução. Você revisa e guarda só as que quiser. Uma chamada ao modelo de texto.' }))));
    paint();
  }

  // 3 · textos novos para um criativo
  const wc = t.wc; const wsel = creativeSel(wc.creative, 'Escolha o criativo'); wsel.addEventListener('change', () => { wc.creative = wsel.value; });
  const wnote = area(wc.note, 2, 'Opcional: o que você quer nesses textos.'); wnote.addEventListener('input', () => { wc.note = wnote.value; });
  const wcount = h('select', { onchange: (e) => { wc.count = Number(e.target.value); } }, [1, 2, 3, 4, 5, 6].map((n) => h('option', { value: n, selected: n === wc.count }, String(n))));
  root.append(card('Escrever para um criativo', { sub: 'textos novos no ângulo do criativo, com a voz dos seus textos validados' },
    r.creatives.length ? [h('div', { class: 'toolbar', style: { alignItems: 'flex-end' } }, field('Criativo', wsel), field('Quantos textos', wcount), h('span', { class: 'spacer' }),
      work('Escrever os textos', async () => {
        if (!wc.creative) throw new Error('Escolha o criativo.');
        const out = await api.post('/api/studio/texts/write', { product: p.code, creative: wc.creative, count: wc.count, note: wc.note });
        t.draft = { title: `Textos novos para ${out.creative.name}`, items: out.items.map((x) => ({ ...x, on: true })) }; toast(`${int(out.items.length)} texto(s) para revisar, logo abaixo.`); refresh();
      }, { cls: 'btn primary', ico: 'spark', title: 'A IA lê o que o criativo mostra e diz e escreve textos no mesmo ângulo. Uma chamada ao modelo de texto.' })),
    h('div', { style: { marginTop: '12px' } }, field('Pedido', wnote)),
    val.length ? null : h('p', { class: 'small muted', style: { marginTop: '10px' } }, 'Ainda não há texto validado: a IA vai escrever só com a oferta e o criativo. Com textos validados ela copia a voz do que já funciona.')]
      : h('div', { class: 'empty' }, h('strong', null, 'Nenhum criativo no Estúdio'), 'Envie os criativos na aba Validados (ou gere e use "Virar criativo" na Galeria). O texto é escrito no ângulo do criativo escolhido.')));

  // 4 · rascunhos para revisar
  if (t.draft && t.draft.items.length) {
    const items = t.draft.items; const sum = h('span', { class: 'small muted' }); const boxes = [];
    const paintSum = () => { sum.textContent = `${int(items.filter((x) => x.on).length)} de ${int(items.length)} marcado(s)`; };
    const setAll = (on) => { items.forEach((x, i) => { x.on = on; boxes[i].cb.checked = on; boxes[i].node.classList.toggle('off', !on); }); paintSum(); };
    const cards = items.map((x, i) => {
      if (x.original === undefined) x.original = x.body;
      const ta = area(x.body, 11); const stale = h('span', { class: 'small muted', hidden: x.body.trim() === x.original.trim() }, 'Você editou o texto; a tradução ao lado é do original e não será guardada.');
      ta.addEventListener('input', () => { x.body = ta.value; stale.hidden = ta.value.trim() === x.original.trim(); });
      const cb = h('input', { type: 'checkbox', checked: x.on, 'aria-label': 'Guardar este texto', onchange: () => { x.on = cb.checked; node.classList.toggle('off', !x.on); paintSum(); } });
      const node = h('article', { class: `studio-var${x.on ? '' : ' off'}` },
        h('header', null, h('label', { class: 'row', style: { gap: '8px', cursor: 'pointer' } }, cb, h('span', { class: 'num' }, String(i + 1)), h('strong', null, x.vtype_label)), x.creative_name ? badge(x.creative_name, 'info') : null, x.angle ? badge(x.angle, 'plain') : null, x.avatar ? badge(x.avatar, 'plain') : null,
          h('span', { class: 'spacer' }), h('button', { class: 'btn sm ghost', onclick: () => copy(x.body) }, icon('copy', 14), 'Copiar')),
        x.change ? h('p', { class: 'what' }, h('b', null, x.parent ? 'O que muda: ' : 'Como conta o ângulo: '), x.change) : null,
        x.headline ? h('p', { class: 'what' }, h('b', null, 'Título: '), x.headline) : null,
        h('div', { class: 'texts' }, h('div', null, h('h5', null, 'Texto principal (pode editar)'), ta, stale), h('div', null, h('h5', null, 'Tradução'), h('div', { class: 'pt' }, x.body_pt || 'Sem tradução para este texto.'))));
      boxes.push({ cb, node }); return node;
    });
    root.append(card('Textos para revisar', { sub: `${t.draft.title} · nada foi guardado ainda`, tools: h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } },
      h('button', { class: 'btn sm ghost', onclick: () => setAll(true) }, 'Marcar todos'), h('button', { class: 'btn sm ghost', onclick: () => setAll(false) }, 'Desmarcar todos'), h('button', { class: 'btn sm ghost', onclick: () => { t.draft = null; refresh(); } }, 'Descartar')) },
    h('div', { class: 'studio-vars' }, cards),
    h('div', { class: 'studio-bar', style: { marginTop: '14px' } }, h('div', null, sum), work('Guardar os marcados', async () => {
      const keep = items.filter((x) => x.on && x.body.trim()); if (!keep.length) throw new Error('Nenhum texto marcado.');
      const out = await api.post('/api/studio/texts/bulk', { product: p.code, origin: 'ia', items: keep.map((x) => ({ body: x.body, body_pt: x.body.trim() === x.original.trim() ? x.body_pt : '', headline: x.headline, change: x.change, parent_id: x.parent_id || undefined, vtype: x.vtype, creative: x.creative, angle: x.angle, avatar: x.avatar })) });
      toast(`${int(out.saved.length)} texto(s) guardado(s) em Textos criados.`); t.draft = null; refresh();
    }, { cls: 'btn primary', title: 'Guarda os textos marcados na lista Textos criados, com o nome padrão (PH-TXT03-V2).' }))));
    paintSum();
  }

  // 5 · criados
  if (made.length) {
    const shown = t.all ? made : made.slice(0, 12);
    root.append(card('Textos criados', { sub: `${int(made.length)} variação(ões) e textos novos · copie para o anúncio; o que der resultado, marque como validado` },
      h('div', { class: 'studio-vars' }, shown.map(textCard)),
      made.length > shown.length ? h('div', { style: { marginTop: '12px' } }, h('button', { class: 'btn sm ghost', onclick: () => { t.all = true; refresh(); } }, `Mostrar os ${int(made.length)}`)) : null));
  }

  // 6 · resultado de cada texto que rodou na Meta
  {
    const tr = await api.get('/api/studio/texts/results', { days: t.days });
    const one = (v) => (v == null ? '—' : pct(v, 2)); const n1 = (v) => (Math.abs(v - Math.round(v)) < 0.05 ? int(Math.round(v)) : v.toFixed(1).replace('.', ','));
    const open = (x) => modal({ title: x.studio ? x.studio.name : 'Texto que rodou na Meta', wide: true, body: h('div', { class: 'grid', style: { gap: '12px', minWidth: 0 } },
      h('div', { class: 'small muted' }, `${int(x.words)} palavras · ${int(x.ads)} anúncio(s) em ${int(x.accounts)} conta(s)${x.first ? ` · de ${dateBr(x.first)} a ${dateBr(x.last)}` : ''}${x.estimated ? ' · parte do resultado é repartida pela entrega de cada texto (estimativa)' : ''}`),
      h('article', { class: 'studio-var' }, h('div', { class: 'texts one' }, h('div', null, h('h5', null, 'Texto principal'), h('pre', { class: 'long' }, x.body || '(texto não lido)')))),
      x.creatives.length ? dataTable({ rows: x.creatives, tight: true, columns: [{ key: 'name', label: 'Rodou com o criativo', align: 'l' }, { key: 'spend', label: 'Gasto', render: (c) => usd(c.spend) }, { key: 'revenue', label: 'Comissão', render: (c) => usd(c.revenue) }, { key: 'purchases', label: 'Compras', render: (c) => n1(c.purchases) }, { key: 'roas', label: 'ROAS', render: (c) => roas(c.roas) }] }) : null),
    actions: [{ label: 'Fechar', value: false, class: 'ghost' }, { label: 'Copiar texto', class: 'primary', onclick: async () => { await copy(x.body); return false; } }] });
    const keep = (x) => act(async () => { const top = x.creatives.find((c) => c.ref && r.creatives.some((k) => k.ref === c.ref)); await api.post('/api/studio/texts', { product: p.code, body: x.body, validated: true, creative: top ? top.ref : '' }); }, 'Texto guardado nos validados.');
    const syncBtn = work('Ler textos agora', async () => { const s = await api.post('/api/studio/texts/results/sync', {}); toast(s.skipped ? s.message : `${int(s.ads_read)} anúncio(s) lido(s)${s.ads_pending ? `, faltam ${int(s.ads_pending)}` : ''}; ${int(s.rows)} linha(s) de entrega por texto${s.errors && s.errors.length ? `. Aviso: ${s.errors[0]}` : '.'}`, { ms: 9000 }); refresh(); }, { cls: 'btn sm', title: 'Lê na Meta o texto dos anúncios novos e a entrega por texto (só leitura). Sozinho, isso acontece a cada 30 minutos.' });
    root.append(card('Resultado por texto', { flush: true, sub: 'o texto principal de cada anúncio, lido da Meta · soma todos os anúncios que rodam com ele',
      tools: h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } }, h('div', { class: 'seg', role: 'group', 'aria-label': 'Período' }, PERIODS.map(([n, l]) => h('button', { 'aria-pressed': String(t.days === n), onclick: () => { t.days = n; refresh(); } }, l))), syncBtn) },
    dataTable({ rows: tr.texts, sort: { key: 'spend', dir: 'desc' }, tight: true, sticky: true, maxHeight: '60vh', emptyText: 'Nenhum texto lido ainda. Use "Ler textos agora".', onRowClick: open, columns: [
      { key: 'preview', label: 'Texto', align: 'l', class: 'name', render: (x) => h('span', { style: { display: 'grid', maxWidth: '420px' } }, h('span', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } }, x.studio ? badge(x.studio.name, x.studio.validated ? 'ok' : 'info') : badge('sem cadastro', ''), x.estimated ? badge('repartido', 'plain') : null), h('span', { class: 'small studio-clamp', style: { WebkitLineClamp: '2' } }, x.preview || '(texto não lido)')) },
      { key: 'spend', label: 'Gasto', render: (x) => usd(x.spend) }, { key: 'revenue', label: 'Comissão', render: (x) => usd(x.revenue) },
      { key: 'profit', label: 'Resultado', render: (x) => h('span', { class: x.profit >= 0 ? 'pos' : 'neg' }, usd(x.profit)) }, { key: 'roas', label: 'ROAS', render: (x) => roas(x.roas) },
      { key: 'purchases', label: 'Compras', render: (x) => n1(x.purchases) }, { key: 'cpa', label: 'CPA', render: (x) => (x.cpa != null ? usd(x.cpa) : '—') },
      { key: 'ctr', label: 'CTR (link)', title: 'Cliques no link ÷ impressões na Meta, só deste texto.', render: (x) => one(x.ctr) }, { key: 'cpm', label: 'CPM', render: (x) => (x.cpm != null ? usd(x.cpm) : '—') },
      { key: 'ads', label: 'Anúncios', render: (x) => `${int(x.ads)} em ${int(x.accounts)} conta(s)` },
      { key: 'creatives', label: 'Criativos', align: 'l', sortable: false, render: (x) => h('span', { class: 'small' }, x.creatives.slice(0, 2).map((c) => c.name).join(', ') || '—') },
      { key: 'act', label: '', sortable: false, render: (x) => (x.studio || !x.body ? null : h('button', { class: 'btn sm ghost', title: 'Guarda este texto nos Textos validados deste produto, ligado ao criativo com que mais rodou.', onclick: (e) => { e.stopPropagation(); keep(x); } }, 'Guardar como validado')) }] }),
    h('p', { class: 'small muted', style: { padding: '10px 16px 14px', margin: 0 } }, `${dateBr(tr.from)} a ${dateBr(tr.to)} · ${tr.known.share == null ? '—' : pct(tr.known.share, 0)} do gasto com o texto identificado (${usd(tr.known.spend)} de ${usd(tr.total.spend)})`
      + `${tr.unread.spend > 0 ? ` · ${usd(tr.unread.spend)} em anúncios sem texto lido (contas sem acesso, NewsBreak, anúncios apagados)` : ''}${tr.unsplit.spend > 0 ? ` · ${usd(tr.unsplit.spend)} em anúncios com vários textos ainda sem a divisão da Meta` : ''}`
      + `${tr.last_sync ? ` · lido ${ago(tr.last_sync.at)}${tr.last_sync.ads_pending ? `, faltam ${int(tr.last_sync.ads_pending)} anúncio(s)` : ''}` : ''}. Em anúncio com vários textos, compras e comissão são repartidas pela parte do gasto de cada texto.`)));
  }
  return undefined;
}

// ---- mercado: o que os concorrentes estão rodando (biblioteca do GetHookd) e o arquivo de referências --------
const SCORE_SETS = { top: ['Vencedores e escalando', 'winning,optimized,scaling'], winning: ['Só vencedores', 'winning'], all: ['Qualquer desempenho', ''] };
async function renderMarket(root, d, { refresh }) {
  const p = d.product; const m = ui.mk;
  const r = await api.get('/api/studio/market', { product: p.code });
  const act = async (fn, msg) => { try { const out = await fn(); if (msg) toast(typeof msg === 'function' ? msg(out) : msg); refresh(); } catch (e) { toast(e.message, { error: true, ms: 9000 }); } };
  if (!r.configured) root.append(h('div', { class: 'note warn' }, 'Falta o token da API do GetHookd para buscar os anúncios do mercado. ', h('a', { href: '#/config' }, 'Cadastrar em Configurações › GetHookd')));

  const sel = (key, options) => h('select', { onchange: (e) => { m[key] = e.target.value; } }, options.map(([v, l]) => h('option', { value: v, selected: String(m[key]) === String(v) }, l)));
  const q = text(m.q, 'memory loss, brain fog, honey trick…'); q.addEventListener('input', () => { m.q = q.value; });
  const country = text(m.country, 'US'); country.addEventListener('input', () => { m.country = country.value; });
  const run = async (page) => {
    const out = await api.post('/api/studio/market/search', { query: m.q, niche: m.niche, format: m.format, scores: SCORE_SETS[m.scores][1], min_days: m.min_days, country: m.country, sort: m.sort, page, per_page: 20 });
    m.page = page; m.results = page > 1 && m.results ? { ...out, ads: [...m.results.ads, ...out.ads] } : out; refresh();
  };
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && r.configured) run(1).catch((err) => toast(err.message, { error: true, ms: 9000 })); });
  const credits = r.credits && Number.isFinite(r.credits.remaining) ? `${String(r.credits.remaining).replace('.', ',')} créditos restantes no GetHookd` : 'cada anúncio devolvido gasta crédito do seu plano do GetHookd';
  root.append(card('Buscar no mercado', { sub: `anúncios que estão rodando agora na Meta · ${credits}` },
    h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '10px', alignItems: 'end' } }, h('div', { style: { gridColumn: 'span 2', minWidth: 0 } }, field('O que procurar (em inglês)', q)), field('Nicho', sel('niche', [['', 'Todos'], ...Object.entries(r.niches)])), field('Formato', sel('format', [['', 'Todos'], ...Object.entries(r.formats)])),
      field('Desempenho', sel('scores', Object.entries(SCORE_SETS).map(([k, v]) => [k, v[0]]))), field('No ar há pelo menos', sel('min_days', [[0, 'qualquer tempo'], [7, '7 dias'], [14, '14 dias'], [30, '30 dias'], [60, '60 dias'], [90, '90 dias']])),
      field('País', country), field('Ordem', sel('sort', Object.entries(r.sorts))),
      r.configured ? work('Buscar', () => run(1), { cls: 'btn primary', ico: 'search', title: 'Busca 20 anúncios na biblioteca do GetHookd. Gasta crédito do seu plano.' }) : null),
    h('p', { class: 'small muted', style: { marginTop: '10px' } }, 'Anúncio que fica muito tempo no ar e é reutilizado várias vezes costuma ser anúncio que dá resultado. Guarde os melhores no arquivo de referências: a IA passa a usá-los para montar o resumo da oferta, os avatares, os ângulos e os prompts.')));

  const full = (x) => modal({ title: x.brand || 'Anúncio', wide: true, body: h('div', { class: 'studio-read' }, x.image ? h('img', { src: x.image, alt: 'Imagem do anúncio', style: { maxWidth: '100%', maxHeight: '60vh', objectFit: 'contain', borderRadius: 'var(--radius-sm)' } }) : null,
    h('div', null, x.title ? h('h4', null, x.title) : null, h('pre', { style: { whiteSpace: 'pre-wrap', font: 'inherit', fontSize: '13.5px' } }, x.body || '(sem texto)'),
      h('p', { class: 'small muted' }, [x.days_active ? `${int(x.days_active)} dias no ar` : null, x.score || null, x.spend ? `gasto estimado ${x.spend}` : null, x.used_count ? `reutilizado ${int(x.used_count)}×` : null, x.page_type ? `página: ${x.page_type}` : null, x.landing_host || null].filter(Boolean).join(' · ')),
      x.analyzed ? h('div', null, ...Object.entries(r.analysis_fields).filter(([k]) => x.analysis[k]).map(([k, l]) => h('section', null, h('h4', null, l), k === 'text_in_image' ? h('pre', { style: { whiteSpace: 'pre-wrap', font: 'inherit' } }, x.analysis[k]) : h('p', null, x.analysis[k])))) : null,
      x.share_url ? h('a', { class: 'btn sm', href: x.share_url, target: '_blank', rel: 'noopener' }, 'Abrir no GetHookd') : null)), actions: [{ label: 'Fechar', value: null, class: 'primary' }] });
  const shot = (x) => (x.image ? h('button', { class: 'shot', onclick: () => full(x), 'aria-label': 'Ver o anúncio inteiro' }, h('img', { src: x.image, loading: 'lazy', alt: `Anúncio de ${x.brand || 'anunciante'}` }))
    : h('button', { class: 'shot state', style: { cursor: 'pointer' }, onclick: () => full(x) }, icon('eye', 22), h('span', null, 'Sem imagem. Ver o texto.')));
  const facts = (x) => h('div', { class: 'tags' }, x.score ? badge(x.score, /venc|winn/i.test(x.score) ? 'good' : 'info') : null, x.days_active ? badge(`${int(x.days_active)} dias`, 'plain') : null, x.format ? badge(x.format, 'plain') : null);
  const clamp = { display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere', fontSize: '12.5px', color: 'var(--ink-2)' };

  if (m.results) {
    const ads = m.results.ads; const keep = (x, product) => act(() => api.post('/api/studio/market/swipe', { ad_id: x.ad_id, product, query: m.q }).then((o) => { x.saved = true; return o; }), product ? `Guardado nas referências de ${p.name}.` : 'Guardado nas referências gerais.');
    root.append(card(`Resultado (${int(ads.length)})`, { sub: m.results.used_credits ? `esta busca gastou ${String(m.results.used_credits).replace('.', ',')} crédito(s)` : 'clique na imagem para ler o anúncio inteiro' },
      ads.length ? h('div', { class: 'studio-gallery' }, ads.map((x) => h('div', { class: `studio-shot${x.saved ? ' won' : ''}` }, shot(x),
        h('div', { class: 'meta' }, facts(x), h('strong', { style: { overflowWrap: 'anywhere' } }, x.brand || 'Anunciante'), h('div', { style: clamp }, x.title || x.body || '')),
        h('div', { class: 'acts' }, x.saved ? badge('guardado', 'good') : h('button', { class: 'btn sm ghost', onclick: () => keep(x, p.code), title: `Guarda como referência só para ${p.name}` }, icon('check', 14), `Guardar para ${p.code}`),
          x.saved ? null : h('button', { class: 'btn sm ghost', onclick: () => keep(x, ''), title: 'Guarda como referência para todos os produtos' }, 'Geral')))))
        : h('div', { class: 'empty' }, h('strong', null, 'Nada encontrado'), 'Tente outras palavras, menos dias no ar ou qualquer desempenho.'),
      m.results.more ? h('div', { class: 'toolbar', style: { marginTop: '12px' } }, h('span', { class: 'spacer' }), work('Buscar mais 20', () => run(m.page + 1), { cls: 'btn' })) : null));
  }

  const list = r.swipes.filter((x) => !m.cat || x.category === m.cat);
  const catSel = (x) => h('select', { class: 'sm', title: 'Tipo de funil', onchange: (e) => act(() => api.post(`/api/studio/market/swipe/${x.id}`, { category: e.target.value })) }, Object.entries(r.categories).map(([k, l]) => h('option', { value: k, selected: x.category === k }, l)));
  const unread = r.swipes.filter((x) => !x.analyzed);
  root.append(card(`Arquivo de referências (${int(r.counts.total)})`, { sub: `${int(r.counts.learning)} entram como contexto da IA · ${int(r.counts.read)} já lidas pela IA` },
    h('div', { class: 'toolbar' }, tabs([{ id: '', label: 'Todas' }, ...Object.entries(r.categories).map(([k, l]) => ({ id: k, label: l }))], m.cat, (id) => { m.cat = id; refresh(); }), h('span', { class: 'spacer' }),
      unread.length && d.config.configured ? work(`Ler ${int(Math.min(unread.length, 10))} com IA`, async () => { let ok = 0; for (const x of unread.slice(0, 10)) { try { await api.post(`/api/studio/market/swipe/${x.id}/analyze`, {}); ok++; } catch (e) { toast(`${x.brand}: ${e.message}`, { error: true, ms: 8000 }); break; } } toast(`${ok} referência(s) lida(s).`); refresh(); }, { cls: 'btn', title: 'A IA olha a imagem e o texto de cada anúncio e escreve o gancho, a ideia e por que deve funcionar. Usa a sua chave da OpenAI.' }) : null,
      r.counts.learning && d.config.configured ? work('Refazer resumo e avatares com o mercado', async () => { const out = await api.post('/api/studio/research', { code: p.code }); toast(`Resumo atualizado com ${int(out.market_ads)} anúncio(s) do mercado; ${int(out.added)} avatar(es) novo(s).`); ui.tab = 'offer'; refresh(); }, { cls: 'btn primary', title: 'Usa o contexto da oferta mais as referências guardadas para reescrever o resumo da oferta e acrescentar avatares.' }) : null),
    list.length ? h('div', { class: 'studio-gallery', style: { marginTop: '12px' } }, list.map((x) => h('div', { class: `studio-shot${x.learn ? '' : ' off'}` }, shot(x),
      h('div', { class: 'meta' }, h('div', { class: 'tags' }, badge(x.product || 'geral', x.product ? 'info' : 'plain'), x.analyzed ? badge('lida', 'good') : null, x.days_active ? badge(`${int(x.days_active)} dias`, 'plain') : null),
        h('strong', { style: { overflowWrap: 'anywhere' } }, x.brand || 'Anunciante'), h('div', { style: clamp }, (x.analyzed && x.analysis.hook) || x.title || x.body || '')),
      h('div', { class: 'acts' }, catSel(x),
        d.config.configured ? h('button', { class: 'btn sm ghost', onclick: () => act(() => api.post(`/api/studio/market/swipe/${x.id}/analyze`, {}), 'Leitura pronta.') }, x.analyzed ? 'Ler de novo' : 'Ler com IA') : null,
        h('button', { class: 'btn sm ghost', title: x.learn ? 'Deixar de usar como contexto da IA' : 'Voltar a usar como contexto da IA', onclick: () => act(() => api.post(`/api/studio/market/swipe/${x.id}`, { learn: !x.learn })) }, x.learn ? 'Não usar' : 'Usar'),
        h('button', { class: 'btn sm ghost', 'aria-label': 'Apagar referência', onclick: async () => { if (await confirmDialog('Apagar referência', 'Ela sai do arquivo e deixa de entrar no contexto da IA.', 'Apagar', true)) act(() => api.post(`/api/studio/market/swipe/${x.id}/delete`, {})); } }, icon('trash', 14))))))
      : h('div', { class: 'empty' }, h('strong', null, 'Nenhuma referência guardada'), 'Busque acima e guarde os anúncios que mais chamam atenção. Separe por tipo de funil: VSL, captura de lead e loja pedem anúncios diferentes.')));
  return undefined;
}

// ---- livre: só o prompt, sem contexto ----------------------------------------------------------------------
function renderFree(root, d, { refresh }) {
  const p = d.product; const fr = ui.free;
  const box = area(fr.prompt, 8, 'Descreva a imagem: a cena, a arrumação, o texto exato que aparece (entre aspas), o estilo. Em inglês o resultado costuma sair melhor.'); box.addEventListener('input', () => { fr.prompt = box.value; paint(); });
  const n = h('select', { onchange: (e) => { fr.n = Number(e.target.value); paint(); } }, [1, 2, 3, 4].map((x) => h('option', { value: x, selected: x === fr.n }, String(x))));
  const total = h('span', { class: 'small muted' }); function paint() { total.textContent = `${int(fr.n)} imagem(ns) · cerca de ${usd(fr.n * d.estimate[ui.quality])}`; }
  root.append(card('Imagem livre', { sub: 'sem contexto nenhum: só o que você escrever vai para o modelo de imagem' }, box,
    h('div', { class: 'toolbar', style: { marginTop: '12px', alignItems: 'flex-end' } }, field('Quantas', n), ...pickers(d, paint), h('span', { class: 'spacer' }), total,
      work('Gerar', async () => {
        if (box.value.trim().length < 20) throw new Error('Escreva um prompt um pouco maior.');
        const out = await api.post('/api/studio/generate', { items: Array.from({ length: fr.n }, (_, i) => ({ free: true, product: p.code, variation: i + 1, prompt: box.value })), size: ui.size, quality: ui.quality });
        toast(`${out.queued} imagem(ns) na fila. Custo estimado: ${usd(out.estimate)}.`); ui.tab = 'gallery'; ui.gal = { rating: '', format: '', angle: 'free' }; refresh();
      }, { cls: 'btn primary', title: 'Envia o prompt para a API de imagens da OpenAI. Cada imagem é cobrada na sua conta da OpenAI.' })),
    h('p', { class: 'small muted', style: { marginTop: '10px' } }, `Aqui não entram resumo da oferta, avatar, ângulo, formato, criativos validados nem as suas instruções da IA. As imagens ficam na Galeria do produto ${p.name} e podem virar criativo como as outras. A única coisa acrescentada ao seu texto são as regras de conteúdo que você salva em IA e ajustes.`)));
  paint();
  return undefined;
}

// ---- transcrição: áudio ou vídeo vira texto (AssemblyAI) ----------------------------------------------------
const trState = { lang: 'auto', url: '', busy: null };
const sizeText = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(2).replace('.', ',')} GB` : b >= 1048576 ? `${(b / 1048576).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const clock = (s) => { const n = Math.round(Number(s) || 0); const hh = Math.floor(n / 3600); const mm = Math.floor((n % 3600) / 60); const ss = n % 60; return hh ? `${hh} h ${String(mm).padStart(2, '0')} min` : `${mm} min ${String(ss).padStart(2, '0')} s`; };
async function renderTranscribe(root, d, { refresh, softRefresh }) {
  const p = d.product;
  const r = await api.get('/api/studio/transcripts', { product: p.code });
  if (!r.configured) root.append(h('div', { class: 'note warn' }, 'Falta a chave da API da AssemblyAI. ', h('a', { href: '#/config' }, 'Cadastrar em Configurações › AssemblyAI')));
  const act = async (fn, msg) => { try { const out = await fn(); if (msg) toast(typeof msg === 'function' ? msg(out) : msg); refresh(); } catch (e) { toast(e.message, { error: true, ms: 9000 }); } };
  const lang = h('select', { 'aria-label': 'Idioma do áudio', onchange: (e) => { trState.lang = e.target.value; } }, Object.entries(r.languages).map(([k, l]) => h('option', { value: k, selected: k === trState.lang }, l)));

  // envio do arquivo em pedaços: aguenta vídeo grande e continua de onde parou se um pedaço falhar
  const status = h('div', { class: 'small muted', role: 'status' }); const bar = h('div', { class: 'studio-progress', hidden: true }, h('span'));
  const raw = async (path, body) => { const res = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body }); const data = await res.json().catch(() => ({})); if (!res.ok) throw new Error(data.error || `Falha no envio (${res.status}).`); return data; };
  const sendFile = async (f) => {
    if (trState.busy) return; if (f.size > r.max_bytes) { toast('O arquivo passa de 2,2 GB, o limite da AssemblyAI. Envie só o áudio ou um vídeo menor.', { error: true, ms: 9000 }); return; }
    trState.busy = f.name; bar.hidden = false; pick.disabled = true; status.dataset.editing = '1';
    let id = 0;
    try {
      const c = await api.post('/api/studio/transcripts', { product: p.code, name: f.name, size: f.size, language: trState.lang }); id = c.transcript.id; const step = c.transcript.chunk;
      let at = 0; let tries = 0;
      while (at < f.size) {
        status.textContent = `Enviando ${f.name}: ${sizeText(at)} de ${sizeText(f.size)} (${Math.floor((at / f.size) * 100)}%). Não feche esta aba.`; bar.firstChild.style.width = `${(at / f.size) * 100}%`;
        try { const out = await raw(`/api/studio/transcripts/${id}/chunk?offset=${at}`, f.slice(at, Math.min(f.size, at + step))); at = out.received; tries = 0; }
        catch (e) { if (++tries > 4) throw e; await new Promise((ok) => setTimeout(ok, 1500 * tries)); }
      }
      bar.firstChild.style.width = '100%'; status.textContent = 'Arquivo recebido. Mandando para a AssemblyAI…';
      await api.post(`/api/studio/transcripts/${id}/finish`, {});
      toast('Arquivo enviado. A transcrição aparece aqui quando ficar pronta.');
    } catch (e) { toast(`${f.name}: ${e.message}`, { error: true, ms: 10000 }); if (id) api.post(`/api/studio/transcripts/${id}/delete`, {}).catch(() => {}); }
    trState.busy = null; delete status.dataset.editing; refresh();
  };
  const fileIn = h('input', { type: 'file', accept: 'audio/*,video/*,.mp3,.wav,.m4a,.aac,.ogg,.flac,.mp4,.mov,.webm,.m4v', hidden: true, onchange: () => { const f = fileIn.files[0]; if (f) sendFile(f); } });
  const pick = h('button', { class: 'btn primary', disabled: !r.configured, onclick: () => fileIn.click() }, icon('plus', 14), 'Enviar áudio ou vídeo');
  const urlIn = text(trState.url, 'ou cole o link direto do arquivo (https://…/video.mp4)'); urlIn.addEventListener('input', () => { trState.url = urlIn.value; }); urlIn.style.flex = '1'; urlIn.style.minWidth = '240px';
  root.append(card('Transcrever áudio ou vídeo', { sub: `VSL, criativo em vídeo, áudio de depoimento · pela AssemblyAI, com a sua chave · cerca de ${usd(r.price_hour)} por hora de áudio` },
    h('div', { class: 'toolbar', style: { alignItems: 'flex-end' } }, field('Idioma do áudio', lang), fileIn, pick),
    h('div', { class: 'toolbar', style: { marginTop: '10px' } }, urlIn, work('Transcrever pelo link', async () => {
      if (!urlIn.value.trim()) throw new Error('Cole o link do arquivo.');
      await api.post('/api/studio/transcripts', { product: p.code, url: urlIn.value.trim(), language: trState.lang }); trState.url = ''; toast('Pedido enviado. A transcrição aparece aqui quando ficar pronta.'); refresh();
    }, { cls: 'btn', title: 'A AssemblyAI baixa o arquivo direto do link. Precisa ser o link do arquivo em si, aberto para qualquer um; página de player não serve.' })),
    bar, status,
    h('p', { class: 'small muted', style: { marginTop: '10px' } }, 'Arquivo de até 2,2 GB (MP3, WAV, M4A, MP4, MOV, WebM e outros). Vídeo pode ir inteiro: só o áudio é usado. O arquivo passa pelo painel só para ser repassado e é apagado em seguida; o que fica guardado é o texto. Uma VSL de 1 hora costuma levar poucos minutos.')));

  const LABEL = { uploading: ['envio pela metade', 'warn'], sending: ['mandando para a AssemblyAI', 'info'], queued: ['na fila', 'info'], processing: ['transcrevendo', 'info'], completed: ['pronta', 'good'], error: ['falhou', 'bad'] };
  const open = async (t) => {
    const full = (await api.get(`/api/studio/transcripts/${t.id}`)).transcript; const box = area(full.text, 18); box.readOnly = true;
    const copy = () => navigator.clipboard.writeText(full.text).then(() => toast('Transcrição copiada.'), () => toast('Não deu para copiar.', { error: true }));
    await modal({ title: full.name, wide: true, body: h('div', null, h('p', { class: 'small muted', style: { marginTop: 0 } }, `${clock(full.duration)} · ${int(full.words)} palavras · ${int(full.chars)} caracteres${full.detected ? ` · idioma ${full.detected}` : ''}`), box),
      actions: [{ label: 'Fechar', value: false, class: 'ghost' }, { label: 'Copiar tudo', class: 'primary', onclick: async () => { await copy(); return false; } }] });
  };
  const toContext = async (t) => {
    const mode = await modal({ title: 'Usar no contexto da oferta', body: h('p', { style: { margin: 0, maxWidth: '520px' } }, `O texto de "${t.name}" (${int(t.chars)} caracteres) vai para o Contexto da oferta de ${p.name}, na etapa 1. É dele que a IA tira o resumo da oferta e os avatares.`),
      actions: [{ label: 'Cancelar', value: false, class: 'ghost' }, { label: 'Substituir o contexto', value: 'replace' }, { label: 'Acrescentar ao fim', value: 'append', class: 'primary' }] });
    if (mode) act(() => api.post(`/api/studio/transcripts/${t.id}/context`, { mode }), (o) => `Contexto da oferta atualizado (${int(o.chars)} caracteres). Agora dá para montar o resumo e os avatares na etapa 1.`);
  };
  const rows = r.transcripts.map((t) => { const [label, kind] = LABEL[t.status] || [t.status, 'plain']; const done = t.status === 'completed';
    return h('div', { class: 'studio-angle' }, h('div', { class: 'body' },
      h('div', { class: 'head' }, h('strong', { style: { overflowWrap: 'anywhere' } }, t.name), badge(label, kind), ['sending', 'queued', 'processing'].includes(t.status) ? h('span', { class: 'spin' }) : null),
      h('div', { class: 'small muted' }, [t.source === 'url' ? `link de ${t.origin}` : t.bytes ? sizeText(t.bytes) : null, done ? clock(t.duration) : null, done ? `${int(t.words)} palavras` : null, done && t.cost != null ? `cerca de ${usd(t.cost)}` : null, ago(t.created_at)].filter(Boolean).join(' · ')),
      t.error ? h('div', { class: 'small neg', style: { overflowWrap: 'anywhere' } }, t.error) : null, done ? h('div', { class: 'small studio-clamp' }, t.preview) : null,
      done ? h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap', marginTop: '6px' } },
        h('button', { class: 'btn sm primary', onclick: () => toContext(t) }, 'Usar no contexto da oferta'), h('button', { class: 'btn sm', onclick: () => open(t) }, 'Ver e copiar'),
        h('a', { class: 'btn sm ghost', href: `/api/studio/transcripts/${t.id}/file`, download: '' }, icon('download', 14), 'Baixar .txt')) : null),
    h('div', { class: 'acts' }, h('button', { class: 'btn sm ghost icon-only', title: 'Apagar', 'aria-label': `Apagar ${t.name}`, onclick: async () => { if (await confirmDialog('Apagar transcrição', `Apaga "${t.name}" daqui. O que já foi para o contexto da oferta continua lá.`, 'Apagar', true)) act(() => api.post(`/api/studio/transcripts/${t.id}/delete`, {})); } }, icon('trash', 14)))); });
  root.append(card('Transcrições', { sub: 'ficam guardadas por produto' }, rows.length ? h('div', { class: 'studio-angles' }, rows) : h('div', { class: 'empty' }, h('strong', null, 'Nenhuma transcrição ainda'), 'Envie o vídeo da VSL ou de um criativo. O texto volta em parágrafos, pronto para ir ao contexto da oferta.')));
  if (r.transcripts.some((t) => ['sending', 'queued', 'processing'].includes(t.status))) { const timer = setTimeout(() => softRefresh(), 6000); return () => clearTimeout(timer); }
  return undefined;
}

// ---- IA e ajustes: instruções editáveis, guia dos formatos, modelos e limite -------------------------------
async function renderSetup(root, d, { refresh }) {
  const ins = await api.get('/api/studio/instructions');
  const editor = (it, rows) => { const t = area(it.value, rows, it.default ? '' : 'vazio'); t.dataset.key = it.key;
    const state = h('span', { class: 'small muted' }); const paintState = () => { const changed = t.value.trim() !== (it.default || '').trim() && !!t.value.trim(); state.replaceChildren(changed ? badge('alterada por você', 'info') : badge(it.default ? 'texto original' : 'vazia', 'plain')); };
    t.addEventListener('input', paintState); paintState();
    return { t, node: h('div', { class: 'studio-instr' }, h('div', { class: 'head' }, h('strong', null, it.label), state, h('span', { class: 'spacer' }),
      it.default ? h('button', { class: 'btn sm ghost', title: 'Devolve o texto original a este campo. Só vale depois de salvar.', onclick: () => { t.value = it.default; paintState(); } }, 'Restaurar padrão') : null),
    it.hint || it.desc ? h('div', { class: 'small muted' }, it.hint || it.desc) : null, t) };
  };
  const steps = ins.items.map((it) => editor(it, it.key === 'general' ? 4 : 7)); const fmts = ins.formats.map((it) => editor(it, 3));
  const save = () => h('button', { class: 'btn sm primary', onclick: async () => {
    try { await api.post('/api/studio/instructions', { values: Object.fromEntries(steps.map((e) => [e.t.dataset.key, e.t.value])), formats: Object.fromEntries(fmts.map((e) => [e.t.dataset.key, e.t.value])) }); toast('Instruções salvas. Valem a partir do próximo pedido à IA.'); refresh(); } catch (e) { toast(e.message, { error: true, ms: 8000 }); } } }, 'Salvar instruções');
  root.append(card('Instruções da IA', { sub: 'o que a IA recebe em cada etapa · edite à vontade; vale a partir do próximo pedido', tools: save() },
    h('p', { class: 'small muted', style: { marginTop: 0 } }, 'Cada etapa tem a sua instrução. As "Instruções gerais" entram em todas. O texto original está em inglês porque os modelos seguem melhor assim, mas você pode escrever em português. O formato da resposta (a lista de campos que o painel lê) é montado pelo painel e não aparece aqui.'),
    h('div', { class: 'studio-instrs' }, steps.map((e) => e.node)),
    h('details', { class: 'studio-fold' }, h('summary', null, `Guia de cada formato (${int(ins.formats.filter((f) => f.custom).length)} alterado(s))`),
      h('p', { class: 'small muted' }, 'É a descrição de cada formato que a IA usa para escrever o prompt da imagem. Mexa aqui para mudar a cara de um formato: mais amador, outra cor, mais ou menos texto.'), h('div', { class: 'studio-instrs two' }, fmts.map((e) => e.node))),
    h('div', { class: 'toolbar', style: { marginTop: '12px' } }, save())));

  const c = d.config; const opt = (list, cur) => [...new Set([cur, ...list])].map((m) => h('option', { value: m, selected: m === cur }, m));
  const im = h('select', null, opt(c.image_models, c.image_model)); const tm = h('select', null, opt(c.text_models, c.text_model)); const lim = h('input', { type: 'number', min: '1', max: '2000', value: String(c.daily_limit) });
  root.append(card('Modelos e limite', { sub: c.configured ? 'chave da OpenAI cadastrada' : 'chave da OpenAI ainda não cadastrada' },
    h('div', { class: 'grid cols-2' }, field('Modelo de imagem', im, 'o que desenha as imagens'), field('Modelo de texto', tm, 'o que escreve resumo, avatares, ângulos e prompts'),
      field('Limite de imagens por dia', lim, `trava de gasto: hoje foram ${int(c.used_today)}`)),
    h('div', { class: 'toolbar', style: { marginTop: '12px' } }, h('button', { class: 'btn primary', onclick: async () => { try { await api.post('/api/studio/config', { image_model: im.value, text_model: tm.value, daily_limit: Number(lim.value) }); toast('Ajustes salvos.'); refresh(); } catch (e) { toast(e.message, { error: true }); } } }, 'Salvar'),
      h('a', { class: 'btn', href: '#/config' }, 'Chave da OpenAI em Configurações'))));
  root.append(card('Como testar e escalar (resumo da aula)', {}, h('ul', { class: 'studio-notes' },
    ['Cada campanha de teste é um avatar; cada conjunto é um ângulo. De 5 a 7 anúncios por conjunto, nunca mais de 20.', 'Não adicione anúncio novo num conjunto que já roda: crie outro conjunto.',
      'Com limite de lance, o conjunto que não gasta é o próprio filtro: anúncio ruim não leva verba.', 'Achou um conceito vencedor? Troque uma peça por vez: outro formato, depois outro ângulo, depois outro avatar.',
      'Imagem e texto precisam ter o mesmo ângulo; não precisam ter o mesmo estilo.', 'Imagens de produto costumam virar as mais lucrativas depois que a campanha escala, porque pegam quem já viu a oferta.',
      'Anúncio limpo: sem pessoa real, sem marca de jornal, sem promessa de cura. É o que mantém as contas de pé; revise as regras de conteúdo em IA e ajustes.', 'Achou um vencedor? Envie em Validados: dá para tirar variações dele e a IA passa a usar o que ele ensina nos próximos.'].map((t) => h('li', null, t)))));
  return undefined;
}
