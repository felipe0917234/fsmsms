# Ao vivo: página exibida dentro do endereço do anúncio

Publicado na 2.40.0 e ajustado na 2.40.1.

## O problema

O Ao vivo só aceitava sinais vindos do domínio das páginas (aqui, `https://loja-exemplo.com`) e só reconhecia as
páginas de venda conhecidas nesse endereço (lista fixa no código). Quando o endereço do anúncio
(`anuncio-exemplo.site`) mostra a página dentro dele mesmo, sem redirecionar para a `loja-exemplo.com`, o navegador
envia os sinais com o domínio do anúncio. O painel recusava tudo: nenhuma visita, nenhum tempo de página e nenhuma
saída para o checkout dessa rota.

## O que mudou

1. **Domínio aceito sozinho.** Além da lista de Domínios permitidos, o coletor aceita os domínios para onde os seus
   anúncios apontam na Meta (os mesmos da tela Rejeições, lidos a cada 15 minutos). Trocar de domínio não exige
   cadastrar nada. Um domínio que nenhum anúncio usa deixa de ser aceito.
2. **Página original reconhecida.** O script informa de onde vêm os arquivos da página (o endereço-base do documento
   ou a pasta mais usada pelos scripts e estilos). Se for uma das páginas conhecidas, a visita é guardada nessa
   página, e o endereço em que ela apareceu fica na coluna nova `shown`.
3. **Tudo o que já existia continua valendo para essa visita:** tempo aberto e visível, rolagem, clique no botão de
   compra com a referência em `sub13`, origem do checkout em Vendas e no Ao vivo, alerta de checkout sem registrar.
4. **Recuperação (backredirect).** Quem volta de uma página exibida no domínio do anúncio cai na página de
   recuperação em `loja-exemplo.com`; o navegador só informa o domínio de origem. A página anterior é achada pela
   última visita do mesmo clique naquele domínio.

## Na tela

- Ao vivo › Página: cada visita mostra `via <domínio>` quando foi exibida fora do endereço original; a busca aceita o
  domínio; o detalhe traz "Exibida em".
- Cartão **Por página e endereço exibido**: uma linha por página e por endereço, com visitas, tempo visível médio,
  quantos ficaram 1 minuto ou mais, rolagem, quantos clicaram no botão de compra e vendas ligadas. Serve para comparar
  a rota direta com cada domínio de anúncio.
- Vendas e Ao vivo › Checkout: a origem mostra `· via <domínio>`.
- Instalar script: lista os domínios aceitos sozinhos, os endereços já reconhecidos e um campo opcional
  "endereço exibido = página original" para o caso de o reconhecimento automático não funcionar.

## Limites

- O reconhecimento depende de os arquivos da página (scripts e estilos) continuarem vindo da `loja-exemplo.com`. Se
  o endereço do anúncio copiar também os arquivos, a visita aparece com o endereço do anúncio no lugar do nome da
  página; aí é só informar no campo opcional.
- Um domínio novo só é aceito depois que o painel lê os anúncios na Meta (até 15 minutos depois de o anúncio existir).
  Para não esperar, inclua o domínio em Domínios permitidos.
- "Vendas ligadas" conta só vendas com a referência da saída (`sub13`); visita e venda continuam ligadas por clique
  observado, não é prova de causa.
- O painel não vê o vídeo: play e retenção da VSL continuam no VTurb.
- Histórico anterior à 2.40.0 não é reconstruído: os sinais recusados não foram guardados.

## Para quem mexe no código

- `public/page-live.js` (versão interna 5): `original()` calcula a pista e envia em `shows`; `knownPath()` decide se o
  botão de compra é reconhecido; a resposta do coletor pode trazer `page` (página original informada à mão).
- `server/page-live.js`: `adOrigins()` (cache de 60 s sobre `meta_ad_review.domain`), `allow`, `canonical`,
  `configure` com `aliases` (setting `page_live.aliases`), `receive` grava `page` (original) e `shown`, `routes`.
- `server/backredirect.js`: `page_checkouts.shown` e `checkout_shown` na origem do checkout.
- Migração 33: `page_visits.shown`, `page_checkouts.shown`, índice `idx_page_visits_clickid`.
- Testes: `test/page-live-routes.test.js` e os três últimos de `test/page-live-script.test.js`.

## Ajuste da 2.40.1

Um endereço que já foi reconhecido por alguma visita vale para as visitas seguintes do mesmo endereço que chegam sem
a pista: abas que já estavam abertas com o script antigo e casos em que o navegador não entrega a pista. Nessas abas
antigas o clique no botão de compra continua sem registro, porque o script antigo só marcava o botão no domínio
original; vale para quem abrir a página depois da publicação.
