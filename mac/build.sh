#!/bin/zsh
# Builds Glass House.app from main.swift and installs it in ~/Applications.
# The app is signed ad hoc, so macOS treats each rebuild as a new program: if the app itself
# starts the house (from ~/Desktop), macOS may ask once more for Desktop access. That answer is
# Anoop's. Since Stage 23 the app runs nothing on this Mac: it attaches to the Mac Studio's door.
set -e
cd "$(dirname "$0")"
APP="${APP:-$HOME/Applications/Glass House.app}"
mkdir -p build "$APP/Contents/MacOS"
swiftc -O main.swift viewer.swift -o "build/Glass House" -framework AppKit -framework WebKit -framework PDFKit \
  -framework AVKit -framework AVFoundation -framework Quartz
cp "build/Glass House" "$APP/Contents/MacOS/Glass House"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.glasshouse.app</string>
  <key>CFBundleName</key><string>Glass House</string>
  <key>CFBundleDisplayName</key><string>Glass House</string>
  <key>CFBundleExecutable</key><string>Glass House</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key>
  <dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>NSMicrophoneUsageDescription</key><string>So you can talk to it: the mic is on only while you have it on in the chat.</string>
  <key>NSDesktopFolderUsageDescription</key><string>Glass House starts its house, whose code is in a folder on your Desktop.</string>
</dict>
</plist>
PLIST
codesign --force --sign - "$APP"
echo "Built $APP"
