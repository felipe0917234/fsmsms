@echo off
title Salvar token do GitHub
cd /d "%~dp0"
echo.
echo   Cole aqui o token do GitHub (comeca com github_pat_) e aperte Enter.
echo   Ele fica so neste computador, na pasta .chaves do painel.
echo.
set /p TOKEN=  Token: 
if "%TOKEN%"=="" (echo Nada foi colado. & pause & goto :eof)
if not exist ".chaves" mkdir ".chaves"
attrib +h ".chaves" >/dev/null 2>nul
>".chaves\github-token.txt" echo %TOKEN%
echo.
echo   Pronto! Token salvo. Pode fechar esta janela e avisar o Claude.
echo.
pause
