# FSFY

Painel próprio para quem roda tráfego pago como afiliado: junta gasto de anúncios, tracking, vendas e comissão num lugar só, mostra lucro por campanha, conjunto, anúncio e criativo, e deixa agir nas campanhas (pausar, ativar, lance, orçamento) sem abrir o Gerenciador.

Roda numa VPS pequena, com HTTPS, e se atualiza sozinho a cada `git push` na branch `main`.

O nome exibido é **FSFY**. Por dentro, o serviço e a pasta na VPS se chamam `controle-dtc` (`/opt/controle-dtc`), o nome original do projeto; os scripts de instalação e de deploy usam esses nomes.

> **Esta é uma cópia de código, sem dados.** Não há chaves, tokens, banco de dados nem histórico de nenhuma operação aqui. Domínios, IDs e nomes de contas que aparecem em exemplos e testes são fictícios (`loja-exemplo.com`, `painel-exemplo.com`). Veja [docs/ADAPTAR.md](docs/ADAPTAR.md) para o que você precisa trocar pelos seus.

## Comece por aqui

| Você quer | Leia |
|---|---|
| Ver o painel funcionando em 1 minuto, com dados fictícios | [Rodar no seu computador](#rodar-no-seu-computador) |
| Instalar na sua VPS, igual à instalação original | [docs/INSTALACAO.md](docs/INSTALACAO.md) |
| Conectar RedTrack, DirectAds, Meta, VTurb, H&W e as outras | [docs/INTEGRACOES.md](docs/INTEGRACOES.md) |
| Trocar páginas, domínios e produtos pelos seus | [docs/ADAPTAR.md](docs/ADAPTAR.md) |
| Usar o Claude para instalar, manter e evoluir | [Trabalhar com o Claude](#trabalhar-com-o-claude) e [AGENTS.md](AGENTS.md) |

## O que o painel faz

**Operação**
- **Visão geral:** lucro líquido do período, comparação com o período anterior, hoje ao vivo, receita e gasto por dia, funil do clique à compra, alertas.
- **Ao vivo:** cada clique que chegou ao checkout vira uma sessão (entrou no checkout, preencheu pagamento, comprou, pagamento recusado), com conta, campanha e anúncio. Abas Página (visitas nas suas páginas de venda, em tempo real) e Backredirect.
- **Saúde das páginas:** carregamento, erros, play do vídeo, mapa de calor de toques e verificação periódica das páginas. Tela de investigação, sem alerta.
- **Decisões:** vereditos por criativo, campanha, conjunto, conta, hora, país (escalar, manter, cortar), com a chance de o resultado ser acaso.
- **Alertas** e **Gatilhos:** avisos de conta bloqueada, checkout que parou de registrar, rejeições em massa; regras de segurança opcionais.

**Tráfego**
- **Gerenciador de campanhas:** a tabela principal. Agrupa por campanha, conjunto, anúncio, criativo, produto, conta, país, estrutura, estratégia, fase, página, dia e outras. Edita orçamento e lance na célula, pausa e ativa campanha, conjunto e anúncio, em lote, duplica campanhas e cria regras por horário ou por resultado. Mostra as métricas de entrega da Meta (CPM, CTR, CPC) e os anúncios rejeitados com o motivo.
- **NewsBreak:** gasto oficial, status e rejeições das campanhas do NewsBreak.
- **VSL (VTurb):** funil do vídeo (play, pitch, clique no botão) por campanha e anúncio, comparação entre VSLs.
- **Explorador:** qualquer recorte do tracking (país, posicionamento, aparelho, hora), com o gasto dividido pelos relatórios da Meta.
- **Contas de anúncio:** status oficial de cada conta na Meta, pagamento, limite diário, painel "Hoje nas contas e nos criativos".
- **Organização:** planilhas de contas, cartões (só bandeira e 4 dígitos), BMs, perfis, páginas, domínios e blacklist de domínios.
- **Rejeições:** anúncios rejeitados e com problema, por domínio, motivo, conta e campanha.
- **Estúdio de criativos:** pesquisa de oferta e avatares, ângulos, geração de imagens pela API da OpenAI, criativos validados (imagem e vídeo), textos principais, transcrição de áudio e vídeo, resultado de cada criativo e de cada texto lido da Meta.
- **Biblioteca de criativos** e **Padrão de nomes** (gerador de nomes de campanha, conjunto e criativo).

**Dinheiro**
- **Vendas**, **Financeiro** (resultado mês a mês, despesas, metas, fluxo de caixa), **H&W Hub** (pedidos, pagamentos recusados) e **Everflow** (vendas avisadas direto pela rede).

**Sistema**
- **Notificações** de venda no celular (Web Push, sem aplicativo de terceiros), **MCP** (o painel é um conector para o Claude e o ChatGPT), **Sincronização** e **Configurações**.

A documentação de cada recurso está em [docs/](docs/). O índice fica no fim deste arquivo.

## Como funciona por dentro

```
                 ┌────────────┐   cliques, checkouts, compras, receita
                 │  RedTrack  │──────────────────────────────┐
                 └────────────┘                              │
 ┌──────────┐    ┌────────────┐   contas, campanhas, ações   │      ┌───────────────────────┐
 │ Anúncios │───▶│  DirectAds │──────────────────────────────┼─────▶│        FSFY        │
 │  (Meta)  │    └────────────┘                              │      │  Node.js + SQLite     │
 └──────────┘    ┌────────────┐   gasto oficial, status,     │      │  (uma VPS, um arquivo │
                 │ Meta Graph │   rejeições, lance e orçam.  ├─────▶│   de banco)           │
                 └────────────┘                              │      └──────────┬────────────┘
 ┌──────────┐    ┌────────────┐   vendas na hora (webhook)   │                 │
 │ Checkout │───▶│ H&W / Ever-│──────────────────────────────┤        telas, notificações,
 └──────────┘    │    flow    │                              │        conector MCP (Claude)
 ┌──────────┐    └────────────┘                              │
 │ Páginas  │──── page-live.js (visitas, cliques no botão) ──┘
 └──────────┘    VTurb (vídeo), NewsBreak, OpenAI, AssemblyAI
```

- **Backend:** Node.js puro (CommonJS), `node:http` e `node:sqlite`. **Não há dependências npm**: nada de `npm install`.
- **Frontend:** HTML, CSS e JavaScript em `public/`, sem build.
- **Banco:** um arquivo SQLite, `data/controle.db`. As migrações rodam sozinhas quando o serviço sobe.
- **Chaves e tokens:** ficam na tabela `secrets` do banco, cadastrados pela tela Configurações. Nunca em arquivo do repositório.
- **Fuso:** o "dia" do painel é o dia da conta de anúncio (padrão `America/Los_Angeles`). Troca em Configurações.
- **Deploy:** a VPS confere o GitHub a cada minuto. Versão nova só entra depois de passar em todos os testes e de um backup consistente do banco. Se a versão nova não subir, o código anterior volta e o banco é preservado.

```
server/            servidor, banco, cálculos, integrações, conector MCP
  integrations/    um arquivo por plataforma (redtrack, directads, meta, vturb, hwhub, newsbreak...)
  mcp/             ferramentas do conector para IA
public/            interface (sem build)
  page-live.js     script instalado nas páginas de venda
test/              testes automáticos e simuladores das plataformas
deploy/            instalação da VPS e deploy automático
scripts/           senha, backup, demonstração
integrations/      exemplos de scripts e configurações de páginas
docs/              documentação de cada recurso
```

## Rodar no seu computador

Precisa só do [Node.js](https://nodejs.org) 22.13 ou mais novo.

```bash
npm run demo
```

Abre em <http://localhost:4318> com dados fictícios e plataformas simuladas. Nada sai para a internet e nada é gravado fora de uma pasta temporária. É o jeito certo de conhecer as telas.

Para rodar os testes:

```bash
npm test
```

São 511 testes (509 passam; 2 só rodam no Linux, com PHP). Usam bancos temporários, simuladores e portas em `localhost`.

`Iniciar.bat` (Windows) e `iniciar.sh` (Mac e Linux) sobem o painel de verdade no computador, em <http://localhost:4317>, com um banco novo em `data/`. Serve para desenvolvimento. Para operar, use a VPS: webhooks de venda, notificações e o conector do Claude precisam de endereço público.

## Instalar na VPS

O passo a passo completo está em [docs/INSTALACAO.md](docs/INSTALACAO.md). Em resumo:

1. VPS Ubuntu 24.04 (a original tem 1 vCPU, 4 GB de RAM e 50 GB de disco) e um domínio apontando para ela.
2. Seu próprio repositório **privado** no GitHub com este código.
3. `deploy/instalar-vps.sh seu-dominio.com` instala Node.js 22, Caddy (HTTPS automático), firewall, o serviço e o backup diário, e pede a senha do painel.
4. `deploy/ativar-deploy-git.sh` liga o deploy automático: daí em diante, `git push` na `main` publica.
5. No painel, em Configurações, você cola as chaves das plataformas.

## Trabalhar com o Claude

O projeto foi construído e é mantido com o Claude Code. O arquivo [AGENTS.md](AGENTS.md) dá ao Claude as regras do projeto (o `CLAUDE.md` só aponta para ele).

Para instalar, abra a pasta do projeto no Claude Code e peça, por exemplo:

> Leia o README, o AGENTS.md e o docs/INSTALACAO.md. Quero instalar este painel na minha VPS (IP …, domínio …), com deploy automático pelo meu repositório privado do GitHub. Me guie passo a passo, executando o que puder e me pedindo o que só eu posso fazer.

Depois de instalado, conecte o painel ao Claude como conector MCP (tela **MCP** do painel): o Claude passa a consultar seus números e, a seu pedido, pausar campanhas e alterar lance e orçamento. Detalhes em [docs/CONECTOR-IA.md](docs/CONECTOR-IA.md).

Ao manter o projeto, vale criar um registro das decisões e do estado da sua instalação (por exemplo num arquivo fora do repositório, ou numa seção sua no `AGENTS.md`), para o Claude retomar o contexto a cada conversa.

## Segurança

- **Repositório sempre privado.** Push na `main` é deploy em produção.
- O painel só responde com senha (mínimo de 10 caracteres). O login bloqueia depois de 10 senhas erradas em 10 minutos.
- O banco `data/controle.db` contém as chaves das plataformas. Quem copiar o arquivo ou um backup leva as chaves. `data/` está no `.gitignore`: nunca publique.
- O endereço do conector MCP e os endereços de webhook contêm um token: trate como senha.
- A chave do DirectAds com escrita e o token da Meta com `ads_management` mexem em campanhas de verdade. O painel tem travas (limite de alvos por vez, limite de variação de lance e orçamento, prévia antes de enviar), registro de tudo e desfazer.
- Os backups diários ficam na própria VPS (14 dias). Copie para fora da VPS se quiser proteção contra perda da máquina.
- Use chave SSH para entrar na VPS e, de preferência, desligue o login por senha no SSH.

## Documentação dos recursos

| Assunto | Arquivo |
|---|---|
| Instalação na VPS | [docs/INSTALACAO.md](docs/INSTALACAO.md) |
| Conectar as plataformas | [docs/INTEGRACOES.md](docs/INTEGRACOES.md) |
| Adaptar páginas, domínios e produtos | [docs/ADAPTAR.md](docs/ADAPTAR.md) |
| Conector para Claude e ChatGPT (MCP) | [docs/CONECTOR-IA.md](docs/CONECTOR-IA.md) |
| Gasto oficial da Meta | [docs/META-GASTOS.md](docs/META-GASTOS.md) |
| Status das contas da Meta | [docs/META-STATUS-CONTAS.md](docs/META-STATUS-CONTAS.md) |
| Limite de chamadas do DirectAds | [docs/DIRECTADS-LIMITE.md](docs/DIRECTADS-LIMITE.md) |
| Gerenciador: conjuntos e anúncios | [docs/GERENCIADOR-NIVEIS.md](docs/GERENCIADOR-NIVEIS.md) |
| Duplicar campanhas | [docs/DUPLICAR-CAMPANHAS.md](docs/DUPLICAR-CAMPANHAS.md) |
| Pausa agendada (conta bloqueada) | [docs/PAUSA-AGENDADA.md](docs/PAUSA-AGENDADA.md) |
| Produto da campanha | [docs/PRODUTO-DA-CAMPANHA.md](docs/PRODUTO-DA-CAMPANHA.md) |
| Padrão de nomes | [docs/PADRAO-DE-NOMES.md](docs/PADRAO-DE-NOMES.md) |
| Explorador com o gasto da Meta | [docs/EXPLORADOR-PAIS.md](docs/EXPLORADOR-PAIS.md) |
| Rejeições e blacklist de domínios | [docs/REJEICOES.md](docs/REJEICOES.md) |
| Organização (contas, cartões, BMs) | [docs/ORGANIZACAO.md](docs/ORGANIZACAO.md) |
| Alerta de checkout sem registrar | [docs/ALERTA-CHECKOUT.md](docs/ALERTA-CHECKOUT.md) |
| Pagamentos recusados (H&W) | [docs/PAGAMENTOS-RECUSADOS.md](docs/PAGAMENTOS-RECUSADOS.md) |
| VSL da venda | [docs/VSL-DA-VENDA.md](docs/VSL-DA-VENDA.md) |
| Saúde das páginas | [docs/SAUDE-DAS-PAGINAS.md](docs/SAUDE-DAS-PAGINAS.md) |
| Página exibida em outro domínio | [docs/AO-VIVO-OUTRO-DOMINIO.md](docs/AO-VIVO-OUTRO-DOMINIO.md) |
| NewsBreak: gasto, status e rejeições | [docs/NEWSBREAK-GASTO.md](docs/NEWSBREAK-GASTO.md) |
| Estúdio de criativos | [docs/ESTUDIO-CRIATIVOS.md](docs/ESTUDIO-CRIATIVOS.md) |

Os documentos de recurso foram escritos durante o desenvolvimento. Alguns detalhes podem estar atrás do código: em caso de dúvida, o código e os testes mandam.
