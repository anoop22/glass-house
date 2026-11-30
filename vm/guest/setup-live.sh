#!/bin/zsh
# Runs inside its computer (over lume ssh, from vm/deploy-live.sh). Puts the live view wallpaper app in
# ~/House/Live.app and has launchd start it in the user's window session, now and at each login.
#   setup-live.sh <folder the Mac copied into the shared folder>
set -eu
SRC="$1"
H="$HOME/House"
mkdir -p "$H"
rm -rf "$H/Live.app.new"
ditto "$SRC/Live.app" "$H/Live.app.new"
xattr -cr "$H/Live.app.new"
codesign --verify --strict "$H/Live.app.new"
PLIST="$HOME/Library/LaunchAgents/com.glasshouse.live.plist"
mkdir -p "${PLIST:h}"
U=$(id -u)
launchctl bootout "gui/$U/com.glasshouse.live" 2>/dev/null || true
rm -rf "$H/Live.app" && mv "$H/Live.app.new" "$H/Live.app"
sed "s|HOME_DIR|$HOME|g" "$SRC/guest/com.glasshouse.live.plist" > "$PLIST"
# bootout returns before the old job is fully gone; bootstrap then fails with error 5, so retry
for i in 1 2 3 4 5; do launchctl bootstrap "gui/$U" "$PLIST" 2>/dev/null && break; sleep 1; done
launchctl print "gui/$U/com.glasshouse.live" | grep -E "state =|pid =" | head -2
echo "Live view installed: $(codesign -dv "$H/Live.app" 2>&1 | grep -E '^(Identifier|TeamIdentifier)' | tr '\n' ' ')"
