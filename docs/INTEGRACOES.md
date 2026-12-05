# Conectar as plataformas

Todas as chaves são coladas **na tela do painel** (Configurações, salvo indicação), ficam guardadas no banco da VPS e aparecem mascaradas depois de salvas. Nenhuma chave vai em arquivo do repositório, em commit ou em conversa com o Claude.

Nem tudo é obrigatório. O mínimo para o painel ser útil é **RedTrack + DirectAds**. O resto acrescenta precisão e recursos.

| Plataforma | Para que serve no painel | Obrigatória |
|---|---|---|
| RedTrack | cliques, checkouts, compras, receita | sim |
| DirectAds | contas e campanhas da Meta, gasto, pausar e ativar, orçamento | sim |
| Meta (Graph API) | gasto oficial por hora, status das contas, rejeições, entrega (CPM, CTR), lance e orçamento direto, miniaturas e textos dos anúncios | muito recomendada |
| H&W Hub | vendas na hora, pedidos, pagamentos recusados, fluxo de caixa | se você vende pelo H&W |
| Everflow | vendas na hora de ofertas em redes Everflow | se você usa |
| VTurb | funil do vídeo (play, pitch, botão) | se você usa VSL na VTurb |
| NewsBreak | gasto oficial, status e rejeições do NewsBreak | se você anuncia lá |
| OpenAI | imagens e textos do Estúdio | opcional |
| AssemblyAI | transcrição de áudio e vídeo no Estúdio | opcional |
| GetHookd | pesquisa de anúncios do mercado no Estúdio | opcional |

Os nomes de menus das plataformas mudam com o tempo. Se um caminho abaixo não bater com o que você vê, procure pela função (chave de API, webhook, postback).

## RedTrack

1. No RedTrack, gere a chave de API da sua conta.
2. No painel: **Configurações › RedTrack**, cole a chave e teste.
3. Na primeira sincronização o painel baixa os últimos 60 dias. O RedTrack limita chamadas; a primeira carga leva alguns minutos.

O que o painel espera do seu RedTrack:

- **Tipos de conversão** `Purchase`, `InitiateCheckout` e `AddPaymentInfo`.
- Campanhas com a fonte de tráfego Meta usando o modelo padrão do RedTrack, que grava o ID e o nome da campanha, do conjunto e do anúncio da Meta em cada clique. É por esses IDs que o painel casa o tracking com as campanhas.
- **O link da oferta repassa o clique** ao checkout (`sub1={clickid}` ou o parâmetro que a sua rede usa) para a venda voltar no clique certo.
- **`sub12` livre** para a chave do player da VTurb e **`sub13` livre** para a referência da página (o `page-live.js` usa `sub13` para ligar a venda à página de onde a pessoa saiu). Veja [VSL-DA-VENDA.md](VSL-DA-VENDA.md).
- O fuso da conta do RedTrack igual ao fuso do painel evita conversões de horário.

O painel escreve no RedTrack em um caso só: quando uma venda do H&W chega sem o clique, ele pode lançar a compra pelo postback da rede (dá para desligar em H&W Hub).

## DirectAds

1. No DirectAds, crie uma chave do MCP. **Com escrita**, se você quer pausar, ativar, duplicar e mudar orçamento pelo painel; só leitura também funciona, sem as ações.
2. No painel: **Configurações › DirectAds**.

A chave tem um limite diário de chamadas. O painel conta as chamadas, guarda uma reserva para as ações e para a rotina quando o limite se aproxima. Detalhes em [DIRECTADS-LIMITE.md](DIRECTADS-LIMITE.md). O apelido de cada conta no DirectAds é o nome que o painel mostra.

## Meta (Graph API)

O painel lê e altera pela API oficial com um **token de usuário de sistema**:

1. No Gerenciador de Negócios (BM): Configurações do negócio › Usuários › Usuários do sistema. Crie um usuário de sistema.
2. Atribua a ele as **contas de anúncio** que o painel deve enxergar, com a permissão de gerenciar campanhas. Se os seus anúncios usam **catálogo**, atribua o catálogo também (sem isso a Meta recusa alterações de lance nesses conjuntos).
3. Gere um token para o seu aplicativo com a permissão **`ads_management`**. Para não ter de renovar, escolha validade "Nunca".
4. No painel: **Configurações › Meta**, cole o token e rode o teste. O diagnóstico mostra, conta por conta, se o token tem acesso.

Com o token, em **Configurações › Sincronização e tracking**, escolha a Meta como fonte do gasto. Detalhes em [META-GASTOS.md](META-GASTOS.md) e [META-STATUS-CONTAS.md](META-STATUS-CONTAS.md).

Contas compradas ou novas só aparecem com status, rejeições e miniaturas depois que você atribui cada uma ao usuário de sistema. Mais de um token é aceito (um por BM).

