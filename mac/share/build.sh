#!/bin/zsh
# Builds Glass House Share.app (the Mac's share menu entry, Stage 20) and installs it in
# ~/Applications, then registers its extension with macOS.
set -eu
cd "${0:A:h}"
# Stage 23: the door's address and the pairing token, when the app comes in through a door
# (defaults com.glasshouse.app door, and door-token in its data folder). Kept out of git.
DOOR=$(defaults read com.glasshouse.app door 2>/dev/null || true)
TOKEN_FILE="$HOME/Library/Application Support/Glass House/door-token"
rm -f Extension/door.json
if [[ -n "$DOOR" && -s "$TOKEN_FILE" ]]; then
  ( umask 077; /usr/bin/python3 -c 'import json,sys; json.dump({"url": sys.argv[1], "token": open(sys.argv[2]).read().strip()}, open("Extension/door.json", "w"))' "$DOOR" "$TOKEN_FILE" )
fi
xcodegen generate --quiet
xcodebuild -project GlassHouseShareMac.xcodeproj -scheme GlassHouseShareHost -configuration Release \
  -derivedDataPath build -allowProvisioningUpdates -quiet build
APP="$HOME/Applications/Glass House Share.app"
rm -rf "$APP"
cp -R "build/Build/Products/Release/Glass House Share.app" "$APP"
# only the installed copy, not the one in build/
pluginkit -r "build/Build/Products/Release/Glass House Share.app/Contents/PlugIns/GlassHouseShare.appex" 2>/dev/null || true
pluginkit -a "$APP/Contents/PlugIns/GlassHouseShare.appex"
echo "installed: $APP"
