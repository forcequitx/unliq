#!/bin/sh
# Brings the server to the repository's newest main and rebuilds the services when it changed. Run by unliq-update.timer.
set -eu

cd /opt/unliq/repo
# Only a clone is updated: in a plain copy git would search the parent folders for a repository and reset that one.
if [ ! -d .git ]; then
  echo "/opt/unliq/repo is not a git clone, so it cannot be updated." >&2
  exit 1
fi
# A fetch that stalls is ended, since this run holds the lock the service checks also need.
timeout 120 git fetch --quiet origin main
if [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ]; then
  exit 0
fi
# Caddy keeps reading the Caddyfile it was started with, so it is restarted below when the file changes.
caddyfile_changed=false
git diff --quiet HEAD origin/main -- deploy/vps/Caddyfile || caddyfile_changed=true
# A hard reset, not a pull, so a rewritten main is followed too.
git reset --quiet --hard origin/main
docker compose --env-file /opt/unliq/env/app.env -f deploy/vps/docker-compose.yml up --detach --build
if [ "$caddyfile_changed" = true ]; then
  docker compose --env-file /opt/unliq/env/app.env -f deploy/vps/docker-compose.yml restart caddy
fi
docker image prune --force > /dev/null
