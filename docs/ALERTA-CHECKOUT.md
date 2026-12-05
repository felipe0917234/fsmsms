# Alerta de checkout que parou de registrar — 2.31.0

## O problema

O checkout de um produto (por exemplo, um checkout de terceiros como o da BuyGoods) pode deixar de registrar os eventos de checkout iniciado e de pagamento enquanto as compras continuam chegando, porque elas vêm por outro envio (postback de compra aprovada). O painel passa a mostrar campanhas com mais vendas do que checkouts, e o custo por checkout e a taxa de checkout para compra do produto ficam errados.

Nesse caso a falha fica antes do painel: o evento de checkout não chega ao H&W, então não há envio para o RedTrack. Não é o RedTrack recusando, nem o painel.

## Como o painel percebe (`server/checkout-health.js`)

Por produto (primeira palavra do nome da oferta), olhando só o que aconteceu depois do último checkout registrado:

- compras cujo clique não tem checkout registrado;
- pessoas que clicaram no botão de compra da página (tabela `page_checkouts`, vista pelo page-live) sem nenhum checkout registrado em seguida.

Avisa quando acontece qualquer um destes:

1. duas compras seguidas sem checkout registrado;
2. uma compra sem checkout registrado e três pessoas que clicaram no botão de compra;
3. seis pessoas que clicaram no botão de compra, espalhadas por pelo menos 15 minutos.

Por que esses limites: em funcionamento normal a maioria dos cliques no botão vira checkout registrado em segundos; sequências curtas de cliques sem checkout são normais (rajadas de cliques em poucos segundos existem e não contam, por isso a exigência de 15 minutos); e compra sem checkout aparece de vez em quando, isolada.

Cuidados para não alarmar à toa:

- só vale para produto com pelo menos 10 checkouts registrados em 14 dias;
- a página é ligada ao produto pelos cliques que casaram com um checkout (chave `sub13`), sem lista fixa de páginas;
- várias saídas da mesma visita contam como uma pessoa; um clique só conta 3 minutos depois de as conversões terem sido lidas;
- com a leitura do RedTrack parada há mais de 2 horas, o painel não acusa nada;
- compra marcada como duplicada não conta.

## Checkout marcado pelo botão da página — 2.40.2

Quando o checkout não avisa, o `checkout-ic.js` das páginas marca o checkout no clique do botão de compra. Esse evento chega no clique da página; a compra chega em outro clique, o da saída para o checkout. Antes da 2.40.2 o painel só procurava checkout no mesmo clique da compra e, com o checkout pelo botão ligado e funcionando, avisava "parou de registrar" depois de duas compras seguidas.

Desde a 2.40.2 o alerta reconhece os dois jeitos:

- a compra conta como "com checkout" se houver checkout no mesmo clique, ou se a referência da saída que ela traz (`sub13`, coluna `checkout_key`) apontar para um clique no botão (`page_checkouts`) cujo clique da página tem checkout registrado;
- quem clicou no botão e teve o checkout registrado no clique da página não entra na conta de "clicou sem checkout";
- a página é ligada ao produto por qualquer evento que traga a referência da saída (checkout, pagamento ou compra).

Continua contando como compra sem checkout: a que chega sem referência (aba aberta antes da publicação do script, página sem o script) e a que aponta para um clique sem checkout registrado.

## Onde aparece

- Tela Alertas e Visão geral: "Checkout do <produto> parou de registrar", com a hora do último checkout (horário de Brasília) e o que veio depois. O id muda a cada ocorrência.
- Celular: um aviso quando o problema aparece e outro quando o checkout volta a registrar, pelos aparelhos já cadastrados em Notificações (conferido depois de cada leitura do RedTrack, a cada 15 minutos). Com as notificações desligadas, só o aviso da tela aparece.
- Conector de IA: entra na lista de `alertas`.

## Limites

- De madrugada, com pouco tráfego, o aviso demora: depende de chegarem cliques no botão ou compras.
- O painel não reenvia nem reconstrói os checkouts do período parado.
- Não distingue "checkout fora do ar" de "checkout sem registrar eventos": se ninguém compra e ninguém clica, não há o que comparar.
