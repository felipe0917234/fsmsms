#!/bin/sh
# Mac/Linux: ./iniciar.sh
cd "$(dirname "$0")" || exit 1
export CONTROLE_RESTART=1
while :; do
  node --disable-warning=ExperimentalWarning server/index.js
  code=$?
  # 75 = "Reiniciar o painel" (Configuracoes): sobe de novo. Qualquer outro codigo encerra.
  [ "$code" -eq 75 ] || exit "$code"
  echo "Reiniciando o painel..."
done
