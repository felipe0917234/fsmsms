# Rejeições e restrições — 2.36.0

## O problema

Quando a Meta marca um domínio, ela pode rejeitar de uma vez (por exemplo, por "Spam") os anúncios que apontam para
ele, em todas as contas. No painel as campanhas continuavam "ativas" mesmo com todos os anúncios rejeitados, e não
havia onde ver quais anúncios foram rejeitados, por quê, nem em que domínio.

## O que a Meta entrega (`server/ad-review.js`, somente GET)

`act_<id>/ads` com `effective_status`, `ad_review_feedback`, `issues_info` e o link do criativo:

- situação de cada anúncio: `DISAPPROVED` (rejeitado), `WITH_ISSUES` (com problema de veiculação), `ACTIVE`, em análise,
  pausado;
- motivo da rejeição: as chaves de `ad_review_feedback.global` ("Spam", "Saúde e bem-estar"...) e o texto da política;
- problemas de veiculação: nível, código e resumo (conta inativa, forma de pagamento, objeto removido...);
- domínio: o host do link de destino do criativo.

A Meta **não** informa pela API que um domínio foi marcado. O sinal é a concentração de rejeições nos anúncios de um
mesmo domínio.

Leitura no máximo a cada 15 minutos, depois da rotina de gastos oficiais, só nas contas com leitura oficial. Grava em
`meta_ad_review` (migração 30), substituindo os anúncios de cada conta; falha ou linha inválida preserva a leitura
anterior da conta. Anúncio que some da Meta (arquivado, excluído) sai da tabela.

**Hora da rejeição (`rejected_at`)**: a primeira vez que o painel viu o anúncio rejeitado. Em anúncio que já estava
rejeitado na primeira leitura, vale a última atualização dele na Meta, que é o melhor sinal disponível. Anúncio
aprovado de novo perde a marca.

## Onde aparece

- **Tela Rejeições e restrições** (`#/rejeicoes`, menu Tráfego): totais (rejeitados, rejeitados hoje, com problema,
  ativos, campanhas sem anúncio veiculando), rejeições por dia, taxa de rejeição por domínio, motivos, problemas de
  veiculação, por conta (com o status da conta) e por campanha. Clicar numa campanha lista os anúncios com o motivo.
  Botão "Ler agora" força uma leitura.
- **Aba Campanhas**: campanha ativa sem nenhum anúncio veiculando (nenhum ativo ou em análise, ao menos um rejeitado
  e todos os não pausados rejeitados ou com problema) aparece como `ADS_REJECTED`, rótulo "Anúncios rejeitados". Sai
  do filtro Ativas, entra em Pausadas, não conta como ativa no alerta de campanha no prejuízo. O
  botão Pausar continua, porque na Meta ela segue ligada. Campanha com parte dos anúncios rejeitados continua ativa e
  ganha o aviso "N de M rejeitados" ao lado do status. Nada é alterado na Meta nem no cadastro; a regra só vale com
  leitura de menos de 6 horas.
- **Alertas**: "Rejeições em massa" (vermelho) quando as rejeições das últimas 24 horas passam de 30 e de três vezes a
  média diária dos 7 dias anteriores, com o motivo e o domínio mais atingidos; e "N campanhas ativas sem nenhum
  anúncio veiculando" (amarelo).
- **Celular**: aviso de rejeições em massa, uma vez por dia do painel (não usa a fila durável das vendas).
- **Conector de IA**: ferramenta `rejeicoes` (resumo, por dia, por domínio, por conta, campanhas; com `campanha_id`,
  os anúncios e o texto do motivo). `meta_ad_review` está liberada em `consulta_sql`.
- **API**: `GET /api/ad-review`, `GET /api/ad-review/campaign/:id`, `POST /api/ad-review/sync`.

## Limites

- Até 15 minutos de atraso. A hora da rejeição é a da observação do painel, não a hora exata na Meta.
- Só contas em que o token do painel tem leitura. Restrição de conta (desabilitada, pagamento pendente) continua
  vindo do monitor de status das contas e aparece na coluna "Status da conta".
- Restrições de BM, de página ou de domínio não são informadas por esses relatórios.
- O painel não pausa nem altera nada por causa de rejeição.

## Domínios bloqueados (blacklist) — 2.39.0

Aba **Domínios bloqueados** da tela Rejeições. É uma lista sua: domínios que você decidiu não usar mais. A Meta não
informa que um domínio foi marcado, então nada entra aqui sozinho.

- Para adicionar: o campo no topo da aba, ou o botão "Pôr na blacklist" na tabela Por domínio da aba Rejeições. Guarda
  o domínio, o motivo e a data (hoje, se você não informar).
- Bloquear um domínio cobre os subdomínios dele: `exemplo.com` cobre `loja.exemplo.com`.
- Cada linha mostra quantos anúncios lidos na Meta apontam para o domínio, quantos foram rejeitados e quantos estão
  ativos agora. Domínio bloqueado com anúncio ativo gera o aviso "Domínio bloqueado em uso" em Alertas.
- "Tirar" remove da blacklist; a linha continua na planilha Domínios da Organização, sem situação, com motivo e data.
- É a mesma lista da planilha Domínios da Organização: blacklist = domínios com a situação "Bloqueado".
- Rotas `POST /api/domains/block` e `/api/domains/unblock`; `GET /api/ad-review` devolve `blacklist` e marca
  `blocked` em cada domínio. Conector: `rejeicoes` traz `dominios_bloqueados`. Regras em `server/org.js`
  (`blockDomain`, `unblockDomain`, `blacklist`, `blockedMatch`, `blacklistAlerts`); testes em
  `test/domain-blacklist.test.js`.

Na mesma versão o painel passou a ler o link dos anúncios com várias opções de mídia
(`asset_feed_spec.link_urls[].website_url`). Antes o domínio desses anúncios vinha vazio.
