#!/bin/zsh
# Run once on the Mac Studio, by Anoop, with sudo (Stage 23, MS-4 and MS-5):
#   sudo zsh ~/glass-house/studio/lockdown.sh
#
# 1. The wall as a network rule. Screen Sharing (5900) answers only this Mac's own loopback (the
#    keeper's screen relay) and the one other Mac on the tailnet; SSH (22) answers only the tailnet. The
#    LAN gets neither. Glass House's own ports (4870-4874) listen on loopback only already, and
#    the phone's door reaches the tailnet through `tailscale serve`, not through an open port.
#    The rule is a pf anchor under com.apple/, which macOS's own /etc/pf.conf already loads, so
#    no system file is edited; a LaunchDaemon loads it again at every boot.
# 2. Screen Sharing's VNC password: the keeper's screen relay signs in with it (noVNC speaks the
#    VNC password scheme, not Apple's). The password is the one in the keeper's 0600 file; it is
#    never printed.
#
# Undo: sudo zsh ~/glass-house/studio/lockdown.sh --undo
set -eu
[[ $EUID -eq 0 ]] || { echo "Run it with sudo: sudo zsh $0"; exit 1; }
ME="${SUDO_USER:?run with sudo}"
HOME_ME=$(dscl . -read "/Users/$ME" NFSHomeDirectory | awk '{print $2}')
ANCHOR=/etc/pf.anchors/com.glasshouse
DAEMON=/Library/LaunchDaemons/com.glasshouse.pf.plist
KICK=/System/Library/CoreServices/RemoteManagement/ARDAgent.app/Contents/Resources/kickstart
# the one other Mac on the tailnet: the one other machine that may watch the screen directly
VIEWER=${GLASS_HOUSE_VIEWER:?set GLASS_HOUSE_VIEWER to the tailnet IPv4 of the Mac that may watch the screen}
# and its IPv6 tailnet address: macOS may reach the Studio by either (26 Nov: Screen Sharing was refused on IPv6)
VIEWER6=${GLASS_HOUSE_VIEWER6:?set GLASS_HOUSE_VIEWER6 to its tailnet IPv6}

if [[ "${1:-}" == --undo ]]; then
  pfctl -a com.apple/glasshouse -F all 2>/dev/null || true
  launchctl bootout system "$DAEMON" 2>/dev/null || true
  rm -f "$ANCHOR" "$DAEMON"
  echo "pf rule removed: Screen Sharing and SSH answer the home network again."
  # Screen Sharing back to Apple's defaults: no VNC password mode, no console-only rule
  defaults delete /Library/Preferences/com.apple.RemoteManagement VNCAlwaysStartOnConsole 2>/dev/null || true
  "$KICK" -configure -clientopts -setvnclegacy -vnclegacy no >/dev/null 2>&1 || true
  launchctl kickstart -k system/com.apple.screensharing 2>/dev/null || true
  echo "Screen Sharing: VNC password mode off, VNCAlwaysStartOnConsole removed, restarted."
  exit 0
fi

cat > "$ANCHOR" <<EOF
# Glass House (Stage 23): Screen Sharing and SSH stay off the LAN.
pass in quick on lo0 all
pass in quick inet proto tcp from $VIEWER to any port 5900
pass in quick inet6 proto tcp from $VIEWER6 to any port 5900
pass in quick inet proto tcp from 100.64.0.0/10 to any port 22
pass in quick inet6 proto tcp from fd7a:115c:a1e0::/48 to any port 22
block drop in quick proto tcp from any to any port { 22, 5900, 4870:4874 }
EOF
chmod 644 "$ANCHOR"

cat > "$DAEMON" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.glasshouse.pf</string>
  <key>ProgramArguments</key>
  <array><string>/bin/sh</string><string>-c</string>
    <string>/sbin/pfctl -E; /sbin/pfctl -a com.apple/glasshouse -f $ANCHOR</string></array>
  <key>RunAtLoad</key><true/>
  <key>StandardErrorPath</key><string>/var/log/com.glasshouse.pf.log</string>
  <key>StandardOutPath</key><string>/var/log/com.glasshouse.pf.log</string>
</dict>
</plist>
EOF
chmod 644 "$DAEMON"
launchctl bootout system "$DAEMON" 2>/dev/null || true
launchctl bootstrap system "$DAEMON"
sleep 1
echo "pf rule loaded:"
pfctl -a com.apple/glasshouse -s rules 2>/dev/null

PW_FILE="$HOME_ME/Library/Application Support/Glass House Keeper/computer/vnc-password"
if [[ -s "$PW_FILE" ]]; then
  # A VNC-password viewer that connects while he is logged in is otherwise given a separate virtual
  # session with its own login window (26 Nov: the app showed a login screen while the Studio was
  # unlocked, and its mouse and keyboard went to that other session). This keeps it on his real screen.
  # The key is not documented by Apple; it is checked after this runs.
  defaults write /Library/Preferences/com.apple.RemoteManagement VNCAlwaysStartOnConsole -bool true
  "$KICK" -configure -clientopts -setvnclegacy -vnclegacy yes -setvncpw -vncpw "$(cat "$PW_FILE")" >/dev/null
  launchctl kickstart -k system/com.apple.screensharing 2>/dev/null || true
  sleep 2
  # which sign-in methods Screen Sharing now offers a VNC viewer: 2 is the VNC password
  TYPES=$("$HOME_ME/House/node/bin/node" -e '
    const s = require("net").connect(5900, "127.0.0.1"); let b = Buffer.alloc(0), sent = false;
    s.on("data", (d) => { b = Buffer.concat([b, d]);
      if (!sent && b.length >= 12) { sent = true; s.write("RFB 003.008\n"); b = b.subarray(12); }
      if (sent && b.length >= 1 && b.length >= 1 + b[0]) { console.log([...b.subarray(1, 1 + b[0])].join(" ")); s.end(); } });
    setTimeout(() => process.exit(0), 4000);' 2>/dev/null)
  if [[ " $TYPES " == *" 2 "* ]]; then
    echo "Screen Sharing: VNC password set (from the keeper's file, not shown) and offered."
  else
    echo "Screen Sharing did not take the VNC password this way (it offers: ${TYPES:-nothing})."
    echo "Turn it on by hand: System Settings > General > Sharing > Screen Sharing (i) >"
    echo "'VNC viewers may control screen with password', and paste the password from:"
    echo "  $PW_FILE"
  fi
else
  echo "No VNC password file yet at $PW_FILE: skipped."
fi
echo "Done."
