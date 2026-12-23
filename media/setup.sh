#!/usr/bin/env bash
# Switches the media studio on, or updates its n8n workflows. Run on the server: sudo /opt/hayah/media/setup.sh
# Safe to run again: existing keys and data are kept.   Switch it off: sudo /opt/hayah/media/setup.sh --off
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "No .env here. Install HAYAH first (deploy/install.sh)."; exit 1; }
COMPOSE="docker compose -f docker-compose.yml ${HAYAH_COMPOSE_EXTRA--f deploy/docker-compose.server.yml}"
value() { grep "^$1=" .env | tail -1 | cut -d= -f2-; }
put() { umask 077; { grep -v "^$1=" .env || true; echo "$1=$2"; } > .env.new; cat .env.new > .env; rm .env.new; }   # keeps the file's owner and rights
fresh() { [ -n "$(value "$1")" ] || put "$1" "$(openssl rand -hex 32)"; }

if [ "${1:-}" = "--off" ]; then
  $COMPOSE --profile media stop media-n8n media
  put COMPOSE_PROFILES ""; put HAYAH_MEDIA_URL ""
  $COMPOSE up -d api worker
  echo "The media studio is off. Its data is kept."; exit 0
fi

mb=$(awk '/^MemTotal/{print int($2/1024)}' /proc/meminfo)
if [ "$mb" -lt 3500 ] && [ "${1:-}" != "--small-server" ]; then
  echo "This server has $mb MB of memory. Editing one full-size video needs about 1,900 MB besides the rest of HAYAH,"
  echo "so 4 GB is the minimum. Nothing was changed."; exit 1
fi
cp -p .env ".env.before-media-$(date +%Y%m%d%H%M%S)"
for k in HAYAH_MEDIA_TOKEN HAYAH_MEDIA_MASTER_KEY HAYAH_MEDIA_N8N_KEY; do fresh $k; done
put HAYAH_MEDIA_URL http://media:8080
[ -n "$(value HAYAH_MEDIA_PUBLIC_URL)" ] || put HAYAH_MEDIA_PUBLIC_URL "https://$(value HAYAH_DOMAIN)"
put COMPOSE_PROFILES media

$COMPOSE up -d --build --wait --wait-timeout 600 api worker web media
$COMPOSE stop media-n8n 2>/dev/null || true
N8N="$COMPOSE run --rm --no-deps -T --entrypoint sh media-n8n -c"
# The credential reaches n8n through standard input, so it is never written to a file on the server or into a workflow.
printf '[{"id":"hayahCoreCred001","name":"HAYAH Core","type":"httpHeaderAuth","data":{"name":"Authorization","value":"Bearer %s"}}]' "$(value HAYAH_MEDIA_TOKEN)" \
  | $N8N 'umask 077; cat > /tmp/c.json; n8n import:credentials --input=/tmp/c.json; r=$?; rm -f /tmp/c.json; exit $r'
tar -C media/n8n -cf - workflows | $N8N 'mkdir -p /tmp/w && tar -C /tmp/w -xf - && n8n import:workflow --separate --input=/tmp/w/workflows && for i in 14 03 04 05 06 07 08 09 10 11 12 02 01 13; do n8n publish:workflow --id=hayahWf0000000$i >/dev/null || exit 1; done'
$COMPOSE up -d --wait --wait-timeout 300 media-n8n || { echo "n8n did not start. See: $COMPOSE logs --tail 50 media-n8n"; exit 1; }
echo "The media studio is on: $(value HAYAH_MEDIA_PUBLIC_URL)/media-studio"
