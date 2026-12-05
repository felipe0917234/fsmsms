# Exemplo: origem do checkout e checkout marcado pelo botão

## Origem do checkout (sub13)

O `public/page-live.js` do painel liga cada venda à página de onde a pessoa saiu.

Em páginas do tipo listicle, o RedTrack cria um **clique novo** quando a pessoa clica num kit e usa esse ID em `{clickid}` no link da oferta. Por isso o ID da visita na página e o ID da compra são diferentes, e comparar um com o outro não funciona.

A solução: a cada clique num kit, o script acrescenta `sub13=dtc1_<visita>_<número da saída>` ao link. O RedTrack guarda essa referência no clique e devolve nas conversões; o painel guarda em `rt_conversions.checkout_key` e casa com a saída gravada em `page_checkouts`.

- O script não bloqueia a navegação, não espera resposta e não envia evento de checkout ou de compra.
- Não sobrescreve um `sub13` que já exista. Deixe `sub13` livre nas suas fontes de tráfego.
- Vínculo exato pela referência, com janela de 7 dias. Compras duplicadas, rejeitadas ou com referência desconhecida ficam sem origem. Não há associação por IP, aparelho, horário aproximado ou nome.
- Copiar o link, bloqueadores e abas abertas com versão antiga do script podem deixar a origem sem identificação.

Documentação do RedTrack: [ID de listicle](https://help.redtrack.io/ufaq/in-redtrack-does-the-clickid-parameter-use-clickid-or-lpclickid-in-the-offer-url/) e [parâmetros no botão](https://help.redtrack.io/knowledgebase/kb/conversion-tracking/supported-dynamic-parameters/landing-page-click-parameters-tracking/).

## `checkout-ic.js`: checkout iniciado pelo clique do botão

Script opcional para o site da página, usado quando o checkout não avisa o início do checkout. Ele envia `InitiateCheckout` ao RedTrack no clique real num dos botões de kit, uma vez por visita, com o clique da página.

- Liga e desliga pelo atributo `data-enabled` da tag.
- Conta o clique no botão, não o carregamento do checkout. Não envia dados de pagamento nem compra.
- **Não use junto** com o aviso de checkout vindo do próprio checkout: contaria em dobro.
- O domínio de tracking está fixo no começo do arquivo; troque pelo seu.

Testes: `test/checkout-ic.test.js`. O alerta de checkout do painel reconhece os dois jeitos de marcar (`docs/ALERTA-CHECKOUT.md`).
