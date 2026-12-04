#!/bin/bash
# Install (or reinstall) the two LaunchAgents for the current user:
#   com.rpgpunk.deploy   deploy.sh every 2 minutes
#   com.rpgpunk.backup   backup.sh every night at 04:30
# They run the scripts straight from $RPGPUNK_HOME/src/deploy, so script changes on main take effect
# on the next run. Uninstall: deploy/install-launchd.sh --uninstall
set -euo pipefail

RPGPUNK_HOME="${RPGPUNK_HOME:-$HOME/rpgpunk}"
AGENTS="$HOME/Library/LaunchAgents"
DOMAIN="gui/$(id -u)"

unload() { launchctl bootout "$DOMAIN/$1" 2>/dev/null || true; }

if [ "${1:-}" = "--uninstall" ]; then
  for job in com.rpgpunk.deploy com.rpgpunk.backup; do unload "$job"; rm -f "$AGENTS/$job.plist"; done
  echo "uninstalled"
  exit 0
fi

[ -x "$RPGPUNK_HOME/src/deploy/deploy.sh" ] || { echo "expected a clone at $RPGPUNK_HOME/src" >&2; exit 1; }
mkdir -p "$AGENTS" "$RPGPUNK_HOME/logs"

# $1 label, $2 script, $3 schedule XML
write_agent() {
  cat >"$AGENTS/$1.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$1</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$RPGPUNK_HOME/src/deploy/$2</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>RPGPUNK_HOME</key><string>$RPGPUNK_HOME</string></dict>
  $3
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$RPGPUNK_HOME/logs/${2%.sh}.log</string>
  <key>StandardErrorPath</key><string>$RPGPUNK_HOME/logs/${2%.sh}.log</string>
</dict>
</plist>
EOF
  plutil -lint -s "$AGENTS/$1.plist"
  unload "$1"
  launchctl bootstrap "$DOMAIN" "$AGENTS/$1.plist"
  echo "loaded $1"
}

write_agent com.rpgpunk.deploy deploy.sh \
  '<key>StartInterval</key><integer>120</integer>
  <key>RunAtLoad</key><true/>'
write_agent com.rpgpunk.backup backup.sh \
  '<key>StartCalendarInterval</key><dict><key>Hour</key><integer>4</integer><key>Minute</key><integer>30</integer></dict>'

echo "logs: $RPGPUNK_HOME/logs/  (run now: launchctl kickstart $DOMAIN/com.rpgpunk.deploy)"
