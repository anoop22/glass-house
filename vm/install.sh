#!/bin/zsh
# Sets up the Mac side of its computer's nightly snapshot: copies vm/snapshot.sh outside the
# Desktop (launchd jobs would otherwise need Desktop access, which macOS asks about) and has
# launchd run it every night at 03:30. If the Mac is asleep then, launchd runs it on waking.
# Run again after changing snapshot.sh.
set -eu
cd "${0:A:h}"
DATA="${GLASS_HOUSE_DATA:-$HOME/Library/Application Support/Glass House}"
BIN="$DATA/bin"
mkdir -p "$BIN" "$DATA/computer"
install -m 755 snapshot.sh "$BIN/snapshot.sh"
LABEL=com.glasshouse.snapshot
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/zsh</string><string>$BIN/snapshot.sh</string></array>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>3</integer><key>Minute</key><integer>30</integer></dict>
  <key>StandardOutPath</key><string>$DATA/computer/snapshot-job.log</string>
  <key>StandardErrorPath</key><string>$DATA/computer/snapshot-job.log</string>
</dict>
</plist>
PLIST
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Nightly snapshot at 03:30: $PLIST -> $BIN/snapshot.sh"
