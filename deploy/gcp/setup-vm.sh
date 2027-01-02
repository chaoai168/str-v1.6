#!/usr/bin/env bash
set -euo pipefail

# STR V1.5 — Google Cloud Always Free (e2-micro, Ubuntu 24.04 LTS) Bootstrap Script
# Safe to re-run (idempotent). Configures 2GB swap, Node 24, Gemini CLI, cloudflared, rclone, systemd.

APP_DIR="/opt/str-v1.5"
CFG_DIR="/etc/str-v1.5"
REPO_URL="${STR_REPO_URL:-https://github.com/chaoai168/str-v1.5.git}"
APP_USER="${SUDO_USER:-$USER}"

echo "==> 1. Configuring 2 GB swap (protects 1 GB e2-micro RAM)..."
if ! swapon --show | grep -q '/swapfile'; then
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
  echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-str-swap.conf >/dev/null
  sudo sysctl -p /etc/sysctl.d/99-str-swap.conf >/dev/null
fi

echo "==> 2. Installing base packages, Node.js 24 LTS, cloudflared, and rclone..."
sudo apt-get update -y
sudo apt-get install -y curl git ca-certificates gnupg sqlite3 rclone

if ! command -v node >/dev/null 2>&1 || [[ "$(node -v)" != v24* ]]; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

if ! command -v gemini >/dev/null 2>&1; then
  sudo npm install -g @google/gemini-cli
fi

if ! command -v cloudflared >/dev/null 2>&1; then
  curl -fsSL https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb -o /tmp/cloudflared.deb
  sudo dpkg -i /tmp/cloudflared.deb
  rm -f /tmp/cloudflared.deb
fi

echo "==> 3. Preparing app directory & config..."
sudo mkdir -p "$APP_DIR" "$CFG_DIR" "$APP_DIR/data"
sudo chown -R "$APP_USER:$APP_USER" "$APP_DIR"
sudo chmod 700 "$CFG_DIR"

if [[ ! -d "$APP_DIR/.git" ]]; then
  echo "Clone your private repo into $APP_DIR (git clone $REPO_URL $APP_DIR) or sync from Mac first."
else
  cd "$APP_DIR"
  git pull --ff-only
  npm ci
  NODE_OPTIONS="--max-old-space-size=1024" npm run build
fi

echo "==> 4. Installing systemd services (str-v15 + str-cloudflared + daily Drive backup)..."
sudo tee /etc/systemd/system/str-v15.service >/dev/null <<EOF
[Unit]
Description=STR V1.5 Unified Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$APP_DIR
# root:root 600 — loaded by systemd before dropping privileges (never backed up to Google Drive)
EnvironmentFile=-$CFG_DIR/checkin.env
Environment=NODE_ENV=production
Environment=PORT=3140
Environment=HOSTNAME=127.0.0.1
Environment=NODE_OPTIONS=--max-old-space-size=512
ExecStart=/usr/bin/npm run start -- -H 127.0.0.1 -p 3140
Restart=always
RestartSec=3
MemoryMax=768M

[Install]
WantedBy=multi-user.target
EOF

sudo tee /etc/systemd/system/str-cloudflared.service >/dev/null <<EOF
[Unit]
Description=Cloudflare Named Tunnel (STR V1.5)
After=network-online.target str-v15.service
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=$CFG_DIR/cf-tunnel.env
ExecStart=/usr/bin/cloudflared tunnel --no-autoupdate run --token \${CLOUDFLARE_TUNNEL_TOKEN}
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

sudo tee /usr/local/bin/str-v15-backup.sh >/dev/null <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
STAMP=$(date -u +%Y%m%d-%H%M)
TMP="/tmp/str-unified-${STAMP}.sqlite"
trap 'rm -f "${TMP}" "${TMP}.gz"' EXIT
sqlite3 /opt/str-v1.5/data/str-unified.sqlite ".backup '${TMP}'"
gzip -f "${TMP}"
if rclone listremotes | grep -q '^gdrive:'; then
  rclone copy "${TMP}.gz" gdrive:STR-V15-Backups/ --transfers 1
  rclone delete gdrive:STR-V15-Backups/ --min-age 30d --drive-use-trash=false
fi
rm -f "${TMP}.gz"
EOF
sudo chmod +x /usr/local/bin/str-v15-backup.sh

sudo tee /etc/systemd/system/str-v15-backup.service >/dev/null <<EOF
[Unit]
Description=STR V1.5 Daily SQLite Backup to Google Drive
After=network-online.target

[Service]
Type=oneshot
User=$APP_USER
ExecStart=/usr/local/bin/str-v15-backup.sh
EOF

sudo tee /etc/systemd/system/str-v15-backup.timer >/dev/null <<EOF
[Unit]
Description=Run STR V1.5 Backup Daily at 19:00 UTC (04:00 JST)

[Timer]
OnCalendar=*-*-* 19:00:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable str-v15-backup.timer
sudo systemctl start str-v15-backup.timer

echo "==> Bootstrap complete! Next:"
echo "  1) Sign in to Gemini CLI once:  gemini"
echo "  2) Copy DB + secrets from Mac:  ./deploy/gcp/sync-from-mac.sh <vm-name> <zone>"
echo "  3) Start services:              sudo systemctl enable --now str-v15 str-cloudflared"
