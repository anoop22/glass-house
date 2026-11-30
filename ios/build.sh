#!/bin/zsh
# Builds the Glass House iPhone app.
#   ./build.sh sim [simulator-udid]   build for a simulator (and install/launch there if a udid is given)
#   ./build.sh phone [device-id]      build for the iPhone and install it (default: Anoop's 15 Pro Max)
set -eu
cd "${0:A:h}"
WHERE=${1:-sim}
xcodegen generate --quiet
if [[ $WHERE == sim ]]; then
  xcodebuild -project GlassHouse.xcodeproj -scheme GlassHouse -configuration Debug \
    -destination 'generic/platform=iOS Simulator' -derivedDataPath build/sim -quiet build
  APP=build/sim/Build/Products/Debug-iphonesimulator/Glass\ House.app
  if [[ -n ${2:-} ]]; then
    xcrun simctl install "$2" "$APP"
    xcrun simctl launch "$2" com.anoop.glasshouse
  fi
else
  DEVICE=${2:-00008130-000845000091401C}
  xcodebuild -project GlassHouse.xcodeproj -scheme GlassHouse -configuration Debug \
    -destination 'generic/platform=iOS' -derivedDataPath build/device -allowProvisioningUpdates -quiet build
  APP=build/device/Build/Products/Debug-iphoneos/Glass\ House.app
  xcrun devicectl device install app --device "$DEVICE" "$APP"
fi
echo "built: $APP"
