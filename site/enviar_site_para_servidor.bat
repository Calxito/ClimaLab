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

rem ---- Le as configuracoes privadas do arquivo .env (usuario, IP, pasta).
rem      O .env NAO vai para o GitHub. Modelo: app\.env.exemplo
set "ARQ_ENV=%~dp0..\app\.env"
set "PADRAO_SSH_USER="
set "PADRAO_SERVER_IP="
set "PADRAO_DEST_DIR="
if exist "%ARQ_ENV%" (
  for /f "usebackq eol=# tokens=1,* delims==" %%a in ("%ARQ_ENV%") do set "PADRAO_%%a=%%b"
) else (
  echo  [AVISO] Nao achei o arquivo app\.env com suas configuracoes.
  echo          Para nao precisar digitar tudo sempre: copie app\.env.exemplo para app\.env
  echo          e preencha com seus dados.
  echo.
)

call :perguntar SSH_USER "Usuario do servidor"
call :perguntar SERVER_IP "IP do servidor"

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

rem ---- Pergunta um valor. Enter = valor do .env (se existir). Sem .env, o campo e obrigatorio.
rem      Uso: call :perguntar NOME_DA_VARIAVEL "Texto da pergunta"
:perguntar
call set "PADRAO=%%PADRAO_%~1%%"
set "TENTATIVAS=0"
:perguntar_de_novo
set /a TENTATIVAS+=1
if %TENTATIVAS% gtr 5 (
  echo.
  echo [ERRO] Campo vazio muitas vezes. Rode o .bat de novo.
  pause
  exit 1
)
set "%~1="
if defined PADRAO (
  set /p "%~1=%~2 (Enter = %PADRAO%): "
) else (
  set /p "%~1=%~2: "
)
if not defined %~1 if defined PADRAO call set "%~1=%%PADRAO%%"
if not defined %~1 (
  echo   Preencha este campo.
  goto perguntar_de_novo
)
exit /b 0
