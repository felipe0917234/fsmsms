'use strict';
// Estúdio de criativos: cria anúncios em imagem pelo método de conceito = avatar + ângulo + formato.
//   1. Pesquisa   contexto da oferta (script da VSL, advertorial, anotações) vira o resumo da oferta e os avatares.
//   2. Hipóteses  cada avatar ganha ângulos; cada ângulo tem um texto principal e vira prompts de imagem por formato.
//   3. Geração    as imagens são feitas pela API de imagens da OpenAI e guardadas em data/studio.
//   4. Teste      a imagem aprovada ganha um código (PH-IMG12) e entra na Biblioteca de criativos.
//   5. Aprendizado o desempenho dos códigos volta para cá, por formato e por ângulo, e entra na próxima geração de ângulos.
// Nada aqui cria, altera ou publica anúncio. As únicas chamadas externas são à API da OpenAI, com a chave do usuário.
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const store = require('./db');
const { HttpError, redact, dateInTz, addDays } = require('./util');

const SECRET = 'openai.api_key';
const CONTEXT_MAX = 200000;   // contexto da oferta: cabe a transcrição de uma VSL longa mais anotações
const RESEARCH_MAX = 120000;  // quanto do contexto vai para a IA na pesquisa
const API = () => (process.env.OPENAI_API_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
const DIR = () => { const d = path.join(config.DATA_DIR, 'studio'); fs.mkdirSync(d, { recursive: true }); return d; };
const DEFAULTS = { image_model: 'gpt-image-2.6-sunburst', text_model: 'gpt-6.2-sol', daily_limit: 150, concurrency: 2 };
const IMAGE_MODELS = ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2', 'gpt-image-1.5', 'gpt-image-1-mini'];
const TEXT_MODELS = ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6-luna'];
const SIZES = { '1:1': '1024x1024', '4:5': '1024x1280', '2:3': '1024x1536', '9:16': '864x1536', '3:2': '1536x1024' };
const QUALITIES = { low: 'Rascunho', medium: 'Média', high: 'Alta' };
// Preço por milhão de tokens da família gpt-image-2 (tabela pública da OpenAI lida em 24/11/2026). O custo gravado em
// cada imagem sai do uso que a própria API devolve; a estimativa de antes de gerar é só uma referência.
const PRICE = { text_in: 5, image_in: 8, image_out: 30 };
const ESTIMATE = { low: 0.015, medium: 0.055, high: 0.21 };

// Os formatos de imagem da apresentação (nove) e os que apareceram na call (lousa, post, texto no corpo, display).
const BUILTIN = {
  native: { label: 'Nativa', desc: 'Foto com cara de amadora, de celular, sem texto ou com quase nada. Parece post de gente comum.',
    guide: 'Amateur smartphone photo, slightly imperfect framing, harsh or flat indoor lighting, a real and slightly messy setting (a folding table, a kitchen counter, a living room), no graphic design, no logo, little or no text. It must look like an organic post from an ordinary person, not an ad.' },
  story_photo: { label: 'Foto com legenda', desc: 'Foto amadora de gente comum com uma faixa de texto por cima contando um detalhe concreto da história.',
    guide: 'A casual smartphone photo of ordinary people or an everyday object in a real home, with one caption overlaid the way people add text to a photo in a phone app: either a solid colored strip at the bottom or a rounded colored box over part of the photo. The caption is one or two first-person sentences with a concrete, specific detail (a price, a month, a number, a place), in plain white or black type. Maximum 30 words. No logo, no button.' },
  listicle: { label: 'Lista', desc: 'Título forte e de 3 a 5 itens numerados, com uma faixa de benefício e um botão simples embaixo.',
    guide: 'A clean listicle graphic on a white background with a thin dark border: a bold all-caps headline at the top in a dark red or other strong color, then 3 to 5 short numbered items, each starting with a small red X or a small icon, in large black legible type. Below the list, one colored bar with a single benefit sentence and, under it, a small plain button shape with 2 to 4 words. High contrast, no photo.' },
  medical: { label: 'Ilustração médica', desc: 'Desenho explicativo em dois quadros (o jeito comum e o jeito novo), mostrando o mecanismo.',
    guide: 'A simple, slightly cartoonish educational illustration (textbook style) on a dark navy or white background. A bold headline at the top, then two side-by-side panels with small labels comparing the usual way and the new way, showing the mechanism inside the body or object with arrows, a few red warning marks on one side and green check marks on the other. A small plain button shape at the bottom with 3 or 4 words. No gore.' },
  product: { label: 'Produto em destaque', desc: 'O produto no centro, em cima de uma superfície real, com uma frase curta em cima. Costuma ser o que mais converte em quem já viu a oferta.', product: true,
    guide: 'Product-centric image: a bold all-caps headline of 6 to 9 words at the top, and the product as the hero below it, photographed on a real surface with a few everyday objects around it that tell the context (kitchen counter, workbench, bathroom shelf, a hand holding it). Realistic photo, not a studio render. Optional small plain button shape at the bottom with 2 to 4 words. Use the reference product photo faithfully when one is supplied.' },
  bold_text: { label: 'Texto em destaque', desc: 'Só uma frase forte em letras enormes sobre fundo escuro liso, em duas cores.',
    guide: 'Only a bold statement in very large condensed all-caps type on a flat black or very dark background. The statement has two parts: the first in white, the second (often a question) in gold or yellow. A thin line and one small pill-shaped button with 2 to 4 words at the bottom. No photo. Maximum 16 words. Perfect spelling.' },
  before_after: { label: 'Antes e depois', desc: 'Dois quadros lado a lado, cada um com uma etiqueta. A Meta costuma barrar esse formato: use com cuidado.', caution: true,
    guide: 'A split image with two panels showing the same everyday situation before and after (a mood, a routine, a social moment). The left panel is duller or black and white, the right one warm and in color. Each panel has a small label box at the top with 2 or 3 words. No body-transformation or medical-result claims.' },
  social_proof: { label: 'Prova social', desc: 'Parece a tela de uma discussão em fórum: alguém conta o que descobriu e outras pessoas respondem.',
    guide: 'A screenshot-style image of an online forum thread in dark mode: one short bold headline above it, then an original post from an anonymous username telling in first person what they found out, with an upvote count, followed by 2 or 3 short replies from other anonymous usernames in everyday language. Generic forum interface, no real site logo, no real people. Text small but legible, perfect spelling.' },
  editorial: { label: 'Manchete', desc: 'Parece página de matéria: nome de publicação inventado, título grande, autor, data e um desenho pequeno.',
    guide: 'An article-page style image on a white background: a small masthead at the top with a made-up generic publication name, a large serif headline (often a question), a small byline with a made-up author and date, a short italic subheadline, and one small explanatory diagram or photo beside the text. Never use the name or logo of a real media outlet.' },
  text_messages: { label: 'Mensagens', desc: 'Conversa de celular entre duas pessoas comuns (parentes) falando do assunto.',
    guide: 'A smartphone text-message conversation screenshot between two ordinary people, with the contact shown as a relative (for example "Daughter-in-law (Beth)"), 3 to 5 short bubbles in gray and blue with small time stamps, talking naturally about the discovery and creating curiosity. Generic messaging interface, perfect spelling.' },
  chalkboard: { label: 'Lousa', desc: 'A mensagem escrita a giz numa lousa. Vai muito bem nas contas do Jordan.',
    guide: 'A real chalkboard in a wooden frame photographed straight on, everything handwritten in white chalk, slightly uneven but fully legible: an all-caps title at the top, a simple chalk doodle on the left (an object circled, an arrow, a small note beside it) and a short list of 3 or 4 lines starting with a dash on the right, one closing line at the bottom and a small hand-drawn box with an arrow and 2 or 3 words in the corner. Maximum 40 words in total. Optional real objects around the frame (tools, plants).' },
  fb_post: { label: 'Post de rede social', desc: 'Imita o post de fundo colorido com frase curta, daqueles que a pessoa escreve no Facebook.',
    guide: 'A social-media status image: a first-person mini story in large white text with a thin dark outline, centered on a bright colored background (pink, red or purple gradient) with small heart or star decorations, like the colored text-only posts older people write, with a small cartoon avatar sticker of the author in the bottom corner. 25 to 55 words, short sentences with a concrete detail. No interface buttons, no logos.' },
  body_text: { label: 'Texto no corpo', desc: 'Frase escrita à caneta na mão, no braço, na barriga ou num papel preso ao corpo.',
    guide: 'A close amateur photo of a hand, forearm, belly or a sticky note held by a person, with a short message handwritten in pen marker. Maximum 10 words, fully legible, natural skin and lighting.' },
  old_book: { label: 'Livro antigo', desc: 'Página amarelada de livro antigo com uma gravura, uma seta vermelha e texto por cima no estilo de meme, como um print de celular.',
    guide: 'A photo or scan of a yellowed page from an old textbook with a vintage engraved illustration in the center (labels in small serif type) and a hand-drawn red arrow pointing to one part of it. Over it, meme-style captions in a blocky monospace or pixel font, white with a dark outline: 2 or 3 lines at the top and 2 or 3 smaller lines at the bottom. Dark vignette around the edges; optional phone status bar at the very top, as if it were a screenshot someone reposted. A small photo of an everyday object in the bottom corner. Looks old, found and reposted, not designed.' },
  line_art: { label: 'Desenho a traço', desc: 'Título em letra de jornal sobre fundo bege e um desenho simples a traço, com um botão escuro embaixo.',
    guide: 'A calm minimal graphic on a beige or off-white background: a serif headline of 8 to 14 words at the top left, and below it a simple line-art illustration in thin dark outlines with one or two soft accent colors (a person in profile, a hand holding an object, a dotted line connecting two things). One dark rounded pill button with 3 or 4 words in the bottom right. Editorial magazine feeling, lots of empty space.' },
  comments: { label: 'Comentários', desc: 'Uma frase forte entre aspas e, embaixo, dois comentários de rede social com foto pequena, nome e curtidas.',
    guide: 'On a white background, a bold sans-serif statement in single quotes at the top (8 to 12 words), and below it two social-media comments in gray rounded bubbles, each with a small round profile photo of an ordinary older person, a first name with last initial, one or two short sentences in everyday language, the words Like and Reply under it and a small reaction counter. The second comment is indented as a reply. Generic interface, no platform logo, no real recognizable people.' },
  steps: { label: 'Passo a passo', desc: 'Cartão limpo com título e 3 passos, cada um com um ícone redondo, e um botão pequeno.',
    guide: 'A clean light-gray card: a centered serif headline of 8 to 14 words at the top, then three rows, each with a round dark-teal icon on the left and, on the right, a small label (Step 1, Step 2, Step 3) with one short line of text. The last step creates curiosity about what comes next. One small dark-teal rounded button with 2 words at the bottom. Soft, trustworthy, like a help article.' },
  attention: { label: 'Aviso', desc: 'Fundo de uma cor forte, uma etiqueta amarela escrito ATTENTION, a frase em branco e um botão amarelo.',
    guide: 'A flat solid background in one strong dark color (deep purple, burgundy or navy). At the top a small yellow rectangular tag with one word in dark capitals. In the middle a statement or confession of 8 to 18 words in very bold condensed white type, centered. At the bottom one yellow pill button with 3 or 4 dark words. No photo, no icons.' },
  whiteboard: { label: 'Quadro branco', desc: 'Foto de uma pessoa de costas escrevendo num quadro branco, com o título e uma lista curta à mão.',
    guide: 'A realistic photo of a person seen from behind, writing with a black marker on a large whiteboard in a meeting or seminar room. On the board, in neat black handwriting: a title of 5 to 8 words at the top, a list of 3 or 4 short lines starting with a dash, and at the bottom an underlined line with an arrow that points to what comes next. The handwriting fills most of the image and is fully legible. Maximum 40 words.' },
  scene_caption: { label: 'Cena com chamada', desc: 'Foto de uma cena do dia a dia, uma frase curta em branco no topo e um botão branco pequeno embaixo. É o formato que mais roda na biblioteca do Jordan.',
    guide: 'A candid vertical smartphone photo of an everyday public or home scene with ordinary people, usually seen from behind or from the side (a checkout line, an airport tray, a kitchen counter), where the viewer notices one detail that creates tension or curiosity. At the top, one short caption of 5 to 12 words in bold white type with a thin dark outline, written like a scene description in fragments ("Checkout line. Purse on her shoulder."). At the bottom, one small white rounded pill with 4 or 5 words in dark type. Nothing else: no logo, no product shot.' },
  headline_photo: { label: 'Título e foto', desc: 'Uma faixa branca com um título curto em letra preta grossa e, embaixo, uma foto calorosa de gente comum.',
    guide: 'A white band at the top with a short headline of 3 to 12 words in heavy black type (either a tiny emotional phrase such as a quote from a relative, or one sentence that ends in an ellipsis and the word more, as if cut off). Below it, filling the rest of the image, a warm candid photo of ordinary older people in a real moment (a hug, a surprised smile, a dinner table, hands holding an everyday object). No button, no logo.' },
  note: { label: 'Bilhete', desc: 'Foto de um bilhete escrito à mão (papel colado na geladeira, post-it, cartão ao lado do prato) contando o segredo em poucas linhas.',
    guide: 'A realistic smartphone photo of a handwritten note in a real setting: a sheet of paper taped to a door or a shopping cart, a yellow sticky note on an appliance, or a small card standing next to a plate. The note is the message: 3 to 6 short handwritten lines in marker or pen, addressed to a relative or to whoever reads it, with one concrete detail and a signature such as "Love, Mom". Fully legible, natural light, the object the note talks about visible beside it. Maximum 35 words.' },
  camera: { label: 'Câmera de segurança', desc: 'Quadro de câmera de segurança ou de campainha, com data e hora no canto e um círculo vermelho marcando o detalhe.',
    guide: 'A frame that looks like footage from a security camera or a doorbell camera: wide high angle, slightly washed colors, fisheye edges, a small white timestamp and camera label in the corners. Ordinary people in an everyday public place, with one small detail marked by a thin red circle. Optional short caption of 6 to 10 words in white at the top and one small white pill at the bottom. It should feel like evidence someone captured, not an ad.' },
  doodle: { label: 'Rabisco', desc: 'Desenho simples de bonecos de palito em preto sobre branco, com um título escrito à mão.',
    guide: 'A plain white background with a hand-lettered black headline of 8 to 12 words at the top in a playful marker font, and below it a naive black line drawing with stick-figure-like characters acting out the situation (very simple, like a doodle on paper). No color, no photo, no button.' },
  display: { label: 'Banner', desc: 'Parece anúncio de display: foto pequena, título e um botão simples.',
    guide: 'A simple display-banner style ad: small photo on one side, a headline, one supporting line and a plain button shape with 2 or 3 words. Flat, slightly dated design.' },
};
// Formatos criados pelo usuário (ou propostos pela IA e aceitos por ele) ficam na configuração e valem como os de fábrica.
const customFormats = () => { const v = store.getSetting('studio.formats_custom'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };
const FORMATS = new Proxy(BUILTIN, {
  get: (t, k) => (typeof k === 'string' && !(k in t) ? customFormats()[k] : t[k]),
  has: (t, k) => k in t || (typeof k === 'string' && k in customFormats()),
  ownKeys: (t) => [...Reflect.ownKeys(t), ...Object.keys(customFormats()).filter((k) => !(k in t))],
  getOwnPropertyDescriptor: (t, k) => { const v = k in t ? t[k] : customFormats()[k]; return v ? { value: v, enumerable: true, configurable: true, writable: false } : undefined; },
});

const CORE_DEFAULT = 'Hard rules for everything you write: never name or depict real people (celebrities, doctors, politicians, anchors) and never imply an endorsement; never use the name or logo of real media outlets; never claim to cure, treat or prevent a disease and never promise a guaranteed result.';
const RULES_DEFAULT = 'No fake interface buttons or fake notifications; no nudity, gore or shock imagery. Keep the language simple (5th-grade reading level).';
const rules = () => `${instr('core')} ${instr('rules')}`;

const text = (v, max) => String(v ?? '').replace(/\r/g, '').trim().slice(0, max);
const line = (v, max) => text(v, max).replace(/\s+/g, ' ');
const now = () => new Date().toISOString();
const setting = (k) => { const v = store.getSetting(`studio.${k}`); return v === undefined || v === null || v === '' ? DEFAULTS[k] : v; };
const configured = () => !!store.getSecret(SECRET);
const parse = (s, d) => { try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : d; } catch { return d; } };

// ---- instruções da IA (editáveis na aba do Estúdio) --------------------------------------------------------
const INSTRUCTIONS = {
  general: { label: 'Instruções gerais', hint: 'Entram em todas as etapas, junto com a instrução de cada uma. Bom lugar para tom de voz, palavras proibidas, o que está funcionando agora, o que evitar.', def: '' },
  research: { label: 'Pesquisa: resumo da oferta e avatares', hint: 'Usada em "Montar resumo e avatares com IA".',
    def: 'You are a senior direct-response researcher. From the material supplied by the advertiser, write an offer brief and 4 to 8 distinct customer avatars for paid social image ads. Use the exact everyday words such customers use. Only state facts supported by the material; where the material is silent, say so instead of inventing.' },
  angles: { label: 'Ângulos e texto principal', hint: 'Usada em "Gerar com IA" na lista de ângulos.',
    def: 'You are a direct-response copywriter for paid social. An angle is what we say to one avatar: one clear idea (a discovery story, a mechanism, an enemy, a fear, a desire, a curiosity hook). Each angle yields one primary text for the ad.' },
  prompts: { label: 'Prompts de imagem', hint: 'Usada em "Escrever os prompts": transforma ângulo + formato no pedido que vai para o modelo de imagem.',
    def: 'You write prompts for an image-generation model that produces static ads for paid social. Each prompt must be fully self-contained: describe the scene, the layout, the exact text that appears in the image (in quotes, in the ad language, spelled perfectly and short), the style and the mood. The image must carry the same angle as the primary text. Variations of the same format must differ in scene, wording and composition, not just in color.' },
  analyze: { label: 'Leitura de um criativo validado', hint: 'Usada quando a IA olha um criativo que você enviou em Validados e descreve por que ele funciona.',
    def: 'You are a senior direct-response creative strategist. You are looking at a static ad that is already validated (profitable) for this offer. Break down what it is and why it works: the format, the hook, the exact text in the image, the layout, the visual style, the emotion and the idea behind it, and what must be kept in any variation. Describe people generically (age range, look, mood); never identify anyone.' },
  core: { label: 'Regras principais de conteúdo', hint: 'Aplicadas aos pedidos de texto e imagem. Use Restaurar padrão para recuperar as regras originais.', def: CORE_DEFAULT },
  rules: { label: 'Regras complementares de conteúdo', hint: 'Entram em todos os pedidos e no fim de todo prompt de imagem, logo depois das regras principais. Troque, tire ou acrescente o que quiser aqui.', def: RULES_DEFAULT },
  variations: { label: 'Variações de um criativo validado', hint: 'Usada em "Fazer variações": escreve os prompts das variações de um criativo que já funcionou.',
    def: 'You write prompts for an image-generation model to create variations of a validated, winning static ad. Keep what makes the original work and change only what each variation type asks for. Each prompt must be fully self-contained: the scene, the layout, the exact text in the image (in quotes, in the ad language, short, spelled perfectly), the style and the mood. Write it so that it also works as an edit instruction when the original image is supplied as a reference: say what stays and what changes.' },
  texts: { label: 'Textos principais (primary text)', hint: 'Usada na aba Textos: variações de um texto validado e textos novos para um criativo.',
    def: 'You are a senior direct-response copywriter for paid social. You write primary texts (the text above the image in a feed ad). The first two lines are the hook that shows before "See more", so they must stop the scroll on their own. Write the way the validated texts are written: conversational, short paragraphs, plain words, one idea per text, a soft call to learn more at the end. The primary text and the image of the ad carry the same angle.' },
};
const custom = () => { const v = store.getSetting('studio.instructions'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };
const instr = (k) => { const v = custom()[k]; return typeof v === 'string' && v.trim() ? v : INSTRUCTIONS[k].def; };
const guideOf = (f) => { const v = (custom().formats || {})[f]; return typeof v === 'string' && v.trim() ? v : FORMATS[f].guide; };
function instructions() {
  const c = custom(); const fm = c.formats && typeof c.formats === 'object' ? c.formats : {};
  return { items: Object.entries(INSTRUCTIONS).map(([key, i]) => ({ key, label: i.label, hint: i.hint, value: instr(key), default: i.def, custom: typeof c[key] === 'string' && !!c[key].trim() && c[key] !== i.def })),
    formats: Object.entries(FORMATS).map(([key, f]) => ({ key, label: f.label, desc: f.desc, value: guideOf(key), default: f.guide, custom: typeof fm[key] === 'string' && !!fm[key].trim() && fm[key] !== f.guide })),
    rules: instr('core') };
}
/** Grava só o que difere do padrão. Texto vazio (ou null) volta ao padrão. */
function saveInstructions(body = {}) {
  const c = custom(); const next = { ...c, formats: { ...(c.formats && typeof c.formats === 'object' ? c.formats : {}) } };
  for (const [k, raw] of Object.entries(body.values && typeof body.values === 'object' ? body.values : {})) {
    if (!INSTRUCTIONS[k]) throw new HttpError(400, `Instrução desconhecida: ${k}`);
    const v = text(raw, 6000);
    if (!v || v === INSTRUCTIONS[k].def) { delete next[k]; continue; }
    if (k !== 'general' && k !== 'rules' && k !== 'core' && v.length < 40) throw new HttpError(400, `A instrução "${INSTRUCTIONS[k].label}" ficou curta demais. Para voltar ao texto original, use Restaurar padrão.`);
    next[k] = v;
  }
  for (const [k, raw] of Object.entries(body.formats && typeof body.formats === 'object' ? body.formats : {})) {
    if (!FORMATS[k]) throw new HttpError(400, `Formato desconhecido: ${k}`);
    const v = text(raw, 1500);
    if (!v || v === FORMATS[k].guide) { delete next.formats[k]; continue; }
    if (v.length < 20) throw new HttpError(400, `O guia do formato "${FORMATS[k].label}" ficou curto demais.`);
    next.formats[k] = v;
  }
  if (!Object.keys(next.formats).length) delete next.formats;
  store.setSetting('studio.instructions', next);
  return instructions();
}

// ---- OpenAI ------------------------------------------------------------------------------------------------
class AiError extends Error { constructor(message, status, code) { super(message); this.status = status; this.code = code; } }
const pause = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });

