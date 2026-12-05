# Estúdio de criativos

Desde a 2.48.0 o painel tem a tela Estúdio de criativos (`#/estudio`, menu Tráfego), para criar anúncios em imagem pelo método apresentado por Jordan Deskoski: conceito = avatar + ângulo + formato.

## As cinco etapas

1. **Pesquisa.** O usuário cola o contexto da oferta (script da VSL, advertorial, página, anotações). O modelo de texto da OpenAI monta o resumo da oferta (oferta, grandes ideias, mecanismo do problema e da solução, histórias de descoberta, objeções, preço) e de 4 a 8 avatares. Tudo é editável e pode ser escrito à mão, sem IA.
2. **Hipóteses.** Cada avatar ganha de 5 a 10 ângulos; cada ângulo tem gancho, título e um texto principal. O usuário escolhe ângulos, formatos (13) e variações (1 a 3) e o modelo escreve um prompt de imagem para cada combinação. Os prompts são revisados na tela antes de gerar.
3. **Geração.** As imagens saem pela API de imagens da OpenAI (`POST /v1/images/generations`; com foto de referência do produto e formato de produto, `POST /v1/images/edits`). JPEG, guardado em `data/studio/img-<id>.jpg`.
4. **Teste.** "Virar criativo" dá à imagem o próximo código livre do produto (`PH-IMG12`), cria a ficha na Biblioteca de criativos (ângulo, gancho, proporção, situação Testando) e o arquivo baixado sai como `PH-IMG12-V1.jpg`. Subir o anúncio é com o usuário.
5. **Aprendizado.** O desempenho dos últimos 30 dias dos códigos nascidos no Estúdio (mesmos números da dimensão criativo) aparece somado por formato, ângulo e avatar, e entra no pedido de novos ângulos.

## Regras de conteúdo

Toda chamada ao modelo de texto e todo prompt de imagem levam as mesmas restrições: sem nome ou imagem de pessoa real, sem marca ou logotipo de veículo de imprensa, sem promessa de cura ou resultado garantido, sem botão ou notificação falsa. O formato "Manchete" é genérico, sem marca de jornal. "Antes e depois" tem aviso de risco de rejeição.

## Peças

- `server/creative-studio.js`: tudo do servidor. Chave no segredo `openai.api_key` (Configurações › OpenAI). Ajustes em `studio.image_model`, `studio.text_model`, `studio.daily_limit` (aba Ajustes do Estúdio).
- Tabelas (migração 40): `studio_products`, `studio_avatars`, `studio_angles`, `studio_images`. As quatro estão na consulta livre.
- Fila em memória com o estado no banco: 2 imagens por vez; erro de uma não para as outras; limite de pedidos e erro 5xx tentam de novo até 3 vezes. No reinício do painel, o que estava no meio vira erro com "Tentar de novo" (não é refeito sozinho, para não cobrar duas vezes).
- Custo: gravado por imagem a partir do uso que a API devolve (tabela de preço por milhão de tokens em `PRICE`). A estimativa mostrada antes de gerar é aproximada.
- Limite diário de imagens (padrão 150), contado no dia do painel.
- Rotas `/api/studio*` (todas com sessão). A imagem é servida por `/api/studio/images/:id/file`.
- Conector: `estudio_criativos` (leitura; com `imagem` devolve a própria imagem), `estudio_salvar` (produto, avatares, ângulos) e `estudio_gerar_imagens` (gasta na conta da OpenAI do usuário; só a pedido).

## Limites

- As imagens ficam só na VPS, fora do backup do banco.
- Proporções além de 1:1, 2:3 e 3:2 dependem de o modelo aceitar tamanho livre (família gpt-image-2).
- Os nomes dos modelos mudam: se a OpenAI recusar o modelo, trocar em Estúdio › Ajustes.
- O Estúdio não publica nada na Meta nem no NewsBreak.

## Instruções da IA, criativos validados e modo livre (2.50.0)

### Instruções editáveis (aba "IA e ajustes")

- Seis textos: Instruções gerais (entram em todas as etapas), Pesquisa, Ângulos e texto principal, Prompts de imagem, Leitura de um criativo validado e Variações de um criativo validado. Mais o guia de cada um dos 13 formatos.
- No código, os textos originais estão em `INSTRUCTIONS` e em `FORMATS[...].guide`, em `server/creative-studio.js`. O que o usuário altera fica na configuração `studio.instructions` (só o que difere do original). Campo vazio ou igual ao original volta ao padrão.
- As regras principais e complementares são editáveis em **IA e ajustes**. Ambas entram nos pedidos de texto e imagem. Use **Restaurar padrão** e **Salvar instruções** para recuperar o original.
- Rotas `GET/POST /api/studio/instructions`.

