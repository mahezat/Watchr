#!/bin/sh
# YouTube changes often, and yt-dlp keeps up with near-daily releases.
# Update on every start; if the network is down, start with what we have.
timeout 120 pip install -q -U --root-user-action=ignore --no-cache-dir \
  "yt-dlp[default]" bgutil-ytdlp-pot-provider ytmusicapi \
  || echo "Couldn't update yt-dlp, starting anyway"

cd /srv/server
exec uvicorn app.main:app --host 0.0.0.0 --port 8080
