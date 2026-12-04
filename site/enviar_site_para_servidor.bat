@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ========================================================
echo   ClimaLab - Publicar o SITE de apresentacao
echo   (Cloudflare Tunnel: aberto para todos, sem VPN)
echo ========================================================
echo.
echo  O app e os dados reais NAO mudam.
echo.

set /p SSH_USER="Usuario do servidor (Enter = server_de_cria): "
if "%SSH_USER%"=="" set SSH_USER=server_de_cria
set /p SERVER_IP="IP do servidor (Enter = 192.168.1.120): "
if "%SERVER_IP%"=="" set SERVER_IP=192.168.1.120

echo.
echo [1/3] Compactando o site...
if exist "%TEMP%\climalab-site.tgz" del "%TEMP%\climalab-site.tgz"
tar -czf "%TEMP%\climalab-site.tgz" docker-compose.yml docker-compose.temporario.yml Caddyfile configurar_tunnel.sh site_temporario.sh www
if errorlevel 1 goto erro

echo [2/3] Enviando para o servidor (a senha sera pedida - digite e aperte Enter)...
scp "%TEMP%\climalab-site.tgz" %SSH_USER%@%SERVER_IP%:/tmp/climalab-site.tgz
if errorlevel 1 goto erro

echo [3/3] Instalando (a senha pode ser pedida de novo: SSH e sudo)...
ssh -t %SSH_USER%@%SERVER_IP% "mkdir -p ~/climalab-site && cd ~/climalab-site && rm -rf www index.html qrcode-site.svg fonts icones && tar -xzf /tmp/climalab-site.tgz && rm -f /tmp/climalab-site.tgz && chmod -R a+rX www && (sudo tailscale funnel --https=10000 off >/dev/null 2>&1 || true) && if [ -f .env ]; then (sudo docker compose -f docker-compose.temporario.yml down >/dev/null 2>&1 || true) && sudo docker compose up -d && sudo docker compose ps && echo && echo 'SITE ATUALIZADO (dominio proprio).'; else echo && echo 'Sem dominio configurado: ligando o endereco TEMPORARIO da Cloudflare...' && bash site_temporario.sh; fi"
if errorlevel 1 goto erro
del "%TEMP%\climalab-site.tgz"

echo.
echo ========================================================
echo   Pronto! Abra o site pelo endereco mostrado acima
echo   (ou pelo seu dominio, se ja configurou a Cloudflare).
echo   Teste no celular so no 4G (Wi-Fi e Tailscale desligados).
echo ========================================================
pause
exit /b 0

:erro
echo.
echo [ERRO] Algo deu errado. Leia a mensagem acima.
pause
exit /b 1
