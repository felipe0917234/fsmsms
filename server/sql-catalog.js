'use strict';
// Dicionário das tabelas da consulta livre: o que cada uma guarda, qual coluna marca o tempo (e em que unidade/fuso)
// e como ela se liga às outras. É o mapa que o agente lê antes de escrever SQL; um teste garante que toda tabela
// liberada em sql-policy tem entrada aqui.
// tempo.tipo: 'dia_painel' (AAAA-MM-DD no fuso do painel), 'dia_conta' (AAAA-MM-DD no fuso da conta de anúncio),
// 'utc' (texto ISO em UTC) ou 'ms' (inteiro, milissegundos desde 1970, UTC).
const T = (coluna, tipo) => ({ coluna, tipo });

const CATALOG = {
  // ---- RedTrack (tracking: cliques, conversões e custo estimado) -------------------------------------------------
  rt_daily: { grupo: 'RedTrack', o_que_e: 'RedTrack por dia, campanha do RedTrack, oferta e campanha do Meta: cliques, checkouts, compras, comissão e custo do RedTrack (não é o gasto oficial).', tempo: T('date', 'dia_painel'), liga: 'rt_campaign_id = da_campaigns.id (campanha do Meta)' },
  rt_ad_daily: { grupo: 'RedTrack', o_que_e: 'Igual a rt_daily, aberto por conjunto e anúncio.', tempo: T('date', 'dia_painel'), liga: 'rt_campaign_id = da_campaigns.id; rt_adgroup_id = da_adsets.id' },
  rt_hourly: { grupo: 'RedTrack', o_que_e: 'RedTrack por hora do dia do painel.', tempo: T('date', 'dia_painel'), liga: 'rt_campaign_id = da_campaigns.id' },
  rt_conversions: { grupo: 'RedTrack', o_que_e: 'Uma linha por conversão: type = InitiateCheckout, AddPaymentInfo ou Purchase (is_purchase = 1). payout = comissão. dup != 0 é repetida. checkout_key liga à saída da página; vsl_player_id/vsl_key_status dizem a VSL da venda.',
    tempo: T('conv_time', 'utc'), liga: 'clickid = rt_clicks.id; checkout_key = page_checkouts.checkout_key; order_id/clickid = hw_orders; id = vsl_page_attrib.conv_id; rt_campaign_id = da_campaigns.id' },
  rt_clicks: { grupo: 'RedTrack', o_que_e: 'Uma linha por clique no anúncio: campanha, conjunto, anúncio, posicionamento, país, sistema, aparelho. A saída para o checkout gera OUTRO clique (o da oferta), ligado pelo checkout_key da conversão.', tempo: T('t', 'utc'), liga: 'id = rt_conversions.clickid = page_visits.clickid = vt_clicks.clickid' },
  rt_entities: { grupo: 'RedTrack', o_que_e: 'Cadastro do RedTrack: campanhas, ofertas, landings e fontes (kind).', liga: 'id = rt_daily.campaign_id / offer_id' },
  rt_names: { grupo: 'RedTrack', o_que_e: 'Nomes de campanha, conjunto e anúncio do Meta vistos pelo RedTrack (id → nome).' },
  // ---- Meta e DirectAds (gasto, entrega, cadastro) ---------------------------------------------------------------
  meta_spend_hourly: { grupo: 'Gasto oficial da Meta', o_que_e: 'Gasto oficial da Meta por campanha e hora, já convertido para o dia do painel. É a fonte do gasto das telas.', tempo: T('date', 'dia_painel'), liga: 'campaign_id = da_campaigns.id; account_id = meta_spend_accounts.account_id' },
  meta_spend_days: { grupo: 'Gasto oficial da Meta', o_que_e: 'Cobertura: quais dias do painel cada conta tem com leitura oficial.', tempo: T('date', 'dia_painel') },
  meta_spend_checks: { grupo: 'Gasto oficial da Meta', o_que_e: 'Conferência por conta e dia NATIVO da conta: o que o relatório por hora devolveu (hourly_spend) e o total do dia (daily_spend).', tempo: T('date', 'dia_conta') },
  meta_spend_accounts: { grupo: 'Gasto oficial da Meta', o_que_e: 'Situação da leitura de gasto de cada conta (fuso, moeda, última leitura).' },
  meta_spend_campaigns: { grupo: 'Gasto oficial da Meta', o_que_e: 'Campanhas vistas na leitura de gasto (id, nome, conta).' },
  nb_spend_hourly: { grupo: 'Gasto oficial do NewsBreak', o_que_e: 'Gasto oficial do NewsBreak (API de anúncios) por hora, conta e campanha, no dia do painel. Em dias lidos, é o gasto das telas para as campanhas do NewsBreak.', tempo: T('date', 'dia_painel'), liga: 'campaign_id = rt_*.rt_campaign_id (linhas da fonte NewsBreak); panel_tz = fuso do painel' },
  nb_spend_days: { grupo: 'Gasto oficial do NewsBreak', o_que_e: 'Dias lidos da API do NewsBreak: total do dia, origem (REALTIME hoje, HOURLY nos dias anteriores) e hora da leitura.', tempo: T('date', 'dia_painel'), liga: 'date = nb_spend_hourly.date' },
  nb_campaigns: { grupo: 'NewsBreak', o_que_e: 'Campanhas do NewsBreak lidas da API: status (ON/OFF), situação de entrega (online_status), objetivo.', tempo: T('checked_at', 'utc'), liga: 'id = rt_*.rt_campaign_id (fonte NewsBreak) = nb_spend_hourly.campaign_id' },
  nb_adsets: { grupo: 'NewsBreak', o_que_e: 'Conjuntos do NewsBreak: status, orçamento diário em dólares (budget), tipo de lance (bid_type) e lance em dólares (bid, só em CPA alvo).', tempo: T('checked_at', 'utc'), liga: 'campaign_id = nb_campaigns.id; id = rt_*.rt_adgroup_id' },
  nb_ads: { grupo: 'NewsBreak', o_que_e: 'Anúncios do NewsBreak: status, revisão (audit_status APPROVED/REJECTED/PENDING), situação (online_status), motivo da rejeição (status_txt), domínio do link e rejected_at (primeira vez vista rejeitada).', tempo: T('rejected_at', 'utc'), liga: 'campaign_id = nb_campaigns.id; adset_id = nb_adsets.id' },
  meta_spend_country: { grupo: 'Gasto oficial da Meta', o_que_e: 'Gasto, impressões e cliques por campanha, dia e país (como a Meta informa).', tempo: T('date', 'dia_conta'), liga: 'campaign_id = da_campaigns.id' },
  meta_spend_breakdown: { grupo: 'Gasto oficial da Meta', o_que_e: 'Gasto por campanha, dia e recorte: kind = placement (posicionamento, com o nome do RedTrack) ou region.', tempo: T('date', 'dia_conta') },
  meta_delivery_daily: { grupo: 'Gasto oficial da Meta', o_que_e: 'Entrega por anúncio e dia, lida da Meta: gasto real do anúncio, impressões, cliques, cliques no link, visualizações da página.', tempo: T('date', 'dia_conta'), liga: 'ad_id, adset_id, campaign_id' },
  meta_ad_review: { grupo: 'Meta', o_que_e: 'Um anúncio por linha: situação (ACTIVE, DISAPPROVED, WITH_ISSUES...), domínio de destino, motivo da rejeição, quando foi visto rejeitado.', tempo: T('checked_at', 'utc'), liga: 'campaign_id = da_campaigns.id' },
  meta_account_health: { grupo: 'Meta', o_que_e: 'Status oficial de cada conta de anúncio (account_status 1 = ativa, 2 = desabilitada, 3 = pagamento pendente) e motivo.', liga: 'account_id' },
  meta_account_health_history: { grupo: 'Meta', o_que_e: 'Mudanças de status das contas (hora da observação, não do bloqueio).', tempo: T('observed_at', 'utc') },
  meta_account_funding: { grupo: 'Meta', o_que_e: 'Cartão (bandeira e final) e BM dona de cada conta, lidos da Meta.' },
  meta_account_funding_log: { grupo: 'Meta', o_que_e: 'Histórico de troca de cartão/BM das contas.', tempo: T('observed_at', 'utc') },
  da_accounts: { grupo: 'DirectAds', o_que_e: 'Contas de anúncio cadastradas (name = apelido; fb_id = id na Meta).', liga: 'id = da_campaigns.account_id' },
  da_campaigns: { grupo: 'DirectAds', o_que_e: 'Campanhas do Meta: nome, status do cadastro, orçamento, estratégia, created_time. O status efetivo (conta bloqueada, anúncios rejeitados) vem das ferramentas, não desta coluna.', tempo: T('created_time', 'utc'), liga: 'id = rt_*.rt_campaign_id = meta_spend_hourly.campaign_id; account_id = da_accounts.id' },
  da_adsets: { grupo: 'DirectAds', o_que_e: 'Conjuntos: nome, status, orçamento e lance.', liga: 'campaign_id = da_campaigns.id' },
  da_campaign_daily: { grupo: 'DirectAds', o_que_e: 'Gasto por campanha e dia segundo o DirectAds (fonte alternativa).', tempo: T('date', 'dia_conta') },
  da_account_daily: { grupo: 'DirectAds', o_que_e: 'Gasto por conta e dia segundo o DirectAds (fonte alternativa).', tempo: T('date', 'dia_conta') },
  spend_adj: { grupo: 'DirectAds', o_que_e: 'Gasto do DirectAds convertido para o dia do painel (usado quando não há leitura oficial).', tempo: T('date', 'dia_painel') },
  // ---- contas: organização do usuário -----------------------------------------------------------------------------
  account_scope: { grupo: 'Organização', o_que_e: 'Contas marcadas como históricas (sem registro = em operação). Chave meta:<id>.' },
  account_scope_log: { grupo: 'Organização', o_que_e: 'Histórico das mudanças operação/histórica.', tempo: T('at', 'utc') },
  account_limits: { grupo: 'Organização', o_que_e: 'Limite diário de gasto informado pelo usuário para cada conta.' },
  account_org: { grupo: 'Organização', o_que_e: 'Planilha de contas: código CAnn, cartão, fase, fornecedor, custo, compartilhada com a BM principal.' },
  org_assets: { grupo: 'Organização', o_que_e: 'Cartões, BMs, perfis, páginas e domínios (kind), com os dados em JSON (data). Domínio com situação "Bloqueado" é a blacklist.' },
  creative_library: { grupo: 'Organização', o_que_e: 'Ficha de cada criativo (código-base): ângulo, gancho, formato, editor, situação, link, observações.' },
  studio_products: { grupo: 'Estúdio de criativos', o_que_e: 'Produtos do Estúdio: código (PH), contexto colado pelo usuário e resumo da oferta em JSON (brief).' },
  studio_avatars: { grupo: 'Estúdio de criativos', o_que_e: 'Avatares de cliente de cada produto (data em JSON: demografia, dor, desejos, objeções).', tempo: T('created_at', 'utc'), liga: 'product = studio_products.code' },
  studio_angles: { grupo: 'Estúdio de criativos', o_que_e: 'Ângulos de cada avatar: nome, gancho, título e texto principal do anúncio.', tempo: T('created_at', 'utc'), liga: 'avatar_id = studio_avatars.id' },
  studio_validated: { grupo: 'Estúdio de criativos', o_que_e: 'Criativos validados enviados pelo usuário (imagens que já deram resultado): nome, código do criativo quando ele informou (code = creative_library.code), observação dele, leitura da IA em JSON (analysis: formato, texto na imagem, gancho, por que funciona) e se entra como referência nos próximos pedidos (learn). format, angle e avatar dizem as três peças do conceito de cada criativo (preenchidas pelo usuário). kind = image ou video; no vídeo, media é o arquivo do vídeo, file a capa, duration em segundos, width e height em pixels, status uploading enquanto o arquivo chega e ready depois; orig é o nome que o arquivo tinha antes de ser padronizado.', tempo: T('created_at', 'utc'), liga: 'product = studio_products.code; studio_images.ref_id = id' },
  direct_events: { grupo: 'H&W', o_que_e: 'Fora do H&W: avisos que a Everflow manda direto para o painel (ofertas fora do H&W): venda (kind sale, com payout) e eventos como checkout iniciado (kind event). Um por conversão. Liga ao RedTrack pelo clickid (clique da saída para o checkout).', tempo: T('received_at', 'utc'), liga: 'clickid = rt_conversions.clickid' },
  studio_texts: { grupo: 'Estúdio de criativos', o_que_e: 'Textos principais (primary text) dos anúncios. kind = validated (texto que já deu resultado, colado pelo usuário) ou made (variação ou texto novo). body é o texto no idioma do anúncio, body_pt a tradução para revisão, headline o título. angle e avatar seguem o criativo ligado em creative (v:<id de studio_validated> ou i:<id de studio_images>). parent_id aponta o texto validado de onde a variação saiu; vtype é o tipo de variação; learn = entra como referência de voz para a IA; origin = painel, ia ou conector.', tempo: T('created_at', 'utc'), liga: 'product = studio_products.code; creative = v:<studio_validated.id> ou i:<studio_images.id> (o mesmo de studio_links.creative); parent_id = studio_texts.id' },
  meta_adsets: { grupo: 'Meta', o_que_e: 'Conjuntos de anúncios lidos da Meta a cada 15 minutos: status = o próprio (ACTIVE ligado, PAUSED pausado); effective_status = o que de fato acontece (CAMPAIGN_PAUSED quando a campanha está pausada, por exemplo). O status próprio de cada anúncio fica em meta_ad_review.own_status.', tempo: T('checked_at', 'utc'), liga: 'adset_id = rt_ad_daily.rt_adgroup_id = da_adsets.id = meta_ad_review.adset_id; campaign_id = da_campaigns.id' },
  meta_texts: { grupo: 'Meta', o_que_e: 'Cada texto principal (primary text) distinto visto nos anúncios da Meta. hash = md5 do texto normalizado; body = o texto; chars = tamanho.', tempo: T('seen_at', 'utc'), liga: 'hash = meta_ad_texts.hash = meta_text_daily.hash' },
  meta_ad_texts: { grupo: 'Meta', o_que_e: 'Quais textos principais cada anúncio tem (um anúncio pode ter vários; pos = ordem). hash vazio = anúncio lido e sem texto.', tempo: T('seen_at', 'utc'), liga: 'ad_id = rt_ad_daily.rt_ad_id = meta_ad_review.ad_id = meta_ad_images.ad_id; hash = meta_texts.hash' },
  meta_text_daily: { grupo: 'Meta', o_que_e: 'Entrega por anúncio, dia e texto principal, do relatório da Meta com a quebra por texto. Só existe para anúncio com mais de um texto; para anúncio de um texto só, use meta_delivery_daily. purchases = compras que a própria Meta atribuiu (pixel), não as do RedTrack.', tempo: T('date', 'dia_conta'), liga: 'ad_id = meta_ad_texts.ad_id; hash = meta_texts.hash' },
  studio_links: { grupo: 'Estúdio de criativos', o_que_e: 'Vínculo entre um criativo do Estúdio e os anúncios que rodam com ele. creative = v:<id de studio_validated> ou i:<id de studio_images>; kind = hash (value é o código da imagem na Meta, igual em todas as contas) ou name (value é produto e nome do anúncio em minúsculas, separados por um caractere de controle; só vale para anúncio sem imagem conhecida). origin = manual ou auto.', tempo: T('created_at', 'utc'), liga: 'value = meta_ad_images.hash (kind hash); creative = v:<studio_validated.id> ou i:<studio_images.id>' },
  meta_ad_images: { grupo: 'Meta', o_que_e: 'Imagem de cada anúncio: ad_id e o código da imagem na Meta (hash). O mesmo hash em contas e nomes de anúncio diferentes é a mesma imagem. pos = ordem quando o anúncio tem mais de uma imagem. Não é apagada quando o anúncio some da conta.', tempo: T('seen_at', 'utc'), liga: 'ad_id = rt_ad_daily.rt_ad_id = meta_delivery_daily.ad_id = meta_ad_review.ad_id; hash = studio_links.value (kind hash) = meta_images.hash' },
  meta_images: { grupo: 'Meta', o_que_e: 'Imagens que já apareceram em anúncio: hash, nome do arquivo na biblioteca da conta, largura e altura. file preenchido = o painel tem uma cópia para mostrar na aba Resultados do Estúdio.', tempo: T('seen_at', 'utc'), liga: 'hash = meta_ad_images.hash' },
  studio_swipes: { grupo: 'Estúdio de criativos', o_que_e: 'Arquivo de referências do mercado: anúncios de concorrentes guardados da biblioteca do GetHookd. product vazio = vale para todos os produtos; category = vsl, leadgen ou ecom; brand, title, body (texto do anúncio), landing, page_type, days_active (dias no ar), score (rótulo de desempenho da biblioteca), analysis (leitura da IA em JSON), note e learn (1 = entra como contexto da IA).', tempo: T('added_at', 'utc'), liga: 'product = studio_products.code' },
  studio_transcripts: { grupo: 'Estúdio de criativos', o_que_e: 'Transcrições de áudio e vídeo (VSL, criativos) feitas pela AssemblyAI: nome, status (uploading, sending, queued, processing, completed, error), duração em segundos, idioma detectado e o texto em parágrafos (text).', tempo: T('created_at', 'utc'), liga: 'product = studio_products.code' },
  studio_images: { grupo: 'Estúdio de criativos', o_que_e: 'Imagens geradas pela API da OpenAI: formato, prompt, status (queued, running, done, error), custo em dólares, avaliação (rating) e o código de criativo quando aprovada (code = creative_library.code). Origem: angle_id (ângulo), ref_id (variação de um criativo validado; label = tipo da variação) ou nenhum dos dois com label free (prompt livre).', tempo: T('created_at', 'utc'), liga: 'angle_id = studio_angles.id; ref_id = studio_validated.id; code = creative_library.code' },
  // ---- H&W (vendas) -----------------------------------------------------------------------------------------------
  hw_orders: { grupo: 'H&W', o_que_e: 'Pedidos do H&W (uma linha por pedido): status, produto, kit, plataforma de pagamento, net = comissão, paid_at, release_at (liberação). Sem dados do comprador.', tempo: T('paid_at', 'utc'), liga: 'clickid = rt_conversions.clickid (clique da saída para o checkout); id = hw_events.order_id' },
  hw_events: { grupo: 'H&W', o_que_e: 'Cada aviso recebido do H&W (postback e webhook), sem o conteúdo: evento, tipo (sale, upsell, failed...), pedido e o que o painel fez (result).', tempo: T('received_at', 'utc'), liga: 'order_id = hw_orders.id / hw_failed.order_id' },
  hw_failed: { grupo: 'H&W', o_que_e: 'Pagamentos recusados no checkout próprio do H&W (um por pedido; tries = tentativas). A BuyGoods não avisa recusa.', tempo: T('failed_at', 'utc'), liga: 'clickid = rt_clicks.id' },
  hw_attrib: { grupo: 'H&W', o_que_e: 'Como cada pedido foi casado com a compra do RedTrack (método, diferença em segundos).', tempo: T('at', 'utc'), liga: 'order_id = hw_orders.id' },
  hw_finance: { grupo: 'H&W', o_que_e: 'Extrato do H&W importado pelo navegador (saldo e lançamentos). Pode estar desatualizado.', tempo: T('created_at', 'utc') },
  // ---- páginas (coletor Ao vivo e Saúde das páginas) --------------------------------------------------------------
  page_visits: { grupo: 'Páginas', o_que_e: 'Uma linha por abertura da página de venda: página original (page), endereço exibido (shown, quando há cloaker), tempo visível, rolagem, carregamento (ttfb/fcp/lcp/load), erros, e vídeo (player_ms, play_ms, video_max em segundos, pitch_s, offer_ms). Guarda 30 dias. sv = versão do script (0 = visita sem medição de saúde).',
    tempo: T('first_at', 'ms'), liga: 'clickid = rt_clicks.id; id = page_checkouts.visit_id = page_taps.visit_id' },
  page_checkouts: { grupo: 'Páginas', o_que_e: 'Cada clique no botão de compra da página (saída para o checkout): kit, página, clique da página e a referência checkout_key (sub13) que volta na conversão.', tempo: T('at', 'ms'), liga: 'checkout_key = rt_conversions.checkout_key; clickid = rt_clicks.id (clique da página); visit_id = page_visits.id' },
  page_taps: { grupo: 'Páginas', o_que_e: 'Toques na página (mapa de calor): posição, bloco tocado, tipo (buy, video, link, control, none), insistência (rage).', tempo: T('at', 'ms'), liga: 'visit_id = page_visits.id' },
  page_checks: { grupo: 'Páginas', o_que_e: 'Verificações feitas pelo servidor: página no ar, tempo de resposta, arquivos e certificado (kind).', tempo: T('at', 'ms') },
  page_changes: { grupo: 'Páginas', o_que_e: 'Alterações detectadas no HTML das páginas.', tempo: T('at', 'ms') },
  // ---- VSL (VTurb) ------------------------------------------------------------------------------------------------
  vt_players: { grupo: 'VSL', o_que_e: 'Vídeos (players) da VTurb: nome, produto, pitch_time e duração em segundos.' },
  vt_daily: { grupo: 'VSL', o_que_e: 'Números da VTurb por player e dia (visualizações, plays, players únicos, chegaram ao pitch, cliques no botão).', tempo: T('date', 'dia_painel'), liga: 'player_id = vt_players.id' },
  vt_origin_daily: { grupo: 'VSL', o_que_e: 'VTurb por player, dia e origem (UTM).', tempo: T('date', 'dia_painel') },
  vt_clicks: { grupo: 'VSL', o_que_e: 'VTurb por clique do RedTrack: carregou (viewed), deu play (started), passou do pitch (over_pitch), tempo assistido (watched).', tempo: T('date', 'dia_painel'), liga: 'clickid = rt_clicks.id; player_id = vt_players.id' },
  vsl_page_attrib: { grupo: 'VSL', o_que_e: 'VSL da conversão descoberta pelo clique da página (quando a chave da VTurb não veio).', tempo: T('at', 'utc'), liga: 'conv_id = rt_conversions.id' },
  // ---- painel: ações, avisos, rotinas e lançamentos manuais -------------------------------------------------------
  actions_log: { grupo: 'Painel', o_que_e: 'Tudo o que foi pausado, ativado, duplicado ou teve orçamento/lance alterado pelo painel ou pelo conector (antes, depois, resultado, origem).', tempo: T('at', 'utc'), liga: 'campaign_id = da_campaigns.id' },
  campaign_rules: { grupo: 'Painel', o_que_e: 'Regras do Gerenciador de campanhas: ação (activate/pause), tipo (time/metric), especificação e campanhas em JSON, último resultado.', tempo: T('created_at', 'utc') },
  campaign_rule_log: { grupo: 'Painel', o_que_e: 'O que cada regra fez em cada campanha (ok, failed, already, missed, queued).', tempo: T('at', 'utc'), liga: 'rule_id = campaign_rules.id; campaign_id = da_campaigns.id' },
  guard_log: { grupo: 'Painel', o_que_e: 'O que os gatilhos automáticos fizeram ou sugeriram.', tempo: T('at', 'utc') },
  guard_samples: { grupo: 'Painel', o_que_e: 'Amostras usadas pelos gatilhos.' },
  push_log: { grupo: 'Painel', o_que_e: 'Notificações enviadas ao celular: tipo (sale, upsell, alert...), título, texto, aceitas (sent) e falhas (failed).', tempo: T('at', 'utc') },
  sync_log: { grupo: 'Painel', o_que_e: 'Cada rodada de sincronização (RedTrack, DirectAds, Meta, VTurb...): início, fim, situação, linhas e mensagem.', tempo: T('started_at', 'utc') },
  expenses: { grupo: 'Painel', o_que_e: 'Despesas lançadas à mão (entram no lucro líquido).', tempo: T('date', 'dia_painel') },
  goals: { grupo: 'Painel', o_que_e: 'Metas cadastradas.' },
  annotations: { grupo: 'Painel', o_que_e: 'Anotações do usuário por dia.', tempo: T('date', 'dia_painel') },
  fx_rates: { grupo: 'Painel', o_que_e: 'Câmbio USD/BRL por dia.', tempo: T('date', 'dia_painel') },
};

