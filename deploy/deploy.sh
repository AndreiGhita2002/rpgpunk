#!/bin/bash
# Pull-based auto-deploy. launchd runs this every 2 minutes (see install-launchd.sh); it does nothing
# unless origin/main moved. A deploy:
#   1. checks out the new commit in $RPGPUNK_HOME/src (a clone used only for deploying)
#   2. builds the image; the Dockerfile's test stage runs pytest + tsc, so a red commit never ships
#   3. stops the app, snapshots data/ to backups/pre-deploy-*, starts the new image
#   4. waits for the healthcheck; if it doesn't pass, puts the previous image back
# A commit that failed is not retried; push a new one (or run with --force).
#
#   deploy.sh            deploy origin/main if it changed
#   deploy.sh --force    rebuild and redeploy origin/main even if it is already deployed
set -euo pipefail

RPGPUNK_HOME="${RPGPUNK_HOME:-$HOME/rpgpunk}"
BRANCH="${RPGPUNK_BRANCH:-main}"
SRC="$RPGPUNK_HOME/src"
STATE="$RPGPUNK_HOME/state"
BACKUPS="$RPGPUNK_HOME/backups"
ENV_FILE="$RPGPUNK_HOME/.env"
HEALTH_TIMEOUT=120   # seconds
KEEP_IMAGES=3        # rpgpunk:<sha> images kept for rollback
KEEP_PRE_DEPLOY=10   # pre-deploy data snapshots kept

export PATH="$HOME/.orbstack/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
# Not 077: git checks files out with this umask and the image copies their modes; the container user
# must be able to read them. Backups get their own private umask below.
umask 022

log() { echo "$(date '+%F %T') $*"; }

notify() {
  local url
  url=$(grep -E '^NTFY_URL=' "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true)
  [ -n "$url" ] && curl -fsS -m 10 -H "Title: rpgpunk" -d "$1" "$url" >/dev/null 2>&1 || true
}

# Log a recurring problem (OrbStack down, no network) once, not every 2 minutes.
problem() {
  [ -f "$STATE/problem-$1" ] || log "$2"
  touch "$STATE/problem-$1"
}
resolved() { rm -f "$STATE/problem-$1"; }

compose() { docker compose -f "$SRC/deploy/compose.yaml" --env-file "$ENV_FILE" "$@"; }

wait_healthy() {
  local cid status waited=0
  cid=$(compose ps -q app)
  [ -n "$cid" ] || return 1
  while [ "$waited" -lt "$HEALTH_TIMEOUT" ]; do
    status=$(docker inspect -f '{{.State.Health.Status}}' "$cid" 2>/dev/null || echo gone)
    case "$status" in
      healthy) return 0 ;;
      unhealthy|gone) return 1 ;;
    esac
    sleep 3
    waited=$((waited + 3))
  done
  return 1
}

prune() {
  # images are listed newest first; keep the newest few (the current one and the rollback targets)
  { docker image ls rpgpunk --format '{{.Tag}}' | grep -vx latest || true; } | tail -n +$((KEEP_IMAGES + 1)) |
    while read -r t; do docker image rm "rpgpunk:$t" >/dev/null 2>&1 || true; done
  docker image prune -f >/dev/null 2>&1 || true
  docker builder prune -f --filter until=336h >/dev/null 2>&1 || true
  { ls -1t "$BACKUPS"/pre-deploy-*.tar.gz 2>/dev/null || true; } | tail -n +$((KEEP_PRE_DEPLOY + 1)) |
    while read -r f; do rm -f "$f"; done
}

main() {
  local force=0
  [ "${1:-}" = "--force" ] && force=1

  mkdir -p "$STATE" "$BACKUPS" "$RPGPUNK_HOME/data"
  chmod 700 "$BACKUPS"
  [ -f "$ENV_FILE" ] || { log "missing $ENV_FILE (copy deploy/env.example)"; exit 1; }
  shlock -f "$STATE/deploy.lock" -p $$ || exit 0   # another deploy is running
  trap 'rm -f "$STATE/deploy.lock"' EXIT

  if ! docker info >/dev/null 2>&1; then problem docker "docker not reachable (is OrbStack running?)"; exit 0; fi
  resolved docker
  if ! git -C "$SRC" fetch --quiet origin "$BRANCH" 2>"$STATE/fetch.err"; then
    problem fetch "git fetch failed: $(cat "$STATE/fetch.err")"; exit 0
  fi
  resolved fetch

  local target deployed failed short prev
  target=$(git -C "$SRC" rev-parse FETCH_HEAD)
  deployed=$(cat "$STATE/deployed" 2>/dev/null || true)
  failed=$(cat "$STATE/failed" 2>/dev/null || true)
  if [ "$force" = 0 ] && { [ "$target" = "$deployed" ] || [ "$target" = "$failed" ]; }; then
    exit 0
  fi
  short=${target:0:12}
  prev=${deployed:0:12}
  log "deploying $short ($(git -C "$SRC" log -1 --format=%s "$target")), currently ${prev:-nothing}"

  git -C "$SRC" checkout --quiet --force --detach "$target"
  git -C "$SRC" clean -fdq

  if ! RPGPUNK_TAG=$short compose build --pull app >"$STATE/build.log" 2>&1; then
    echo "$target" >"$STATE/failed"
    log "build or tests FAILED for $short; still running ${prev:-nothing}. See $STATE/build.log"
    notify "build/tests failed for $short, not deployed"
    exit 1
  fi

  # Stop first so the snapshot is consistent (TinyDB writes db.json in place); it's down for seconds.
  compose stop app >/dev/null 2>&1 || true
  (umask 077 && tar -czf "$BACKUPS/pre-deploy-$(date +%Y%m%d-%H%M%S)-$short.tar.gz" -C "$RPGPUNK_HOME" data)
  RPGPUNK_TAG=$short compose up -d --no-deps app

  if wait_healthy; then
    docker tag "rpgpunk:$short" rpgpunk:latest
    echo "$target" >"$STATE/deployed"
    rm -f "$STATE/failed"
    prune
    log "deployed $short"
    notify "deployed $short"
    return 0
  fi

  echo "$target" >"$STATE/failed"
  compose logs --no-color --tail 200 app >"$STATE/failed-$short.log" 2>&1 || true
  if [ -n "$prev" ]; then
    log "$short is UNHEALTHY, rolling back to $prev (logs: $STATE/failed-$short.log)"
    RPGPUNK_TAG=$prev compose up -d --no-deps app
    if wait_healthy; then
      log "rolled back to $prev"
      notify "$short was unhealthy, rolled back to $prev"
    else
      log "rollback to $prev is ALSO unhealthy; data snapshot from before the deploy is in $BACKUPS"
      notify "DOWN: $short unhealthy and rollback to $prev failed"
    fi
  else
    log "$short is UNHEALTHY and there is nothing to roll back to (logs: $STATE/failed-$short.log)"
    notify "DOWN: first deploy $short is unhealthy"
  fi
  exit 1
}

# Everything is in functions and called on the last line: the checkout above may rewrite this file
# while bash is still reading it.
main "$@"; exit $?