### Criativos validados (aba "Validados")

- O usuário envia as imagens dos anúncios que já deram resultado (PNG, JPEG ou WebP, até 8 MB, até 200 por produto). Tabela `studio_validated` (migração 41); arquivo em `data/studio/val-<id>.<ext>`.
- Cada um tem nome, código do criativo (opcional; com ele aparece o resultado de 30 dias da dimensão criativo) e observações do usuário.
- "Ler com IA": o modelo de texto recebe a imagem e devolve formato, o que é, texto na imagem, gancho, ideia, arrumação, estilo, por que funciona e o que manter. Fica em `analysis`.
- "Usar como referência" (ligado por padrão): a leitura e as observações dos 8 validados mais recentes entram, como bloco `VALIDATED ADS`, nos pedidos de ângulos e de prompts da etapa 2. Na etapa 2 há a chave "Usar o que funciona" para desligar tudo de uma vez (`use_validated: false`): o pedido sai só com oferta e avatar, como antes.
- "Fazer variações": sete tipos (`KINDS`): texto novo, cena nova, cores e composição, outro ângulo, outro formato, para outro avatar, quase igual. De 1 a 3 de cada, com um pedido livre opcional. A IA recebe a imagem e escreve um prompt por variação; o usuário revisa. Em cada uma há "Partir da imagem original": ligado, a imagem do validado vai junto pela rota de edição (`/images/edits`) e o resultado fica próximo dela; desligado, a imagem é criada só pelo texto.
- Em `studio_images`: `ref_id` (validado de origem), `use_ref` e `label` (tipo da variação, ou `free`).

### Modo livre (aba "Livre")

- Só o prompt digitado vai para o modelo de imagem: sem oferta, avatar, ângulo, formato, validados ou instruções. As regras de conteúdo continuam sendo acrescentadas. As imagens entram na Galeria do produto (origem "Livre") e podem virar criativo.

### Conector

- `estudio_criativos` traz os validados (com a leitura), os tipos de variação e as instruções em uso; com `validado` devolve a imagem. `estudio_gerar_imagens` aceita `validado_id` + `tipo` (+ `usar_original`) e `livre` + `produto`.

### Regras de conteúdo (2.50.1)

- As regras ficaram em duas partes. Fixas (CORE, no código): não citar nem mostrar pessoa real nem sugerir endosso; não usar marca ou logotipo de veículo de imprensa; não prometer cura, tratamento, prevenção de doença nem resultado garantido. Editável (instrução rules, na aba IA e ajustes): o resto, que no original é sem botão ou notificação falsa, sem nudez ou imagem de choque e linguagem simples. As duas partes entram juntas em todo pedido e no fim de todo prompt de imagem.

Na versão 2.50.2, o campo **Regras principais de conteúdo** passou a ser editável.

## Transcrição de áudio e vídeo pela AssemblyAI (2.51.0)

- Aba Transcrição do Estúdio: o usuário envia o áudio ou o vídeo (VSL, criativo) ou cola o link direto do arquivo, e recebe o texto em parágrafos. Depois pode ver e copiar, baixar em .txt ou mandar para o Contexto da oferta (acrescentar ao fim ou substituir).
- Chave no segredo assemblyai.api_key (Configurações, cartão AssemblyAI). Cobrança por hora de áudio na conta do usuário na AssemblyAI (cerca de US$ 0,21 por hora no modelo padrão).
- server/transcribe.js. O arquivo vem do navegador em pedaços de 8 MB pela rota POST /api/studio/transcripts/:id/chunk (bytes puros; cada pedaço só entra se começar onde o arquivo parou, então repetir um pedaço não duplica). O painel junta em data/studio/tmp, repassa à AssemblyAI (POST /v2/upload, limite de 2,2 GB), pede a transcrição (POST /v2/transcript com speech_models e language_detection ou language_code), apaga o temporário e consulta o resultado a cada 8 segundos. Texto final pelos parágrafos (GET /v2/transcript/:id/paragraphs).
- Por link: a AssemblyAI baixa direto; o painel guarda só o domínio do link depois do envio.
- Tabela studio_transcripts (migração 42), na consulta livre. Status: uploading, sending, queued, processing, completed, error. No reinício do painel o que estava no meio é retomado; envio pela metade com mais de 24 horas vira erro e o temporário é apagado.
- O contexto da oferta passou a aceitar 200 mil caracteres (antes 60 mil) e a pesquisa lê até 120 mil (antes 45 mil), para caber uma VSL longa.
- Modelo em studio.transcribe_model (assemblyai-stt-3-7 ou universal-2). Se a conta recusar a escolha do modelo, o pedido é refeito deixando a AssemblyAI escolher.
- Conector: estudio_criativos lista as transcrições do produto e, com transcricao (id), devolve o texto inteiro.

