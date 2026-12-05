# FSFY — instruções para o assistente

Este arquivo orienta o Claude (ou outro assistente de código) ao trabalhar neste projeto. Leia também o [README.md](README.md). Para instalar: [docs/INSTALACAO.md](docs/INSTALACAO.md). Para conectar plataformas: [docs/INTEGRACOES.md](docs/INTEGRACOES.md). Para trocar o que é específico da operação: [docs/ADAPTAR.md](docs/ADAPTAR.md).

## O projeto

- Painel de anúncios, tracking, vendas e lucro para operação de afiliado. Roda numa VPS, com HTTPS.
- O nome exibido é **FSFY**. Por dentro, o serviço, o usuário e a pasta da VPS se chamam `controle-dtc`, `controle` e `/opt/controle-dtc` (nome original do projeto). Os scripts de `deploy/` e os testes dependem desses nomes: não renomeie sem necessidade.
- Backend: Node.js puro (22.13 ou mais novo), CommonJS, `node:http` e `node:sqlite`. Frontend em `public/`, sem build. **Sem dependências npm**: não rode `npm install` e não acrescente pacotes sem o dono pedir.
- Banco: SQLite em `data/controle.db`. Migrações em `server/db.js`, sempre aditivas, rodam quando o serviço sobe.
- Chaves e tokens: tabela `secrets`, cadastrados pela tela Configurações.
- Testes: `node --disable-warning=ExperimentalWarning --test test/*.test.js` (ou `npm test`). Usam bancos temporários, simuladores das plataformas (`test/mock-platforms.js`) e portas em `localhost`.
- Demonstração com dados fictícios: `npm run demo` (porta 4318).

## Regras de segurança (valem sempre)

1. **Publicar na `main` é deploy em produção.** A VPS confere o repositório a cada minuto. Trabalhe em branch, rode a suíte inteira e só então leve para a `main`, quando publicar fizer parte do pedido.
2. **Nunca publique dados.** `data/`, `.chaves/`, bancos (`*.db`) e backups ficam fora do repositório (`.gitignore`). Não copie o banco da VPS para o repositório nem substitua o banco da VPS por um banco local.
3. **Credenciais:** use cada chave só para autenticar o serviço dela. Nunca imprima, copie para arquivo, embuta em URL, comando, código, commit, documentação ou resposta. Quem digita senha e cola chave é o dono, na tela do painel. Mensagens de erro podem citar segredos: não as repasse sem olhar.
4. **SSH:** use a chave do computador do dono pelo cliente SSH, com `BatchMode=yes`, `StrictHostKeyChecking=yes` e tempo limite. Nunca desligue a conferência da identidade do servidor. Nunca leia ou mostre o conteúdo da chave privada.
5. **Inspeção em produção é só leitura.** Para consultar o banco da VPS, abra com `new DatabaseSync(caminho, { readOnly: true })` num script à parte. **Não importe `server/db.js`** em script de inspeção (ele roda migrações e importações). Não devolva a tabela `secrets`, sessões, inscrições de notificação nem dados pessoais de compradores.
6. **Não inicie o painel nem o importador de demonstração sobre dados reais** para "dar uma olhada". Testes e prévias usam banco temporário.
7. **Backups não são restaurados automaticamente.** Restaurar apaga o que entrou depois do backup; só com pedido explícito do dono.
8. **Ações em campanhas mexem em dinheiro de verdade.** Pedido de análise não autoriza pausar, ativar, mudar orçamento ou lance, enviar compra de teste ou reenviar conversão. Faça essas ações só quando o dono pedir, e diga o que foi feito e como desfazer.
9. Os scripts de `deploy/` e as unidades do systemd são instalados como root, fora da pasta do painel. O deploy não os reinstala. Mudança neles exige revisão e instalação explícita.

## Como trabalhar

- Antes de mudar código, confira o estado: `git status`, branch atual, último commit, e a versão no ar (`https://<painel>/healthz` devolve versão e commit).
- Mudança de comportamento vem com teste. A suíte inteira precisa passar: o deploy na VPS recusa versão com teste falhando.
- Suba a versão em `package.json` a cada publicação.
- Mudança de tela: confira no navegador com dados fictícios (`npm run demo` ou um servidor de prévia com banco temporário) antes de publicar. Em produção, confira depois do deploy.
- Depois de publicar, espere o `healthz` mostrar o commit novo e confira o que mudou. Se não mudou, leia `data/deploy.log` na VPS.
- Diga com clareza o que foi testado e o que não foi. "Passou no simulador" não é "funcionou em produção".
- Recurso novo que lê uma plataforma: prefira leitura (GET), preserve a última leitura boa quando a nova falhar, e não transforme erro de permissão em "zero" ou "desativado".
- Tabela nova só entra na consulta livre do conector (`server/sql-policy.js`) depois de revisada, com descrição em `server/sql-catalog.js`, e sem colunas com segredo ou dado pessoal.

## Mapa do código

| Onde | O quê |
|---|---|
| `server/index.js`, `server/http.js`, `server/api.js` | servidor, rotas, sessão, proteções |
| `server/db.js` | esquema, migrações, configurações padrão, segredos |
| `server/sync.js` | agendador das rotinas de sincronização |
| `server/metrics.js` | cálculos das telas (gasto, receita, lucro, dimensões) |
| `server/integrations/` | uma integração por arquivo: `redtrack`, `directads`, `meta`, `meta-spend`, `meta-reports`, `vturb`, `hwhub`, `newsbreak-*`, `vturb-mcp` |
| `server/actions.js`, `server/meta-controls.js`, `server/meta-bulk.js`, `server/meta-status.js` | ações em campanhas, com travas, registro e desfazer |
| `server/live.js`, `server/page-live.js`, `server/backredirect.js`, `server/page-health.js` | Ao vivo, coletor das páginas, origem do checkout, saúde das páginas |
| `server/notify.js`, `server/push.js`, `server/push-queue.js`, `server/sale-receipt.js` | notificações de venda com fila durável |
| `server/creative-studio.js`, `server/creative-tracking.js`, `server/primary-texts.js`, `server/text-tracking.js`, `server/transcribe.js`, `server/market-research.js` | Estúdio de criativos |
| `server/mcp/` | conector MCP: ferramentas, guia, consulta SQL isolada |
| `public/js/views/` | uma tela por arquivo |
| `public/page-live.js` | script instalado nas páginas de venda |
| `deploy/` | instalação da VPS, deploy automático, backup |

## Instalação guiada

Se o dono pedir para instalar o painel, siga [docs/INSTALACAO.md](docs/INSTALACAO.md) na ordem. Peça a ele o IP da VPS, o domínio do painel e o endereço do repositório privado dele. Execute os comandos que puder pelo SSH e deixe com ele o que é dele: criar o repositório, cadastrar a chave de deploy no GitHub, apontar o DNS, digitar a senha do painel e colar as chaves das plataformas. Confira cada etapa antes de seguir para a próxima.

## Registro da instalação

Este arquivo não traz histórico. Vale manter, fora do repositório ou numa seção própria abaixo, um registro curto do estado da sua instalação (versão no ar, o que foi decidido, pendências), para retomar o contexto a cada conversa. Não escreva segredos nele.
