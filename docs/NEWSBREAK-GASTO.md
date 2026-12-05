# Gasto oficial do NewsBreak

Desde a 2.46.0 o painel pode ler o gasto do NewsBreak direto da API de anúncios do NewsBreak (Advertising API), em vez de esperar o custo que o RedTrack busca.

## Por que

O RedTrack busca o custo do NewsBreak de tempos em tempos (por exemplo, a cada 6 horas) e reparte o valor igualmente pelos cliques. O gasto de hoje chega atrasado e o hora a hora é uma divisão por clique, não o gasto de cada hora.

## Como funciona

- A chave de acesso (Access Token) fica em Configurações › NewsBreak (gasto oficial), no segredo `newsbreak.token`. O painel nunca devolve o valor pelas rotas.
- A rotina `newsbreak_spend` roda a cada 5 minutos (e no botão Atualizar). Na primeira leitura busca os últimos 30 dias; depois, hoje e os dois dias anteriores.
- Pedido: `POST https://business.newsbreak.com/business-api/v1/reports/getIntegratedReport`, cabeçalho `Access-Token`, um dia por pedido (`dateRange: FIXED`), quebra `HOUR`, `AD_ACCOUNT`, `CAMPAIGN`, métricas `COST`, `IMPRESSION`, `CLICK`, no fuso do painel (`timezone`). O custo vem em centavos.
- Hoje usa `dataSource: REALTIME`; se o tempo real falhar, cai para `HOURLY`. Dias anteriores usam `HOURLY`, que o NewsBreak chama de base oficial de cobrança. Se o relatório por hora de um dia já lido voltar vazio (consolidação atrasada), a leitura anterior fica.
- Filtro: as organizações em que a chave é administradora (`/org/admin-orgs`), enviadas como números literais (os IDs passam de 2^53). Sem organização listada, o pedido vai sem filtro.
- Gravação em `nb_spend_hourly` (dia do painel, hora, conta, campanha, gasto, impressões, cliques) e `nb_spend_days` (dias lidos), migração 38. A leitura de um dia só é gravada depois de a resposta inteira ser válida. Falha da API, chave inválida ou limite atingido preservam o que já estava.

## Onde vale

- `metrics.loadDaily`: nas linhas da fonte NewsBreak (alias `newsbreak` no RedTrack), em dia com leitura, o gasto de cada campanha é o total oficial do NewsBreak (`spend_src = newsbreak`). Quando a campanha tem mais de uma linha no RedTrack (ofertas/kits), o total é repartido pelo custo do RedTrack, ou pelos cliques. A ligação é pelo ID da campanha do NewsBreak, que chega ao RedTrack em `sub1` (`rt_campaign_id`).
- Campanha do NewsBreak com gasto e nenhuma linha no RedTrack no dia entra mesmo assim, com o nome lido do NewsBreak.
- Linhas da fonte NewsBreak sem campanha identificada ficam com gasto zero em dia lido (o total do NewsBreak já está nas campanhas).
- Hora a hora e "hoje ao vivo" (`spend.dayDetail`): a diferença entre o gasto oficial por hora e o custo do RedTrack entra em cada hora.
- Gerenciador de campanhas, Visão geral, tela NewsBreak, Explorador e conector usam esse gasto. Nos dias sem leitura continua o custo do RedTrack.
- Campanhas da Meta não mudam.

## Limites

- A documentação do NewsBreak não diz onde a chave é gerada; o usuário gera no Ad Manager ou pede ao suporte do NewsBreak.
- O formato do campo `hour` é documentado só como texto; o painel aceita `5`, `05`, `05:00`, `2026-01-15 05:00:00` e `5 PM`. Formato diferente faz a leitura do dia falhar (sem gravar).
- Conjunto e anúncio continuam repartidos pelo custo do RedTrack dentro da campanha.
- Desligar sem tirar a chave: setting `newsbreak.official = false`.

## Status e rejeições (2.47.0)

- Junto com o gasto, a cada 5 minutos (no máximo a cada 4), o painel lê as listas `GET /campaign/getList`, `/ad-set/getList` e `/ad/getList` de cada conta (contas de `/ad-account/getGroupsByOrgIds`, mais as que apareceram no relatório de gasto). Paginação de 500. Formato real: `data.list`, `hasNext`.
- Tabelas `nb_campaigns`, `nb_adsets`, `nb_ads` (migração 39). A conta só é substituída depois de as três listas chegarem inteiras; falha preserva a leitura anterior. `rejected_at` = primeira vez que o painel viu o anúncio rejeitado (na primeira leitura de todas, a última alteração do anúncio no NewsBreak).
- Situação efetiva da campanha (`newsbreak-ads.campaigns`): OFF = Pausada; ligada com todos os anúncios ligados rejeitados = Anúncios rejeitados; aviso do NewsBreak = Com problema; ligada e com anúncio entregando = Ativa; ligada sem anúncio entregando = Pausada, com o motivo; leitura com mais de 2 h = Sem confirmação.
- Gerenciador de campanhas: status, "N de M rejeitados", orçamento (soma dos conjuntos ligados) e lance (CPA alvo em dólares, ou "Máx. conversões") nas linhas do NewsBreak; também na lista por conjunto. Só leitura: sem pausar nem editar pelo painel. Filtros Ativas/Pausadas incluem o NewsBreak.
- Rejeições: aba NewsBreak com os anúncios rejeitados, em análise ou com aviso, o motivo em texto do NewsBreak, o domínio do link e a tabela por domínio com o botão de blacklist. Aviso amarelo quando anúncio do NewsBreak entregando aponta para domínio da blacklist.
- Conector: `rejeicoes` traz o bloco `newsbreak`.
