@echo off
title Definir senha do painel
echo Digite a senha que voce vai usar para entrar em https://painel-exemplo.com
echo (minimo 10 caracteres; o que voce digita NAO aparece na tela, e normal)
echo.
ssh -t -o BatchMode=yes root@IP_DA_SUA_VPS "cd /opt/controle-dtc && sudo -u controle env HOME=/opt/controle-dtc node --disable-warning=ExperimentalWarning scripts/definir-senha.js && systemctl restart controle-dtc && echo && echo SENHA DEFINIDA. Ja pode abrir https://painel-exemplo.com"
echo.
pause
