#!/bin/zsh
# Install (or reinstall) the per-user launchd job that runs scripts/nightly-local.sh.
#   zsh scripts/install-nightly-launchd.sh            # daily at 02:00
#   PCR_NIGHTLY_HOUR=3 zsh scripts/install-nightly-launchd.sh
#   zsh scripts/install-nightly-launchd.sh --uninstall
#
# LaunchAgent (not LaunchDaemon): the iOS Simulator / XCUITest need the logged-in
# GUI session. launchd runs a missed StartCalendarInterval job once after wake.
set -eu

LABEL="com.pcr.nightly"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
HOUR="${PCR_NIGHTLY_HOUR:-2}"
LOG_DIR="$REPO_ROOT/.agents/harness/logs/nightly"

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true

if [ "${1:-}" = "--uninstall" ]; then
  rm -f "$PLIST"
  echo "Uninstalled $LABEL"
  exit 0
fi

mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"
cat >"$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>-l</string>
    <string>$REPO_ROOT/scripts/nightly-local.sh</string>
  </array>
  <key>WorkingDirectory</key><string>$REPO_ROOT</string>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key><integer>$HOUR</integer>
    <key>Minute</key><integer>0</integer>
  </dict>
  <key>StandardOutPath</key><string>$LOG_DIR/launchd.out.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/launchd.err.log</string>
</dict>
</plist>
PLIST

plutil -lint "$PLIST"
launchctl bootstrap "$DOMAIN" "$PLIST"
echo "Installed $LABEL -> daily ${HOUR}:00, logs in $LOG_DIR"
echo "Run now: launchctl kickstart -k $DOMAIN/$LABEL"
