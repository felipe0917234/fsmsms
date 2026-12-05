# Instalação na VPS

Este guia reproduz a instalação original: uma VPS Ubuntu, o painel como serviço, HTTPS pelo Caddy, backup diário e deploy automático a partir do seu repositório privado no GitHub.

Os scripts em `deploy/` são os mesmos que estão em uso na instalação original. A sequência abaixo, para uma máquina nova, foi montada a partir deles. Se algum passo falhar na sua máquina, leia a mensagem de erro com calma (ou com o Claude) antes de repetir: os scripts podem ser rodados de novo sem estragar nada.

Em todo o guia, troque:

| Marcador | Pelo seu |
|---|---|
| `IP_DA_VPS` | o IP da sua VPS |
| `painel.seudominio.com` | o endereço onde o painel vai abrir |
| `SEU_USUARIO/dash-dr` | o seu repositório privado no GitHub |

## O que você precisa ter

1. **Uma VPS com Ubuntu 24.04** (Debian recente também serve). A instalação original roda com 1 vCPU, 4 GB de RAM e 50 GB de disco, e sobra. Acesso como `root` por SSH.
2. **Um domínio ou subdomínio** para o painel, com um registro **A** apontando para o IP da VPS. O HTTPS só sai depois que o domínio aponta para a máquina.
3. **Uma conta no GitHub** e um repositório **privado** só seu.
4. No seu computador: **Git**, **Node.js 22.13 ou mais novo** (para rodar os testes antes de publicar) e um cliente SSH. No Windows, o Git para Windows já traz os três comandos (`git`, `ssh`, `ssh-keygen`).

## 1. Seu repositório privado

Você recebeu acesso de leitura a este código. O deploy automático precisa de um repositório que seja seu, porque cada `push` na `main` vira uma publicação.

1. No GitHub, crie um repositório **privado** vazio (sem README), por exemplo `dash-dr`.
2. No seu computador:

```bash
git clone https://github.com/QUEM_COMPARTILHOU/REPOSITORIO_COMPARTILHADO.git dash-dr
cd dash-dr
git remote remove origin
git remote add origin git@github.com:SEU_USUARIO/dash-dr.git
git push -u origin main
```

3. Confira no GitHub que o repositório está marcado como **Private**.

Antes de seguir, vale fazer as trocas de [ADAPTAR.md](ADAPTAR.md) que dependem de código (o endereço do painel e o domínio das suas páginas), rodar `npm test` e publicar. Também dá para instalar primeiro e adaptar depois: o deploy automático cuida de subir as mudanças.

## 2. Chave SSH do seu computador para a VPS

Se você ainda entra na VPS com senha, crie uma chave e passe a usar só ela.

```bash
ssh-keygen -t ed25519 -C "meu-pc"
ssh-copy-id root@IP_DA_VPS
ssh root@IP_DA_VPS
```

No Windows sem `ssh-copy-id`, o arquivo `Criar chave SSH.bat` cria a chave e grava a parte pública em `chave-publica.txt`; cole o conteúdo desse arquivo em `/root/.ssh/authorized_keys` na VPS.

Na primeira conexão o SSH mostra a identidade da máquina e pergunta se você confia. Confira com o painel do seu provedor de VPS, se ele mostrar essa informação, e aceite. Depois disso, **não** use opções que desligam essa conferência (`StrictHostKeyChecking=no`).

## 3. Chave de deploy: a VPS lendo o seu repositório

A VPS baixa o código com uma chave própria, que só lê aquele repositório. Na VPS, como `root`:

```bash
apt-get update && apt-get install -y git
install -d -m 700 /var/lib/controle-deploy
ssh-keygen -t ed25519 -N "" -C "controle-dtc-deploy" -f /var/lib/controle-deploy/id_ed25519
ssh-keyscan -t ed25519 github.com > /var/lib/controle-deploy/known_hosts
ssh-keygen -lf /var/lib/controle-deploy/known_hosts
cat /var/lib/controle-deploy/id_ed25519.pub
```

