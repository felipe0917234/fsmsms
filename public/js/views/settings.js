// Configurações: chaves das integrações, sincronização, taxas, moeda, categorias, senha e backup.
import { api } from '../api.js';
import { h, card, badge, toast, field, confirmDialog } from '../ui.js';
import { dec, parseNum, ago, tzName } from '../format.js';
import { SKINS, applySkin } from '../app.js';

export async function render(root, { refresh, loadStatus, state }) {
  const status = state.status;
  const isPublic = !!(status && status.public);
  const restart = async (btn) => {
    if (!(await confirmDialog('Reiniciar o painel?', 'O servidor do painel fecha e abre de novo em alguns segundos. Nenhum dado é perdido.', 'Reiniciar'))) return;
    btn.disabled = true;
    try { await api.post('/api/admin/restart'); } catch (e) { btn.disabled = false; return toast(e.message, { error: true, ms: 9000 }); }
    toast('Reiniciando… a página recarrega sozinha.', { ms: 15000 });
    // Espera o servidor cair e voltar, depois recarrega a página (para pegar também os arquivos novos da tela).
    await new Promise((r) => setTimeout(r, 1500));
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch('/api/status', { cache: 'no-store' }); if (r.ok || r.status === 401) return window.location.reload(); } catch { /* ainda subindo */ }
      await new Promise((r) => setTimeout(r, 750));
    }
    btn.disabled = false;
    return toast('O painel não voltou sozinho. Abra o Iniciar de novo.', { error: true, ms: 12000 });
  };
  const d = await api.get('/api/settings');
  const s = d.settings;
  const save = async (body, okMsg = 'Configurações salvas.') => {
    try { await api.put('/api/settings', body); toast(okMsg); await loadStatus(); refresh(); return true; } catch (e) { toast(e.message, { error: true, ms: 8000 }); return false; }
  };
  // ---- visual do painel ----
  const curSkin = document.documentElement.dataset.skin || 'aurora';
  const swatch = (p) => h('span', { class: 'skin-prev', style: { background: p.page, height: '84px' } }, h('i', { style: { background: p.side } }),
    h('span', { class: 'p-main' }, h('i', { class: 'p-card', style: { background: p.card, height: '26px' } }),
      h('span', { class: 'p-bars', style: { height: '32px' } }, [12, 20, 15, 26, 32].map((x, i) => h('i', { style: { height: `${x}px`, background: i === 4 ? p.a : i === 3 ? p.b : p.card } })))));
  root.append(card('Visual do painel', { sub: 'quatro estilos sobre os mesmos dados — troque quando quiser, também pelo botão da paleta no topo' },
    h('div', { class: 'grid', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }, role: 'radiogroup', 'aria-label': 'Visual do painel' }, SKINS.map((sk) => h('button', { class: 'skin-opt', role: 'radio', 'aria-checked': String(curSkin === sk.id), style: { gridTemplateColumns: '1fr', alignItems: 'start' },
      onclick: () => { applySkin(sk.id); save({ settings: { 'ui.skin': sk.id } }, `Visual ${sk.name} aplicado.`); } }, swatch(sk.prev), h('span', null, h('b', null, sk.name), h('small', null, sk.desc)))))));

  const numVal = (el) => (el.value.trim() === '' ? 0 : parseNum(el.value));
  const numInput = (v, attrs = {}) => h('input', { type: 'text', inputMode: 'decimal', value: v === null || v === undefined ? '' : String(v).replace('.', ','), ...attrs });

  // ---- MCP da VTurb: login pelo navegador (sem chave); o painel só usa as ferramentas de leitura ----
  function vturbMcpCard() {
    const body = h('div', { style: { display: 'grid', gap: '10px' } }, h('p', { class: 'small muted' }, 'Carregando…'));
    const state = h('span');
    const draw = async () => {
      let st;
      try { st = await api.get('/api/vturb-mcp'); } catch (e) { body.replaceChildren(h('p', { class: 'small neg' }, e.message)); return; }
      state.replaceChildren(st.connected ? badge('Conectado', 'good') : badge('Não conectado', 'bad'));
      const back = /[?&]vturb=(ok|erro)/.exec(location.search);
      const connect = h('button', { class: 'btn primary', onclick: async (e) => { e.target.disabled = true; try { const r = await api.post('/api/vturb-mcp/connect'); location.href = r.url; } catch (err) { why.textContent = err.message; why.hidden = false; e.target.disabled = false; } } }, st.connected ? 'Conectar de novo' : 'Conectar com a VTurb');
      const why = h('div', { class: 'note warn', role: 'alert', hidden: true });
      const readable = (st.tools || []).filter((t) => t.read);
      body.replaceChildren(...[
        h('p', { class: 'small muted' }, 'Liga o painel ao MCP oficial da VTurb com o seu login (você aprova na VTurb; nenhuma chave é colada aqui). Traz a analytics completa de cada vídeo, a curva de retenção, os testes A/B e a configuração do player. O painel só usa as ferramentas de leitura: nada é alterado na sua conta da VTurb.'),
        back && back[1] === 'erro' ? h('div', { class: 'note warn' }, 'A conexão não foi concluída. Tente de novo.') : null,
        st.error ? h('div', { class: 'note warn' }, st.error) : null,
        st.connected ? h('p', { class: 'small' }, `Empresa: ${st.company ? st.company.name || st.company.id : 'não escolhida'}${st.connected_at ? ` · conectado ${ago(st.connected_at)}` : ''}${readable.length ? ` · ${readable.length} ferramentas de leitura em uso` : ''}`) : null,
        st.tools_error ? h('div', { class: 'note warn' }, st.tools_error) : null,
        why,
        h('div', { class: 'toolbar' }, connect,
          st.connected ? h('button', { class: 'btn ghost danger', onclick: async () => { if (await confirmDialog('Desconectar a VTurb?', 'O painel deixa de consultar o MCP da VTurb. A chave da Analytics API continua valendo.', 'Desconectar', true)) { try { await api.post('/api/vturb-mcp/disconnect'); toast('VTurb desconectada.'); draw(); } catch (err) { toast(err.message, { error: true }); } } } }, 'Desconectar') : null)].filter(Boolean));
    };
    draw();
    return card('VTurb (MCP)', { tools: state }, body);
  }

  function everflowCard() {
    const body = h('div', { style: { display: 'grid', gap: '10px' } }, h('p', { class: 'small muted' }, 'Carregando…'));
    const copy = (id, text) => h('button', { class: 'btn sm', id, onclick: async () => { try { await navigator.clipboard.writeText(text); toast('Endereço copiado.'); } catch { toast('Não consegui copiar; selecione o endereço e copie.'); } } }, 'Copiar');
    const line = (label, id, url) => h('div', { style: { display: 'grid', gap: '4px', minWidth: '0' } }, h('strong', { class: 'small' }, label),
      h('div', { class: 'row' }, h('code', { class: 'block', style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap', wordBreak: 'break-all' } }, url), copy(id, url)));
    (async () => {
      let d; try { d = await api.get('/api/everflow'); } catch (e) { body.replaceChildren(h('p', { class: 'small neg' }, e.message)); return; }
      const sales = d.events.filter((e) => e.kind === 'sale').length;
      body.replaceChildren(
        h('p', { class: 'small muted' }, 'A Everflow avisa o painel na hora da venda e do checkout, sem depender do RedTrack. Em Everflow › Postbacks, crie um postback global do tipo Conversion com o primeiro endereço e um do tipo Event (todos os eventos) com o segundo. Os do RedTrack continuam como estão.'),
        line('Venda (Conversion)', 'ef-copy-sale', d.urls.sale), line('Eventos (Event)', 'ef-copy-event', d.urls.event),
        h('p', { class: 'small muted' }, d.events.length ? `Último aviso recebido ${ago(d.events[0].received_at)} (${d.events[0].kind === 'sale' ? 'venda' : d.events[0].event}). Nos últimos ${d.events.length} avisos: ${sales} venda(s).` : 'Nenhum aviso recebido ainda.'),
        h('p', { class: 'small muted' }, 'O endereço tem uma chave própria: não divulgue. O painel guarda clique, valor, oferta, pedido e país; nada do comprador.'));
    })();
    return card('Everflow (aviso de vendas)', {}, body);
  }
  function explodelyCard() {
    const body = h('div', { style: { display: 'grid', gap: '10px' } }, h('p', { class: 'small muted' }, 'Carregando…'));
    (async () => {
      let d; try { d = await api.get('/api/explodely'); } catch (e) { body.replaceChildren(h('p', { class: 'small neg' }, e.message)); return; }
      const copy = h('button', { class: 'btn sm', id: 'xp-copy', onclick: async () => { try { await navigator.clipboard.writeText(d.url); toast('Endereço copiado.'); } catch { toast('Não consegui copiar; selecione o endereço e copie.'); } } }, 'Copiar');
      const last = d.sales[0];
      body.replaceChildren(...[
        h('p', { class: 'small muted' }, 'Vendas da Explodely sem RedTrack: o n8n chama este endereço a cada venda. Troque cada {campo} pelo valor da venda: tid = ID da venda, payout = comissão (adv1), campaign_id/adset_id/ad_id = IDs do NewsBreak (sub1, sub3 e sub5 do anúncio), ref = affp1. Reembolso: o mesmo tid com status=refund.'),
        h('div', { class: 'row' }, h('code', { class: 'block', style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap', wordBreak: 'break-all' } }, d.url), copy),
        h('p', { class: 'small muted' }, last ? `Última venda ${ago(last.received_at)}: US$ ${Number(last.payout).toFixed(2)}${last.campaign ? ` · ${last.campaign}` : (last.nb_campaign_id ? ` · campanha ${last.nb_campaign_id}` : ' · sem campanha')}${last.refunded_at ? ' (reembolsada)' : ''}. ${d.sales.length} venda(s) recente(s).` : 'Nenhuma venda recebida ainda.'),
        d.revenue ? null : h('div', { class: 'note warn' }, 'As vendas da Explodely estão fora do faturamento (configuração explodely.revenue = false).'),
        h('p', { class: 'small muted' }, 'O endereço tem uma chave própria: não divulgue. O painel guarda só o ID da venda, o valor e os IDs do NewsBreak; nada do comprador.')].filter(Boolean));
    })();
    return card('Explodely (vendas sem RedTrack)', {}, body);
  }
  // ---- integrações ----
  function integration(id, label, secretKey, placeholder, help) {
    const sec = d.secrets[secretKey];
    const input = h('input', { type: 'password', placeholder: sec.set ? `Cadastrada (${sec.preview}) — cole outra para trocar` : placeholder, autocomplete: 'off', spellcheck: false, style: { width: '100%' } });
    const result = h('div', { class: 'small', role: 'status' });
    const test = async (btn) => {
      btn.disabled = true; result.textContent = 'Testando…'; result.className = 'small muted';
      try {
        const r = await api.post(`/api/integrations/${id}/test`); result.textContent = r.message; result.className = `small ${r.ok ? 'pos' : 'neg'}`;
        if (Array.isArray(r.accounts)) result.append(h('div', { style: { display: 'grid', gap: '8px', marginTop: '12px' } }, r.accounts.map((a) => h('div', { class: a.ok ? 'pos' : 'neg' }, h('b', null, a.name), ` · ${a.currency || ''} · ${a.message}`))));
      } catch (e) { result.textContent = e.message; result.className = 'small neg'; }
      btn.disabled = false;
    };
    return card(label, { tools: sec.set ? badge('Chave cadastrada', 'good') : badge('Falta a chave', 'bad') },
      h('div', { style: { display: 'grid', gap: '10px' } },
        field(help.field, input, help.hint),
        h('div', { class: 'row' },
          h('button', { class: 'btn primary', onclick: async () => { if (!input.value.trim()) return toast('Cole a chave antes de salvar.', { error: true }); if (await save({ secrets: { [secretKey]: input.value.trim() } }, 'Chave salva. Clique em "Testar conexão".')) input.value = ''; return null; } }, 'Salvar chave'),
          h('button', { class: 'btn', disabled: !sec.set, onclick: (e) => test(e.currentTarget) }, 'Testar conexão'),
          sec.set && h('button', { class: 'btn ghost danger', onclick: async () => { if (await confirmDialog('Remover a chave?', `O painel para de sincronizar o ${label} até você cadastrar outra.`, 'Remover', true)) save({ secrets: { [secretKey]: '' } }, 'Chave removida.'); } }, 'Remover')),
        result, help.extra));
  }
  const transport = h('select', null, [['auto', 'Automático (MCP quando liberado; senão API)'], ['mcp', 'Somente MCP'], ['rest', 'Somente API REST']].map(([v, l]) => h('option', { value: v, selected: s['redtrack.transport'] === v }, l)));
  transport.addEventListener('change', () => save({ settings: { 'redtrack.transport': transport.value } }));
  const mcpState = s['redtrack.mcp_state'];
  root.append(h('div', { class: 'grid cols-2' },
    integration('redtrack', 'RedTrack', 'redtrack.api_key', 'Cole a API key do RedTrack', {
      field: 'API key', hint: 'RedTrack › Tools › Integrations › General › API key. A mesma chave serve para o MCP (mcp.redtrack.io) e para a API.',
      extra: h('div', { style: { display: 'grid', gap: '8px' } }, field('Como conectar', transport),
        mcpState ? h('div', { class: `note ${mcpState.enabled ? '' : 'warn'}` }, mcpState.message, ` (verificado ${ago(mcpState.checked_at)})`) : null) }),
    integration('directads', 'DirectAds (MCP)', 'directads.api_key', 'Cole a chave dca_live_…', {
      field: 'Chave MCP', hint: 'DirectAds › Configurações › Integrações/MCP › Nova chave. "Somente leitura" basta para o painel; para pausar/ativar campanhas daqui, gere uma com escrita.' }),
    integration('vturb', 'VTurb (VSL)', 'vturb.api_key', 'Cole a chave da Analytics API', {
      field: 'Chave da API', hint: 'VTurb › Configurações › Analytics API › Gerar nova chave. Só leitura: visitas, plays, retenção e cliques da VSL, por campanha e anúncio.' }),
    vturbMcpCard(),
    everflowCard(),
    explodelyCard(),
    integration('newsbreak', 'NewsBreak (gasto oficial)', 'newsbreak.token', 'Cole a chave de acesso (Access Token) do NewsBreak', {
      field: 'Chave de acesso', hint: 'Gerada no Ad Manager do NewsBreak (acesso à Advertising API). Só leitura: o painel consulta o relatório de gasto por hora e campanha a cada 5 minutos, no fuso do painel. Nada é alterado nos anúncios.',
      extra: h('p', { class: 'small muted' }, 'Com a chave, o gasto das campanhas do NewsBreak passa a ser o oficial do NewsBreak; o RedTrack continua dando cliques, checkouts e vendas, e o custo dele vale só nos dias sem leitura. A chave fica no servidor e não é mostrada de novo.') }),
    integration('openai', 'OpenAI (imagens do Estúdio)', 'openai.api_key', 'Cole a chave da API da OpenAI (sk-…)', {
      field: 'Chave da API', hint: 'platform.openai.com › API keys › Create new secret key. É a chave da API (paga por uso), não a assinatura do ChatGPT. Usada só pelo Estúdio de criativos para escrever a pesquisa, os ângulos e gerar as imagens.',
      extra: h('p', { class: 'small muted' }, 'Cada imagem é cobrada na sua conta da OpenAI; o Estúdio mostra a estimativa antes de gerar e o custo real depois, e tem um limite de imagens por dia. A chave fica no servidor e não é mostrada de novo.') }),
    integration('assemblyai', 'AssemblyAI (transcrição no Estúdio)', 'assemblyai.api_key', 'Cole a chave da API da AssemblyAI', {
      field: 'Chave da API', hint: 'assemblyai.com › painel › API Keys. Usada só pela aba Transcrição do Estúdio de criativos, para transformar o áudio ou o vídeo de uma VSL ou de um criativo em texto.',
      extra: h('p', { class: 'small muted' }, 'Cada transcrição é cobrada na sua conta da AssemblyAI pelo tempo de áudio (cerca de US$ 0,21 por hora). A chave fica no servidor e não é mostrada de novo. Testar conexão só confere a chave, sem gastar.') }),
    integration('gethookd', 'GetHookd (pesquisa de mercado no Estúdio)', 'gethookd.api_token', 'Cole o token da API do GetHookd', {
      field: 'Token da API', hint: 'app.gethookd.ai › Settings › API Tokens. Marque só a permissão de leitura da biblioteca (explore:read). Usado pela aba Mercado do Estúdio de criativos para buscar os anúncios que estão rodando no seu nicho.',
      extra: h('p', { class: 'small muted' }, 'O acesso por API vem nos planos anuais do GetHookd e nos planos Team e Agency mensais. Cada anúncio devolvido numa busca gasta crédito do seu plano; o Estúdio mostra quantos créditos restam. O painel só lê a biblioteca: não salva nem altera nada na sua conta de lá. O token fica no servidor e não é mostrado de novo.') }),
    integration('meta', 'Meta (API direta)', 'meta.tokens', 'Cole o token (EAA…); vários, separados por vírgula', {
      field: 'Token(s) de acesso', hint: 'Permite editar orçamento diário (CBO/ABO) e bid cap/cost cap nas colunas Orçamento/dia e Limite de lance em Campanhas. Na linha da campanha, o limite pode ser aplicado a todos os conjuntos compatíveis. Use um token com ads_management e com a conta de anúncios atribuída para gerenciar campanhas. Vários tokens podem ser separados por vírgula. Edição disponível para contas em USD.',
      extra: h('p', { class: 'small muted' }, 'O token fica no servidor e não é mostrado novamente. Testar conexão verifica permissão e contas sem alterar anúncios. Cada edição exige prévia e confirmação; mudanças acima de 50% no orçamento ou 30% no lance pedem confirmação adicional.') })));

  // ---- sincronização ----
  const f = {
    interval: numInput(s['sync.interval_minutes']), backfill: numInput(s['sync.backfill_days']), enabled: h('input', { type: 'checkbox', checked: !!s['sync.enabled'] }),
    tz: h('select', null, [...new Set(['America/Los_Angeles', 'America/Denver', 'America/Chicago', 'America/New_York', 'America/Sao_Paulo', 'UTC', 'Europe/London', 'Europe/Lisbon', s['general.timezone']])].filter(Boolean)
      .map((v) => h('option', { value: v, selected: s['general.timezone'] === v }, tzName(v)))),
    cur: h('select', null, [['USD', 'US$ (dólar)'], ['BRL', 'R$ (real)']].map(([v, l]) => h('option', { value: v, selected: s['general.currency'] === v }, l))),
    fx: numInput(s['general.fx_manual'], { placeholder: `automática (${dec(d.fx.rate, 4)})` }),
    adFee: numInput(s['fees.ad_spend_pct']), revFee: numInput(s['fees.revenue_pct']), tax: numInput(s['fees.tax_pct']),
    taxBase: h('select', null, [['profit', 'sobre o lucro'], ['revenue', 'sobre a receita']].map(([v, l]) => h('option', { value: v, selected: s['fees.tax_base'] === v }, l))),
    roasMin: numInput(s['alerts.roas_min']), minSpend: numInput(s['alerts.min_spend']),
    spendSrc: h('select', null, [['meta', 'Meta — API oficial (recomendado)'], ['directads', 'DirectAds'], ['redtrack', 'RedTrack']].map(([v, l]) => h('option', { value: v, selected: (s['spend.source'] || 'directads') === v }, l))),
    cats: h('textarea', { rows: 6, value: (s['expenses.categories'] || []).join('\n'), style: { fontFamily: 'inherit', fontSize: '13px' } }),
  };
  const types = s['redtrack.conversion_types'] || {};
  const typeSel = (cur) => h('select', null, h('option', { value: '' }, '— nenhum —'), Object.entries(types).filter(([k]) => k !== 'default_type').map(([k, v]) => h('option', { value: k, selected: k === cur }, `${v} (${k})`)));
  f.ic = typeSel(s['redtrack.ic_type']); f.pay = typeSel(s['redtrack.payinfo_type']);

  root.append(card('Sincronização e tracking', {}, h('div', { class: 'form-grid' },
    field('Atualizar a cada (min)', f.interval, 'mínimo 5'),
    field('Dias de histórico', f.backfill, 'na primeira carga'),
    field('Fuso do painel', f.tz, 'o mesmo da conta de anúncio'),
    field('Evento de checkout', f.ic, 'checkout iniciado'), field('Evento de pagamento', f.pay, 'dados de pagamento'),
    field('Gasto das campanhas do Meta', f.spendSrc, 'API oficial: leitura a cada 5 min; falhas preservam o último valor. Tracking: RedTrack.'),
    h('label', { class: 'check' }, f.enabled, 'Sincronizar automaticamente'),
    h('button', { class: 'btn primary', onclick: async () => {
      const tzChanged = f.tz.value !== s['general.timezone'];
      if (tzChanged && !(await confirmDialog('Trocar o fuso do painel?', `Todos os dias do painel (vendas, gasto, lucro, "hoje" e "ontem") passam a virar à meia-noite de ${tzName(f.tz.value)}. O histórico do RedTrack é lido de novo nesse fuso — leva alguns minutos e os números aparecem aos poucos.`, 'Trocar o fuso'))) return;
      await save({ settings: { 'sync.interval_minutes': numVal(f.interval), 'sync.backfill_days': numVal(f.backfill), 'sync.enabled': f.enabled.checked, 'general.timezone': f.tz.value, 'redtrack.ic_type': f.ic.value, 'redtrack.payinfo_type': f.pay.value, 'spend.source': f.spendSrc.value } },
        tzChanged ? 'Fuso trocado. Recarregando o histórico neste fuso — acompanhe em Sincronização.' : undefined);
    } }, 'Salvar')),
  h('p', { class: 'small muted' }, `Fuso do painel: o dia vira à meia-noite da conta de anúncio (${tzName(s['general.timezone'])}), igual ao Gerenciador de Anúncios e ao DirectAds. Os dados do RedTrack são convertidos para esse fuso hora a hora.${status && status.redtrack_timezone && status.redtrack_timezone !== s['general.timezone'] ? ` A tela do próprio RedTrack continua em ${tzName(status.redtrack_timezone)}; se quiser ver os mesmos dias lá, troque o fuso nas configurações da sua conta do RedTrack.` : ''}`),
  h('p', { class: 'small muted' }, 'Meta oficial: gasto por campanha e hora, convertido para o fuso do painel. Confira a cobertura na Visão geral e recarregue datas anteriores em Sincronização. Contas/dias sem leitura oficial mantêm a fonte alternativa identificada; falhas preservam o último valor. DirectAds é uma alternativa para gastos capturados por dia. NewsBreak e demais fontes continuam no RedTrack.'),
  h('p', { class: 'small muted', style: { marginBottom: 0 } }, `Compra = evento padrão do RedTrack (${types.default_type || 'Purchase'}). Se trocar os eventos acima, rode uma "Recarga completa" em Sincronização para recontar o histórico.`)));

  root.append(card('Moeda, taxas e imposto', { sub: 'entram no cálculo do lucro líquido' }, h('div', { class: 'form-grid' },
    field('Moeda padrão do painel', f.cur),
    field('Dólar fixo (R$)', f.fx, d.fx.source === 'manual' ? 'usando cotação fixa' : `em branco = automática · ${d.fx.source}${d.fx.date ? ` de ${d.fx.date}` : ''}`),
    field('Taxa sobre gasto de ads (%)', f.adFee, 'IOF/spread do cartão, taxa de agência…'),
    field('Taxa sobre a receita (%)', f.revFee, 'saque, câmbio, intermediários'),
    field('Imposto (%)', f.tax), field('Imposto calculado', f.taxBase),
    h('button', { class: 'btn primary', onclick: () => save({ settings: { 'general.currency': f.cur.value, 'general.fx_manual': f.fx.value.trim() === '' ? null : parseNum(f.fx.value), 'fees.ad_spend_pct': numVal(f.adFee), 'fees.revenue_pct': numVal(f.revFee), 'fees.tax_pct': numVal(f.tax), 'fees.tax_base': f.taxBase.value } }) }, 'Salvar'))));

  root.append(h('div', { class: 'grid cols-2' },
    card('Alertas', {}, h('div', { class: 'form-grid' },
      field('Avisar ROAS abaixo de', f.roasMin, 'campanhas, últimos 3 dias'), field('…com gasto a partir de (US$)', f.minSpend),
      h('button', { class: 'btn primary', onclick: () => save({ settings: { 'alerts.roas_min': numVal(f.roasMin), 'alerts.min_spend': numVal(f.minSpend) } }) }, 'Salvar'))),
    card('Categorias de despesa', {}, h('div', { style: { display: 'grid', gap: '10px' } }, field('Uma por linha', f.cats),
      h('div', null, h('button', { class: 'btn primary', onclick: () => save({ settings: { 'expenses.categories': f.cats.value.split('\n') } }) }, 'Salvar'))))));

  // ---- senha e backup ----
  const pw = { cur: h('input', { type: 'password', autocomplete: 'current-password' }), next: h('input', { type: 'password', autocomplete: 'new-password' }) };
  const setPw = async (remove) => {
    try { await api.post('/api/auth/password', { current: pw.cur.value, password: remove ? '' : pw.next.value }); toast(remove ? 'Senha removida.' : 'Senha definida.'); refresh(); } catch (e) { toast(e.message, { error: true }); }
  };
  root.append(h('div', { class: 'grid cols-2' },
    card(isPublic ? 'Senha de acesso' : 'Senha de acesso (opcional)', { tools: d.auth.enabled ? badge('Ativa', 'good') : badge('Sem senha', '') },
      h('p', { class: 'small muted', style: { marginTop: 0 } }, isPublic ? 'O painel está publicado na internet: a senha é o que protege os seus dados. Ao trocar, todos os aparelhos precisam entrar de novo.' : 'O painel só responde neste computador (localhost). Uma senha é útil se outras pessoas usam o mesmo computador.'),
      h('div', { class: 'form-grid' }, d.auth.enabled ? field('Senha atual', pw.cur) : null, field(d.auth.enabled ? 'Nova senha' : 'Senha', pw.next, isPublic ? 'mínimo 10 caracteres' : 'mínimo 6 caracteres'),
        h('button', { class: 'btn primary', onclick: () => setPw(false) }, d.auth.enabled ? 'Trocar senha' : 'Definir senha'),
        d.auth.enabled && !isPublic ? h('button', { class: 'btn ghost danger', onclick: () => setPw(true) }, 'Remover senha') : null)),
    card('Seus dados', {},
      h('p', { style: { marginTop: 0 } }, isPublic ? 'Tudo fica num único arquivo no servidor (com cópia diária automática):' : 'Tudo fica num único arquivo neste computador:'), h('code', { class: 'block' }, `${d.paths.data}`),
      h('p', { class: 'small muted' }, 'O backup inclui as chaves das integrações — guarde em lugar seguro.'),
      h('div', { class: 'row' }, h('a', { class: 'btn', href: '/api/backup', download: '' }, 'Baixar backup do banco'),
        status && status.can_restart ? h('button', { class: 'btn', title: 'Fecha e abre o servidor do painel de novo (útil depois de atualizar os arquivos). Leva alguns segundos.', onclick: (e) => restart(e.currentTarget) }, 'Reiniciar o painel') : null))));
}
