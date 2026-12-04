#!/usr/bin/env bash
# ============================================================
#  ClimaLab - guardar o token da Cloudflare Tunnel e ligar o site
#  Uso (no servidor, dentro de ~/climalab-site):   bash configurar_tunnel.sh
#  O token NÃO aparece na tela e fica só no arquivo .env (só o dono lê).
# ============================================================
set -e
cd "$(dirname "$0")"

echo
echo "Cole o TOKEN do túnel (o texto longo que começa com eyJ...)."
echo "Ele não aparece enquanto você cola. Depois aperte Enter."
read -r -s -p "Token: " TOKEN
echo
# Aceita o comando inteiro copiado do painel ("... --token eyJ...") e fica só com o token
TOKEN="${TOKEN##* }"
if [ ${#TOKEN} -lt 50 ]; then
  echo "Esse token parece curto demais. Copie de novo no painel da Cloudflare e rode outra vez."
  exit 1
fi

umask 077
printf 'TUNNEL_TOKEN=%s\n' "$TOKEN" > .env
chmod 600 .env
unset TOKEN

sudo docker compose up -d
sleep 5
sudo docker compose ps
echo
echo "Últimas linhas do túnel (procure por 'Registered tunnel connection'):"
sudo docker compose logs --tail 15 tunnel
