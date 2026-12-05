# Pagamentos recusados e o webhook completo do H&W

Desde a versão 2.42.0 o painel conta os pagamentos que falham no checkout e aproveita o que só o webhook completo do H&W traz.

## Os dois avisos do H&W

O painel recebe o H&W por dois caminhos, no mesmo endereço (`/hooks/hwhub/<token>`):

| | Postback "Dash DR" (Integrações › Postback) | Webhook "Dash DR" (Integrações › Webhooks) |
|---|---|---|
| Quando dispara | pedido concluído e upsell | pedido pendente, pago, upsell e pedido que falhou |
| Formato | campos soltos escolhidos por nós | o pedido inteiro, como nas telas do H&W |
| Identificação do pedido | só o número | número e id interno |
| Clique do RedTrack | `clickid` / `sub1` | `utm.subid1` (BuyGoods) ou `utm.sub1` (checkout do H&W) |
| Campanha, conjunto, anúncio | sim, quando o checkout repassa | sim, mais `utm_id` (id da campanha) e a página de origem |
| Comissão | `order_payout` em dólares | `values.totalNet` em centavos |
| Produto | nome e SKU | nome, SKU, link de compra (kit), preço unitário |
| Plataforma de pagamento | não | `paymentPlatform` (`BUY_GOODS`, `INTERNAL_PAYMENTS`) |
| Liberação da comissão | não | `commissions[].releaseAt` e `daysToRelease` |
| Pagamento recusado | não avisa | `ORDER_FAILED` |
| Dados do comprador | país em forma de código embaralhado | nome e id (o painel não usa na contagem de recusas) |

A mesma venda chega pelos dois e não duplica: o painel reconhece pelo número do pedido. O webhook chega cerca de 2 segundos antes. O postback continua sendo o caminho principal das vendas; o webhook acrescenta o que falta.

O aviso de falha só existe a partir do momento em que o webhook está ativo no H&W com o evento de falha marcado. Antes disso não há aviso: não existe taxa de recusa para dias anteriores.

## O que é uma recusa

`ORDER_FAILED` = alguém preencheu o checkout, o pedido foi criado e o pagamento não foi aprovado. O aviso traz número do pedido, hora, plataforma, clique e campanha. Não traz o motivo nem o valor.

O painel grava em `hw_failed` uma linha por pedido, sem nome, contato nem endereço do comprador. Pelo clique, cruza com o RedTrack para saber país, aparelho e anúncio.

- **Comprou depois (recuperada):** há compra no RedTrack no mesmo clique depois do pedido, ou pedido pago no H&W com o mesmo número ou o mesmo clique.
- **Taxa de recusa:** recusas sem compra ÷ (recusas sem compra + pedidos pagos), só de quando o painel já recebia os avisos.
- **Produtos que avisam:** a taxa geral considera só os produtos que já tiveram algum aviso de falha. Checkout de terceiros pode não avisar; zero ali não quer dizer que não há recusa.

Com poucos casos a taxa oscila muito. Compare vários dias antes de concluir.

## Onde aparece

- **H&W Hub › Pagamentos recusados:** total do período, quantos compraram depois, taxa, e a quebra por país, produto e dia, com a lista dos pedidos.
- **Ao vivo › Checkout:** a sessão do clique ganha o evento "Pagamento recusado", a situação "Pagamento recusado" (quando não comprou depois), o indicador do dia e o filtro. No funil, quem teve o pagamento recusado conta entre os qualificados. Recusa sem clique aparece sozinha, fora do funil.
- **H&W Hub › Pedidos:** o kit (link de compra) abaixo do produto e a coluna "Libera em", para pedidos que vieram pelo webhook.
- **Fluxo de caixa:** para venda que ainda não está no extrato importado, usa a data de liberação informada pelo H&W em vez da regra de dias úteis.
- **Conector de IA:** ferramenta `pagamentos_recusados` (só leitura). A tabela `hw_failed` entra na consulta livre.

Não há alerta nem notificação de recusa.

## Limites

- O motivo da recusa só o H&W sabe informar.
- País e aparelho dependem de o clique ter alguma conversão no RedTrack; sem isso ficam "não identificado".
- O evento de pedido pendente pode ser marcado no webhook, mas o tratamento dele não foi exercitado com avisos reais.
- Reembolso e chargeback não estão entre os eventos marcados no webhook; o painel só os conhece pelo sincronizador.
