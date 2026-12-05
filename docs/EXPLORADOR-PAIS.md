# Números da Meta em Campanhas e no Explorador — 2.34.0 e 2.35.0

## O problema

O Explorador consulta o RedTrack ao vivo. O RedTrack recebe o gasto total de cada campanha e o reparte pela quantidade
de cliques, como se o clique custasse igual em todo país, posicionamento ou horário. Numa campanha que roda em mais de
um país isso distorce o custo e o ROAS de cada país, a ponto de inverter qual deles parece melhor; a Meta informa a
divisão real do gasto.

Na aba Campanhas, CPC e cliques eram os do RedTrack (quem chegou ao tracker) e o CPM vinha do DirectAds, só por
campanha e nos dias capturados. Não havia impressões, CTR nem nada do que acontece dentro do Facebook por anúncio.

## O que a Meta entrega (`server/integrations/meta-reports.js`, somente GET)

Um relatório por conta para cada item, por dia da conta, no máximo a cada 30 minutos (junto com a rotina de gastos
oficiais). Só contas com leitura oficial de gasto. Falha ou linha inválida preserva a leitura anterior daquele relatório.

| Relatório | Pedido | Tabela | Primeira leitura |
|---|---|---|---|
| País | `level=campaign`, `breakdowns=country` | `meta_spend_country` (migração 28) | 35 dias |
| Posicionamento | `breakdowns=publisher_platform,platform_position,device_platform` | `meta_spend_breakdown`, `kind='placement'` (29) | 35 dias |
| Região | `breakdowns=region` | `meta_spend_breakdown`, `kind='region'` (29) | 14 dias |
| Entrega por anúncio | `level=ad`, impressões, cliques, cliques no link, `actions` | `meta_delivery_daily` (29) | 35 dias |

Depois da primeira leitura, cada rodada relê hoje e os dois dias anteriores.

O posicionamento da Meta é convertido para o nome que o RedTrack recebe do anúncio (macro `{{placement}}`):
`facebook/feed` no celular vira `Facebook_Mobile_Feed`, `instagram/instagram_reels` vira `Instagram_Reels`, e o que não
tem nome próprio (busca, desconhecido, Audience Network) vira `Others`. A tabela está em `placementLabel`.

**Aparelho e sistema não vêm da Meta.** O detalhamento `impression_device` volta vazio pela API em todos os níveis;
`device_platform` só separa aplicativo de navegador. Navegador, operadora, cidade, idioma e
conexão a Meta não informa em nenhum relatório.

## Aba Campanhas: colunas de entrega (`metrics.deliveryByGroup`)

Cada linha ganha `fb`, somado da entrega por anúncio nos dias do período: gasto da Meta, impressões, cliques, cliques
no link e visualizações da página, mais as taxas calculadas só com esses números (CPM, CTR do link, CTR de todos os
cliques, CPC do link, custo por visualização e chegada à página = visualizações ÷ cliques no link).

- Vale para campanha, conjunto, anúncio, criativo, versão, conta, produto, estrutura, estratégia, país do nome, tipo
  de criativo, lançamento e dia. A mesma campanha aparece em várias linhas-base (dias, ofertas) e conta uma vez.
- Não aparece com filtro de oferta, campanha do RedTrack ou fonte, nem nas listas por oferta/fonte: a entrega é da
  campanha inteira e não dá para dividir por oferta.
- Em conjuntos, anúncios e criativos, "Gasto na Meta" é o gasto real de cada um; a coluna Gasto continua sendo a
  divisão do total oficial da campanha.
- Conjuntos de colunas novos: **Meta** (impressões, CPM, cliques no link, CTR, CPC, visualizações, chegada à página,
  custo por visualização, compras, CPA, ROAS) e **Criativo** (impressões, CTR do link e total, CPC, CPM, chegada à
  página, checkouts, custo por checkout, conversão, compras, CPA, lucro, ROAS). Tudo, Resumo e Funil não mudaram,
  exceto o CPM de Tudo, que passou a vir da Meta quando há leitura.
- Conector: `desempenho` traz `entrega_meta` em cada linha.

As taxas usam o gasto da própria leitura de entrega (dias da conta), não o gasto oficial da linha (dias do painel):
gasto, impressões e cliques da mesma fonte e do mesmo período deixam CPM, CTR e CPC iguais aos do Gerenciador.

## Explorador (`server/explore.js`)

Com a fonte de gasto do painel na Meta:

1. o total de cada campanha é o gasto oficial dela no período (o mesmo de Campanhas, com os mesmos filtros);
2. se a Meta informa o recorte, o gasto segue a divisão dela: **país, posicionamento, região, hora do dia e dia**
   (hora e dia usam o gasto por hora que o painel já guarda). Com duas dimensões, manda a primeira que a Meta informa;
   dentro dela o gasto é repartido pela proporção do RedTrack;
3. nos demais recortes (aparelho, sistema, navegador, operadora, cidade, página, conjunto, anúncio...), o gasto
   oficial da campanha é repartido dentro dela pela proporção do RedTrack. O total fica certo; o custo por clique sai
   igual nas linhas da mesma campanha.

Recorte em que a Meta gastou e o RedTrack não registrou clique aparece só com o gasto; clique de onde a Meta não
gastou fica sem custo; campanha sem leitura na Meta (outras fontes) mantém o custo do RedTrack, e o valor aparece na
nota da tela. Cliques, checkouts, compras e receita são sempre do RedTrack. A resposta traz `cost_source` (`meta` ou
`redtrack`), `cost_split` (`country`, `placement`, `region`, `hour`, `date` ou `campaign`) e `cost_note`.

## Limites

- A Meta entrega esses relatórios por dia da conta. Em conta com fuso diferente do painel, a divisão usada é a dos
  dias da conta com as mesmas datas.
- País/posicionamento/região da Meta = onde o anúncio foi entregue; no RedTrack = o que o clique trouxe.
- Até 30 minutos de atraso em relação ao gasto do dia.
- Alcance e frequência não são somáveis entre dias e não foram incluídos. Métricas de vídeo (3 segundos, ThruPlay)
  também não foram incluídas.
