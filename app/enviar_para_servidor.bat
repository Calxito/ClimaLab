@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ========================================================
echo   ClimaLab - Enviar atualizacao para o servidor
echo ========================================================
echo.
echo  A pasta "dados" do servidor (leituras e senhas) NAO e alterada.
echo.

rem ---- Le as configuracoes privadas do arquivo .env (usuario, IP, pasta).
rem      O .env NAO vai para o GitHub. Modelo: app\.env.exemplo
set "ARQ_ENV=%~dp0.env"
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
call :perguntar DEST_DIR "Pasta do ClimaLab no servidor"

rem O .env vai junto: o docker compose do servidor precisa dele (SERVER_IP, Tailscale)
set "LEVAR_ENV="
if exist ".env" set "LEVAR_ENV=.env"
if not defined LEVAR_ENV echo  [AVISO] Sem app\.env: o servidor vai usar o .env que ja estiver la.

echo.
echo [1/3] Compactando os arquivos do app...
rem NAO vao: senhas do Wi-Fi (credenciais.h), programas compilados (build, .bin, .elf, .map)
rem e a lista de cadastro com senhas. O servidor nao precisa de nada disso.
if exist "%TEMP%\climalab-envio.tgz" del "%TEMP%\climalab-envio.tgz"
tar -czf "%TEMP%\climalab-envio.tgz" --exclude=credenciais.h --exclude=build --exclude=*.bin --exclude=*.elf --exclude=*.map --exclude=*.hex --exclude=usuarios_para_cadastrar.txt server.js setup.js Dockerfile docker-compose.yml Caddyfile .dockerignore .env.exemplo climalab.service instalar.sh LEIAME.md public arduino %LEVAR_ENV%
if errorlevel 1 goto erro

echo [2/3] Enviando para o servidor (a senha sera pedida - digite e aperte Enter)...
scp "%TEMP%\climalab-envio.tgz" %SSH_USER%@%SERVER_IP%:.climalab-envio.tgz
if errorlevel 1 goto erro

echo [3/3] Descompactando e reiniciando o ClimaLab no servidor...
echo        (a senha pode ser pedida de novo: uma vez para o SSH e outra para o sudo)
ssh -t %SSH_USER%@%SERVER_IP% "chmod 600 ~/.climalab-envio.tgz; cd %DEST_DIR% && tar -xzf ~/.climalab-envio.tgz; R=$?; rm -f ~/.climalab-envio.tgz; [ $R -eq 0 ] || exit $R; if [ -f .env ]; then chmod 600 .env; fi; sudo docker compose up -d --build && sudo docker compose ps"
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
if exist "%TEMP%\climalab-envio.tgz" del "%TEMP%\climalab-envio.tgz"
echo.
echo [ERRO] Algo deu errado. Leia a mensagem acima.
echo  - "No such file or directory": a pasta do ClimaLab no servidor tem outro nome.
echo    Descubra com:  ssh %SSH_USER%@%SERVER_IP% "ls ~"
echo  - "defina SERVER_IP no .env": crie o app\.env (copie o app\.env.exemplo) e envie de novo.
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
