@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ========================================================
echo   ClimaLab - Enviar atualizacao para o servidor
echo ========================================================
echo.
echo  A pasta "dados" do servidor (leituras e senhas) NAO e alterada.
echo.

set /p SSH_USER="Usuario do servidor (Enter = server_de_cria): "
if "%SSH_USER%"=="" set SSH_USER=server_de_cria
set /p SERVER_IP="IP do servidor (Enter = 192.168.1.120): "
if "%SERVER_IP%"=="" set SERVER_IP=192.168.1.120
set /p DEST_DIR="Pasta do ClimaLab no servidor (Enter = ~/climalab): "
if "%DEST_DIR%"=="" set DEST_DIR=~/climalab

echo.
echo [1/3] Compactando os arquivos do app...
if exist "%TEMP%\climalab-envio.tgz" del "%TEMP%\climalab-envio.tgz"
tar -czf "%TEMP%\climalab-envio.tgz" server.js setup.js Dockerfile docker-compose.yml Caddyfile .dockerignore climalab.service instalar.sh LEIAME.md public arduino
if errorlevel 1 goto erro

echo [2/3] Enviando para o servidor (a senha sera pedida - digite e aperte Enter)...
scp "%TEMP%\climalab-envio.tgz" %SSH_USER%@%SERVER_IP%:/tmp/climalab-envio.tgz
if errorlevel 1 goto erro

echo [3/3] Descompactando e reiniciando o ClimaLab no servidor...
echo        (a senha pode ser pedida de novo: uma vez para o SSH e outra para o sudo)
ssh -t %SSH_USER%@%SERVER_IP% "cd %DEST_DIR% && tar -xzf /tmp/climalab-envio.tgz && rm -f /tmp/climalab-envio.tgz && sudo docker compose up -d --build && sudo docker compose ps"
if errorlevel 1 goto erro
del "%TEMP%\climalab-envio.tgz"

echo.
echo ========================================================
echo   Pronto! Abra no navegador:  https://%SERVER_IP%:4566
echo   Entre de novo e aceite os Termos (so na primeira vez).
echo ========================================================
pause
exit /b 0

:erro
echo.
echo [ERRO] Algo deu errado. Leia a mensagem acima.
echo  - "No such file or directory": a pasta do ClimaLab no servidor tem outro nome.
echo    Descubra com:  ssh %SSH_USER%@%SERVER_IP% "ls ~"
pause
exit /b 1
