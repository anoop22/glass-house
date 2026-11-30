#!/bin/zsh
# Builds the figure app (arm64, AppKit + SwiftUI, no Xcode project) into figure/build/Figure.app,
# signed with the same Apple Development identity every time, so a rebuild stays the same app to
# macOS inside the VM.
set -eu
cd "${0:A:h}"
APP=build/Figure.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
swiftc -O -parse-as-library -target arm64-apple-macos14 Figure.swift -o "$APP/Contents/MacOS/Figure" \
  -framework AppKit -framework SwiftUI
cp Info.plist "$APP/Contents/Info.plist"
ID="${GLASS_HOUSE_SIGN_ID:-$(security find-identity -v -p codesigning | awk -F'"' '/Apple Development/ {print $2; exit}')}"
codesign --force --sign "$ID" --timestamp=none "$APP"
codesign --verify --strict "$APP"
echo "$APP signed by: $ID"
