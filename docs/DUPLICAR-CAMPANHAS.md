# Duplicar campanhas e ver só as selecionadas — 2.33.0

## Duplicar (`server/campaign-duplicate.js`, `public/js/campaign-duplicate.js`)

A duplicação usa a ferramenta `duplicate_campaign` do DirectAds, a mesma fila de duplicação da tela dele:

- copia a campanha com todos os conjuntos e anúncios (`deepCopy: true`), **na mesma conta de anúncios**;
- a cópia nasce **sempre pausada**; o painel não ativa nada;
- o DirectAds recusa árvores acima de 100 anúncios (essas têm de ser duplicadas manualmente);
- não há parâmetro de nome: a cópia fica com o nome que o DirectAds der.

Onde aparece:

- aba Campanhas: ícone de cópia em cada linha (botão Duplicar nos cartões) e botão Duplicar na barra de seleção;
- janela com a quantidade de cópias (1 a 5 por campanha, até 10 cópias por pedido);
- conector de IA: ferramenta `duplicar_campanha`;
- API: `POST /api/actions/campaign-duplicate {ids, copies, request_id, confirm_extra}` e
  `GET /api/actions/campaign-duplicate/progress/:id` (fila do DirectAds, somente leitura).

Cuidados:

- **Sem cópia repetida.** Cada cópia vai com uma chave de idempotência estável (`<pedido>-<campanha>-<n>`). Repetir o
  mesmo pedido devolve o resultado guardado; só o que falhou ou ficou sem resposta é tentado de novo, com a mesma chave.
- **Custo extra só com confirmação.** Se a criação passar da cota de anúncios do plano do DirectAds, ele devolve uma
  prévia e nada é criado. O painel mostra a mensagem e só reenvia com `confirmExtraCharge` depois de o usuário aceitar
  na tela. Mandar `confirm_extra` sem o DirectAds ter pedido não tem efeito.
- **Fila.** Se a Meta pedir espera, o DirectAds devolve `pending` e a cópia sai sozinha.
- **Conta bloqueada** na Meta (pagamento pendente, desabilitada) e campanha sem status confirmado não são enviadas.
- Limite de chamadas do DirectAds e falta de resposta interrompem o lote; o que já foi criado permanece.
- Cada tentativa fica em `actions_log` com `kind = 'duplicate'` (não se desfaz pelo painel).
- A cópia entra na lista na próxima leitura do DirectAds (o painel adianta uma leitura depois de criar).

Limites conhecidos:

- O formato da resposta de sucesso do DirectAds não está documentado. O id da cópia é
  procurado de forma tolerante; sem id, o resultado mostra "cópia criada" e a campanha aparece pela leitura seguinte.
- Não duplica para outra conta, não renomeia e não altera orçamento ou lance da cópia.

## Ver só as selecionadas

Na barra que aparece ao marcar campanhas há o botão "Ver só selecionadas". A lista, os totais e a comparação passam a
considerar só as marcadas; um filtro "Selecionadas" aparece ao lado de Todas, Ativas e Pausadas. Desmarcar uma linha a
tira da lista; sem nenhuma marcada, volta para Todas. A escolha vale enquanto a tela estiver aberta (não fica salva).
