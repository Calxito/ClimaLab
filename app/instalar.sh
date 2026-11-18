#!/usr/bin/env bash
# ============================================================
#  ClimaLab - instalação automática no Ubuntu Server
#  Uso (dentro da pasta climalab):   bash instalar.sh
# ============================================================
set -e
cd "$(dirname "$0")"
VERDE='\033[1;32m'; AMARELO='\033[1;33m'; VERMELHO='\033[1;31m'; NORMAL='\033[0m'
passo() { echo -e "\n${VERDE}==> $1${NORMAL}"; }
aviso() { echo -e "${AMARELO}[!] $1${NORMAL}"; }

echo -e "${VERDE}"
echo "  ClimaLab - instalação"
echo "  App em casa: https://192.168.1.120:4566 | Arduino: porta 4411 | Tailscale: 3030"
echo -e "${NORMAL}"
sudo -v   # pede a senha do sudo uma vez

passo "1/6 Conferindo portas 4566, 4411 e 3030"
OCUPADAS=$(sudo ss -tlnp | grep -E ':(4566|4411|3030) ' | grep -v docker-proxy || true)
if [ -n "$OCUPADAS" ] && ! sudo docker ps --format '{{.Names}}' 2>/dev/null | grep -q '^climalab'; then
  echo -e "${VERMELHO}Alguma porta já está em uso:${NORMAL}"; echo "$OCUPADAS"
  echo "Libere a porta ou troque no docker-compose.yml/Caddyfile e rode de novo."; exit 1
fi
echo "Portas livres."

passo "2/6 Docker"
if ! command -v docker >/dev/null 2>&1; then
  echo "Instalando Docker..."
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER" || true
else
  echo "Docker já instalado: $(docker --version)"
fi
sudo docker compose version >/dev/null

passo "3/6 Preparando pasta de dados"
mkdir -p dados
sudo chown 1000:1000 dados
sudo chmod 700 dados

passo "4/6 Construindo o app"
sudo docker compose build

if [ ! -f dados/segredos.json ]; then
  passo "5/6 Criando seu usuário e o token do Arduino"
  sudo docker compose run --rm climalab node setup.js
else
  passo "5/6 Usuário já configurado (para criar outro: sudo docker compose run --rm climalab node setup.js)"
fi
sudo docker compose up -d
sleep 3
sudo docker compose ps

passo "6/6 Acesso de fora (Tailscale) e firewall"
if command -v tailscale >/dev/null 2>&1; then
  STATUS=$(tailscale serve status 2>&1 || true)
  if echo "$STATUS" | grep -q "3030"; then
    echo "Tailscale já publica o ClimaLab."
  elif echo "$STATUS" | grep -qiE "https?://|proxy"; then
    aviso "O 'tailscale serve' já tem outro serviço configurado. Para não desligar esse serviço, NÃO alterei nada."
    echo "$STATUS"
    aviso "Mande essa saída para o Claude que ele te passa o comando para os dois funcionarem juntos."
  else
    sudo tailscale serve --bg 3030 || aviso "Falhou: ative 'MagicDNS' e 'HTTPS Certificates' em login.tailscale.com/admin/dns e rode: sudo tailscale serve --bg 3030"
  fi
else
  aviso "Tailscale não encontrado - acesso de fora não configurado."
fi
if sudo ufw status 2>/dev/null | grep -q "Status: active"; then
  sudo ufw allow from 192.168.1.0/24 to any port 4566 proto tcp >/dev/null
  sudo ufw allow from 192.168.1.0/24 to any port 4411 proto tcp >/dev/null
  echo "Firewall (ufw): portas 4566 e 4411 liberadas só para a rede 192.168.1.x"
fi

TOKEN=$(sudo grep -o '"tokenArduino": *"[^"]*"' dados/segredos.json | cut -d'"' -f4)
TS=$(tailscale serve status 2>/dev/null | grep -o 'https://[^ ]*' | head -1 || true)
echo -e "\n${VERDE}============================================================"
echo "  ClimaLab instalado!"
echo "  Em casa:   https://192.168.1.120:4566  (aceite o aviso do certificado)"
[ -n "$TS" ] && echo "  De fora:   $TS  (com o Tailscale ligado no celular)"
echo "  Arduino:   SERVIDOR_IP = 192.168.1.120 | porta 4411"
echo "             TOKEN_DISPOSITIVO = $TOKEN"
echo "  Logs:      sudo docker compose logs -f climalab"
echo -e "============================================================${NORMAL}"
