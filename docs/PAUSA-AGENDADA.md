# Campanha em conta bloqueada e pausa agendada — 2.32.0

## O problema

Quando uma conta fica com pagamento pendente na Meta (status 3), as campanhas dela continuam constando como ativas,
mas a conta não veicula. O pedido de pausa é recusado pelo DirectAds ("A conta de anúncios não pode ser editada") e
pela própria Meta ("O status da conta de anúncios não é qualificado para operações de gravação", código
200/4841021). Uma conta pode sair do pagamento pendente a qualquer momento e, liberada, a campanha volta a gastar.

## O que o painel faz (`server/pause-pending.js`)

1. **Pausada pela conta.** Campanha com status ACTIVE cuja conta a Meta confirmou como bloqueada (desabilitada,
   pagamento pendente, análise de risco, encerramento) aparece com o status `ACCOUNT_BLOCKED`, rótulo "Pausada pela
   conta". Sai do filtro Ativas, entra em Pausadas, não conta como ativa no alerta de campanha no
   prejuízo. Nada é alterado na Meta nem no cadastro; quando a conta volta, o status volta sozinho. Só vale com leitura
   do status da conta sem erro e com menos de 6 horas; carência e liquidação pendente (status 8 e 9) continuam ativas.
2. **Pausa agendada.** O painel guarda o pedido e envia a pausa direto na Meta (só o campo `status`, com releitura)
   assim que a conta deixa de estar bloqueada. A conferência roda depois de cada leitura do status das contas (5 min).
   - Tela Campanhas: botão "Pausar ao liberar" na linha; depois vira "Pausa agendada" (clicar cancela).
   - Conector: `pausar_ativar` numa campanha de conta bloqueada falha na hora e devolve `agendada: true`.
   - API: `POST /api/actions/pause-when-open {id}` e `{id, cancel: true}`.
   - Feita a pausa: registro em `actions_log` (origem `agendada`), aviso no celular e saída da fila.
   - Conta liberada e a Meta recusa: fica na fila, vira alerta vermelho ("a campanha pode estar gastando"), aviso no
     celular na primeira falha e nova tentativa a cada 30 minutos, ou na hora se o status da conta mudar de novo.
   - Campanha pausada, arquivada ou excluída por fora: sai da fila sem enviar nada.

A fila fica no snapshot `campaign_pause.pending`. Não há migração.

## Limites

- Entre a conta ser liberada e a pausa podem passar até 5 minutos (mais o tempo da Meta), e a campanha pode gastar
  nesse intervalo.
- Depende de o token do painel conseguir gerenciar a conta (ads_management e tarefa de gerenciar). Sem isso a pausa
  falha e aparece no alerta.
- "Não veicula" vem do status da conta; a Meta continua informando a campanha como ACTIVE.