## H&W Hub

O H&W avisa o painel de duas formas, no mesmo endereço. O endereço aparece em **H&W Hub › Vendas em tempo real** e contém um código secreto.

1. **Postback personalizado** (H&W › Integrações › Postback): avisa pedido concluído e upsell com campos soltos.
2. **Webhook** (H&W › Integrações › Webhooks): manda o pedido inteiro e avisa também **falha no pagamento**.

A diferença entre os dois e os campos de cada um estão em [PAGAMENTOS-RECUSADOS.md](PAGAMENTOS-RECUSADOS.md). A mesma venda chegando pelos dois caminhos não duplica.

Além disso:

- Os postbacks do H&W **para o RedTrack** (compra e checkout iniciado) continuam sendo configurados no H&W, como em qualquer operação com RedTrack. O painel não substitui esses postbacks; ele lê o resultado no RedTrack.
- Saldo, extrato e liberações não têm API: o painel importa pela página `hw-sync` (botão em H&W Hub), usando a sua sessão do H&W no navegador.

## Everflow

Para ofertas em redes que usam Everflow, o painel recebe a venda direto, sem depender do tempo de o RedTrack listar a compra.

1. No painel: **Configurações › Everflow (aviso de vendas)** mostra dois endereços (venda e evento), com a chave embutida.
2. Na Everflow, crie um postback de **conversão** e um de **evento** apontando para esses endereços.
3. Em `direct_sales.networks` (configuração) fica a lista de redes tratadas como venda direta; o padrão reconhece redes com "Everflow" no nome no RedTrack.

As vendas aparecem na tela **Everflow**, em Vendas, no Ao vivo e nas notificações.

## VTurb

1. Na VTurb, gere a chave da **Analytics API**.
2. No painel: **Configurações › VTurb**.

Para a venda trazer a chave do vídeo, o parâmetro de conversão do player na VTurb deve ser um só, `sub12`, e o link da oferta no RedTrack deve repassá-lo. Veja [VSL-DA-VENDA.md](VSL-DA-VENDA.md).

O cartão "VTurb (MCP)" depende de a VTurb liberar o endereço de retorno do seu painel no servidor MCP dela. Se ela recusar, o cartão avisa; a Analytics API funciona de qualquer forma.

## NewsBreak

1. Gere um token de acesso da API de anúncios do NewsBreak (Ad Manager ou suporte).
2. No painel: **Configurações › NewsBreak (gasto oficial)**.

O painel usa só leitura. Detalhes em [NEWSBREAK-GASTO.md](NEWSBREAK-GASTO.md).

## OpenAI, AssemblyAI e GetHookd (Estúdio)

Cada uma tem o seu cartão em Configurações. A cobrança é na sua conta de cada serviço. O Estúdio mostra o custo de cada imagem e tem um limite diário configurável. Detalhes em [ESTUDIO-CRIATIVOS.md](ESTUDIO-CRIATIVOS.md).

## Script nas páginas de venda (Ao vivo › Página)

O `page-live.js` mede visitas, tempo, rolagem, cliques no botão de compra, carregamento e vídeo, e marca a saída para o checkout.

1. No painel: **Ao vivo › Página › Instalar script** mostra a tag pronta, com o identificador do seu painel, e a lista de domínios autorizados.
2. Cole a tag no HTML de cada página, depois do seu script de tracking.
3. Cadastre o domínio das páginas na lista de domínios autorizados.

O script reconhece uma lista fixa de páginas e de botões. **Você precisa trocar essa lista pelas suas páginas**: veja [ADAPTAR.md](ADAPTAR.md). Detalhes de funcionamento em [SAUDE-DAS-PAGINAS.md](SAUDE-DAS-PAGINAS.md) e [AO-VIVO-OUTRO-DOMINIO.md](AO-VIVO-OUTRO-DOMINIO.md).

## Notificações no celular

Tela **Notificações**. No iPhone: abra o painel no Safari, toque em Compartilhar › "Adicionar à Tela de Início", abra pelo ícone e toque em "Ativar notificações" (iOS 16.4 ou mais novo). No Android e no computador, basta permitir no navegador. O aviso de venda sai por uma fila que tenta de novo se a entrega falhar.

## Conector para o Claude e o ChatGPT (MCP)

Tela **MCP › Conector**: copie o endereço (ele contém o token) e cadastre como conector personalizado no Claude (Configurações › Conectores). O conector lê tudo o que as telas mostram e, a seu pedido, executa ações nas campanhas, com as mesmas travas da tela. Comece pedindo a ferramenta `guia`. Detalhes em [CONECTOR-IA.md](CONECTOR-IA.md).

Se o endereço vazar, gere outro token na mesma tela.
