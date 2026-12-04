#!/usr/bin/env bash
# ============================================================
#  ClimaLab - liga o site com endereço temporário da Cloudflare e mostra o endereço
#  Uso (no servidor, dentro de ~/climalab-site):   bash site_temporario.sh
# ============================================================
set -e
cd "$(dirname "$0")"
ARQ=docker-compose.temporario.yml

# Reinicia o túnel para pegar um endereço novo e limpo
sudo docker compose -f "$ARQ" up -d --force-recreate tunnel web >/dev/null

echo "Esperando a Cloudflare criar o endereço..."
URL=""
for i in $(seq 1 30); do
  URL=$(sudo docker logs climalab-tunnel-temp 2>&1 | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1 || true)
  [ -n "$URL" ] && break
  sleep 2
done

echo
if [ -n "$URL" ]; then
  echo "========================================================"
  echo "  SITE NO AR (sem VPN):"
  echo "  $URL"
  echo "========================================================"
  echo "  Este endereço muda se o servidor reiniciar."
else
  echo "Não apareceu o endereço. Veja o erro com:"
  echo "  sudo docker logs climalab-tunnel-temp"
fi
