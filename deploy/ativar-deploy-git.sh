#!/usr/bin/env bash
# Uma vez só (como root, na VPS): liga a pasta /opt/controle-dtc ao repositório do GitHub e ativa o deploy automático.
# Pré-requisitos: chave de deploy em /var/lib/controle-deploy (id_ed25519 + known_hosts) cadastrada no repositório.
#     bash deploy/ativar-deploy-git.sh git@github.com:USUARIO/controle-dtc.git [commit-que-já-está-no-ar]
set -euo pipefail
REPO="${1:?informe o repositório, ex.: git@github.com:usuario/controle-dtc.git}"
APP=/opt/controle-dtc; STATE=/var/lib/controle-deploy
[ "$(id -u)" -eq 0 ] || { echo "Rode como root."; exit 1; }
[ -f "$STATE/id_ed25519" ] || { echo "Falta a chave de deploy em $STATE."; exit 1; }
export GIT_SSH_COMMAND="ssh -i $STATE/id_ed25519 -o UserKnownHostsFile=$STATE/known_hosts -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes"
as_app() { sudo -u controle env HOME="$STATE" GIT_SSH_COMMAND="$GIT_SSH_COMMAND" "$@"; }
command -v git >/dev/null || apt-get install -y git
cd "$APP"
if [ ! -d .git ]; then
  tar czf "/var/backups/controle-dtc-codigo-antes-git-$(date +%F-%H%M).tgz" --exclude=./data -C "$APP" .
  as_app git init -q -b main
  as_app git remote add origin "$REPO"
fi
as_app git remote set-url origin "$REPO"
as_app git fetch -q origin main
# Começa no primeiro commit (o código que já estava no ar) e deixa o deploy automático subir o resto, com testes e volta.
BASE="${2:-$(as_app git rev-list --max-parents=0 origin/main | tail -1)}"
as_app git reset -q "$BASE"            # só aponta o HEAD; os arquivos no ar continuam os mesmos
echo "$BASE" > .revision; chown controle:controle .revision
for f in controle-dtc-deploy.service controle-dtc-deploy.timer; do as_app git show "origin/main:deploy/$f" > "/etc/systemd/system/$f"; done
as_app git show "origin/main:deploy/auto-deploy.sh" > /usr/local/sbin/controle-dtc-auto-deploy; chmod 755 /usr/local/sbin/controle-dtc-auto-deploy
# Instalação administrativa explícita; o atualizador nunca se reinstala a partir do checkout.
install -d -m 755 /usr/local/lib/controle-dtc
as_app git show "origin/main:scripts/backup-db.js" > /usr/local/lib/controle-dtc/backup-db.js
chmod 644 /usr/local/lib/controle-dtc/backup-db.js
as_app git show "origin/main:deploy/backup-daily.sh" > /usr/local/sbin/controle-dtc-backup-daily
chmod 755 /usr/local/sbin/controle-dtc-backup-daily
printf '#!/bin/sh\nexec /usr/local/sbin/controle-dtc-backup-daily\n' > /etc/cron.daily/controle-dtc-backup
chmod 755 /etc/cron.daily/controle-dtc-backup
# Versões antigas gravavam os logs como root. O novo atualizador os grava como controle.
for f in "$STATE/teste.log" "$STATE/fetch.err" "$APP/data/deploy.log"; do
  as_app touch "$f" 2>/dev/null || chown controle:controle "$f"
  chown controle:controle "$f"
done
systemctl daemon-reload
systemctl enable --now controle-dtc-deploy.timer
echo "Deploy automático ativo. Repositório: $REPO · base ${BASE:0:7}. Acompanhe: tail -f $APP/data/deploy.log"
