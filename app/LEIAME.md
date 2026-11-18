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
