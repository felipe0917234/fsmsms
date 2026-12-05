# Conector de IA (MCP)

O painel é um servidor MCP em `/mcp`. Com o endereço do conector (Sistema › MCP no painel), o Claude, o ChatGPT e outros
clientes MCP consultam os números e, com a confirmação do usuário, pausam campanhas e mudam orçamento ou lance.

## Como ligar

- **Claude (web, app, celular):** Configurações › Conectores › Adicionar conector personalizado, com o endereço do
  conector.
- **ChatGPT:** modo desenvolvedor, conector com o mesmo endereço e autenticação "Sem autenticação" (o token vai no
  endereço). A disponibilidade do modo desenvolvedor depende do plano.
- **Claude Code e outros:** `Authorization: Bearer <token>` em `POST /mcp`.

O endereço funciona como senha. "Gerar endereço novo" na tela MCP invalida o anterior.

## Por onde uma análise começa

| Ferramenta | Para quê |
|---|---|
| `guia` | Vocabulário (comissão, gasto, resultado após mídia, lucro líquido), fuso dos dias, como os nomes das campanhas são lidos, qual ferramenta usar, cuidados de amostra e roteiros. |
| `briefing` | Hoje até agora, ontem até a mesma hora, ontem inteiro, 7 dias fechados contra os 7 anteriores, cada produto com as taxas, melhores e piores campanhas de hoje, alertas e cobertura do gasto. |
| `desempenho` | Uma dimensão ou duas cruzadas (`segunda_dimensao`), filtros por produto, conta, estrutura, estratégia, criativo e fonte, `comparar_anterior`, taxas prontas e `amostra`. |
| `lancamentos` | Campanhas lançadas no intervalo, em lotes (produto, estrutura, estratégia, dia): taxa de acerto, no lucro, no prejuízo, pausadas antes de gastar uma comissão. |
| `decisoes` | Vereditos estatísticos (escalar, manter, cortar) por produto. |

As demais (`raio_x_campanhas`, `explorar`, `vsl`, `comparar_vsls`, `hora_a_hora`, `resumo_periodo`, `fluxo_de_caixa`,
`conferir_tracking`, `contas_de_anuncio`, `alertas`, `consulta_sql`...) estão descritas na tela MCP e no próprio `guia`.

O servidor também oferece modelos de pergunta (`prompts/list`): análise do dia, escalar ou cortar, planejar
lançamentos, diagnóstico de funil e revisão semanal.

## Regras que as respostas seguem

- Dias no fuso do painel. Hoje é dia incompleto: a comparação justa é `ontem_ate_esta_hora`.
- `resultado_apos_midia` = comissão − gasto. Lucro líquido só existe no todo.
- Taxas são frações (0,25 = 25%). `amostra`: `pequena` com menos de 5 compras, `media` com menos de 20, `boa` acima.
- Gasto por conjunto, anúncio e criativo é rateio do total da campanha.
- `hoje_ao_vivo` e `status_sistema` vêm resumidos; `detalhes=true` devolve tudo (dezenas de milhares de caracteres).
- A data de lançamento em `lancamentos` é a criação da campanha na Meta (DirectAds), convertida para o fuso do painel;
  sem ela, o primeiro dia com tráfego no RedTrack.

## Situação de uma campanha em `lancamentos`

- `no_lucro`: ao menos uma compra e resultado positivo.
- `no_prejuizo`: já gastou uma comissão e está negativa.
- `pausada_antes_de_uma_comissao`: pausada, sem venda, tendo gasto menos que uma comissão.
- `indefinida`: ainda sem gasto para concluir.

A comissão usada como régua é a média do produto no período consultado.

## Ações

`pausar_ativar`, `alterar_orcamento`, `alterar_lance` e `desfazer_acao` mexem na Meta. As instruções do servidor mandam
propor com números e esperar o ok do usuário. Tudo fica em `historico_acoes`, com desfazer.

## Organização, nomes e criativos (2.26 a 2.38)

Ferramentas que entraram depois desta página e não mexem na Meta:

- `organizacao` (leitura): contas com código novo, situação, cartão e BM; cartões; BMs; perfis, páginas e domínios.
- `nomenclatura` (leitura) e `gerar_nomes` (leitura): padrão de nomes e nomes de um lançamento.
- `biblioteca_criativos` (leitura) e `registrar_criativo` (grava só no painel): ficha e desempenho dos criativos.
- `definir_limite_conta` e `organizar_contas` (gravam só no painel).

Detalhes em `docs/ORGANIZACAO.md` e `docs/PADRAO-DE-NOMES.md`.

## Acesso completo aos dados (2.43.0)

O que mudou para o agente consultar melhor, sem depender de script na VPS:

- **Mapa dos dados** — `consulta_sql` sem `sql` devolve, para cada tabela liberada: o que ela guarda, a coluna de tempo
  e a unidade (dia do painel, dia da conta, UTC em texto ou milissegundos), o período coberto, as ligações com as
  outras tabelas e consultas-modelo. Com `tabela`, vem só a daquela tabela. As descrições ficam em
  `server/sql-catalog.js`; um teste garante que toda tabela liberada está descrita e que a coluna de tempo existe.
- **Tabelas novas na consulta livre** — `page_visits`, `page_checkouts`, `page_taps`, `page_checks`, `page_changes`
  (visitas, saídas para o checkout, toques e verificações das páginas), `hw_events` (avisos do H&W, **sem** a coluna
  `payload`, que traz dados do comprador), `actions_log`, `guard_log`, `push_log` e `sync_log`.
- **Consulta mais rápida** — a cópia isolada só recebe os dados das tabelas citadas na consulta; as demais existem
  vazias. A lista positiva continua valendo: tabela fora dela não entra, citada ou não.
- **`rastrear`** — a partir de um `clique` (clickid do RedTrack) ou de um `pedido` (número ou id do H&W), monta a
  linha do tempo: clique no anúncio, visita à página (carregamento, vídeo, até onde assistiu), botão de compra,
  checkout, dados de pagamento, compra, pedido no H&W, avisos recebidos, pagamento recusado e notificação. Liga o
  clique da página ao clique da saída para o checkout pela referência `sub13`. Horários em UTC, no fuso do painel e
  em Brasília. Não devolve dados do comprador.
- **`vendas_recentes`** — passou a trazer conta, `clique`, `pedido`, a página de saída e se a VSL foi identificada;
  aceita `produto`, `de` e `ate`.

Ferramentas que entraram depois das seções acima e também valem: `saude_paginas`, `rejeicoes`,
`pagamentos_recusados`, `duplicar_campanha`. São 41 ferramentas no total; a lista com as descrições está na tela MCP.

Ordem de consulta recomendada (também no `guia`): ferramenta pronta primeiro (ela já aplica gasto oficial, fuso e
deduplicação), `rastrear` para um caso individual e `consulta_sql` só para o que nenhuma responde.