async function call(pathname, { json, form, timeout = 180000, tries = 3 } = {}) {
  const key = store.getSecret(SECRET);
  if (!key) throw new HttpError(409, 'Cadastre a chave da API da OpenAI em Configurações para gerar com IA.');
  let last;
  for (let i = 0; i < tries; i++) {
    let res; let body;
    try {
      res = await fetch(`${API()}${pathname}`, { method: 'POST', signal: AbortSignal.timeout(timeout),
        headers: { Authorization: `Bearer ${key}`, ...(json ? { 'Content-Type': 'application/json' } : {}) }, body: json ? JSON.stringify(json) : form() });
      body = await res.json().catch(() => null);
    } catch (e) { last = new AiError(`A OpenAI não respondeu (${redact(e.message || String(e)).slice(0, 120)}).`, 0, 'network'); if (i < tries - 1) { await pause(1500 * (i + 1)); continue; } throw last; }
    if (res.ok && body) return body;
    const err = (body && body.error) || {}; const msg = redact(String(err.message || `HTTP ${res.status}`)).slice(0, 300);
    last = new AiError(explain(res.status, err.code || err.type || '', msg), res.status, err.code || err.type || '');
    const retry = (res.status === 429 && !/quota|billing|credit|spend_limit/i.test(`${err.code} ${err.type} ${msg}`)) || res.status >= 500;
    if (!retry || i === tries - 1) throw last;
    await pause(Math.min(20000, (Number(res.headers.get('retry-after')) || 2 * (i + 1)) * 1000));
  }
  throw last;
}
function explain(status, code, msg) {
  if (status === 401) return 'A OpenAI recusou a chave. Confira a chave em Configurações.';
  if (/moderation|safety|content_policy/i.test(`${code} ${msg}`)) return `A OpenAI recusou este pedido pela política de conteúdo. Ajuste o texto do prompt. (${msg})`;
  if (/quota|billing|credit|spend_limit/i.test(`${code} ${msg}`)) return `A conta da OpenAI está sem crédito ou no limite de gasto. (${msg})`;
  if (/verif/i.test(msg)) return `A OpenAI pede a verificação da organização para usar o modelo de imagens. (${msg})`;
  if (status === 429) return `Limite de pedidos da OpenAI atingido; tente de novo em instantes. (${msg})`;
  if (status === 404 || /model/i.test(code)) return `A OpenAI não reconheceu o modelo. Troque o modelo no Estúdio › Ajustes. (${msg})`;
  return `OpenAI: ${msg}`;
}

