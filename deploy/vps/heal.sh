#!/bin/sh
# Keeps the services running: starts any that is missing or stopped, and restarts any whose health check fails. Docker's
# restart policy already covers a crash and a reboot; this covers a service that hangs or whose container was removed.
# Run every minute by unliq-heal.timer.
set -eu

cd /opt/unliq/repo
docker compose --env-file /opt/unliq/env/app.env -f deploy/vps/docker-compose.yml up --detach --no-build > /dev/null 2>&1 || echo "Could not start the services; see docker compose ps." >&2
unhealthy=$(docker ps --quiet --filter label=com.docker.compose.project=unliq --filter health=unhealthy)
if [ -n "$unhealthy" ]; then
  docker restart $unhealthy
fi
