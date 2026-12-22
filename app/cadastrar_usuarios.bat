@echo off
chcp 65001 >nul
cd /d "%~dp0"
set ARQ=usuarios_para_cadastrar.txt
echo ========================================================
echo   ClimaLab - Cadastrar usuarios da lista
echo ========================================================
echo.
if not exist "%ARQ%" call :modelo & echo Criei o arquivo %ARQ%. Preencha com email;senha e rode de novo. & start notepad "%ARQ%" & pause & exit /b 0
findstr /r /v /c:"^#" /c:"^ *$" "%ARQ%" >nul
if errorlevel 1 echo O arquivo %ARQ% esta vazio. Escreva  email;senha  (uma pessoa por linha) e rode de novo. & start notepad "%ARQ%" & pause & exit /b 0

echo Pessoas que serao cadastradas:
findstr /r /v /c:"^#" /c:"^ *$" "%ARQ%" > "%TEMP%\cad.tmp"
for /f "usebackq tokens=1 delims=;" %%e in ("%TEMP%\cad.tmp") do echo    %%e
del "%TEMP%\cad.tmp"
echo.
echo  IMPORTANTE: o servidor precisa estar com a versao nova do app
echo  (rode antes o enviar_para_servidor.bat, se ainda nao rodou).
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

echo.
echo [1/2] Enviando a lista (a senha do servidor sera pedida)...
set "ENVIOU="
scp "%ARQ%" %SSH_USER%@%SERVER_IP%:.cadastro_climalab.txt
if errorlevel 1 goto erro
set "ENVIOU=1"

echo [2/2] Cadastrando (a senha pode ser pedida de novo: SSH e sudo)...
ssh -t %SSH_USER%@%SERVER_IP% "chmod 600 ~/.cadastro_climalab.txt; cd %DEST_DIR% && sudo docker compose exec -T climalab node setup.js --importar < ~/.cadastro_climalab.txt; R=$?; rm -f ~/.cadastro_climalab.txt; exit $R"
set R=%errorlevel%
if "%R%"=="2" goto parcial
if not "%R%"=="0" goto erro
set "ENVIOU="

call :modelo
echo.
echo ========================================================
echo   Pronto! As senhas foram APAGADAS deste computador
echo   (o arquivo %ARQ% voltou ao modelo vazio).
echo   Mande para cada pessoa: o e-mail dela e a senha.
echo   Ela entra com o E-MAIL e deve trocar a senha em Ajustes.
echo ========================================================
pause
exit /b 0

:parcial
echo.
echo  Algumas linhas tinham problema (veja acima). As outras foram cadastradas.
echo  Corrija as linhas com problema no %ARQ% e rode de novo
echo  (quem ja foi cadastrado e ignorado na proxima vez).
echo  Lembre de nao deixar senhas esquecidas nesse arquivo.
start notepad "%ARQ%"
pause
exit /b 2

:erro
echo.
echo [ERRO] Nada foi cadastrado ou algo deu errado. Leia a mensagem acima.
if defined ENVIOU (
  echo.
  echo  A lista com as senhas ficou no servidor. Vou tentar apaga-la agora
  echo  ^(digite a senha do servidor mais uma vez^)...
  ssh %SSH_USER%@%SERVER_IP% "rm -f ~/.cadastro_climalab.txt" && echo  Lista apagada do servidor.
  if errorlevel 1 echo  NAO consegui apagar. No servidor rode:  rm -f ~/.cadastro_climalab.txt
)
echo  - "No such file or directory": a pasta do ClimaLab no servidor tem outro nome.
echo  - "service ... is not running": o app esta parado; rode o enviar_para_servidor.bat.
echo  - "unknown"/"Uso:": o servidor esta com a versao antiga; rode o enviar_para_servidor.bat.
pause
exit /b 1

:modelo
> "%ARQ%" (
echo # ==== CADASTRO DE USUARIOS - ClimaLab ====
echo # Escreva UMA pessoa por linha, assim:   email;senha
echo # Exemplo ^(linhas que comecam com # sao ignoradas^):
echo #   maria.silva@gmail.com;SenhaDaMaria123
echo #
echo # - Senha: no minimo 8 caracteres.
echo # - A pessoa entra no app com o E-MAIL e essa senha.
echo #   Peca para ela trocar a senha depois, em Ajustes.
echo # - Quem ja tem conta e ignorado ^(nada muda para essa pessoa^).
echo # - Depois de salvar, de dois cliques em cadastrar_usuarios.bat.
echo #   Por seguranca, o .bat APAGA as senhas deste arquivo quando termina.
echo #
echo # Escreva abaixo desta linha:
)
exit /b 0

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