- A penúltima linha mostra a identidade do GitHub. Compare com a impressão digital Ed25519 publicada pelo GitHub em <https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints>. Se não bater, pare.
- A última linha mostra a chave pública. No GitHub: seu repositório › **Settings › Deploy keys › Add deploy key**. Cole a chave, dê um nome e **não** marque "Allow write access".

## 4. Baixar o código na VPS

```bash
export GIT_SSH_COMMAND="ssh -i /var/lib/controle-deploy/id_ed25519 -o UserKnownHostsFile=/var/lib/controle-deploy/known_hosts -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes"
git clone git@github.com:SEU_USUARIO/dash-dr.git /opt/controle-dtc
```

O painel precisa ficar em `/opt/controle-dtc`, seja qual for o nome do seu repositório: os scripts de deploy e de backup usam esse caminho.

## 5. Instalar o painel

```bash
cd /opt/controle-dtc
bash deploy/instalar-vps.sh painel.seudominio.com
```

O script, na ordem:

1. instala o Node.js 22 e o Caddy;
2. cria o usuário `controle` (sem login), dono só da pasta do painel;
3. cria o serviço `controle-dtc` (escuta em `127.0.0.1:4317`, sobe com a máquina e volta sozinho se cair);
4. configura o Caddy para publicar `https://painel.seudominio.com` e repassar para o painel;
5. liga o firewall liberando só SSH, 80 e 443;
6. instala o backup diário do banco (guarda 14 dias);
7. **pede a senha do painel** (mínimo de 10 caracteres; o que você digita não aparece). Publicado sem senha, o painel não responde.

No fim ele mostra o estado do serviço. O certificado HTTPS sai sozinho em 1 ou 2 minutos, desde que o domínio já aponte para a VPS.

Confira:

```bash
systemctl is-active controle-dtc caddy
curl -s http://127.0.0.1:4317/healthz
```

Abra `https://painel.seudominio.com` no navegador e entre com a senha.

## 6. Ligar o deploy automático

```bash
chown -R controle:controle /var/lib/controle-deploy
chmod 700 /var/lib/controle-deploy && chmod 600 /var/lib/controle-deploy/id_ed25519
cd /opt/controle-dtc
bash deploy/ativar-deploy-git.sh git@github.com:SEU_USUARIO/dash-dr.git "$(sudo -u controle git -C /opt/controle-dtc rev-parse HEAD)"
```

(O `git` é chamado como o usuário `controle` porque, depois da instalação, a pasta pertence a ele; como `root` o Git recusa a pasta por segurança.)

O segundo argumento diz ao script que o código que já está na pasta é o commit atual. Ele instala o atualizador em `/usr/local/sbin/controle-dtc-auto-deploy` e liga o temporizador `controle-dtc-deploy.timer`.

Confira:

```bash
systemctl is-active controle-dtc-deploy.timer
tail -n 20 /opt/controle-dtc/data/deploy.log
curl -s https://painel.seudominio.com/healthz
```

O `healthz` responde a versão e o commit que estão no ar.

## 7. Como funciona o deploy daqui em diante

A cada minuto a VPS pergunta ao GitHub se a `main` mudou. Se mudou:

1. roda **todos os testes** numa cópia separada do código novo. Se algum falhar, nada muda no ar;
2. faz um **backup consistente** do banco e confere a integridade. Se o backup falhar, o deploy é cancelado;
3. troca o código, reinicia o serviço e espera o `healthz` responder o commit novo;
4. se a versão nova não subir, volta ao código anterior. O banco **nunca** é restaurado sozinho: isso apagaria as vendas que chegaram depois do backup.

O que isso significa na prática:

- **`git push` na `main` é publicação em produção.** Trabalhe em outra branch e só leve para a `main` o que passou em `npm test`.
- Um commit que falhou nos testes não é tentado de novo. Corrija e envie outro commit.
- O histórico fica em `/opt/controle-dtc/data/deploy.log`.
- O deploy **não** reinstala os scripts de `deploy/` nem as unidades do systemd. Se você mudar um deles, reinstale à mão (rodando de novo `deploy/ativar-deploy-git.sh` com os mesmos argumentos).

