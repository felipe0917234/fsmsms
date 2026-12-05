#!/usr/bin/env bash
# Instala o Dash DR numa VPS Ubuntu/Debian, publicado com HTTPS no seu domínio.
# Uso (como root, dentro da pasta do painel já copiada para a VPS):
#     bash deploy/instalar-vps.sh painel-exemplo.com
# Pode rodar de novo quando quiser: ele só atualiza o que precisa.
set -euo pipefail

DOMINIO="${1:-}"
[ -n "$DOMINIO" ] || { echo "Informe o domínio. Ex.: bash deploy/instalar-vps.sh painel-exemplo.com"; exit 1; }
[ "$(id -u)" -eq 0 ] || { echo "Rode como root."; exit 1; }
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$APP_DIR/server/index.js" ] || { echo "Não achei server/index.js em $APP_DIR."; exit 1; }
echo "==> Painel em $APP_DIR, domínio $DOMINIO"

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https ufw

# --- Node.js 22 (o painel precisa de 22.13 ou mais novo) ---
if ! command -v node >/dev/null || ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'; then
  echo "==> Instalando Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
echo "==> Node $(node -v)"

# --- Caddy (HTTPS automático) ---
if ! command -v caddy >/dev/null; then
  echo "==> Instalando Caddy"
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi

# --- usuário próprio, sem login, dono só da pasta do painel ---
id controle >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin controle
mkdir -p "$APP_DIR/data/backups"
chown -R controle:controle "$APP_DIR"
chmod 700 "$APP_DIR/data"

# --- serviço: liga com a VPS e volta sozinho se cair ---
cat > /etc/systemd/system/controle-dtc.service <<UNIT
[Unit]
Description=Dash DR (painel)
After=network-online.target
Wants=network-online.target

[Service]
User=controle
WorkingDirectory=$APP_DIR
Environment=HOST=127.0.0.1
Environment=PORT=4317
Environment=PUBLIC_HOST=$DOMINIO
Environment=CONTROLE_RESTART=1
ExecStart=$(command -v node) --disable-warning=ExperimentalWarning server/index.js
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full

[Install]
WantedBy=multi-user.target
UNIT

# --- Caddy: HTTPS no domínio, repassando para o painel (que só escuta dentro da própria VPS) ---
cat > /etc/caddy/Caddyfile <<CADDY
$DOMINIO {
	encode gzip
	reverse_proxy 127.0.0.1:4317
}
www.$DOMINIO {
	redir https://$DOMINIO{uri} permanent
}
CADDY

# --- firewall: só SSH e web ---
ufw allow OpenSSH >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

# --- backup diário consistente e validado (guarda 14 dias) ---
install -D -m 644 "$APP_DIR/scripts/backup-db.js" /usr/local/lib/controle-dtc/backup-db.js
install -m 755 "$APP_DIR/deploy/backup-daily.sh" /usr/local/sbin/controle-dtc-backup-daily
printf '#!/bin/sh\nexec env APP="%s" /usr/local/sbin/controle-dtc-backup-daily\n' "$APP_DIR" > /etc/cron.daily/controle-dtc-backup
chmod 755 /etc/cron.daily/controle-dtc-backup

# --- senha de acesso (obrigatória: publicado sem senha o painel não responde) ---
systemctl daemon-reload
systemctl stop controle-dtc 2>/dev/null || true
if ! sudo -u controle node --disable-warning=ExperimentalWarning -e "process.chdir('$APP_DIR');const s=require('./server/db');process.exit(s.getSecret('auth.password_hash')?0:1)"; then
  echo "==> Crie a senha de acesso do painel"
  sudo -u controle env HOME="$APP_DIR" node --disable-warning=ExperimentalWarning "$APP_DIR/scripts/definir-senha.js"
fi

systemctl enable --now controle-dtc
systemctl reload caddy || systemctl restart caddy
sleep 3
systemctl --no-pager --lines=5 status controle-dtc || true
echo
echo "Pronto: https://$DOMINIO"
echo "(o domínio precisa apontar para o IP desta VPS; o certificado HTTPS sai sozinho em 1-2 minutos)"
echo "Ver o que o painel está fazendo:  journalctl -u controle-dtc -f"
echo "Trocar a senha:  cd $APP_DIR && sudo -u controle node scripts/definir-senha.js && systemctl restart controle-dtc"
