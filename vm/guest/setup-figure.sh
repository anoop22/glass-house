#!/bin/zsh
# Runs inside its computer (over lume ssh, from vm/deploy-figure.sh). Puts the figure app in
# ~/House/Figure.app and has launchd start it in the user's window session, now and at each login.
#   setup-figure.sh <folder the Mac copied into the shared folder>
set -eu
SRC="$1"
H="$HOME/House"
mkdir -p "$H"
rm -rf "$H/Figure.app.new"
ditto "$SRC/Figure.app" "$H/Figure.app.new"
xattr -cr "$H/Figure.app.new"
codesign --verify --strict "$H/Figure.app.new"
PLIST="$HOME/Library/LaunchAgents/com.glasshouse.figure.plist"
mkdir -p "${PLIST:h}"
U=$(id -u)
launchctl bootout "gui/$U/com.glasshouse.figure" 2>/dev/null || true
rm -rf "$H/Figure.app" && mv "$H/Figure.app.new" "$H/Figure.app"
sed "s|HOME_DIR|$HOME|g" "$SRC/guest/com.glasshouse.figure.plist" > "$PLIST"
# bootout returns before the old job is fully gone; bootstrap then fails with error 5, so retry
for i in 1 2 3 4 5; do launchctl bootstrap "gui/$U" "$PLIST" 2>/dev/null && break; sleep 1; done
launchctl print "gui/$U/com.glasshouse.figure" | grep -E "state =|pid =" | head -2
echo "Figure installed: $(codesign -dv "$H/Figure.app" 2>&1 | grep -E '^(Identifier|TeamIdentifier)' | tr '\n' ' ')"