## 8. Depois de instalar

1. Conecte as plataformas: [INTEGRACOES.md](INTEGRACOES.md).
2. Troque páginas, domínios e produtos pelos seus: [ADAPTAR.md](ADAPTAR.md).
3. Ative as notificações no celular (tela Notificações).
4. Conecte o painel ao Claude (tela MCP).

## Manutenção

| Para | Comando (na VPS, como root) |
|---|---|
| Ver o que o painel está fazendo | `journalctl -u controle-dtc -f` |
| Estado dos serviços | `systemctl is-active controle-dtc caddy controle-dtc-deploy.timer` |
| Histórico de deploy | `tail -n 50 /opt/controle-dtc/data/deploy.log` |
| Reiniciar o painel | `systemctl restart controle-dtc` |
| Trocar a senha | `cd /opt/controle-dtc && sudo -u controle env HOME=/opt/controle-dtc node --disable-warning=ExperimentalWarning scripts/definir-senha.js && systemctl restart controle-dtc` |
| Listar os backups | `ls -lh /opt/controle-dtc/data/backups` |

No Windows, `Definir senha do painel.bat` faz a troca de senha pelo SSH. Antes de usar, abra o arquivo e troque `IP_DA_SUA_VPS` e `painel-exemplo.com` pelos seus.

### Onde ficam os dados

- `/opt/controle-dtc/data/controle.db`: o banco (inclui as chaves das plataformas).
- `/opt/controle-dtc/data/backups/`: `diario-*.db` (14 dias) e `antes-deploy-*.db` (7 dias).
- `/opt/controle-dtc/data/studio/`: imagens e vídeos do Estúdio. **Ficam fora do backup do banco.**

Os backups ficam na mesma máquina. Para se proteger da perda da VPS, copie `data/backups/` e `data/studio/` para outro lugar de tempos em tempos. Um backup contém as chaves: guarde como guarda uma senha.

### Restaurar um backup

Só faça isso sabendo o que vai perder: tudo o que entrou no painel depois do backup (vendas, ações, configurações) some.

```bash
systemctl stop controle-dtc
cp /opt/controle-dtc/data/controle.db /root/controle-antes-de-restaurar.db
cp /opt/controle-dtc/data/backups/ARQUIVO_ESCOLHIDO.db /opt/controle-dtc/data/controle.db
chown controle:controle /opt/controle-dtc/data/controle.db
systemctl start controle-dtc
```

### Inspecionar o banco em produção

Para olhar dados sem risco, abra o banco **somente para leitura**, num script à parte:

```js
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('/opt/controle-dtc/data/controle.db', { readOnly: true });
```

Não importe `server/db.js` em scripts de inspeção: esse módulo roda migrações quando é carregado. E não imprima a tabela `secrets`.

## Problemas comuns

- **O site não abre e o serviço está ativo.** O domínio ainda não aponta para a VPS, ou o certificado não saiu. Veja `journalctl -u caddy -n 50`.
- **O painel responde "sem senha".** Rode a troca de senha (tabela acima).
- **Fiz push e nada mudou.** Veja o `deploy.log`. As causas de sempre: teste falhando, chave de deploy sem acesso ao repositório, ou o commit já foi marcado como falho (envie um commit novo).
- **Os testes passam no meu computador e falham na VPS.** Dois testes só rodam no Linux. Leia `/var/lib/controle-deploy/teste.log`.
- **Mudei de domínio.** Edite `PUBLIC_HOST` em `/etc/systemd/system/controle-dtc.service` e o domínio em `/etc/caddy/Caddyfile` (ou rode de novo `deploy/instalar-vps.sh novo-dominio.com`), depois `systemctl daemon-reload && systemctl restart controle-dtc && systemctl reload caddy`. Os endereços de webhook e do conector mudam junto: atualize nas plataformas.