/** Pergunta ao modelo de texto e devolve o JSON da resposta. */
// Leitura de um criativo que já existe: é descrição, não criação. As regras de conteúdo valem para o que a IA escreve de novo;
// aqui ela precisa copiar o que está na imagem como está (inclusive nomes de marca), senão a leitura sai com buracos.
const DESCRIBE = 'This is a description task, not ad writing: report faithfully what the ad shows and says. Transcribe the text in the image exactly as written, word for word, including product and brand names, without omitting, masking, replacing or rewriting anything. Do not identify real people by name from their appearance.';
async function ask(system, user, pictures, { describe = false, maxTokens = 12000 } = {}) {
  const general = instr('general');
  const input = pictures && pictures.length ? [{ type: 'text', text: user }, ...pictures.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.type};base64,${i.data.toString('base64')}` } }))] : user;
  const r = await call('/chat/completions', { json: { model: setting('text_model'), response_format: { type: 'json_object' }, max_completion_tokens: maxTokens,
    messages: [{ role: 'system', content: `${system}${general ? `\nAdditional instructions from the advertiser (follow them unless they conflict with the hard rules): ${general}` : ''}\n${describe ? DESCRIBE : rules()}\nAnswer with a single JSON object and nothing else.` }, { role: 'user', content: input }] } });
  const content = r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content;
  const out = parse(String(content || '').replace(/^```(?:json)?|```$/g, '').trim(), null);
  if (!out) throw new HttpError(502, 'A OpenAI devolveu uma resposta que não deu para ler. Tente de novo.');
  return out;
}

function costOf(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const d = usage.input_tokens_details || {}; const out = Number(usage.output_tokens) || 0;
  const img = Number(d.image_tokens) || 0; const txt = d.text_tokens !== undefined ? Number(d.text_tokens) || 0 : Math.max(0, (Number(usage.input_tokens) || 0) - img);
  return Math.round(((txt * PRICE.text_in + img * PRICE.image_in + out * PRICE.image_out) / 1e6) * 10000) / 10000;
}

/** Gera uma imagem. Com foto de referência do produto, usa a rota de edição para manter o produto fiel. */
async function draw({ prompt, size, quality, refs = [] }) {
  const base = { model: setting('image_model'), prompt, size, quality, n: 1, output_format: 'jpeg', output_compression: 92 };
  const r = refs.length
    ? await call('/images/edits', { tries: 3, form: () => { const f = new FormData(); for (const [k, v] of Object.entries(base)) f.append(k, String(v)); for (const ref of refs) f.append('image[]', new Blob([ref.data], { type: ref.type }), ref.name); return f; } })
    : await call('/images/generations', { json: base });
  const b64 = r.data && r.data[0] && r.data[0].b64_json;
  if (!b64) throw new AiError('A OpenAI respondeu sem a imagem.', 502, 'empty');
  return { data: Buffer.from(b64, 'base64'), cost: costOf(r.usage) };
}

async function test() {
  const key = store.getSecret(SECRET);
  if (!key) return { ok: false, message: 'Chave não cadastrada.' };
  const res = await fetch(`${API()}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20000) });
  const body = await res.json().catch(() => null);
  if (!res.ok) return { ok: false, message: explain(res.status, (body && body.error && body.error.code) || '', redact(String((body && body.error && body.error.message) || `HTTP ${res.status}`)).slice(0, 200)) };
  const ids = new Set(((body && body.data) || []).map((m) => m.id)); const im = setting('image_model'); const tm = setting('text_model');
  const miss = [im, tm].filter((m) => ids.size && !ids.has(m));
  return { ok: true, message: miss.length ? `Chave válida, mas a conta não lista o modelo ${miss.join(' nem ')}. Troque em Estúdio › Ajustes.` : `Chave válida. Modelo de imagem ${im}; modelo de texto ${tm}.` };
}

// ---- produtos, avatares e ângulos --------------------------------------------------------------------------
const BRIEF_FIELDS = { offer: 'Oferta (o que é, preço, garantia)', language: 'Idioma dos anúncios', awareness: 'Nível de consciência do público', big_ideas: 'Grandes ideias', ump: 'Mecanismo do problema', ums: 'Mecanismo da solução',
  metaphors: 'Metáforas para explicar', discovery: 'Histórias de descoberta', guru: 'Quem fala no anúncio', objections: 'Objeções e respostas', price: 'Justificativas de preço', visual: 'Notas visuais (cores, cenários, produto)',
  market: 'O que o mercado está rodando (ângulos, ganchos e promessas comuns)', swipes: 'Quais referências do mercado usar' };
const AVATAR_FIELDS = { demographics: 'Demografia', psychographics: 'Crenças e medos', pain: 'Dor, nas palavras da pessoa', awareness: 'Estágio de consciência', desires: 'Desejos, nas palavras da pessoa', past_solutions: 'O que já tentou', objections: 'Objeções', language: 'Como ela fala' };

