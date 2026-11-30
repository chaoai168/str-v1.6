#!/usr/bin/env bash
set -euo pipefail

# Run from Mac Mini to copy a hot, consistent snapshot of STR V1.5 DB + secrets to GCP VM.
# Does NOT stop or interrupt the running local V1.5 server.
# Usage: ./deploy/gcp/sync-from-mac.sh str-v15-vm us-west1-b

VM_NAME="${1:-str-v15-vm}"
ZONE="${2:-us-west1-b}"
LOCAL_DIR="/Users/greenforblue/dev/str-v1.5"
TMP_DB="/tmp/str-unified-migration-snapshot.sqlite"

echo "==> 1. Creating hot consistent SQLite snapshot (local server stays online)..."
rm -f "$TMP_DB"
node -e "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync('${LOCAL_DIR}/data/str-unified.sqlite'); db.exec(\"VACUUM INTO '${TMP_DB}'\"); db.close();"

echo "==> 2. Uploading snapshot and environment files to ${VM_NAME} (${ZONE})..."
gcloud compute ssh "$VM_NAME" --zone="$ZONE" --command="mkdir -p /opt/str-v1.5/data && sudo mkdir -p /etc/str-v1.5 && sudo chmod 700 /etc/str-v1.5"
gcloud compute scp "$TMP_DB" "${VM_NAME}:/opt/str-v1.5/data/str-unified.sqlite" --zone="$ZONE"
gcloud compute scp "${LOCAL_DIR}/.env.local" "${VM_NAME}:/opt/str-v1.5/.env.local" --zone="$ZONE"
gcloud compute scp "/Users/greenforblue/.config/str-v1.5/cf-tunnel.env" "${VM_NAME}:/tmp/cf-tunnel.env" --zone="$ZONE"

gcloud compute ssh "$VM_NAME" --zone="$ZONE" --command="sudo mv /tmp/cf-tunnel.env /etc/str-v1.5/cf-tunnel.env && sudo chmod 600 /etc/str-v1.5/cf-tunnel.env && chmod 600 /opt/str-v1.5/.env.local"
rm -f "$TMP_DB"

echo "==> Sync complete! Local Mac Mini V1.5 is still running untouched."
echo "    When ready to cut over:"
echo "    1) On GCP VM:  sudo systemctl enable --now str-v15 str-cloudflared"
echo "    2) On Mac:     launchctl bootout gui/\$(id -u)/com.str.cloudflared  (stops local tunnel; local V1.5 stays as fallback)"
