#!/usr/bin/env bash
# One-command setup for the home box. Safe to run again (it skips what's done).
#   bash install.sh
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ask() { read -r -p "$1 [y/N] " a; [[ "$a" =~ ^[Yy]$ ]]; }

[[ "$(uname -s)" == "Linux" ]] || { echo "This script is for Linux."; exit 1; }
SUDO=""; [[ $EUID -ne 0 ]] && SUDO="sudo"

# 1. Docker
if ! command -v docker >/dev/null 2>&1; then
  say "Docker isn't installed."
  if ask "Install it now with Docker's official script (get.docker.com)?"; then
    curl -fsSL https://get.docker.com | $SUDO sh
  else
    echo "Install Docker, then run this again."; exit 1
  fi
fi
DOCKER="docker"; docker info >/dev/null 2>&1 || DOCKER="$SUDO docker"

# 2. Tailscale
if ! command -v tailscale >/dev/null 2>&1; then
  say "Installing Tailscale (tailscale.com/install.sh)..."
  curl -fsSL https://tailscale.com/install.sh | $SUDO sh
fi
if ! $SUDO tailscale status >/dev/null 2>&1; then
  say "Sign this computer into Tailscale (use the same account as on your phone):"
  $SUDO tailscale up
fi

# 3. Start the server
say "Building and starting the server (first time takes a few minutes)..."
mkdir -p data
$DOCKER compose up -d --build

printf 'Waiting for it to answer'
for _ in $(seq 1 60); do
  if curl -fs http://127.0.0.1:8080/api/status >/dev/null 2>&1; then ok=1; break; fi
  printf '.'; sleep 3
done
echo
[[ "${ok:-}" == 1 ]] || { echo "It didn't start. Run: $DOCKER compose logs app"; exit 1; }

# 4. Put it on your private Tailscale network with HTTPS
say "Sharing it on your Tailscale network..."
$SUDO tailscale serve --bg 8080 || {
  echo "If Tailscale printed a link about enabling HTTPS, open it, turn HTTPS on, then run this script again."
  exit 1
}

# 5. Restart every night at 4:47 so yt-dlp stays current
LINE="47 4 * * * cd $DIR && $DOCKER compose restart app >/dev/null 2>&1"
if ! ($SUDO crontab -l 2>/dev/null | grep -qF "$DIR && "); then
  ($SUDO crontab -l 2>/dev/null; echo "$LINE") | $SUDO crontab -
  echo "Added a nightly restart to keep yt-dlp up to date."
fi

say "Done. Open this on your phone (with Tailscale on):"
$SUDO tailscale serve status | grep -Eo 'https://[^ ]+' | head -1
echo "Then Share, Add to Home Screen."
