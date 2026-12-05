# Exemplo: campanhas do NewsBreak pelo RedTrack

Os arquivos `.json` deste diretório são o catálogo que a tela **NewsBreak** usa para montar os links prontos de anúncio: fonte de tráfego do NewsBreak no RedTrack, páginas e a campanha do RedTrack de cada página. Os IDs aqui são fictícios; troque pelos seus (veja `docs/ADAPTAR.md`).

## Como a rota funciona

- O link do anúncio leva à página com `rtkcmpid` (a campanha do RedTrack) e as macros do NewsBreak. O script de tracking da página registra a visita nessa campanha e mantém o mesmo clique nos botões.
- Callback do NewsBreak em `ref_id=__CALLBACK_PARAM__`. Nos sub-parâmetros vão ID e nome da campanha, do conjunto e do criativo do NewsBreak.
- A oferta no RedTrack repassa o clique ao checkout, como nas rotas da Meta.
- RedTrack → NewsBreak: cada campanha tem postbacks de compra e de checkout iniciado para o NewsBreak otimizar.

## No painel

- `GET /api/newsbreak` (com sessão, só leitura) alimenta a tela: gasto, comissão, lucro, vendas, CPA, ROAS e checkouts, por campanha, página, kit e dia.
- Com o token da API de anúncios do NewsBreak cadastrado, o gasto passa a ser o oficial e a tela mostra status e rejeições (`docs/NEWSBREAK-GASTO.md`).
- Campanhas do NewsBreak não ganham os controles da Meta (lance, orçamento, pausar).

Documentação oficial: [NewsBreak / RedTrack](https://adhelp.newsbreak.com/hc/en-us/articles/44940307352333-RedTrack-Integration-Guide-Centralize-your-ad-tracking-and-attribution).
