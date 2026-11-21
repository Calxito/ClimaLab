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

set /p SSH_USER="Usuario do servidor (Enter = server_de_cria): "
if "%SSH_USER%"=="" set SSH_USER=server_de_cria
set /p SERVER_IP="IP do servidor (Enter = 192.168.1.120): "
if "%SERVER_IP%"=="" set SERVER_IP=192.168.1.120
set /p DEST_DIR="Pasta do ClimaLab no servidor (Enter = ~/climalab): "
if "%DEST_DIR%"=="" set DEST_DIR=~/climalab

echo.
echo [1/2] Enviando a lista (a senha do servidor sera pedida)...
scp "%ARQ%" %SSH_USER%@%SERVER_IP%:.cadastro_climalab.txt
if errorlevel 1 goto erro

echo [2/2] Cadastrando (a senha pode ser pedida de novo: SSH e sudo)...
ssh -t %SSH_USER%@%SERVER_IP% "chmod 600 ~/.cadastro_climalab.txt; cd %DEST_DIR% && sudo docker compose exec -T climalab node setup.js --importar < ~/.cadastro_climalab.txt; R=$?; rm -f ~/.cadastro_climalab.txt; exit $R"
set R=%errorlevel%
if "%R%"=="2" goto parcial
if not "%R%"=="0" goto erro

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
