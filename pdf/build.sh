#!/bin/zsh
# Builds Make PDF (arm64, no Xcode project) into pdf/build/MakePDF.app, signed like the screen
# helper. vm/deploy-pdf.sh puts it in its computer as ~/House/MakePDF.app.
set -eu
cd "${0:A:h}"
APP=build/MakePDF.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
swiftc -O -target arm64-apple-macos14 MakePDF.swift -o "$APP/Contents/MacOS/MakePDF" \
  -framework AppKit -framework WebKit -framework PDFKit
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.glasshouse.makepdf</string>
  <key>CFBundleName</key><string>Make PDF</string>
  <key>CFBundleExecutable</key><string>MakePDF</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST
ID="${GLASS_HOUSE_SIGN_ID:-$(security find-identity -v -p codesigning | awk -F'"' '/Apple Development/ {print $2; exit}')}"
codesign --force --sign "$ID" --timestamp=none "$APP"
echo "$APP signed by: $ID"
