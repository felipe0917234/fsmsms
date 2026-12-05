# Produto da campanha e conjuntos sem clique (2.63.0)

## De onde vem o produto

O produto de cada campanha é a **primeira etiqueta do nome dela** na Meta: `[Neurotamine][USA][1-10-1]...` → Neurotamine.
Sem etiqueta (tráfego sem campanha de anúncio), vale o produto da oferta do RedTrack.

Esse produto é só um **agrupamento**. Ele é usado em:

- aba Produtos e filtro por produto do Gerenciador; produtos da Visão geral, do briefing e das Decisões;
- lotes de lançamento (produto + estrutura + estratégia + dia) e a comissão média do produto, que serve de régua de CPA;
- Estúdio › Resultados, quando o criativo é ligado pelo nome do anúncio (o vínculo por nome vale dentro do produto);
- lista de produtos que a tela VSL usa para adivinhar de qual produto é cada vídeo.

Ele **não** entra na atribuição: venda, checkout, comissão e gasto são ligados à campanha pelo clique e pelo ID, não pelo
nome. Um nome errado não perde venda; sem a regra abaixo, só separaria a campanha numa linha de produto à parte.

## Erro de digitação não cria produto novo

`server/products.js` confere a etiqueta contra os **produtos conhecidos**: os das ofertas do RedTrack (o começo do título
da oferta, sem o kit: "PrimeHoney 6 potes - VSL Buygoods" → PrimeHoney) e os do Estúdio.

1. Junção manual (`products.aliases`), se houver.
2. Igual a um produto conhecido, sem olhar maiúsculas, espaços e acentos → usa a grafia conhecida (`primehoney`, `Prime Honey` → PrimeHoney).
3. Quase igual a **um único** produto conhecido → vira esse produto. Tolerância: 1 letra em nomes de 5 a 7 letras, 2 letras
   em nomes de 8 ou mais; duas letras trocadas de lugar contam como um erro (`Neurotomine`, `Neurotamin`, `Nuerotamine` → Neurotamine).
4. Senão, fica como foi escrito (`NewsBreak`, `Aquecimento`).

Um produto conhecido nunca é trocado por outro parecido. O nome da campanha na Meta não é alterado.

Produto novo: a oferta dele no RedTrack já o torna conhecido, antes do primeiro clique.

Junção manual, para o que a regra não pega (abreviação, apelido): configuração `products.aliases`, um objeto
`{ "nome escrito": "produto certo" }`, aceito em `PUT /api/settings`.

## Conjuntos e anúncios sem clique

As abas Conjuntos e Anúncios eram montadas só com o que tinha clique no RedTrack. Numa campanha recém-lançada
apareciam só os conjuntos que já tinham recebido clique.

Agora:

- **Anúncio que a Meta entregou no dia (gasto ou impressão) e ainda não tem clique** entra com o **gasto real dele**
  (`meta_delivery_daily`), nome e status lidos da Meta. Vale para Conjuntos, Anúncios, Criativos, Versões e Estúdio › Resultados.
  O total da campanha não muda: os anúncios com clique repartem o que sobra, como antes. Se nenhum anúncio da campanha tem
  clique, o gasto inteiro vai para os anúncios que a Meta entregou (antes virava uma linha "sem tracking no RedTrack").
- **Conjunto ou anúncio que a Meta lista e não teve entrega no período** (pausado, recém-criado) entra zerado nas abas
  Conjuntos e Anúncios, para poder pausar ou ativar. Só de campanhas que aparecem no período; arquivados ficam de fora.
- A linha traz o aviso "sem clique ainda".

Limites: a entrega por anúncio é lida a cada 30 minutos e é por dia da conta de anúncio; conta que o token do painel não
lê continua mostrando só o que tem clique; NewsBreak não muda.
