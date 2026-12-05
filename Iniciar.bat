@echo off
setlocal
title FSFY
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto nonode

for /f "tokens=1,2 delims=." %%a in ('node -p "process.versions.node"') do (
  set NODE_MAJ=%%a
  set NODE_MIN=%%b
)
if %NODE_MAJ% LSS 22 goto oldnode
if %NODE_MAJ% EQU 22 if %NODE_MIN% LSS 13 goto oldnode

echo.
echo   Abrindo o FSFY em http://localhost:4317 ...
echo   Deixe esta janela aberta enquanto usa o painel. Para encerrar, feche a janela.
echo.
start "" /b cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:4317"
set CONTROLE_RESTART=1

:run
node --disable-warning=ExperimentalWarning server\index.js
set EXITCODE=%errorlevel%
if %EXITCODE% EQU 75 (
  echo.
  echo   Reiniciando o painel...
  echo.
  goto run
)
if %EXITCODE% EQU 2 (
  echo   O painel ja estava aberto em outra janela. Pode fechar esta.
  timeout /t 6 >nul
  goto :eof
)
echo.
echo   O painel foi encerrado.
pause
goto :eof

:nonode
echo.
echo   O Node.js nao esta instalado neste computador.
echo   O painel precisa dele (gratuito, do site oficial nodejs.org).
echo.
goto askinstall

:oldnode
echo.
echo   Seu Node.js e a versao %NODE_MAJ%.%NODE_MIN% e o painel precisa da 22.13 ou mais nova.
echo.

:askinstall
where winget >nul 2>nul
if errorlevel 1 goto manual
choice /c SN /m "  Instalar/atualizar o Node.js LTS agora pelo winget"
if errorlevel 2 goto manual
winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
echo.
echo   Pronto. Feche esta janela e abra o Iniciar.bat de novo.
pause
goto :eof

:manual
echo   Baixe e instale a versao LTS em https://nodejs.org e depois abra o Iniciar.bat de novo.
start "" https://nodejs.org/pt
pause