const UNITS = {
  dia_painel: 'AAAA-MM-DD no fuso do painel',
  dia_conta: 'AAAA-MM-DD no fuso da conta de anúncio',
  utc: 'texto ISO em UTC',
  ms: 'inteiro em milissegundos (UTC); em SQL: datetime(coluna/1000, \'unixepoch\')',
};

/** Consultas-modelo para os cruzamentos mais pedidos. */
const RECIPES = [
  { para: 'eventos de um clique', sql: "SELECT type, conv_time, offer, payout, checkout_key FROM rt_conversions WHERE clickid = '<clique>' ORDER BY conv_time" },
  { para: 'da compra até a página que vendeu', sql: "SELECT r.conv_time, r.offer, v.page, v.shown, c.kit, c.clickid AS clique_da_pagina FROM rt_conversions r JOIN page_checkouts c ON c.checkout_key = r.checkout_key AND c.checkout_key != '' JOIN page_visits v ON v.id = c.visit_id WHERE r.is_purchase = 1 AND r.date = '<dia>'" },
  { para: 'conta de anúncio de uma campanha', sql: 'SELECT c.name AS campanha, a.name AS conta FROM da_campaigns c JOIN da_accounts a ON a.id = c.account_id WHERE c.id = \'<id da campanha>\'' },
  { para: 'gasto oficial por dia do painel', sql: "SELECT date, ROUND(SUM(spend), 2) AS gasto FROM meta_spend_hourly WHERE date BETWEEN '<de>' AND '<ate>' GROUP BY date" },
  { para: 'retenção do vídeo medida pelo painel', sql: "SELECT page, COUNT(*) AS visitas, SUM(play_ms IS NOT NULL) AS deram_play, SUM(video_max >= pitch_s AND pitch_s > 0) AS chegaram_ao_pitch FROM page_visits WHERE sv > 0 AND has_player = 1 AND first_at >= CAST(strftime('%s', '<dia>') AS INTEGER) * 1000 GROUP BY page" },
  { para: 'avisos do H&W de um pedido', sql: "SELECT received_at, source, event, kind, result FROM hw_events WHERE order_id = '<id do pedido>' ORDER BY id" },
];

module.exports = { CATALOG, UNITS, RECIPES };
