# ClimaLab — instalação no servidor caseiro (Linux)

## Como as peças conversam

```
                         REDE DE CASA (Wi-Fi)
 ┌───────────────────────────┐                ┌──────────────────────────────────────────┐
 │ ESTAÇÃO                   │  HTTP + TOKEN  │ SERVIDOR LINUX (Docker)                  │
 │ 3x DHT22 (base/meio/topo) │ ─────────────► │  porta 4411 ─► [climalab] Node.js        │
 │ Arduino UNO + ESP-01      │ ◄───────────── │                 │  ├─ guarda leituras    │
 │ microSD + RTC (backup)    │  período (s)   │                 │  ├─ envia alertas ─────┼──► ntfy (push no celular)
 └───────────────────────────┘                │  porta 4566 ─► [Caddy] HTTPS ─► app      │
                                              └───────────────▲──────────────────────────┘
                                                              │ HTTPS + login
                                                    celular / computador (navegador)
```

Proteções de segurança:
- **Login com senha.** A senha fica guardada só como hash scrypt. Depois de 5 erros, o login é bloqueado por 15 min.
- **Cookie de sessão** com HttpOnly, SameSite=Strict e Secure, válido por 7 dias.
- **Proteção contra pedidos de outros sites (CSRF).** O servidor também valida todos os valores recebidos.
- **Cabeçalhos de segurança:** CSP, X-Frame-Options e nosniff.
- **O Arduino usa uma porta separada (4411)** e um **token secreto**. Essa porta só aceita o envio de leituras.
- **O app não fica exposto.** Só o Caddy (porta 4566) e o Tailscale acessam, por HTTPS.
- **O container roda sem root**, com sistema de arquivos somente-leitura e sem privilégios extras.

---

## Passo a passo

### 1. Instalar o Docker no servidor (Ubuntu Server/Debian)
```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER      # depois saia e entre de novo no SSH
docker --version && docker compose version
```

### 2. Copiar o projeto para o servidor
No seu PC (PowerShell), dentro da pasta onde está o `climalab.zip`:
```powershell
scp climalab.zip USUARIO@IP_DO_SERVIDOR:~
```
No servidor:
```bash
sudo apt install -y unzip
unzip climalab.zip && cd climalab
```

### 3. Descobrir o IP do servidor e fixá-lo
```bash
hostname -I
```
Reserve esse IP no roteador (DHCP estático / "reserva de IP"). Assim ele não muda e o Arduino sempre acha o servidor.

### 4. Criar usuário, senha e token do Arduino
```bash
mkdir -p dados && sudo chown 1000:1000 dados
docker compose build
docker compose run --rm climalab node setup.js
```
Anote o **TOKEN** que aparecer. Ele vai no código do Arduino.
Para criar mais usuários, rode o mesmo comando de novo. Para trocar o token: `... node setup.js --novo-token`.

### 5. Subir
Portas usadas pelo ClimaLab (escolhidas para não conflitar com outros serviços):
| Porta | Para quê |
|---|---|
| 4566 | App com HTTPS na rede de casa → https://192.168.1.120:4566 |
| 4411 | Arduino envia as leituras (só rede local) |
| 3030 | App interno, só dentro do servidor (usado pelo Tailscale) |

Confira se estão livres (não deve aparecer nada):
```bash
sudo ss -tlnp | grep -E ':(4566|4411|3030) '
```
Se alguma estiver ocupada, troque o número no `docker-compose.yml` (e no `Caddyfile`, no caso da 4566).
```bash
docker compose up -d
docker compose logs -f climalab      # Ctrl+C para sair dos logs
```
Abra no navegador: **https://192.168.1.120:4566**

### 6. Aviso de certificado (só na opção A, rede local)
O Caddy cria um certificado próprio, e o navegador mostra "conexão não particular". Você tem duas saídas:
- clicar em *Avançado → Continuar* (a conexão continua criptografada), ou
- instalar o certificado raiz do Caddy no PC e no celular para o aviso sumir:
  ```bash
  docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./climalab-raiz.crt
  ```
  Copie esse arquivo para o aparelho e instale como "Autoridade certificadora confiável".

