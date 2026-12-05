# Exemplo: tracking de uma página com campanha fixa

`track.js` e `offer-config.js` são exemplos de scripts que ficam **no site da página de venda** (não na VPS do painel). O deploy do painel não publica estes arquivos.

- `offer-config.js` guarda os dados da página: endereço, ID da campanha no RedTrack, domínio de tracking e link do checkout. Os valores aqui são fictícios; troque pelos seus.
- `track.js` registra a visita na campanha do RedTrack, mantém o clique recebido quando a visita já chega com um (`rtkcid`, `rtkcmpid`) e deixa o checkout acessível mesmo se o tracking falhar.
- Uma segunda campanha (por exemplo, de outra fonte de tráfego) é aceita quando vem informada em `rtkcmpid`.

O `page-live.js` do painel reconhece a página e a saída `/click`, e grava a referência da saída em `sub13`, sem enviar evento de checkout. Para a oferta repassar o que o painel usa, o link no RedTrack deve levar `sub1={clickid}`, `sub12={sub12}` e `sub13={sub13}`.

Se os arquivos da página tiverem cache longo, mude o número de versão (`?v=`) nas tags ao atualizar.

Testes: `test/cogniclear-tracking.test.js`, `test/page-live-script.test.js`, `test/backredirect.test.js` e `test/newsbreak.test.js`.
