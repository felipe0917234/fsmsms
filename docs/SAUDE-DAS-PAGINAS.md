# Saúde das páginas — 2.41.0

Tela **Saúde das páginas** (menu Operação, `#/paginas`). Serve para um dia ruim: antes de culpar o tráfego, responde se o problema está na página de venda. Não envia notificação e não cria alerta; é uma tela para abrir quando você quiser investigar.

São duas fontes, que se completam:

1. **O servidor confere a página** de tempos em tempos, de fora, como um visitante qualquer.
2. **O navegador de cada visitante mede** o que aconteceu com ele: quanto demorou, se o vídeo carregou, se deu play, onde tocou.

## 1. O que o servidor confere (`server/page-check.js`)

Páginas acompanhadas: as dos domínios cadastrados em Ao vivo › Página › Instalar script que tiveram 5 ou mais visitas nos últimos 7 dias (até 12). Não há lista fixa: página nova entra sozinha quando recebe tráfego.

| De quanto em quanto | O que confere |
| --- | --- |
| 5 minutos | A página responde? Com que código e em quanto tempo? O arquivo mudou desde a última leitura? Tem botão de compra, script do Ao vivo, script de rastreamento, player do vídeo? O checkout marcado pelo botão está ligado ou desligado? |
| 1 hora | Os arquivos que a página usa respondem: scripts, estilos, até 40 imagens e os arquivos do player do vídeo. |
| 6 horas | Certificado (HTTPS) dos domínios das páginas, do rastreamento e dos anúncios: válido e por quantos dias. |

Cuidados:

- O servidor baixa só o HTML, sem executar script. Isso **não gera** clique no RedTrack, visita no Ao vivo nem evento de pixel.
- Arquivos de terceiros só são pedidos quando não têm efeito colateral (VTurb, unpkg, cdnjs, fontes do Google e o próprio painel). Pixels e rastreadores nunca são pedidos; aparecem como "não conferidos".
- Nos domínios de anúncio (endereço que exibe a página, cloaker) o painel confere **só o certificado**, sem pedir nenhuma página, para não contar como visita em quem a exibe.
- Uma falha só é registrada depois de uma segunda tentativa, 3 segundos depois.
- Quando o arquivo da página muda, fica registrado em "Alterações nas páginas" com o que mudou (botões, scripts, player, checkout pelo botão). A primeira leitura de cada página é só a referência.
- O tempo de resposta é medido a partir da VPS do painel. Mostra se a hospedagem caiu ou ficou lenta; não é o tempo do visitante.

Registros nas tabelas `page_checks` (30 dias) e `page_changes` (180 dias). Estado da última leitura no snapshot `page_check.state`. Para desligar: setting `page_check.enabled = false` e reiniciar.

## 2. O que o visitante mede (`public/page-live.js`, versão interna 6)

É o mesmo script que já está nas páginas (não precisa instalar nada). Passou a informar, junto com a presença:

- **Carregamento**: tempo até o servidor responder, até o primeiro conteúdo aparecer, até o maior conteúdo aparecer (quando o navegador informa) e até a página terminar de carregar; largura da tela e tipo de conexão.
- **Erros**: script que quebrou e arquivo que não carregou (imagem, script, estilo). Guarda só o endereço do arquivo, sem parâmetros, e cada erro diferente uma vez por visita.
- **Vídeo (VTurb)**: quando o player ficou pronto, quando o vídeo começou de verdade (a prévia sem som não conta), até que ponto foi assistido, o ponto do pitch e quando a oferta apareceu.
- **Botões de compra** encontrados na página.
- **Toques** (mapa de calor): onde a pessoa tocou ou clicou, guardado como posição dentro do bloco da página em que o toque caiu; o tipo (botão de compra, vídeo, link, controle ou "sem resposta") e se houve insistência (três toques no mesmo ponto em pouco mais de um segundo). Até 60 toques por visita.

Privacidade: nada digitado é lido (campo de formulário entra só como "input"), não há gravação de tela, IP ou parâmetros da URL. Os rótulos vêm do texto público da própria página.

