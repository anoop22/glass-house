#!/bin/zsh
# Builds the screen helper (arm64, no Xcode project) into screen/build/Screen.app, signed with the
# same Apple Development identity every time: macOS ties Screen Recording and Accessibility to the
# signature, so a rebuild keeps the permissions Anoop gave it.
set -eu
cd "${0:A:h}"
APP=build/Screen.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
swiftc -O -parse-as-library -target arm64-apple-macos14 Screen.swift Stream.swift -o "$APP/Contents/MacOS/Screen" \
  -framework AppKit -framework ScreenCaptureKit -framework ApplicationServices \
  -framework VideoToolbox -framework CoreMedia -framework AVFoundation
cp Info.plist "$APP/Contents/Info.plist"
ID="${GLASS_HOUSE_SIGN_ID:-$(security find-identity -v -p codesigning | awk -F'"' '/Apple Development/ {print $2; exit}')}"
codesign --force --sign "$ID" --timestamp=none "$APP"
codesign --verify --strict "$APP"
echo "$APP signed by: $ID"