## Mercado: pesquisa de anúncios e arquivo de referências (2.56.0)

A aba Mercado busca na biblioteca de anúncios do GetHookd (API pública, com o token do usuário em Configurações › GetHookd) os anúncios que estão rodando no nicho. É a etapa de pesquisa do método: antes de gerar qualquer anúncio, juntar contexto do que já funciona.

- Busca: palavras em inglês, nicho (padrão Suplementos), formato, desempenho, dias mínimos no ar, país e ordem. Cada anúncio devolvido gasta crédito do plano do GetHookd; a tela mostra quantos créditos restam. Até 3 anúncios por anunciante, variações agrupadas.
- Arquivo de referências (swipe file): os anúncios guardados ficam no painel (tabela studio_swipes) com marca, título, texto, página, dias no ar e a imagem (data/studio/swipe-<id>). Cada um é geral (vale para todos os produtos) ou de um produto, e tem um tipo de funil: VSL, captura de lead ou loja.
- Ler com IA: a OpenAI olha a imagem e o texto e escreve o gancho, a ideia, o texto da imagem, o estilo e por que deve funcionar.
- Para onde vai: as referências marcadas para uso entram na pesquisa da oferta (o resumo ganha os campos "O que o mercado está rodando" e "Quais referências do mercado usar", e os avatares usam a linguagem do mercado) e, em versão curta, nos pedidos de ângulos e de prompts. Com referências guardadas, a pesquisa roda mesmo sem contexto colado.
- O painel só lê a biblioteca: não salva, não segue marca e não altera nada na conta do GetHookd. As miniaturas da busca passam pelo servidor do painel (só https, só imagem, até 8 MB).
- Conector: mercado_criativos (busca, situação, ver imagem) e mercado_guardar_referencia.
- Não faz: leitura de tópicos do Reddit (cole o texto no contexto da oferta), transcrição de anúncios em vídeo pela biblioteca e acompanhamento de marcas (Brand Spy).

## Formatos: 20 de fábrica, formatos próprios e formatos novos pela IA (2.57.0)

- Os guias dos formatos de fábrica foram reescritos com base nos exemplos do método (lista, ilustração médica, produto, texto em destaque, nativa, antes e depois, prova social em forma de fórum, manchete, mensagens). Entraram sete formatos: Foto com legenda, Livro antigo, Desenho a traço, Comentários, Passo a passo, Aviso e Quadro branco.
- Formato próprio: nome, descrição e guia (em inglês rende mais). Fica na configuração studio.formats_custom com chave c_<nome> e vale como os de fábrica em prompts, galeria, aprendizados e conector. Botão "Novo formato" na etapa 2; os seus aparecem numa linha abaixo da grade para editar ou apagar.
- "Inventar formatos": a IA propõe formatos que não estão na lista, usando o resumo da oferta, os validados e as referências do mercado; o usuário escolhe quais guardar.
- "De uma referência": a IA olha um criativo validado ou um anúncio guardado na aba Mercado e separa o formato (tipo de imagem, arrumação, estilo) do produto e da frase, para reutilizar com qualquer ângulo.
- Conector: estudio_salvar aceita formatos (criar, alterar, apagar).

## Resultados: rastreio de cada criativo pela imagem (2.59.0)

O nome do anúncio é um vínculo fraco: a mesma imagem pode rodar com nomes diferentes de uma conta para outra, e o
mesmo nome pode estar em imagens diferentes. Por isso o vínculo entre o criativo e os anúncios passou a ser o
código que a Meta dá a cada imagem (image_hash): ele é igual em todas as contas e não muda com o nome do anúncio.

Como funciona:

1. A leitura dos anúncios (a mesma das rejeições, a cada 15 minutos, só GET) grava em meta_ad_images o código da
   imagem de cada anúncio. O código vem de creative.image_hash, de object_story_spec.link_data.image_hash ou de
   asset_feed_spec.images. Anúncio que some da conta continua com a imagem conhecida.
2. A cada 30 minutos o painel busca na biblioteca de imagens de cada conta (act_<id>/adimages) a figura das imagens
   que já apareceram em anúncio e guarda uma cópia em data/studio/meta-<hash>, para mostrar na tela. No máximo 60 por
   rodada.