### 7. Firewall (recomendado)
```bash
sudo ufw allow OpenSSH
sudo ufw allow from 192.168.1.0/24 to any port 4566 proto tcp   # app, só da rede local
sudo ufw allow from 192.168.1.0/24 to any port 4411 proto tcp   # Arduino, só da rede local
sudo ufw enable
```
⚠️ O Docker publica portas por fora do ufw. Por isso, **nunca** redirecione a porta 4411 no roteador.

### 8. Arduino
1. Abra `arduino/climalab/climalab.ino` na IDE do Arduino.
2. Instale as bibliotecas **DHT sensor library** e **RTClib** (Adafruit).
3. Preencha `WIFI_SSID`, `WIFI_SENHA`, `SERVIDOR_IP` (do passo 3) e `TOKEN_DISPOSITIVO` (do passo 4).
4. Grave na placa e abra o Monitor Serial (9600). Deve aparecer `[SERVIDOR] OK`.

O backup fica no cartão, no arquivo `CLIMALAB.CSV`, que abre no Excel.

### 9. Push no celular
1. Instale o app **ntfy** e assine um tópico com nome difícil, por exemplo `climalab-gabriel-8472xk`.
2. No ClimaLab, vá em **Alertas**, coloque o mesmo tópico, toque em **Salvar** e depois em **Testar push**.

---

## Acessar de fora de casa (Tailscale — recomendado)
O Tailscale cria uma rede privada criptografada entre os seus aparelhos. Não precisa abrir porta no roteador, e só os aparelhos da sua conta conseguem chegar ao servidor.

1. Crie uma conta grátis em https://tailscale.com
2. No servidor:
   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up            # abre um link: entre com a sua conta
   ```
3. No painel do Tailscale (https://login.tailscale.com/admin/dns), ative **MagicDNS** e **HTTPS Certificates**.
4. Publique o app com HTTPS válido (sem aviso de certificado):
   ```bash
   sudo tailscale serve --bg 3030
   tailscale serve status       # mostra o endereço, ex.: https://servidor.tailXXXX.ts.net
   ```
5. No celular, instale o app **Tailscale**, entre com a mesma conta e abra o endereço do passo 4 no navegador, seja no 4G ou em qualquer Wi-Fi.

O Arduino continua enviando pela rede de casa (porta 4411). Ele não precisa do Tailscale.

## Acessar de fora com domínio próprio (alternativa)
Exige um domínio e abrir portas no roteador. Com o Tailscale isso não é necessário.

## Comandos úteis
| Ação | Comando |
|---|---|
| Ver logs | `docker compose logs -f climalab` |
| Reiniciar | `docker compose restart` |
| Atualizar após mudar arquivos | `docker compose up -d --build` |
| Parar | `docker compose down` |
| Backup dos dados | `tar czf climalab-backup.tgz dados` |

## Testar sem o Arduino
Simula uma leitura (troque IP e TOKEN):
```bash
curl "http://192.168.1.120:4411/api/leitura?k=TOKEN&t1=30.1&u1=41&t2=30.4&u2=40&t3=30.9&u3=38&sd=1"
```
A resposta é o período em segundos, por exemplo `60`.

## Sem Docker (alternativa)
Instale o Node.js 18+ e o Caddy (`apt`). Copie a pasta para `/opt/climalab`, crie o usuário de sistema `climalab`, rode `node setup.js` e use o `climalab.service` (systemd). No Caddyfile, troque `climalab:3000` por `127.0.0.1:3000`, e use `tailscale serve --bg 3000`.

## Abrir sem servidor (apresentação)
Dois cliques em `public/index.html` abrem o app em **modo demonstração**, com dados simulados.

---

## Instalar como app (celular e PC)
O ClimaLab é um **PWA**: o próprio navegador o instala como aplicativo, sem loja.
- **Android e PC (Chrome/Edge):** botão **Instalar**, no topo do app ou em **Ajustes → Baixar / instalar**.
- **iPhone:** Safari → Compartilhar → **Adicionar à Tela de Início**.
- A aba de instalação tem um **QR Code** com o endereço, para abrir no celular a partir do PC.

⚠️ O navegador só instala apps com um **certificado HTTPS confiável**:
- pelo endereço do **Tailscale** (`https://....ts.net`) funciona direto;
- pelo IP da rede de casa (`https://192.168.1.120:4566`) só funciona depois de instalar o certificado raiz do Caddy no aparelho (passo 6).

