# VSL da venda e origem do checkout

## VSL da venda

O painel descobre qual vídeo levou a cada venda por dois caminhos.

1. **Chave da VTurb (sub12).** O player da VTurb acrescenta a chave dele ao link do botão; ela passa pelo RedTrack e chega junto com a conversão. Depende do parâmetro configurado em VTurb › Conversões: um parâmetro por plataforma, com o nome exato `sub12`. Se o campo tiver dois nomes juntos (por exemplo `sub12, subid2`), a VTurb trata o texto inteiro como um nome só e a chave deixa de chegar.
2. **Clique da página (desde a 2.42.2).** Quando a chave não vem, o painel usa o que já tem: a conversão traz a referência da saída (sub13), a saída gravada pelo Ao vivo diz qual foi o clique da página, e a VTurb informa qual player esse clique assistiu. O vínculo fica na tabela `vsl_page_attrib` e é refeito depois de cada leitura do RedTrack e da VTurb.

O segundo caminho não alcança venda cuja saída o painel não gravou (aba aberta antes de o script existir, bloqueador, link copiado) nem clique que a VTurb ainda não entregou; a VTurb entrega com atraso, então a venda recente pode ficar sem vídeo por alguns minutos.

No relatório de vendas por VSL, `identified_by_page` conta as vendas ligadas pelo segundo caminho e cada linha traz `vsl_source` (`key` ou `page`).

## Origem do checkout

A origem (VSL ou backredirect, e em qual endereço a página foi exibida) vem da saída gravada pelo Ao vivo:

- evento com a referência da saída (sub13): a saída exata;
- checkout marcado pelo botão da página (`checkout-ic.js`), que chega no clique da própria página e sem referência: a saída do mesmo clique colada no horário do evento (de 10 s antes a 3 s depois). Vale só para eventos que não são compra;
- pedidos antigos, de antes da referência: a última saída do mesmo clique.

Compra sem referência continua sem origem: o painel não deduz por horário, campanha ou aparelho.
