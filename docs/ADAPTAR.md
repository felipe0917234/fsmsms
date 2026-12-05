# Adaptar à sua operação

O painel nasceu dentro de uma operação específica. A maior parte é genérica (qualquer conta, campanha, produto e oferta aparece sozinha, lida das plataformas). Algumas coisas, porém, estão escritas no código e precisam ser trocadas pelas suas. Este arquivo lista todas.

Nesta cópia, os endereços reais foram trocados por marcadores:

| Marcador | O que representa |
|---|---|
| `painel-exemplo.com` | o endereço do painel |
| `loja-exemplo.com` | o domínio das páginas de venda |
| `trk.loja-exemplo.com` | o domínio de tracking do RedTrack (links `/click`) |
| `IP_DA_SUA_VPS` | o IP da VPS |

IDs de campanhas, contas, ofertas e códigos de afiliado que aparecem em `integrations/` e em `test/` são fictícios.

Para achar tudo de uma vez:

```bash
grep -rn "loja-exemplo.com\|painel-exemplo.com\|IP_DA_SUA_VPS" --exclude-dir=test --exclude-dir=docs .
```

## 1. Endereço do painel

- `Definir senha do painel.bat`: troque `IP_DA_SUA_VPS` e `painel-exemplo.com`.
- Na VPS, o endereço é o argumento de `deploy/instalar-vps.sh` (vira `PUBLIC_HOST` no serviço). Não há mais nada a trocar no código: a tag do `page-live.js` e os endereços de webhook mostrados nas telas usam o endereço em que o painel está rodando.

## 2. Páginas de venda conhecidas (o ponto mais importante)

O Ao vivo › Página, o Backredirect, a "origem do checkout" e a marcação do botão de compra trabalham com uma **lista fixa de páginas**, com os caminhos e os botões (kits) de cada uma. As que vieram no código são exemplos da operação original. Troque pelas suas nestes arquivos:

| Arquivo | O que tem |
|---|---|
| `server/backredirect.js` | `ORIGIN` (domínio das páginas), a lista de caminhos aceitos em `kind()`, quais são páginas de recuperação (`BACK`), o domínio de tracking aceito e os kits de cada página (`/click/1` = …) em `record()` |
| `public/page-live.js` | `HOME` e `KNOWN` (as mesmas páginas, do lado do visitante), o domínio de tracking e o formato dos links `/click` |
| `public/js/checkout-origin.js` | o nome mostrado na tela para cada página ("VSL …", "Backredirect") |
| `server/newsbreak.js` e `integrations/newsbreak/*.json` | páginas e campanhas usadas para montar os links prontos da tela NewsBreak |
| `server/hw-relay.js` e `integrations/hw-relay/` | coletor externo opcional de vendas (não é necessário para o painel funcionar) |

Regras que o código impõe e que você deve manter ao trocar:

- A página manda sinais só se o caminho estiver na lista e o domínio estiver autorizado em Ao vivo › Página › Instalar script.
- A saída para o checkout só é aceita se o link for do seu domínio de tracking e do formato esperado (`/click` ou `/click/N`).
- O servidor e o script precisam ter **a mesma lista**. Mudou num, mude no outro.

Os testes `test/page-live*.test.js`, `test/backredirect.test.js`, `test/direct-sales.test.js`, `test/newsbreak.test.js` e outros usam essas páginas. Ao trocar a lista, atualize os testes juntos: o deploy só publica se a suíte passar.

Uma evolução natural é levar essa lista para a configuração (uma tela), em vez de código. Não foi feito.

## 3. Scripts de exemplo das páginas

`integrations/` guarda scripts e configurações que ficam **no site das páginas**, não na VPS do painel. São exemplos:

- `integrations/primehoney/checkout-ic.js`: marca o checkout iniciado no clique do botão da página, para quando o checkout não avisa. Use só se precisar, e nunca junto com o aviso do checkout (contaria em dobro).
- `integrations/cogniclear/`: exemplo de `track.js` e `offer-config.js` de uma página com campanha do RedTrack fixa.
- `integrations/newsbreak/`: catálogo de páginas e campanhas para os links do NewsBreak.
- `integrations/hw-relay/`: coletor PHP opcional que guarda os avisos de venda quando a VPS está fora do ar.

O deploy do painel não publica nada disso no seu site.

## 4. Produtos

O produto de cada campanha vem da primeira etiqueta do nome dela na Meta (`[Produto][País]…`) e do título das ofertas no RedTrack. Não há lista de produtos no código. Os nomes de produto que aparecem em testes e exemplos são só dados de teste. Veja [PRODUTO-DA-CAMPANHA.md](PRODUTO-DA-CAMPANHA.md) e [PADRAO-DE-NOMES.md](PADRAO-DE-NOMES.md).

## 5. Redes de venda

- **H&W Hub:** a integração de vendas na hora, pedidos, pagamentos recusados e fluxo de caixa foi feita para o H&W. Se você não usa o H&W, o painel funciona com o que vem do RedTrack; a tela H&W Hub e o fluxo de caixa ficam vazios. A regra de liberação das comissões (dias úteis) é ajustável na tela Financeiro.
- **Everflow:** qualquer rede com "Everflow" no nome no RedTrack é tratada como venda direta (`direct_sales.networks`).
- Outra rede: o caminho é escrever um receptor parecido com `server/direct-sales.js` (`receive`) e uma rota em `server/index.js`.

## 6. Fuso, moeda e país de teste

Em Configurações:

- **Fuso do painel** (padrão `America/Los_Angeles`): use o fuso das suas contas de anúncio.
- **Moeda:** os valores são guardados em dólar; a tela converte para reais pela cotação do dia.
- **País de teste** (`live.test_countries`, padrão Brasil): checkouts desse país ficam como teste no Ao vivo. Se você vende para o Brasil, mude.
- Taxas, imposto e despesas começam em zero.

## 7. Nome e ícone do painel

O nome "Dash DR" aparece em `public/index.html`, `public/manifest.webmanifest`, `public/sw.js`, `public/js/app.js` e `server/mcp/server.js`. Os ícones estão em `public/icons/`. Depois de trocar ícones, suba o número `?v=` das referências para o navegador buscar de novo.

## 8. O que não precisa trocar

- Contas, BMs, campanhas, conjuntos, anúncios, ofertas e criativos: lidos das plataformas.
- Endereços de webhook, do conector MCP e a tag do script: gerados pelo painel, com tokens próprios da sua instalação.
- Banco: nasce vazio e as migrações rodam sozinhas.
