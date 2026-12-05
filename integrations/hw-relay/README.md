# Recebimento independente do H&W

`dtc-relay.php` recebe o postback personalizado **Dash DR** em uma hospedagem separada da VPS. Não usar o webhook completo: só aceita os campos escalares já mapeados nesse postback. Não recebe contato, endereço completo, cartão ou chave VTurb.

Instalação: colocar o PHP na raiz `public_html`; criar `dtc-relay-private/config.php` na pasta imediatamente acima, fora da pasta pública. O arquivo deve retornar um array PHP com `ingress_key` e `reader_key`, duas chaves aleatórias independentes de pelo menos 32 caracteres. Nunca versionar essa configuração nem o SQLite. O diretório privado deve ser gravável somente pelo usuário da hospedagem. PHP 8.1+ com PDO SQLite é necessário.

- H&W: POST JSON em `https://loja-exemplo.com/dtc-relay.php?key=CHAVE_DE_ENTRADA`. Manter mapeamento, gatilhos e modo existentes.
- VPS: salvar `hwhub.relay_url` (URL sem query) e `hwhub.relay_reader` em `secrets`. O serviço consulta a cada 15 segundos via Bearer, sem depender da sincronização dos relatórios.
- O coletor responde 200 somente após commit SQLite com synchronous FULL. Lotes de 50 permanecem até o ACK autenticado. Falha de ACK repete o lote, mas `hw_receipts` impede uma segunda gravação na dashboard.
- Payload confirmado é apagado imediatamente; seu hash permanece por 120 dias para deduplicação. Pendências não expiram no coletor. Limites: corpo 32 KiB, campo 2 KiB, 100 mil pendências e banco de aproximadamente 512 MiB. Capacidade/disco indisponíveis respondem 503, nunca sucesso falso.
- Não guarda IP, headers ou corpo bruto. Logs de acesso da hospedagem podem registrar a chave da URL; restringir esses logs e rotacionar se expostos. A chave de leitura não vai em URL.
- `op=health` autenticado pelo leitor verifica conexão/SQLite sem criar venda. Nunca usar uma venda fictícia para testar produção.
- Ativar primeiro coletor e leitor, confirmar saúde, e só então alterar a URL do postback. A tela Notificações mostra conexão e pendências. O serviço não configura a H&W sozinho; “configurado” não comprova que a URL externa foi alterada.

Testes: `node --test test/hw-relay.test.js` executa PHP local com banco temporário e simula VPS indisponível, reinício, ACK perdido, reenvio, acesso inválido e rejeição de dados excessivos. Se PHP/PDO SQLite não existir, esse teste é explicitamente ignorado; os demais testes Node continuam obrigatórios.

## Saída push

`sale-receipt.js` grava pedido, marcador, recibo e fila em uma transação. `push-queue.js` registra aceite por aparelho e recupera tentativas interrompidas após concessão de 60 segundos. Falhas de conexão/408/429/5xx usam esperas de 3 s, 15 s, 1 min, 5 min, 15 min e depois 1 h, por até 7 dias. 404/410 encerram a inscrição; outros erros e prazo vencido ficam visíveis para ação. Desligar notificações pausa os envios. Não incluir aparelhos novos retroativamente.

Um aceite perdido entre provedor e SQLite pode exigir retransmissão. Tag estável reduz duplicação visual, mas Web Push não oferece garantia de exatamente uma entrega nem de exibição/leitura. Recuperação de falhas anteriores a esta versão exige revisão individual dos logs; não reenviar todo o histórico automaticamente.

Esta reserva cobre indisponibilidade da VPS quando o evento chega ao coletor. Não recupera um evento que a H&W nunca enviou nem uma queda simultânea dos dois ambientes. Não altera RedTrack, VTurb ou anúncios.
