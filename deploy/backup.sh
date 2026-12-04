#!/bin/bash
# Nightly snapshot of $RPGPUNK_HOME/data (db.json, uploads/, secret_key) into backups/nightly-*.tar.gz.
# Runs while the app is up: uploads are write-once, and db.json is copied until two copies in a row
# match, so we never archive it half-written. Time Machine then picks up backups/.
set -euo pipefail

RPGPUNK_HOME="${RPGPUNK_HOME:-$HOME/rpgpunk}"
DATA="$RPGPUNK_HOME/data"
BACKUPS="$RPGPUNK_HOME/backups"
KEEP="${RPGPUNK_KEEP_BACKUPS:-14}"
umask 077

log() { echo "$(date '+%F %T') $*"; }

main() {
  [ -d "$DATA" ] || { log "no $DATA, nothing to back up"; exit 0; }
  mkdir -p "$BACKUPS"
  chmod 700 "$BACKUPS"
  local stable=0
  tmp=$(mktemp -d "$BACKUPS/.tmp.XXXXXX")  # global: the EXIT trap needs it
  trap 'rm -rf "$tmp"' EXIT

  cp -Rp "$DATA" "$tmp/data"
  if [ -f "$DATA/db.json" ]; then
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      cp -p "$DATA/db.json" "$tmp/a.json"
      sleep 1
      cp -p "$DATA/db.json" "$tmp/b.json"
      if cmp -s "$tmp/a.json" "$tmp/b.json"; then stable=1; break; fi
    done
    [ "$stable" = 1 ] || { log "db.json kept changing; backup skipped"; exit 1; }
    mv "$tmp/b.json" "$tmp/data/db.json"
  fi

  local out="$BACKUPS/nightly-$(date +%Y%m%d-%H%M%S).tar.gz"
  tar -czf "$out" -C "$tmp" data
  log "backup $(basename "$out") ($(du -h "$out" | cut -f1))"

  { ls -1t "$BACKUPS"/nightly-*.tar.gz 2>/dev/null || true; } | tail -n +$((KEEP + 1)) |
    while read -r f; do rm -f "$f"; done
}

main "$@"; exit $?