3. Na aba Resultados do Estúdio, cada imagem que já gastou e ainda não tem criativo aparece num cartão. Você escolhe
   o criativo e clica em Vincular (ou cria um criativo novo com aquela imagem). O vínculo fica em studio_links.
4. Daí em diante todo anúncio com aquela imagem conta no criativo: qualquer conta, campanha ou nome.

Para anúncio cuja imagem a Meta não informa (conta sem acesso, histórico antigo, anúncio em vídeo) o vínculo é pelo
nome do anúncio dentro de um produto. Esse vínculo nunca vale para anúncio que tem imagem conhecida.

Se o arquivo do criativo no Estúdio for, byte a byte, uma imagem que está em anúncio, o painel liga sozinho (origem
auto). Isso depende de a ferramenta que sobe o anúncio não regravar o arquivo; se ela regravar, o vínculo automático
não acontece e vale o vínculo feito na tela.

Um criativo é um validado enviado ao Estúdio (ref v:<id>) ou uma imagem gerada que virou criativo (ref i:<id>).

Na tela: período (Tudo, 90, 30, 14, 7 dias, Hoje), quanto do gasto está ligado a um criativo, tabela por criativo
(formato, ângulo, avatar, gasto, comissão, resultado, ROAS, compras, CPA, CTR e CPM da Meta, anúncios, contas,
rejeitados, datas), detalhe por produto, estrutura, nome de anúncio, conta, campanha e dia, e os resumos por formato,
ângulo e avatar. O gasto é o mesmo do Gerenciador (divisão do total oficial da campanha entre os anúncios).

Dimensões novas nos relatórios e no conector (desempenho): studio_creative, studio_format, studio_angle e
studio_avatar. Ferramentas do conector: criativos_resultado (leitura; com imagem devolve a figura) e
criativos_vincular (grava só no painel). Rotas: /api/studio/results, /results/creative, /results/image/:hash,
/results/link, /results/unlink, /results/adopt e /results/sync.

Limites: anúncio em vídeo não tem código de imagem (vale o nome); anúncio com duas imagens conta no criativo da
primeira imagem vinculada; conta que o token da dash não lê fica sem imagem; nada aqui altera anúncio.

## Textos: texto principal (primary text) dos anúncios (2.60.0)

A aba **Textos** guarda e cria o texto principal, que é o texto acima da imagem no anúncio.

- **Textos validados**: os textos que já deram resultado. Cole em "Adicionar textos" (vários de uma vez, separados por uma linha com `---`) e diga em qual criativo cada um roda. O texto herda o ângulo e o avatar do criativo quando você não informa. "Usar como referência" faz a IA copiar a voz, o ritmo e o tamanho dele.
- **Fazer variações** de um texto validado, com oito tipos: mesma ideia com outras palavras, abertura nova, versão curta, versão longa, em forma de história, outro ângulo com a mesma voz, para outro avatar e quase igual. Dá para escolher qual criativo o texto deve seguir e escrever um pedido.
- **Escrever para um criativo**: de 1 a 6 textos novos no ângulo do criativo escolhido (a IA lê a leitura da imagem: texto na imagem, gancho, ideia), usando os textos validados como modelo.
- **Textos para revisar**: nada é guardado sozinho. Cada texto vem com a tradução ao lado, dá para editar, e só os marcados vão para **Textos criados**.
- **Textos criados**: copiar para o anúncio; "Marcar como validado" quando o texto rodar e der resultado.

Nomes: `PH-TXT03-V1` para um texto novo; a variação de um texto vira `-V2`, `-V3`…

O vínculo com o criativo é o mesmo do rastreio de resultados (`v:<id>` do validado ou `i:<id>` da imagem gerada). Se o criativo for apagado, o texto fica, sem o vínculo.

A instrução da IA para os textos é editável em **IA e ajustes** ("Textos principais (primary text)"). As regras de conteúdo configuradas valem para os textos como para as imagens. Os textos validados marcados como referência também entram no pedido de ângulos da etapa 2 (desligando "Usar o que funciona", não entram).

Custo: só chamadas ao modelo de texto (centavos por pedido). Nenhuma imagem é gerada aqui.

Rotas: `GET /api/studio/texts`, `POST /api/studio/texts`, `/texts/bulk`, `/texts/variations`, `/texts/write`, `/texts/:id/delete`. Tabela `studio_texts` (migração 47), liberada na consulta livre.

Conector: `estudio_criativos` traz `textos_principais` e `tipos_de_variacao_de_texto`; `estudio_salvar` aceita `textos` (guardar um validado, uma variação escrita na conversa, alterar ou apagar).