Se o sinal ficar grande, os toques e a lista de erros são deixados para o sinal seguinte: presença e saída para o checkout têm prioridade. Qualquer falha nessas medidas é ignorada; elas não podem atrapalhar a página.

Colunas novas em `page_visits` (migração 34) e tabela `page_taps`. `sv` é a versão do script que mediu a visita: visitas anteriores à 2.41.0, ou de abas abertas antes da publicação, têm `sv = 0` e ficam fora das taxas novas.

## 3. Diagnóstico do dia (`server/page-health.js`)

Compara o dia escolhido com os 7 dias anteriores e escreve o resultado em frases, das mais graves para as normais:

- página fora do ar ou respondendo com erro, com os horários;
- hospedagem respondendo devagar;
- falta de botão de compra, do script do Ao vivo ou do rastreamento;
- arquivos que não carregam;
- página alterada no dia (primeiro suspeito quando o resultado piora depois de um horário);
- certificado vencido ou perto de vencer;
- página demorando para aparecer;
- player do vídeo que não carrega;
- menos gente dando play;
- uma rota, aparelho ou navegador muito pior que os outros (por exemplo: o vídeo não inicia só nas visitas pelo endereço do anúncio);
- menos gente clicando no botão de compra;
- mais erros que o normal.

Quando nada disso aparece, a conclusão é "nada indica problema na página": a causa do dia ruim deve estar fora dela.

Regras de leitura:

- As taxas do vídeo (player carregou, deu play) valem para visitas medidas, em página com vídeo, que ficaram 10 segundos ou mais. Quem sai em 3 segundos não chega a carregar o player.
- "Clicou no botão" usa todas as visitas. A oferta só aparece no fim do vídeo, então o dia em andamento ainda sobe.
- Com menos de 30 visitas medidas no dia o painel não julga carregamento nem vídeo.
- "Script error." é o que o navegador informa quando o erro acontece dentro de script de outro site; não entra na conta de erros de script.
- Visitas de verificação (`utm_source=dtc_verificacao`) ficam de fora.

## 4. Mapa de calor

Aba **Mapa de calor**: escolha a página, celular ou computador, o período (o dia, 7 ou 30 dias) e o tipo de toque.

O fundo é a própria página, baixada pelo servidor e mostrada **sem nenhum script**, dentro de um quadro isolado (a resposta proíbe qualquer execução). Abrir o mapa não gera visita, clique nem evento de pixel. Por isso o vídeo aparece como um bloco escuro, e as letras podem usar uma fonte padrão. "Mostrar a oferta" revela os blocos que a página só libera no ponto do pitch.

Cada toque é desenhado dentro do mesmo bloco em que aconteceu, então a posição continua certa em telas de tamanhos diferentes. Toques sem bloco identificável entram em posição aproximada, e a tela diz quantos.

Ao lado: os elementos mais tocados (com os toques "sem resposta", que mostram onde as pessoas tentam clicar e nada acontece) e até onde rolaram a página.

## 5. Conector de IA

Ferramenta `saude_paginas` (só leitura): `conclusao`, `pontos`, medidas do dia e dos 7 dias anteriores, por página, rota, aparelho e navegador, e o que o servidor conferiu. Parâmetros: `dia` e `pagina`.

## Limites

- As medidas dos visitantes só existem a partir da 2.41.0 (o relatório devolve essa data fixa em `measured_since`, hoje `2026-11-19` no código). A comparação com os 7 dias anteriores fica completa depois de uma semana de medidas.
- Não há gravação de sessão. Para assistir a uma visita, o Microsoft Clarity continua sendo a opção (o script já envia o identificador da visita quando o Clarity está instalado).
- O servidor não vê o que o endereço do anúncio mostra ao visitante; o que acontece nessa rota aparece pelas medidas dos visitantes ("Onde está pior" › Rota).
- Página fora do ar por menos de 5 minutos pode passar entre duas verificações.
- O maior conteúdo (LCP) não é informado por todos os navegadores; o painel usa o primeiro conteúdo e o carregamento completo como medidas principais.
