@echo off
if not exist "%USERPROFILE%\.ssh" mkdir "%USERPROFILE%\.ssh"
if not exist "%USERPROFILE%\.ssh\id_ed25519" ssh-keygen -t ed25519 -N "" -f "%USERPROFILE%\.ssh\id_ed25519" -C "meu-pc"
copy /Y "%USERPROFILE%\.ssh\id_ed25519.pub" "%~dp0chave-publica.txt" >nul
echo.
if exist "%~dp0chave-publica.txt" (echo Pronto! Chave criada. Pode fechar esta janela e avisar o Claude.) else (echo Algo deu errado. Tire um print desta janela e mande para o Claude.)
echo.
pause
