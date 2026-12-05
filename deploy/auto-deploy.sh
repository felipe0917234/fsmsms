#!/usr/bin/env bash
# Instalado como root fora do checkout. Mudanças neste script exigem instalação administrativa explícita.
set -euo pipefail
umask 077
APP=${APP:-/opt/controle-dtc}
STATE=${STATE:-/var/lib/controle-deploy}
BRANCH=${DEPLOY_BRANCH:-main}
PORT=${PORT:-4317}
BACKUP_SCRIPT=${BACKUP_SCRIPT:-/usr/local/lib/controle-dtc/backup-db.js}
LOCK_FILE=${LOCK_FILE:-/run/controle-dtc-deploy.lock}
LOG=$APP/data/deploy.log
export GIT_SSH_COMMAND="ssh -i $STATE/id_ed25519 -o UserKnownHostsFile=$STATE/known_hosts -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes"

as_app() { sudo -u controle env HOME="$STATE" GIT_SSH_COMMAND="$GIT_SSH_COMMAND" "$@"; }
log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" | as_app tee -a "$LOG" >/dev/null; }
healthy() { curl -fsS -m 5 "http://127.0.0.1:$PORT/healthz" 2>/dev/null | grep -Fq "\"revision\":\"$1\""; }
revision() { printf '%s\n' "$1" | as_app tee "$APP/.revision" >/dev/null; }
backup() { as_app node --disable-warning=ExperimentalWarning "$BACKUP_SCRIPT" "$APP/data/controle.db" "$1" 2>&1 | as_app tee -a "$LOG"; }
wait_healthy() { for _ in $(seq 1 45); do if healthy "$1"; then return 0; fi; sleep 2; done; return 1; }

# O lock fica sob /run, fora dos diretórios graváveis pela aplicação.
exec 9>"$LOCK_FILE"
flock -n 9 || exit 0
cd "$APP"
[ -d .git ] || exit 0
as_app git fetch -q origin "$BRANCH" 2>&1 | as_app tee "$STATE/fetch.err" >/dev/null || exit 0
NEW=$(as_app git rev-parse "origin/$BRANCH")
CUR=$(as_app git rev-parse HEAD)
[ "$NEW" = "$CUR" ] && exit 0
[ -f "$STATE/falhou-$NEW" ] && exit 0
MSG=$(as_app git log -1 --format=%s "$NEW")
log "versão nova ${NEW:0:7} (\"$MSG\"); no ar: ${CUR:0:7}. Rodando os testes…"

TEST_DIR=$(as_app mktemp -d "$STATE/teste.XXXXXX")
cleanup() { as_app git worktree remove --force "$TEST_DIR" >/dev/null 2>&1 || as_app rmdir "$TEST_DIR" 2>/dev/null || true; }
trap cleanup EXIT
as_app git worktree prune
if ! as_app git worktree add -q --detach "$TEST_DIR" "$NEW" 2>&1 | as_app tee -a "$LOG" >/dev/null; then
  log 'ERRO: não consegui preparar os testes. Nada mudou no ar.'; exit 1
fi
if ! (cd "$TEST_DIR" && as_app timeout 900 node --disable-warning=ExperimentalWarning --test test/*.test.js 2>&1 | as_app tee "$STATE/teste.log" >/dev/null); then
  log "TESTES FALHARAM em ${NEW:0:7}: nada mudou no ar."
  as_app grep -E '^not ok|^# (tests|pass|fail)' "$STATE/teste.log" | head -25 | as_app tee -a "$LOG" >/dev/null || true
  as_app touch "$STATE/falhou-$NEW"; exit 1
fi
log "testes ok: $(as_app grep -E '^# (pass|fail)' "$STATE/teste.log" | tr '\n' ' ')"

BK="$APP/data/backups/antes-deploy-${NEW:0:7}-$(date -u +%Y%m%dT%H%M%S)-$$.db"
if ! backup "$BK"; then
  log 'BACKUP FALHOU: deploy cancelado; código e serviço mantidos. Tentarei na próxima execução.'
  exit 1
fi
log 'backup consistente e íntegro; iniciando troca do código.'

rollback() {
  trap - ERR
  set +e
  log "A atualização ${NEW:0:7} falhou; voltando ao código ${CUR:0:7}."
  if as_app git reset -q --hard "$CUR" && revision "$CUR" && systemctl restart controle-dtc && wait_healthy "$CUR"; then
    log "ROLLBACK OK: ${CUR:0:7}; banco atual preservado."
  else
    # Nunca substitui automaticamente o banco: isso apagaria vendas recebidas após o snapshot.
    log "ROLLBACK NÃO CONFIRMADO. Recuperação administrativa necessária; backup verificado: $BK. Banco atual preservado."
  fi
  as_app touch "$STATE/falhou-$NEW"
  exit 1
}
trap rollback ERR
as_app git reset -q --hard "$NEW"
revision "$NEW"
systemctl restart controle-dtc
wait_healthy "$NEW"
trap - ERR
log "NO AR: ${NEW:0:7} — $MSG"

# Não instala scripts ou unidades como root a partir do diretório gravável pelo processo web.
as_app find "$APP/data/backups" -maxdepth 1 -type f -name 'antes-deploy-*.db' -mtime +7 -delete
as_app find "$STATE" -maxdepth 1 -type f -name 'falhou-*' -mtime +30 -delete
