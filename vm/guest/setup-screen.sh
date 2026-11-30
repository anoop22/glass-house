#!/bin/zsh
# Runs inside its computer (over lume ssh, from vm/deploy-screen.sh). Puts the screen helper in
# ~/House/Screen.app and has launchd start it in the user's window session, now and at each login.
#   setup-screen.sh <folder the Mac copied into the shared folder>
set -eu
SRC="$1"
H="$HOME/House"
mkdir -p "$H"
rm -rf "$H/Screen.app.new"
ditto "$SRC/Screen.app" "$H/Screen.app.new"
xattr -cr "$H/Screen.app.new"
codesign --verify --strict "$H/Screen.app.new"
PLIST="$HOME/Library/LaunchAgents/com.glasshouse.screen.plist"
mkdir -p "${PLIST:h}"
U=$(id -u)
launchctl bootout "gui/$U/com.glasshouse.screen" 2>/dev/null || true
rm -rf "$H/Screen.app" && mv "$H/Screen.app.new" "$H/Screen.app"
sed "s|HOME_DIR|$HOME|g" "$SRC/guest/com.glasshouse.screen.plist" > "$PLIST"
# bootout returns before the old job is fully gone; bootstrap then fails with error 5, so retry
for i in 1 2 3 4 5; do launchctl bootstrap "gui/$U" "$PLIST" 2>/dev/null && break; sleep 1; done
launchctl print "gui/$U/com.glasshouse.screen" | grep -E "state =|pid =" | head -2
echo "Screen helper installed: $(codesign -dv "$H/Screen.app" 2>&1 | grep -E '^(Identifier|TeamIdentifier)' | tr '\n' ' ')"