const codeOf = (v) => { const c = String(v || '').trim().toUpperCase(); if (!/^[A-Z]{2,4}$/.test(c)) throw new HttpError(400, 'Código do produto: de 2 a 4 letras, como PH ou CC. É o começo do código dos criativos.'); return c; };
const product = (code) => { const p = store.get('SELECT * FROM studio_products WHERE code = ?', code); if (!p) throw new HttpError(404, 'Produto não cadastrado no Estúdio.'); return p; };
const shape = (obj, fields, max = 1500) => Object.fromEntries(Object.keys(fields).map((k) => { const v = obj && obj[k]; return [k, text(Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n') : (v && typeof v === 'object' ? JSON.stringify(v) : v), max)]; }));

function saveProduct(body = {}) {
  const code = codeOf(body.code); const prev = store.get('SELECT * FROM studio_products WHERE code = ?', code);
  const name = body.name !== undefined ? line(body.name, 60) : prev ? prev.name : '';
  if (!name) throw new HttpError(400, 'Informe o nome do produto.');
  const context = body.context !== undefined ? text(body.context, CONTEXT_MAX) : prev ? prev.context : '';
  const brief = body.brief !== undefined ? shape(body.brief, BRIEF_FIELDS) : prev ? parse(prev.brief, {}) : {};
  store.run(`INSERT INTO studio_products(code,name,context,brief,ref_file,updated_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(code) DO UPDATE SET name=excluded.name,context=excluded.context,brief=excluded.brief,updated_at=excluded.updated_at`, code, name, context, JSON.stringify(brief), prev ? prev.ref_file : '', now());
  return productView(product(code));
}
const productView = (p) => ({ code: p.code, name: p.name, context: p.context, brief: shape(parse(p.brief, {}), BRIEF_FIELDS), has_ref: !!p.ref_file, updated_at: p.updated_at });

/** Foto de referência do produto (PNG, JPEG ou WebP até 8 MB), usada nos formatos em que o produto aparece. */
function saveRef(code, dataUrl) {
  const p = product(codeOf(code));
  if (p.ref_file) { try { fs.unlinkSync(path.join(DIR(), p.ref_file)); } catch { /* já não existe */ } }
  if (!dataUrl) { store.run("UPDATE studio_products SET ref_file = '' WHERE code = ?", p.code); return productView(product(p.code)); }
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
  if (!m) throw new HttpError(400, 'Envie a foto do produto em PNG, JPEG ou WebP.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 500 || buf.length > 8 * 1024 * 1024) throw new HttpError(400, 'A foto do produto precisa ter até 8 MB.');
  const file = `ref-${p.code}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
  fs.writeFileSync(path.join(DIR(), file), buf);
  store.run('UPDATE studio_products SET ref_file = ? WHERE code = ?', file, p.code);
  return productView(product(p.code));
}
const TYPES = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
function refOf(p) {
  if (!p.ref_file) return null;
  try { return { data: fs.readFileSync(path.join(DIR(), p.ref_file)), type: TYPES[path.extname(p.ref_file)] || 'image/png', name: p.ref_file }; } catch { return null; }
}
function refFile(code) { const r = refOf(product(codeOf(code))); if (!r) throw new HttpError(404, 'Sem foto de referência.'); return r; }

const avatarView = (a) => ({ id: a.id, product: a.product, name: a.name, ...shape(parse(a.data, {}), AVATAR_FIELDS, 900), created_at: a.created_at });
function saveAvatar(body = {}) {
  const prev = body.id ? store.get('SELECT * FROM studio_avatars WHERE id = ?', Number(body.id)) : null;
  if (body.id && !prev) throw new HttpError(404, 'Avatar não encontrado.');
  const code = prev ? prev.product : product(codeOf(body.product)).code;
  const name = body.name !== undefined ? line(body.name, 80) : prev.name;
  if (!name) throw new HttpError(400, 'Dê um nome ao avatar.');
  const data = shape({ ...(prev ? parse(prev.data, {}) : {}), ...Object.fromEntries(Object.keys(AVATAR_FIELDS).filter((k) => body[k] !== undefined).map((k) => [k, body[k]])) }, AVATAR_FIELDS, 900);
  if (prev) { store.run('UPDATE studio_avatars SET name = ?, data = ? WHERE id = ?', name, JSON.stringify(data), prev.id); return avatarView(store.get('SELECT * FROM studio_avatars WHERE id = ?', prev.id)); }
  const r = store.run('INSERT INTO studio_avatars(product,name,data,created_at) VALUES(?,?,?,?)', code, name, JSON.stringify(data), now());
  return avatarView(store.get('SELECT * FROM studio_avatars WHERE id = ?', Number(r.lastInsertRowid)));
}
function removeAvatar(id) {
  const n = Number(id);
  if ((store.get('SELECT COUNT(*) AS n FROM studio_images WHERE avatar_id = ?', n) || {}).n) throw new HttpError(409, 'Este avatar já tem imagens geradas. Apague as imagens antes.');
  store.tx(() => { store.run('DELETE FROM studio_angles WHERE avatar_id = ?', n); store.run('DELETE FROM studio_avatars WHERE id = ?', n); });
  return { removed: true };
}

const angleView = (a) => ({ id: a.id, product: a.product, avatar_id: a.avatar_id, name: a.name, hook: a.hook, primary_text: a.primary_text, headline: a.headline, note: a.note, created_at: a.created_at });
function saveAngle(body = {}) {
  const prev = body.id ? store.get('SELECT * FROM studio_angles WHERE id = ?', Number(body.id)) : null;
  if (body.id && !prev) throw new HttpError(404, 'Ângulo não encontrado.');
  const av = prev ? null : store.get('SELECT * FROM studio_avatars WHERE id = ?', Number(body.avatar_id));
  if (!prev && !av) throw new HttpError(400, 'Escolha o avatar do ângulo.');
  const v = (k, max, fn = text) => (body[k] !== undefined ? fn(body[k], max) : prev ? prev[k] : '');
  const row = { name: v('name', 60, line), hook: v('hook', 200, line), primary_text: v('primary_text', 4000), headline: v('headline', 120, line), note: v('note', 400, line) };
  if (!row.name) throw new HttpError(400, 'Dê um nome curto ao ângulo.');
  if (prev) { store.run('UPDATE studio_angles SET name=?,hook=?,primary_text=?,headline=?,note=? WHERE id=?', row.name, row.hook, row.primary_text, row.headline, row.note, prev.id); return angleView(store.get('SELECT * FROM studio_angles WHERE id = ?', prev.id)); }
  const r = store.run('INSERT INTO studio_angles(product,avatar_id,name,hook,primary_text,headline,note,created_at) VALUES(?,?,?,?,?,?,?,?)', av.product, av.id, row.name, row.hook, row.primary_text, row.headline, row.note, now());
  return angleView(store.get('SELECT * FROM studio_angles WHERE id = ?', Number(r.lastInsertRowid)));
}
function removeAngle(id) {
  const n = Number(id);
  if ((store.get('SELECT COUNT(*) AS n FROM studio_images WHERE angle_id = ?', n) || {}).n) throw new HttpError(409, 'Este ângulo já tem imagens geradas. Apague as imagens antes.');
  store.run('DELETE FROM studio_angles WHERE id = ?', n);
  return { removed: true };
}

const briefText = (p) => { const b = shape(parse(p.brief, {}), BRIEF_FIELDS); return Object.entries(BRIEF_FIELDS).filter(([k]) => b[k]).map(([k, l]) => `${l}: ${b[k]}`).join('\n') || '(resumo da oferta ainda vazio)'; };
const avatarText = (a) => { const d = avatarView(a); return [`Name: ${d.name}`, ...Object.entries(AVATAR_FIELDS).filter(([k]) => d[k]).map(([k, l]) => `${l}: ${d[k]}`)].join('\n'); };
const langOf = (p) => shape(parse(p.brief, {}), BRIEF_FIELDS).language || 'English (United States)';

/** Passo 1: do contexto colado, monta o resumo da oferta e de 4 a 8 avatares. Avatares novos são acrescentados. */
async function research(code) {
  const p = product(codeOf(code));
  const market = require('./market-research').researchBlock(p.code);
  if (text(p.context, 100).length < 80 && !market) throw new HttpError(400, 'Cole antes o contexto da oferta (script da VSL, advertorial, página de vendas ou suas anotações), ou guarde anúncios do mercado na aba Mercado.');
  const out = await ask(instr('research'),
    `Product: ${p.name}\n\nMATERIAL:\n${p.context.slice(0, RESEARCH_MAX) || '(none supplied)'}\n\n${market ? `${market}\n\nFrom the market ads, fill "market" with the angles, hooks, mechanisms and promises that repeat across advertisers (and what nobody is saying yet), and "swipes" with which of those ads are the best references for this offer and why. Use their language to sharpen the avatars. ` : 'Leave "market" and "swipes" empty. '}Return JSON: {"brief": {${Object.keys(BRIEF_FIELDS).map((k) => `"${k}": "..."`).join(', ')}}, "avatars": [{"name": "short label", ${Object.keys(AVATAR_FIELDS).map((k) => `"${k}": "..."`).join(', ')}}]}.\nField meaning — ${Object.entries({ ...BRIEF_FIELDS, ...AVATAR_FIELDS }).map(([k, l]) => `${k}: ${l}`).join('; ')}. "language" in the brief is the language the ads must be written in. Write the brief and avatars in Brazilian Portuguese, but keep customer quotes in the ad language.`);
  const brief = shape({ ...parse(p.brief, {}), ...Object.fromEntries(Object.entries(shape(out.brief || {}, BRIEF_FIELDS)).filter(([, v]) => v)) }, BRIEF_FIELDS);
  const list = (Array.isArray(out.avatars) ? out.avatars : []).slice(0, 8).filter((a) => a && line(a.name, 80));
  store.tx(() => {
    store.run('UPDATE studio_products SET brief = ?, updated_at = ? WHERE code = ?', JSON.stringify(brief), now(), p.code);
    for (const a of list) store.run('INSERT INTO studio_avatars(product,name,data,created_at) VALUES(?,?,?,?)', p.code, line(a.name, 80), JSON.stringify(shape(a, AVATAR_FIELDS, 900)), now());
  });
  return { product: productView(product(p.code)), added: list.length, market_ads: market ? market.split('\n- ').length - 1 : 0 };
}

/** Passo 2: de 5 a 10 ângulos para um avatar, cada um com gancho, título e texto principal. */
async function generateAngles(avatarId, count, { validated: useValidated = true } = {}) {
  const a = store.get('SELECT * FROM studio_avatars WHERE id = ?', Number(avatarId));
  if (!a) throw new HttpError(404, 'Avatar não encontrado.');
  const p = product(a.product); const n = Math.min(10, Math.max(1, Math.round(Number(count)) || 6));
  const have = store.all('SELECT name FROM studio_angles WHERE avatar_id = ?', a.id).map((x) => x.name);
  const learn = learnings(p.code); const top = (rows) => rows.filter((r) => r.spend >= 50).slice(0, 5).map((r) => `${r.label} (ROAS ${r.roas === null ? '-' : r.roas.toFixed(2)}, spend $${Math.round(r.spend)})`).join('; ');
  const known = [useValidated ? knowledge(p.code) : '', useValidated ? require('./primary-texts').block(p.code, { max: 4 }) : ''].filter(Boolean).join('\n\n');
  const out = await ask(instr('angles'),
    `Product: ${p.name}\nAd language: ${langOf(p)}\n\nOFFER BRIEF:\n${briefText(p)}\n\nAVATAR:\n${avatarText(a)}\n\n${known ? `${known}\n\n` : ''}${have.length ? `Angles already written for this avatar (do not repeat): ${have.join('; ')}\n` : ''}${top(learn.by_angle) ? `Results so far by angle: ${top(learn.by_angle)}\n` : ''}\nWrite ${n} different angles. Return JSON: {"angles": [{"name": "2-4 words, in Portuguese", "hook": "the first line of the ad, in the ad language", "headline": "short headline, ad language, max 60 characters", "primary_text": "the full primary text in the ad language, 90 to 180 words, short paragraphs, conversational, ending with a soft call to learn more", "note": "one sentence in Portuguese: why this angle fits this avatar"}]}`);
  const list = (Array.isArray(out.angles) ? out.angles : []).slice(0, n).filter((x) => x && line(x.name, 60));
  const ids = store.tx(() => list.map((x) => Number(store.run('INSERT INTO studio_angles(product,avatar_id,name,hook,primary_text,headline,note,created_at) VALUES(?,?,?,?,?,?,?,?)',
    p.code, a.id, line(x.name, 60), line(x.hook, 200), text(x.primary_text, 4000), line(x.headline, 120), line(x.note, 400), now()).lastInsertRowid)));
  return { added: ids.length, angles: ids.map((id) => angleView(store.get('SELECT * FROM studio_angles WHERE id = ?', id))) };
}

/** Passo 3a: prompts de imagem para os ângulos e formatos escolhidos. Não grava nada: a tela mostra para revisar. */
async function buildPrompts({ angle_ids: angleIds, formats, variations, validated: useValidated = true } = {}) {
  const ids = [...new Set((Array.isArray(angleIds) ? angleIds : []).map(Number).filter((x) => Number.isInteger(x) && x > 0))].slice(0, 12);
  const fmts = [...new Set((Array.isArray(formats) ? formats : []).filter((f) => FORMATS[f]))];
  const n = Math.min(3, Math.max(1, Math.round(Number(variations)) || 1));
  if (!ids.length || !fmts.length) throw new HttpError(400, 'Escolha ao menos um ângulo e um formato.');
  if (ids.length * fmts.length * n > 120) throw new HttpError(400, 'São prompts demais de uma vez (máximo de 120). Escolha menos ângulos, formatos ou variações.');
  const items = [];
  for (const id of ids) {
    const g = store.get('SELECT * FROM studio_angles WHERE id = ?', id); if (!g) throw new HttpError(404, 'Ângulo não encontrado.');
    const a = store.get('SELECT * FROM studio_avatars WHERE id = ?', g.avatar_id); const p = product(g.product);
    const known = useValidated ? knowledge(p.code) : '';
    const out = await ask(instr('prompts'),
      `Product: ${p.name}\nAd language: ${langOf(p)}\n\nOFFER BRIEF:\n${briefText(p)}\n\nAVATAR:\n${a ? avatarText(a) : ''}\n\nANGLE: ${g.name}\nHook: ${g.hook}\nHeadline: ${g.headline}\nPrimary text:\n${g.primary_text}\n\n${known ? `${known}\n\n` : ''}FORMATS:\n${fmts.map((f) => `- ${f}: ${guideOf(f)}`).join('\n')}\n\nWrite ${n} prompt(s) for each format. Do not show the product unless the format is product-centric. Return JSON: {"prompts": [{"format": "format key", "variation": 1, "prompt": "English prompt, 60 to 140 words"}]}`);
    const seen = new Map();
    for (const x of Array.isArray(out.prompts) ? out.prompts : []) {
      if (!x || !FORMATS[x.format] || !fmts.includes(x.format) || !text(x.prompt, 10)) continue;
      const k = (seen.get(x.format) || 0) + 1; if (k > n) continue; seen.set(x.format, k);
      items.push({ angle_id: g.id, angle: g.name, avatar: a ? a.name : '', format: x.format, variation: k, prompt: text(x.prompt, 2500) });
    }
  }
  if (!items.length) throw new HttpError(502, 'A OpenAI não devolveu nenhum prompt aproveitável. Tente de novo.');
  return { items, estimate: ESTIMATE };
}

// ---- criativos validados -----------------------------------------------------------------------------------
// Imagens que já deram resultado, enviadas pelo usuário. Servem para duas coisas: fazer variações delas e, quando
// marcadas "usar como referência", entrar como conhecimento nos pedidos de ângulos e de prompts.
const panelDay = () => dateInTz(new Date(), require('./timezone').current());
const KINDS = {
  copy: { label: 'Texto novo, mesmo visual', desc: 'Mantém layout, cena e estilo; diz a mesma ideia com outras palavras.', ref: true,
    guide: 'Keep the layout, scene and visual style of the original; rewrite the text in the image with a different wording of the same idea.' },
  scene: { label: 'Cena nova, mesma mensagem', desc: 'Mesmo texto e mesma ideia, com outra cena, pessoa, objeto ou lugar.',
    guide: 'Keep the message and the text of the original (the same or nearly the same words) and show it in a different scene, setting, subject or object.' },
  style: { label: 'Cores e composição', desc: 'Mesmo conteúdo, mudando cores, letras, enquadramento e arrumação.', ref: true,
    guide: 'Keep the content and the text of the original; change the color palette, typography, framing and composition.' },
  angle: { label: 'Outro ângulo, mesma cara', desc: 'Mantém o formato e o estilo que funcionaram e troca a ideia: outro gancho, outra dor ou desejo.',
    guide: 'Keep the format and the visual style that made the original work; change the idea: a different hook, pain, desire or curiosity drawn from the offer brief.' },
  format: { label: 'Outro formato', desc: 'A mesma ideia apresentada em outro formato (lousa, lista, mensagens…).',
    guide: 'Express the same idea and hook of the original in a different ad format chosen from the format list (never the format of the original). Put the key of the chosen format in "format".' },
  avatar: { label: 'Para outro avatar', desc: 'Adapta a peça para outro avatar cadastrado: palavras, pessoa e cenário dele.',
    guide: 'Adapt the original to a different customer avatar from the avatar list: same format and style, with the words, person and setting that fit that avatar. Put the avatar name in "avatar".' },
  close: { label: 'Quase igual', desc: 'Cópia bem próxima com uma mudança pequena. Serve para renovar um anúncio que cansou.', ref: true,
    guide: 'Stay as close as possible to the original; change only one small element (a word, a background detail, an object, a color).' },
};
const ANALYSIS_FIELDS = { summary: 'O que é', text_in_image: 'Texto na imagem', hook: 'Gancho', idea: 'Ideia por trás', layout: 'Arrumação', style: 'Estilo visual', why: 'Por que funciona', keep: 'O que manter nas variações' };
const validatedRow = (id) => { const r = store.get('SELECT * FROM studio_validated WHERE id = ?', Number(id)); if (!r) throw new HttpError(404, 'Criativo validado não encontrado.'); return r; };
const analysisOf = (r) => { const a = parse(r.analysis, {}); return { format: FORMATS[a.format] ? a.format : '', ...shape(a, ANALYSIS_FIELDS, 3000) }; };
const validatedView = (r, perf) => { const a = analysisOf(r); const p = perf ? (r.code && perf.get(r.code.toLowerCase())) || perf.get(String(require('./naming').creativeBase(r.name)).toLowerCase()) || null : null;
  const fmt = FORMATS[r.format] ? r.format : a.format;
  return { id: r.id, product: r.product, name: r.name, code: r.code, note: r.note, learn: !!r.learn, analyzed: !!a.summary, analyzed_at: r.analyzed_at, analysis: a, format: fmt, format_set: !!FORMATS[r.format], format_label: fmt ? FORMATS[fmt].label : '', angle: r.angle || '', avatar: r.avatar || '', bytes: r.bytes, created_at: r.created_at,
    kind: r.kind === 'video' ? 'video' : 'image', status: r.status || 'ready', duration: r.duration || 0, width: r.width || 0, height: r.height || 0, orig: r.orig || '', has_poster: r.kind === 'video' ? /^val-\d+\.jpg$/.test(r.file || '') : true,
    video_url: r.kind === 'video' && r.status === 'ready' ? `/api/studio/validated/${r.id}/video` : '',
    url: `/api/studio/validated/${r.id}/file`, perf: p && p.spend > 0 ? { spend: p.spend, revenue: p.revenue, purchases: p.purchases, roas: p.revenue / p.spend } : null }; };
function validatedPicture(r) {
  if (!/^val-\d+\.(jpg|png|webp)$/.test(r.file)) return null;
  try { return { data: fs.readFileSync(path.join(DIR(), r.file)), type: TYPES[path.extname(r.file)] || 'image/jpeg', name: r.file }; } catch { return null; }
}
const noVideo = (r) => { if (r.kind === 'video') throw new HttpError(409, 'Leitura pela IA e variações valem só para criativo em imagem. O vídeo fica guardado para tocar, baixar e acompanhar o resultado.'); };
function validatedFile(id) { const f = validatedPicture(validatedRow(id)); if (!f) throw new HttpError(404, 'O arquivo deste criativo não está mais no servidor.'); return f; }
/** Desempenho por código de criativo nos últimos dias (o mesmo da aba Criativos do Gerenciador). */
function perfByCreative(days = 30) {
  const to = panelDay();
  try { return new Map(require('./metrics').breakdown({ from: addDays(to, -(days - 1)), to, dim: 'creative', filters: {} }).rows.map((r) => [String(r.label).toLowerCase(), r])); } catch { return new Map(); }
}

/** Envia um criativo validado (com image) ou altera nome, código, observação e "usar como referência" (com id). */
function saveValidated(body = {}) {
  if (body.id) {
    const r = validatedRow(body.id); const v = (k, max) => (body[k] !== undefined ? line(body[k], max) : r[k]);
    const name = v('name', 80); if (!name) throw new HttpError(400, 'Dê um nome ao criativo.');
    if (body.format !== undefined && body.format !== '' && !FORMATS[body.format]) throw new HttpError(400, `Formato desconhecido: ${body.format}`);
    if (name !== r.name && store.get('SELECT 1 AS x FROM studio_validated WHERE product = ? AND name = ? AND id != ?', r.product, name, r.id)) throw new HttpError(409, `Já existe um criativo chamado "${name}" neste produto.`);
    store.run('UPDATE studio_validated SET name = ?, code = ?, note = ?, learn = ?, format = ?, angle = ?, avatar = ?, orig = ? WHERE id = ?', name, v('code', 60), body.note !== undefined ? text(body.note, 1200) : r.note, body.learn !== undefined ? (body.learn ? 1 : 0) : r.learn,
      body.format !== undefined ? String(body.format) : r.format, v('angle', 140), v('avatar', 80), body.orig !== undefined ? line(body.orig, 200) : (r.orig || ''), r.id);
    require('./creative-tracking').reset();
    return validatedView(validatedRow(r.id));
  }
  const p = product(codeOf(body.product));
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image || ''));
  if (!m) throw new HttpError(400, 'Envie o criativo em PNG, JPEG ou WebP.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 500 || buf.length > 8 * 1024 * 1024) throw new HttpError(400, 'Cada imagem precisa ter até 8 MB.');
  if ((store.get('SELECT COUNT(*) AS n FROM studio_validated WHERE product = ?', p.code) || {}).n >= 200) throw new HttpError(409, 'Limite de 200 criativos validados por produto. Apague os antigos antes.');
  const name = line(body.name, 80).replace(/\.(png|jpe?g|webp)$/i, '') || 'Criativo validado';
  const id = Number(store.run('INSERT INTO studio_validated(product,name,code,note,bytes,learn,format,angle,avatar,created_at) VALUES(?,?,?,?,?,1,?,?,?,?)', p.code, name, line(body.code, 60), text(body.note, 1200), buf.length, FORMATS[body.format] ? body.format : '', line(body.angle, 140), line(body.avatar, 80), now()).lastInsertRowid);
  const file = `val-${id}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
  fs.writeFileSync(path.join(DIR(), file), buf);
  store.run('UPDATE studio_validated SET file = ? WHERE id = ?', file, id);
  require('./creative-tracking').reset();
  return validatedView(validatedRow(id));
}
function removeValidated(id) {
  const r = validatedRow(id);
  if (store.get("SELECT 1 AS x FROM studio_images WHERE ref_id = ? AND status IN ('queued','running') LIMIT 1", r.id)) throw new HttpError(409, 'Há variações deste criativo sendo geradas agora. Espere terminarem.');
  if (r.file) { try { fs.unlinkSync(path.join(DIR(), r.file)); } catch { /* já não existe */ } }
  if (r.kind === 'video') require('./validated-video').forget(r);
  store.run('DELETE FROM studio_validated WHERE id = ?', r.id);
  require('./creative-tracking').forget(`v:${r.id}`); require('./primary-texts').forget(`v:${r.id}`);
  return { removed: true };
}
function validated(code) {
  const c = codeOf(code); const rows = store.all('SELECT * FROM studio_validated WHERE product = ? ORDER BY id DESC', c);
  const perf = rows.length ? perfByCreative() : null;
  const made = new Map(store.all('SELECT ref_id, COUNT(*) AS n FROM studio_images WHERE product = ? AND ref_id > 0 GROUP BY ref_id', c).map((x) => [x.ref_id, x.n]));
  return { validated: rows.map((r) => ({ ...validatedView(r, perf), variations: made.get(r.id) || 0 })), kinds: Object.entries(KINDS).map(([key, k]) => ({ key, label: k.label, desc: k.desc, ref: !!k.ref })), analysis_fields: ANALYSIS_FIELDS, video_max: require('./validated-video').MAX_BYTES };
}

/** A IA olha o criativo e descreve o que ele é e por que funciona. Fica guardado e vira conhecimento. */
async function analyzeValidated(id) {
  const r = validatedRow(id); noVideo(r); const p = product(r.product); const pic = validatedPicture(r);
  if (!pic) throw new HttpError(404, 'O arquivo deste criativo não está mais no servidor.');
  const out = await ask(instr('analyze'),
    `Product: ${p.name}\nAd language: ${langOf(p)}\n${r.note ? `Advertiser's note about this ad: ${r.note}\n` : ''}\nFormat keys: ${Object.entries(FORMATS).map(([k, f]) => `${k} (${f.label})`).join(', ')}\n\nReturn JSON: {"format": "the closest format key from the list, or \\"other\\"", "summary": "one or two sentences: what the ad shows", "text_in_image": "the exact text that appears in the image, as written", "hook": "the hook in one line", "idea": "the idea or angle behind it", "layout": "how the elements are arranged", "style": "visual style: photo or graphic, colors, typography, level of polish", "why": "why it likely works with this audience", "keep": "what any variation must keep"}. Write every field in Brazilian Portuguese, except "text_in_image", which stays exactly as it appears.`, [pic], { describe: true });
  const a = { format: FORMATS[out.format] ? out.format : '', ...shape(out, ANALYSIS_FIELDS, 3000) };
  if (!a.summary) throw new HttpError(502, 'A OpenAI não devolveu a leitura deste criativo. Tente de novo.');
  store.run('UPDATE studio_validated SET analysis = ?, analyzed_at = ? WHERE id = ?', JSON.stringify(a), now(), r.id);
  return validatedView(validatedRow(r.id));
}

/** O que os validados ensinam, em texto, para entrar nos pedidos de ângulos e de prompts. */
function knowledge(code) {
  const rows = store.all("SELECT * FROM studio_validated WHERE product = ? AND learn = 1 AND kind = 'image' ORDER BY id DESC LIMIT 8", code);
  const market = require('./market-research').knowledge(code);
  if (!rows.length) return market;
  const perf = rows.some((r) => r.code) ? perfByCreative() : new Map();
  const lines = rows.map((r) => { const a = analysisOf(r); const p = r.code ? perf.get(r.code.toLowerCase()) : null;
    const bits = [(FORMATS[r.format] ? r.format : a.format) && `format ${FORMATS[r.format] ? r.format : a.format}`, r.angle && `angle: ${r.angle}`, r.avatar && `avatar: ${r.avatar}`, a.summary, a.text_in_image && `text in the image: "${a.text_in_image}"`, a.hook && `hook: ${a.hook}`, a.why && `why it works: ${a.why}`, r.note && `advertiser's note: ${r.note}`,
      p && p.spend > 0 && `last 30 days: spend $${Math.round(p.spend)}, ROAS ${(p.revenue / p.spend).toFixed(2)}`].filter(Boolean);
    return bits.length ? `- ${r.name}: ${bits.join(' | ')}` : ''; }).filter(Boolean);
  const own = lines.length ? `VALIDATED ADS (already profitable for this offer right now; learn from what they have in common and stay in the same spirit, without copying them word for word):\n${lines.join('\n')}`.slice(0, 9000) : '';
  return [own, market].filter(Boolean).join('\n\n');
}

/** Prompts de variação de um criativo validado. Não grava nada: a tela mostra para revisar. */
async function variationPrompts({ ref_id: refId, kinds, count, note } = {}) {
  let r = validatedRow(refId); noVideo(r); const p = product(r.product);
  const ks = [...new Set((Array.isArray(kinds) ? kinds : []).filter((k) => KINDS[k]))]; const n = Math.min(3, Math.max(1, Math.round(Number(count)) || 1));
  if (!ks.length) throw new HttpError(400, 'Escolha ao menos um tipo de variação.');
  const avatars = store.all('SELECT * FROM studio_avatars WHERE product = ? ORDER BY id LIMIT 8', p.code);
  if (ks.includes('avatar') && !avatars.length) throw new HttpError(400, 'Para adaptar a outro avatar, cadastre antes os avatares do produto.');
  const pic = validatedPicture(r); if (!pic) throw new HttpError(404, 'O arquivo deste criativo não está mais no servidor.');
  if (!analysisOf(r).summary) { await analyzeValidated(r.id); r = validatedRow(r.id); }
  const a = analysisOf(r); const brief = briefText(p); const extra = text(note, 800);
  const out = await ask(instr('variations'),
    `Product: ${p.name}\nAd language: ${langOf(p)}\n\n${brief.startsWith('(') ? '' : `OFFER BRIEF:\n${brief}\n\n`}VALIDATED AD "${r.name}" (the attached image):\n${Object.entries(ANALYSIS_FIELDS).filter(([k]) => a[k]).map(([k, l]) => `${l}: ${a[k]}`).join('\n')}${a.format ? `\nFormat: ${a.format}` : ''}${r.note ? `\nAdvertiser's note: ${r.note}` : ''}\n\n`
    + `${ks.includes('avatar') ? `AVATARS:\n${avatars.map((x) => `- ${x.name}: ${[avatarView(x).demographics, avatarView(x).pain].filter(Boolean).join('; ')}`).join('\n')}\n\n` : ''}${ks.includes('format') ? `FORMAT LIST:\n${Object.keys(FORMATS).map((f) => `- ${f}: ${guideOf(f)}`).join('\n')}\n\n` : ''}`
    + `VARIATION TYPES:\n${ks.map((k) => `- ${k}: ${KINDS[k].guide}`).join('\n')}\n${extra ? `\nWhat the advertiser asked for in these variations: ${extra}\n` : ''}\nWrite ${n} prompt(s) for each variation type; prompts of the same type must differ from each other. Stay inside what the original ad shows and says: the product name, the offer brief and the avatars are background for you to understand the offer, not content to add. Do not put the product name, the product packaging, a logo or any claim into a variation unless it already appears in the original ad or the advertiser asked for it above. Return JSON: {"prompts": [{"type": "variation type key", "variation": 1, "format": "format key of the result, or empty", "avatar": "avatar name, only for the avatar type", "prompt": "English prompt, 60 to 160 words", "image_text": "only the text that will appear inside the image, in the ad language, one line per text block", "image_text_pt": "faithful Brazilian Portuguese translation of image_text, same line breaks", "prompt_pt": "faithful Brazilian Portuguese translation of the whole prompt (keep the quoted image text in the ad language and add its translation in parentheses)", "change": "one short sentence in Brazilian Portuguese: what changes compared with the original ad"}]}. The Portuguese fields are only for the advertiser to review; they are never sent to the image model.`, [pic], { maxTokens: 20000 });
  const seen = new Map(); const items = [];
  for (const x of Array.isArray(out.prompts) ? out.prompts : []) {
    if (!x || !ks.includes(x.type) || !text(x.prompt, 10)) continue;
    const k = (seen.get(x.type) || 0) + 1; if (k > n) continue; seen.set(x.type, k);
    items.push({ ref_id: r.id, ref: r.name, kind: x.type, kind_label: KINDS[x.type].label, format: FORMATS[x.format] ? x.format : (x.type === 'format' ? '' : a.format), avatar: line(x.avatar, 80), variation: k, prompt: text(x.prompt, 2500), use_ref: !!KINDS[x.type].ref,
      prompt_pt: text(x.prompt_pt, 3500), image_text: text(x.image_text, 800), image_text_pt: text(x.image_text_pt, 800), change: line(x.change, 300) });
  }
  if (!items.length) throw new HttpError(502, 'A OpenAI não devolveu nenhuma variação aproveitável. Tente de novo.');
  return { items, validated: validatedView(r), estimate: ESTIMATE };
}

// ---- fila de imagens ---------------------------------------------------------------------------------------
function usedToday() { const d = panelDay(); return (store.get("SELECT COUNT(*) AS n FROM studio_images WHERE day = ? AND status != 'error'", d) || {}).n || 0; }

/** Passo 3b: põe as imagens na fila. Cada item: ângulo, formato e o prompt final (revisado por você). */
function enqueue({ items, size, quality, origin = 'painel' } = {}) {
  if (!configured()) throw new HttpError(409, 'Cadastre a chave da API da OpenAI em Configurações para gerar as imagens.');
  const list = Array.isArray(items) ? items : [];
  if (!list.length || list.length > 120) throw new HttpError(400, 'Envie de 1 a 120 imagens por vez.');
  const sz = SIZES[size] || SIZES['1:1']; const ratio = SIZES[size] ? size : '1:1'; const q = QUALITIES[quality] ? quality : 'medium';
  const limit = Number(setting('daily_limit')) || DEFAULTS.daily_limit; const used = usedToday();
  if (used + list.length > limit) throw new HttpError(409, `Limite de ${limit} imagens por dia: ${used} já usadas hoje e este pedido tem ${list.length}. O limite é ajustável em Estúdio › Ajustes.`);
  const batch = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`; const day = panelDay(); const model = setting('image_model');
  // Três origens: ângulo (avatar + ângulo + formato), variação de um criativo validado (ref_id) e livre (só o prompt).
  const rows = list.map((x) => {
    const prompt = text(x && x.prompt, 2500); if (prompt.length < 20) throw new HttpError(400, 'Há um prompt vazio ou curto demais.');
    const variation = Math.min(99, Math.max(1, Math.round(Number(x.variation)) || 1));
    if (x.format && !FORMATS[x.format]) throw new HttpError(400, `Formato desconhecido: ${x.format}`);
    if (x.ref_id) { const v = validatedRow(x.ref_id); return { product: v.product, avatar_id: 0, angle_id: 0, ref_id: v.id, use_ref: x.use_ref ? 1 : 0, label: KINDS[x.kind] ? x.kind : 'copy', format: x.format || '', variation, prompt }; }
    if (x.free) return { product: product(codeOf(x.product)).code, avatar_id: 0, angle_id: 0, ref_id: 0, use_ref: 0, label: 'free', format: x.format || '', variation, prompt };
    const g = store.get('SELECT * FROM studio_angles WHERE id = ?', Number(x.angle_id));
    if (!g) throw new HttpError(400, 'Imagem sem ângulo válido.');
    if (!x.format) throw new HttpError(400, 'Formato desconhecido: (vazio)');
    return { product: g.product, avatar_id: g.avatar_id, angle_id: g.id, ref_id: 0, use_ref: 0, label: '', format: x.format, variation, prompt };
  });
  const ids = store.tx(() => rows.map((r) => Number(store.run(`INSERT INTO studio_images(product,avatar_id,angle_id,ref_id,use_ref,label,format,variation,prompt,size,ratio,quality,model,status,batch,day,origin,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,?,?,?)`, r.product, r.avatar_id, r.angle_id, r.ref_id, r.use_ref, r.label, r.format, r.variation, r.prompt, sz, ratio, q, model, batch, day, line(origin, 20), now()).lastInsertRowid)));
  kick();
  return { queued: ids.length, ids, batch, estimate: Math.round(ids.length * ESTIMATE[q] * 100) / 100 };
}

let active = 0;
function kick() { if (config.NO_SCHEDULER && process.env.STUDIO_WORKER !== '1') return; setImmediate(pump); }
function pump() {
  const max = Math.min(4, Math.max(1, Number(setting('concurrency')) || 2));
  while (active < max) {
    const job = store.get("SELECT * FROM studio_images WHERE status = 'queued' ORDER BY id LIMIT 1");
    if (!job) return;
    store.run("UPDATE studio_images SET status = 'running' WHERE id = ?", job.id);
    active++;
    runOne(job).catch(() => {}).finally(() => { active--; pump(); });
  }
}
async function runOne(job) {
  try {
    const p = store.get('SELECT * FROM studio_products WHERE code = ?', job.product);
    // referências: o criativo validado (quando a variação pede para partir dele) e a foto do produto (formato de produto)
    const refs = [];
    if (job.use_ref && job.ref_id) { const v = store.get('SELECT * FROM studio_validated WHERE id = ?', job.ref_id); const pic = v && validatedPicture(v); if (pic) refs.push(pic); }
    if (p && FORMATS[job.format] && FORMATS[job.format].product) { const r = refOf(p); if (r) refs.push(r); }
    const img = await draw({ prompt: `${job.prompt}\n\n${rules().replace('Hard rules for everything you write:', 'Constraints:')}`, size: job.size, quality: job.quality, refs });
    const file = `img-${job.id}.jpg`;
    fs.writeFileSync(path.join(DIR(), file), img.data);
    store.run("UPDATE studio_images SET status = 'done', file = ?, bytes = ?, cost = ?, error = '', finished_at = ? WHERE id = ?", file, img.data.length, img.cost, now(), job.id);
  } catch (e) {
    store.run("UPDATE studio_images SET status = 'error', error = ?, finished_at = ? WHERE id = ?", redact(String((e && e.message) || e)).slice(0, 400), now(), job.id);
  }
}
/** Espera a fila esvaziar (testes e conector). */
async function drain(ms = 60000) { const until = Date.now() + ms; pump(); while (Date.now() < until) { if (!active && !store.get("SELECT 1 AS x FROM studio_images WHERE status IN ('queued','running') LIMIT 1")) return true; await pause(25); } return false; }
/** No início do serviço: o que estava no meio não é refeito sozinho (custaria de novo); fica como erro com "Tentar de novo". */
function recover() {
  store.run("UPDATE studio_images SET status = 'error', error = 'Interrompida pelo reinício do painel. Use Tentar de novo.', finished_at = ? WHERE status = 'running'", now());
  kick();
}

const imageRow = (id) => { const r = store.get('SELECT * FROM studio_images WHERE id = ?', Number(id)); if (!r) throw new HttpError(404, 'Imagem não encontrada.'); return r; };
function retry(id) {
  const r = imageRow(id); if (r.status !== 'error') throw new HttpError(409, 'Só dá para tentar de novo uma imagem que falhou.');
  if (!configured()) throw new HttpError(409, 'Cadastre a chave da API da OpenAI em Configurações.');
  store.run("UPDATE studio_images SET status = 'queued', error = '', day = ?, model = ? WHERE id = ?", panelDay(), setting('image_model'), r.id); kick();
  return { queued: true };
}
/** Mais uma imagem com o mesmo prompt (ou um prompt ajustado), mesmo ângulo e formato. */
function again(id, prompt) {
  const r = imageRow(id); const n = (store.get('SELECT MAX(variation) AS v FROM studio_images WHERE product = ? AND angle_id = ? AND ref_id = ? AND label = ? AND format = ?', r.product, r.angle_id, r.ref_id, r.label, r.format) || {}).v || 0;
  const src = r.ref_id && store.get('SELECT 1 AS x FROM studio_validated WHERE id = ?', r.ref_id) ? { ref_id: r.ref_id, kind: r.label, use_ref: !!r.use_ref } : r.angle_id ? { angle_id: r.angle_id } : { free: true, product: r.product };
  return enqueue({ items: [{ ...src, format: r.format, variation: n + 1, prompt: prompt ? text(prompt, 2500) : r.prompt }], size: r.ratio, quality: r.quality });
}
function rate(id, rating) {
  const r = imageRow(id); const v = ['', 'approved', 'discarded'].includes(rating) ? rating : null;
  if (v === null) throw new HttpError(400, 'Avaliação inválida.');
  store.run('UPDATE studio_images SET rating = ? WHERE id = ?', v, r.id);
  return { id: r.id, rating: v };
}
function removeImage(id) {
  const r = imageRow(id); if (r.status === 'running') throw new HttpError(409, 'Esta imagem está sendo gerada agora.');
  if (r.code) throw new HttpError(409, `Esta imagem já virou o criativo ${r.code}. Ela fica guardada para o histórico.`);
  if (r.file) { try { fs.unlinkSync(path.join(DIR(), r.file)); } catch { /* já não existe */ } }
  store.run('DELETE FROM studio_images WHERE id = ?', r.id);
  return { removed: true };
}
function file(id) {
  const r = imageRow(id); if (r.status !== 'done' || !/^img-\d+\.jpg$/.test(r.file)) throw new HttpError(404, 'Imagem ainda não está pronta.');
  let data; try { data = fs.readFileSync(path.join(DIR(), r.file)); } catch { throw new HttpError(404, 'O arquivo desta imagem não está mais no servidor.'); }
  return { data, name: `${r.code ? `${r.code}-V1` : `${r.product}-${r.format}-${r.id}`}.jpg` };
}

/** Passo 4: a imagem aprovada ganha o próximo código livre do produto e uma ficha na Biblioteca de criativos. */
function promote(id) {
  const r = imageRow(id); if (r.status !== 'done') throw new HttpError(409, 'A imagem ainda não está pronta.');
  if (r.code) return { id: r.id, code: r.code, name: `${r.code}-V1`, already: true };
  const lib = require('./creative-library'); const prefix = `${r.product}-IMG`;
  // também os nomes dos validados (PH-IMG03-V2), para um criativo novo nunca repetir um número já usado
  const used = [...store.all('SELECT code FROM creative_library WHERE code LIKE ?', `${prefix}%`), ...store.all("SELECT code FROM studio_images WHERE code LIKE ?", `${prefix}%`), ...store.all('SELECT name AS code FROM studio_validated WHERE name LIKE ?', `${prefix}%`)]
    .map((x) => Number((/^(\d+)/.exec(String(x.code).slice(prefix.length)) || [])[1])).filter((n) => Number.isInteger(n));
  const code = `${prefix}${String((used.length ? Math.max(...used) : 0) + 1).padStart(2, '0')}`;
  const g = store.get('SELECT * FROM studio_angles WHERE id = ?', r.angle_id); const a = store.get('SELECT * FROM studio_avatars WHERE id = ?', r.avatar_id);
  const origin = originOf(r, namesOf(r.product));
  store.tx(() => {
    lib.save(code, { angle: g ? g.name : origin, hook: g ? g.hook : '', format: r.ratio, editor: 'Estúdio IA', status: 'Testando', created_on: panelDay(), note: `${formatLabel(r)}${a ? ` · avatar ${a.name}` : ''}${KINDS[r.label] ? ` · ${KINDS[r.label].label.toLowerCase()}` : ''} · imagem ${r.id} do Estúdio` });
    store.run("UPDATE studio_images SET code = ?, rating = 'approved' WHERE id = ?", code, r.id);
  });
  require('./creative-tracking').reset();
  return { id: r.id, code, name: `${code}-V1` };
}

// De onde a imagem veio, em palavras: o ângulo, "Variação de <validado>" ou "Livre".
const originOf = (r, names) => names.angles.get(r.angle_id) || (r.ref_id ? `Variação de ${names.refs.get(r.ref_id) || 'criativo apagado'}` : r.label === 'free' ? 'Livre' : '');
const formatLabel = (r) => (FORMATS[r.format] ? FORMATS[r.format].label : r.label === 'free' ? 'Livre' : r.ref_id ? 'Variação' : r.format);
const imageView = (r, names) => ({ id: r.id, product: r.product, avatar_id: r.avatar_id, avatar: names.avatars.get(r.avatar_id) || '', angle_id: r.angle_id, angle: originOf(r, names), ref_id: r.ref_id, use_ref: !!r.use_ref,
  source: r.ref_id ? 'variation' : r.angle_id ? 'angle' : 'free', kind: r.label, kind_label: KINDS[r.label] ? KINDS[r.label].label : '', format: r.format,
  format_label: formatLabel(r), variation: r.variation, prompt: r.prompt, ratio: r.ratio, quality: r.quality, model: r.model, status: r.status, error: r.error, bytes: r.bytes, cost: r.cost,
  rating: r.rating, code: r.code, batch: r.batch, created_at: r.created_at, finished_at: r.finished_at, url: r.status === 'done' ? `/api/studio/images/${r.id}/file` : null });
function namesOf(code) {
  return { avatars: new Map(store.all('SELECT id, name FROM studio_avatars WHERE product = ?', code).map((x) => [x.id, x.name])), angles: new Map(store.all('SELECT id, name FROM studio_angles WHERE product = ?', code).map((x) => [x.id, x.name])),
    refs: new Map(store.all('SELECT id, name FROM studio_validated WHERE product = ?', code).map((x) => [x.id, x.name])) };
}
function images({ product: code, angle_id: angleId, ref_id: refId, source, format, rating, limit } = {}) {
  const c = codeOf(code); const where = ['product = ?']; const params = [c];
  if (angleId) { where.push('angle_id = ?'); params.push(Number(angleId)); }
  if (refId) { where.push('ref_id = ?'); params.push(Number(refId)); }
  if (source === 'variation') where.push('ref_id > 0'); else if (source === 'free') where.push('angle_id = 0 AND ref_id = 0'); else if (source === 'angle') where.push('angle_id > 0');
  if (format && FORMATS[format]) { where.push('format = ?'); params.push(format); }
  if (rating === 'approved' || rating === 'discarded') { where.push('rating = ?'); params.push(rating); }
  else if (rating === 'open') where.push("rating = '' AND status = 'done'");
  else if (rating === 'promoted') where.push("code != ''");
  else if (rating !== 'all') where.push("rating != 'discarded'");
  const names = namesOf(c);
  const rows = store.all(`SELECT * FROM studio_images WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`, ...params, Math.min(600, Math.max(1, Math.round(Number(limit)) || 240)));
  return { images: rows.map((r) => imageView(r, names)), pending: (store.get("SELECT COUNT(*) AS n FROM studio_images WHERE product = ? AND status IN ('queued','running')", c) || {}).n || 0 };
}

/** Passo 5: desempenho dos criativos que nasceram aqui (últimos 30 dias), somado por formato e por ângulo. */
function learnings(code, days = 30) {
  const c = codeOf(code); const rows = store.all("SELECT * FROM studio_images WHERE product = ? AND code != ''", c);
  const empty = { days, creatives: [], by_format: [], by_angle: [], by_avatar: [] };
  if (!rows.length) return empty;
  const to = panelDay(); const from = addDays(to, -(days - 1)); const names = namesOf(c);
  let perf = new Map();
  try { perf = new Map(require('./metrics').breakdown({ from, to, dim: 'creative', filters: {} }).rows.map((r) => [r.label, r])); } catch { /* sem dados de tráfego: mostra só os códigos */ }
  const creatives = rows.map((r) => { const p = perf.get(r.code); return { id: r.id, code: r.code, format: r.format, format_label: formatLabel(r), angle: originOf(r, names), avatar: names.avatars.get(r.avatar_id) || '',
    spend: p ? p.spend : 0, revenue: p ? p.revenue : 0, purchases: p ? p.purchases : 0, clicks: p ? p.clicks : 0, roas: p && p.spend > 0 ? p.revenue / p.spend : null, url: `/api/studio/images/${r.id}/file` }; })
    .sort((x, y) => y.spend - x.spend);
  const group = (key) => { const m = new Map(); for (const x of creatives) { const k = x[key] || '(sem nome)'; const g = m.get(k) || { label: k, creatives: 0, with_spend: 0, spend: 0, revenue: 0, purchases: 0 }; g.creatives++; if (x.spend > 0) g.with_spend++; g.spend += x.spend; g.revenue += x.revenue; g.purchases += x.purchases; m.set(k, g); }
    return [...m.values()].map((g) => ({ ...g, profit: g.revenue - g.spend, roas: g.spend > 0 ? g.revenue / g.spend : null })).sort((x, y) => y.spend - x.spend); };
  return { days, from, to, creatives, by_format: group('format_label'), by_angle: group('angle'), by_avatar: group('avatar') };
}

function saveConfig(body = {}) {
  const set = (k, v) => store.setSetting(`studio.${k}`, v);
  if (body.image_model !== undefined) { const v = line(body.image_model, 60); if (!/^[\w.:-]{3,60}$/.test(v)) throw new HttpError(400, 'Modelo de imagem inválido.'); set('image_model', v); }
  if (body.text_model !== undefined) { const v = line(body.text_model, 60); if (!/^[\w.:-]{3,60}$/.test(v)) throw new HttpError(400, 'Modelo de texto inválido.'); set('text_model', v); }
  if (body.daily_limit !== undefined) { const v = Math.round(Number(body.daily_limit)); if (!(v >= 1 && v <= 2000)) throw new HttpError(400, 'Limite diário: de 1 a 2000 imagens.'); set('daily_limit', v); }
  return settings();
}
const settings = () => ({ configured: configured(), image_model: setting('image_model'), text_model: setting('text_model'), daily_limit: Number(setting('daily_limit')), used_today: usedToday(), image_models: IMAGE_MODELS, text_models: TEXT_MODELS });

// ---- formatos próprios -------------------------------------------------------------------------------------
const slug = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 28);
/** Cria ou altera um formato próprio. A chave começa com c_ e não muda depois de criada. */
function saveFormat(body = {}) {
  const all = customFormats(); const label = line(body.label, 40); const desc = line(body.desc, 200); const guide = text(body.guide, 1500);
  if (!label) throw new HttpError(400, 'Dê um nome ao formato.');
  if (guide.length < 40) throw new HttpError(400, 'Descreva o formato com mais detalhe (em inglês rende mais): o que aparece, como o texto entra, o estilo.');
  let key = String(body.key || '');
  if (key) { if (!all[key]) throw new HttpError(404, 'Formato próprio não encontrado.'); }
  else {
    if (Object.keys(all).length >= 60) throw new HttpError(409, 'Limite de 60 formatos próprios. Apague os que não usa.');
    if (Object.values(FORMATS).some((f) => f.label.toLowerCase() === label.toLowerCase())) throw new HttpError(409, `Já existe um formato chamado "${label}".`);
    const base = `c_${slug(label) || 'formato'}`; key = base; for (let n = 2; all[key] || BUILTIN[key]; n++) key = `${base}_${n}`;
  }
  const prev = all[key] || {};
  all[key] = { label, desc: desc || line(guide, 160), guide, custom: true, origin: prev.origin || line(body.origin, 20) || 'manual', caution: body.caution !== undefined ? !!body.caution : !!prev.caution, created_at: prev.created_at || now() };
  store.setSetting('studio.formats_custom', all);
  return { key, ...all[key] };
}
function removeFormat(key) {
  const all = customFormats(); if (!all[key]) throw new HttpError(404, 'Só dá para apagar formato próprio.');
  delete all[key]; store.setSetting('studio.formats_custom', all);
  const c = custom(); if (c.formats && c.formats[key]) { delete c.formats[key]; store.setSetting('studio.instructions', c); }
  return { ok: true };
}
const FORMAT_JSON = '{"label": "short name in Brazilian Portuguese, 1 to 3 words", "desc": "one sentence in Brazilian Portuguese: what the format looks like", "guide": "a reusable brief in English for an image-generation model, 60 to 110 words: what the image shows, the layout, where and how the text appears and its maximum length, the visual style and the level of polish. It must describe the FORMAT only, valid for any product and any angle: no product name, no specific claim, no specific copy"}';
/** A IA propõe formatos que ainda não existem na lista. Não grava: a tela mostra para o usuário escolher. */
async function inventFormats({ product: code, count, note } = {}) {
  const p = product(codeOf(code)); const n = Math.min(6, Math.max(1, Math.round(Number(count)) || 4)); const known = knowledge(p.code);
  const out = await ask('You are a senior direct-response creative strategist for paid social. An ad format is HOW an idea is presented in a static image (the container), independent of the product and of the angle. You invent new formats that look native to a social feed and stop the scroll because they do not look like ads: things people already see in their daily life or in their feed (a kind of object, document, screen, note, sign, photo style, chart, receipt, label, page).',
    `Product: ${p.name}\nAd language: ${langOf(p)}\n\nOFFER BRIEF:\n${briefText(p)}\n\n${known ? `${known}\n\n` : ''}FORMATS WE ALREADY HAVE (do not repeat or rename these):\n${Object.values(FORMATS).map((f) => `- ${f.label}: ${f.desc}`).join('\n')}\n\n${text(note, 600) ? `What the advertiser asked for: ${text(note, 600)}\n\n` : ''}Propose ${n} formats that are genuinely different from the list and from each other, each one feasible for an image model (short legible text, one clear scene).\nReturn JSON: {"formats": [${FORMAT_JSON}]}`);
  const list = (Array.isArray(out.formats) ? out.formats : []).map((f) => ({ label: line(f && f.label, 40), desc: line(f && f.desc, 200), guide: text(f && f.guide, 1500) })).filter((f) => f.label && f.guide.length >= 40).slice(0, n);
  if (!list.length) throw new HttpError(502, 'A OpenAI não devolveu formatos novos. Tente de novo.');
  return { formats: list };
}
/** Transforma um anúncio de referência (um validado seu ou um anúncio do mercado, já lido pela IA) num formato reutilizável. Não grava. */
async function formatFrom({ validated_id: vid, swipe_id: sid } = {}) {
  let a; let name; let pic = null;
  if (vid) { const r = validatedRow(vid); noVideo(r); a = analysisOf(r); name = r.name; pic = validatedPicture(r); }
  else if (sid) { const mk = require('./market-research'); const s = mk.swipes({}).find((x) => x.id === Number(sid)); if (!s) throw new HttpError(404, 'Referência não encontrada.'); a = s.analysis || {}; name = s.brand; try { pic = mk.swipeFile(s.id); } catch { pic = null; } }
  else throw new HttpError(400, 'Escolha um criativo validado ou uma referência do mercado.');
  if (!pic && !a.summary) throw new HttpError(400, 'Use antes "Ler com IA" neste anúncio, ou escolha um que tenha imagem.');
  const out = await ask('You are a senior direct-response creative strategist. From one existing static ad, extract its FORMAT: the reusable container (kind of image, layout, where the text goes, visual style), separated from the product, the claim and the specific copy, so the same format can carry any angle of any product.',
    `Reference ad: ${name || 'ad'}\n${a.summary ? `What it shows: ${a.summary}\n` : ''}${a.layout ? `Layout: ${a.layout}\n` : ''}${a.style ? `Style: ${a.style}\n` : ''}${a.text_in_image ? `Text in the image: ${line(a.text_in_image, 500)}\n` : ''}${pic ? 'The ad image is attached.\n' : ''}\nFormats we already have: ${Object.values(FORMATS).map((f) => f.label).join(', ')}. If the reference is clearly one of them, still describe it precisely as it appears here.\nReturn JSON: ${FORMAT_JSON}`, pic ? [pic] : null, { describe: true });
  const f = { label: line(out.label, 40), desc: line(out.desc, 200), guide: text(out.guide, 1500) };
  if (!f.label || f.guide.length < 40) throw new HttpError(502, 'A OpenAI não devolveu o formato. Tente de novo.');
  return { format: f };
}

/** Tudo o que a tela precisa de um produto. */
function state(code) {
  const products = store.all('SELECT code, name FROM studio_products ORDER BY name');
  const c = code && products.some((p) => p.code === String(code).toUpperCase()) ? String(code).toUpperCase() : (products[0] ? products[0].code : null);
  const base = { products, config: settings(), formats: Object.entries(FORMATS).map(([key, f]) => ({ key, label: f.label, desc: f.desc, product: !!f.product, caution: !!f.caution, custom: !!f.custom, origin: f.custom ? f.origin : undefined, guide: f.custom ? f.guide : undefined })),
    sizes: Object.keys(SIZES), qualities: QUALITIES, estimate: ESTIMATE, brief_fields: BRIEF_FIELDS, avatar_fields: AVATAR_FIELDS };
  if (!c) return { ...base, product: null, avatars: [], angles: [], validated: { total: 0, learning: 0 }, texts: { validated: 0, made: 0 }, counts: { images: 0, pending: 0, approved: 0, promoted: 0, cost: 0 } };
  const val = store.get("SELECT COUNT(*) AS total, SUM(learn = 1 AND (analysis != '{}' OR note != '')) AS learning FROM studio_validated WHERE product = ?", c) || {};
  const n = store.get("SELECT COUNT(*) AS images, SUM(status IN ('queued','running')) AS pending, SUM(rating = 'approved') AS approved, SUM(code != '') AS promoted, SUM(cost) AS cost FROM studio_images WHERE product = ?", c) || {};
  const per = new Map(store.all("SELECT angle_id, COUNT(*) AS n FROM studio_images WHERE product = ? AND status = 'done' GROUP BY angle_id", c).map((x) => [x.angle_id, x.n]));
  return { ...base, product: productView(product(c)), avatars: store.all('SELECT * FROM studio_avatars WHERE product = ? ORDER BY id', c).map(avatarView),
    angles: store.all('SELECT * FROM studio_angles WHERE product = ? ORDER BY id', c).map((a) => ({ ...angleView(a), images: per.get(a.id) || 0 })),
    validated: { total: val.total || 0, learning: val.learning || 0 }, texts: require('./primary-texts').counts(c),
    counts: { images: n.images || 0, pending: n.pending || 0, approved: n.approved || 0, promoted: n.promoted || 0, cost: Math.round((n.cost || 0) * 100) / 100 } };
}

module.exports = { SECRET, CONTEXT_MAX, FORMATS, SIZES, QUALITIES, configured, test, state, settings, saveConfig, saveProduct, saveRef, refFile, saveAvatar, removeAvatar, saveAngle, removeAngle, research, generateAngles, buildPrompts,
  enqueue, retry, again, rate, removeImage, file, promote, images, learnings, recover, drain, costOf,
  ask, saveFormat, removeFormat, inventFormats, formatFrom, instructions, saveInstructions, KINDS, saveValidated, removeValidated, validated, validatedFile, validatedView, analyzeValidated, variationPrompts, knowledge,
  // peças internas usadas pelo módulo de textos principais
  _: { product, codeOf, langOf, briefText, instr, analysisOf, avatarView } };
