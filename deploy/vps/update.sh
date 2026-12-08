#!/bin/sh
# Brings the server to the repository's newest main and rebuilds the services when it changed. Run by unliq-update.timer.
set -eu

cd /opt/unliq/repo
git fetch --quiet origin main
if [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ]; then
  exit 0
fi
# A hard reset, not a pull, so a rewritten main is followed too.
git reset --quiet --hard origin/main
docker compose --env-file /opt/unliq/env/app.env -f deploy/vps/docker-compose.yml up --detach --build
docker image prune --force > /dev/null
