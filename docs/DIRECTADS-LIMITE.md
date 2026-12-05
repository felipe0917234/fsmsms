# Limite de chamadas do DirectAds — 2.29.0

A chave MCP do DirectAds tem um limite geral de 5.000 chamadas por 24 horas, somando todas as ferramentas; a janela começa na primeira chamada. Quando estoura, o DirectAds recusa tudo até a janela reabrir, inclusive pausar campanha, e quem insiste recebe "freio de repetição".

## Motivação

Sem controle, a rotina do painel sozinha consegue gastar o limite. Cada rodada (a cada 15 minutos, mais os cliques em Atualizar) faz dezenas de chamadas, e parte delas ia para contas que respondem sempre "Erro interno" (cadastros repetidos, contas sem acesso), perguntadas de novo a cada rodada. Com o limite estourado, até um pedido de pausa era recusado, e o painel mostrava "chave somente leitura", porque o DirectAds devolve o código FORBIDDEN também para o limite.

## Como o painel se comporta agora

- `server/integrations/directads-quota.js` conta cada chamada por hora e soma as últimas 24 horas (guardado em `snapshots`, chave `directads.quota`).
- A rotina para de ler quando faltam 10% do limite (500 chamadas), que ficam guardados para pausar, ativar e mudar orçamento. A rodada aparece como "Pulada" na lista de sincronizações, com o motivo.
- Conta que falha não é perguntada de novo a cada rodada: a espera dobra a cada falha seguida (contas com gasto: 30 min até 6 h; contas sem gasto recente: 6 h até 24 h).
- Recusa por limite: o painel lê a hora de reabertura da mensagem do DirectAds e não chama mais nada até lá. A ação do usuário recebe a mensagem com a hora, em vez de "chave somente leitura". Aparece um aviso em Alertas.
- A mensagem de cada rodada mostra "N de 5000 chamadas em 24 h".
- O limite pode ser ajustado pela variável de ambiente `DA_DAILY_CALLS` se o plano mudar.

O gasto oficial vem da Meta e não depende do DirectAds. O que depende dele: a lista de campanhas com status e orçamento, e o orçamento alterado pelo conector de IA. Pausar e ativar têm reserva direta na Meta desde a 2.30.0 (abaixo).

## Limites

O contador só enxerga as chamadas feitas pelo painel. Se a mesma chave for usada em outro lugar, o DirectAds pode recusar antes; o painel então segue a hora de reabertura informada. Depois de um reinício, as esperas das contas com falha recomeçam (uma tentativa a mais por conta).

## Reserva: pausar e ativar direto na Meta — 2.30.0

Quando o DirectAds não pode atender, o painel muda o status direto na Meta, com o token já cadastrado em Configurações › Meta (`server/meta-status.js`). O caminho normal continua sendo o DirectAds.

- Quando entra: chave bloqueada pelo limite de chamadas, DirectAds sem rede/sem resposta, erro 5xx ou 429 dele. Durante o bloqueio por limite o painel nem chama o DirectAds.
- Quando não entra: recusa explícita do DirectAds ou do Meta (chave somente leitura, "a conta de anúncios não pode ser editada"). Nesses casos o erro aparece como antes.
- Vale para campanha, conjunto e anúncio, em todos os caminhos: botão da tela Campanhas, pausa em massa, ferramenta `pausar_ativar` do conector, desfazer e gatilhos.
- O que é enviado: só o campo `status`, só `PAUSED` ou `ACTIVE`. Antes de qualquer escrita o painel confere a permissão do token na conta (ads_management e tarefa de gerenciar). Para cada alvo, lê, confirma que é da conta esperada (e da campanha/conjunto informados) e só então escreve; depois relê. Sem confirmação na releitura, conta como falha e o painel não marca o status novo.
- Status já igual na Meta não gera escrita (se o DirectAds chegou a aplicar antes de cair, nada é reenviado).
- Fica registrado: a ação ganha a observação "direto na Meta (DirectAds indisponível)" no histórico, e a tela avisa.
- Se o token não gerencia a conta, o erro junta os dois motivos (bloqueio do DirectAds e falta de acesso na Meta) e nada é alterado.

Limites: depende de o token do painel ter permissão de gerenciar a conta; não há atomicidade contra mudanças feitas ao mesmo tempo no Gerenciador; orçamento pelo conector de IA continua só pelo DirectAds (na tela, orçamento e lance já vão direto pela Meta).