No PC, a tela se ajusta sozinha: menu lateral e conteúdo em duas colunas. No celular, o menu fica embaixo.

## Usuários e "Esqueci minha senha"
- **Administrador:** quem é criado no servidor com `setup.js`. As contas que já existiam antes desta versão também viram administradoras.
- No app, o administrador vê **Ajustes → Usuários**: cria contas (usuário, e-mail e senha inicial), troca e-mails e remove contas. Quem é criado por ali é usuário comum e não vê esse painel.
- **Esqueci minha senha:** na tela de login, a pessoa digita o usuário ou o e-mail. O app manda um **código de 8 letras**, válido por 30 minutos, para o e-mail cadastrado, e ela cria uma senha nova. Limites contra abuso: 3 e-mails por conta por hora, 5 tentativas por código e 10 pedidos por IP por hora.

### Configurar o envio de e-mails (Gmail), uma vez só
1. Na conta Google que vai **enviar** os e-mails (pode ser uma conta nova, só para o app), ative a **verificação em 2 etapas**: https://myaccount.google.com/security
2. Crie uma **senha de app**: https://myaccount.google.com/apppasswords (ela tem 16 letras e **não** é a senha normal do Gmail).
3. No servidor, dentro da pasta do ClimaLab:
   ```bash
   sudo docker compose run --rm climalab node setup.js --email
   ```
   Digite o Gmail e a senha de app (ela não aparece enquanto você digita). Fica salva só em `dados/email.json`, com acesso restrito.
4. No app: **Ajustes → Usuários**, cadastre o **seu** e-mail (botão "E-mail" na sua linha) e toque em **Enviar e-mail de teste para mim**.

### Cadastrar várias pessoas de uma vez (lista no PC)
1. Abra `usuarios_para_cadastrar.txt` e escreva uma pessoa por linha: `email;senha` (senha com no mínimo 8 caracteres).
2. Dê dois cliques em `cadastrar_usuarios.bat`. Ele envia a lista ao servidor, cadastra todo mundo como usuário comum, apaga a cópia do servidor e **limpa as senhas do arquivo no PC**.
3. A pessoa entra com o **e-mail** e a senha (o login aceita e-mail ou usuário). Peça para ela trocar a senha em Ajustes.

Quem já tem conta é ignorado. O servidor precisa estar com esta versão (rode antes o `enviar_para_servidor.bat`). No servidor, o comando equivalente é `sudo docker compose exec -T climalab node setup.js --importar < lista.txt`.

## Termos de Uso, Privacidade e Cookies (LGPD)
- No primeiro acesso, cada usuário aceita os **Termos de Uso** e a **Política de Privacidade**. O aceite fica registrado, com data, em `dados/aceites.json`.
- **Preencha seus dados** de responsável no início de `public/app.js` (constante `RESPONSAVEL`). A LGPD exige nome e contato de quem cuida dos dados.
- Para mudar os textos: edite os `<template>` no final de `public/index.html` e troque a data em `VERSAO_TERMOS`, **no `server.js` e no `app.js`**. Todos aceitam de novo no próximo acesso.
- Em **Ajustes**, o usuário tem os direitos da LGPD: **Baixar meus dados**, **Exportar leituras (CSV)**, **Trocar senha** e **Excluir minha conta**.
- O app usa só o cookie essencial de login. O aviso de cookies é informativo.
- A fonte agora fica dentro do app (`public/fonts`), sem Google Fonts. Assim nenhum dado de quem acessa vai para terceiros.
