#!/bin/bash
# Starts a clean local n8n with the real workflow files. Usage: n8n.sh <work folder> <n8n port> <core port>
set -e
W=$1; P=$2; C=$3; D=$(cd "$(dirname "$0")/.." && pwd); mkdir -p "$W"
export N8N_USER_FOLDER=$W N8N_PORT=$P N8N_LISTEN_ADDRESS=127.0.0.1 N8N_ENCRYPTION_KEY=test-encryption-key-0123456789 N8N_DIAGNOSTICS_ENABLED=false N8N_VERSION_NOTIFICATIONS_ENABLED=false N8N_TEMPLATES_ENABLED=false N8N_PERSONALIZATION_ENABLED=false N8N_RUNNERS_BROKER_PORT=$((P+1)) DB_SQLITE_POOL_SIZE=4 N8N_LOG_LEVEL=${LOG:-warn} WEBHOOK_URL=http://127.0.0.1:$P/
CORE_URL=http://127.0.0.1:$C node "$D/n8n/build.mjs" "$W/wf"
echo '[{"id":"hayahCoreCred001","name":"HAYAH Core","type":"httpHeaderAuth","data":{"name":"Authorization","value":"Bearer test-internal-token-1234567890-abcdef"}}]' > "$W/cred.json"
n8n import:credentials --input="$W/cred.json"; rm "$W/cred.json"
n8n import:workflow --separate --input="$W/wf"
for i in 14 3 4 5 6 7 8 9 10 11 12 2 1 13; do n8n publish:workflow --id=hayahWf$(printf %09d $i) || exit 1; done
exec n8n start