Limite: o painel ainda não lê o texto principal dos anúncios na Meta, então o resultado é medido pelo criativo (imagem), não pelo texto.

### Resultados: imagem de apoio

Na aba Resultados, "Não é criativo" marca uma imagem que acompanha vários anúncios (por exemplo, uma segunda imagem igual em todos) como imagem de apoio. Ela deixa de identificar criativo e os anúncios passam a valer pela outra imagem. Dá para desfazer no fim da aba.

### Resultado por texto (2.61.0)

No fim da aba Textos, o cartão **Resultado por texto** mostra o texto principal de cada anúncio, lido da Meta (só leitura), com gasto, comissão, resultado, ROAS, compras, CPA, CTR e CPM, em quantos anúncios e contas rodou e com quais criativos.

- O texto de cada anúncio é lido uma vez (`creative.body`, `object_story_spec.link_data.message` ou `asset_feed_spec.bodies`). Textos iguais em contas e anúncios diferentes viram um só.
- Anúncio com um texto: todo o resultado do anúncio vai para ele.
- Anúncio com vários textos: a Meta informa o gasto, as impressões e os cliques de cada texto (relatório com a quebra `body_asset`). Compras e comissão do anúncio são repartidas pela parte do gasto de cada texto. É estimativa: a compra não vem marcada por texto. A linha ganha o selo "repartido".
- Quando o texto é igual a um texto guardado no Estúdio, aparece o nome dele (`PH-TXT01-V1`). "Guardar como validado" cadastra o texto no produto aberto, ligado ao criativo com que mais rodou.
- Ficam de fora: anúncios de contas sem acesso do token, anúncios apagados, NewsBreak e anúncios sem texto.

Leitura a cada 30 minutos, depois da leitura de anúncios; "Ler textos agora" força. Tabelas `meta_texts`, `meta_ad_texts` e `meta_text_daily` (migração 48). Conector: `criativos_resultado` com `por_texto: true`.

## Criativos em vídeo na aba Validados (2.64.0)

A aba Validados passou a aceitar vídeo (MP4, MOV, WebM, até 600 MB cada), além das imagens.

- **Envio**: o mesmo botão "Enviar criativos". O nome do arquivo vira o nome do criativo (`PH-VID03-V1.mp4` → `PH-VID03-V1`).
  O arquivo sobe em pedaços de 8 MB (`POST /api/studio/validated/video`, `/:id/chunk`, `/:id/finish`), com barra de andamento.
  Se o envio cair, mandar o mesmo arquivo de novo continua de onde parou. Envio parado há mais de um dia some sozinho.
- **Capa**: o navegador tira um quadro do vídeo (por volta de 1,5 s) e manda junto; é o que as outras telas mostram como
  imagem do criativo. Duração e tamanho em pixels também são lidos pelo navegador.
- **Onde fica**: `data/studio/val-<id>.<ext>` (vídeo) e `val-<id>.jpg` (capa). Tabela `studio_validated`, colunas novas da
  migração 50: `kind` (image ou video), `status` (uploading ou ready), `media`, `duration`, `width`, `height`, `orig`
  (o nome que o arquivo tinha antes de ser padronizado). Como as imagens, os arquivos ficam fora do backup do banco.
- **Cartão**: capa com a duração, Tocar (player com avançar e voltar; `GET /api/studio/validated/:id/video` atende Range),
  Baixar (sai com o nome do criativo), editar nome, nome original, ângulo, avatar e observações. Filtro Todos / Imagens / Vídeos.
- **O que não vale para vídeo**: leitura pela IA, variações, "usar como referência" e extrair formato. O vídeo não é enviado
  a nenhuma IA.
- **Resultado**: anúncio em vídeo não tem código de imagem na Meta. Por isso, anúncio que se chama exatamente como um
  criativo do Estúdio (sem olhar maiúsculas nem a extensão do arquivo) passa a ser desse criativo, em qualquer produto.
  O vínculo pela imagem e o vínculo por nome feito à mão continuam valendo antes. Na aba Resultados aparece "pelo nome do
  anúncio". Ou seja: **subir o anúncio com o mesmo nome do criativo** (`PH-VID03-V1`) basta para o resultado aparecer.
- O cartão mostra o resultado de 30 dias pelo código-base do nome (`PH-VID03`), sem precisar preencher o campo Código.

Limites: a capa depende de o navegador conseguir abrir o vídeo (H.264 abre; se não abrir, o criativo fica sem capa);
o painel não confere o conteúdo do vídeo, só o começo do arquivo; nome de criativo repetido em dois produtos não vale
para o vínculo automático.
