#!/usr/bin/env bash
set -euo pipefail
umask 077
APP=${APP:-/opt/controle-dtc}
BACKUP_SCRIPT=${BACKUP_SCRIPT:-/usr/local/lib/controle-dtc/backup-db.js}
cd "$APP"
BACKUP="$APP/data/backups/diario-$(date -u +%F-%H%M%S)-$$.db"
sudo -u controle node --disable-warning=ExperimentalWarning "$BACKUP_SCRIPT" "$APP/data/controle.db" "$BACKUP"
# Só remove cópias antigas depois de concluir e validar a nova.
sudo -u controle find "$APP/data/backups" -maxdepth 1 -type f -name 'diario-*.db' -mtime +14 -delete
