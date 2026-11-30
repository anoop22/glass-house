#!/bin/zsh
# Sets up Glass House on the Mac Studio (Stage 23): its computer is this Mac itself, under his main
# account, so the house, its helpers and the keeper all run here. Runs on the Studio, from the
# keeper's copy of the code (~/glass-house), after studio/copy.sh has put the house's files in place
# (~/House, ~/Desktop, ~/.pi, the CLIs' folders, ~/Library/Application Support/Glass House).
#   zsh ~/glass-house/studio/setup.sh          write the launchd jobs and load them
#   zsh ~/glass-house/studio/setup.sh --write  only write them
#
# What is not here, because it is his: the macOS prompts (Desktop access, Screen Recording and
# Accessibility for "Screen", Automation), the sudo step (studio/lockdown.sh) and signing in again.
set -eu
G="${0:A:h:h}"
H="$HOME/House"
K="$HOME/Library/Application Support/Glass House Keeper"
NODE="$H/node/bin/node"
U=$(id -u)
LA="$HOME/Library/LaunchAgents"
mkdir -p "$LA" "$K/computer" "$HOME/Library/Logs" "$HOME/Glass House"
[[ -x "$NODE" ]] || { echo "No Node at $NODE: copy the house first (studio/copy.sh)"; exit 1; }

# the password the keeper's screen relay gives Screen Sharing (8 characters: VNC's limit);
# studio/lockdown.sh sets it in Screen Sharing. Never printed.
PW="$K/computer/vnc-password"
if [[ ! -s "$PW" ]]; then
  ( umask 077; LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 8 > "$PW" )
fi
chmod 600 "$PW"

# the house's jobs, as they were inside the VM, with this Mac's paths. The house listens on
# loopback only (on the VM it was the VM's private address; here that would be the LAN), and the
# figure and the wallpaper are told where it is.
put() { # label, template, extra sed
  local out="$LA/$1.plist"
  sed "s|HOME_DIR|$HOME|g" "$2" > "$out"
  echo "$out"
}
put com.glasshouse.house "$G/vm/guest/com.glasshouse.house.plist" >/dev/null
plutil -replace EnvironmentVariables.GLASS_HOUSE_HOST -string 127.0.0.1 "$LA/com.glasshouse.house.plist"
plutil -replace EnvironmentVariables.GLASS_HOUSE_WALL -string "$K/computer/wall" "$LA/com.glasshouse.house.plist"
# the keeper's key, which marks the requests it relays from his Mac and phone as his (Stage 23)
plutil -replace EnvironmentVariables.GLASS_HOUSE_KEEPER_KEY -string "$K/computer/house-key" "$LA/com.glasshouse.house.plist"
put com.glasshouse.nightly "$G/vm/guest/com.glasshouse.nightly.plist" >/dev/null
put com.glasshouse.screen "$G/vm/guest/com.glasshouse.screen.plist" >/dev/null
put com.glasshouse.figure "$G/vm/guest/com.glasshouse.figure.plist" >/dev/null
plutil -replace EnvironmentVariables.GLASS_HOUSE_FIGURE_URL -string "http://127.0.0.1:4870/api/stream" "$LA/com.glasshouse.figure.plist"
put com.glasshouse.live "$G/vm/guest/com.glasshouse.live.plist" >/dev/null
plutil -replace EnvironmentVariables.GLASS_HOUSE_LIVE_URL -string "http://127.0.0.1:4870/live.html" "$LA/com.glasshouse.live.plist"

# the keeper: on the M1 Max it was started by the app; here nothing else would start it, and its
# code is outside the Desktop, so launchd keeps it up
cat > "$LA/com.glasshouse.keeper.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.glasshouse.keeper</string>
  <key>ProgramArguments</key>
  <array><string>$NODE</string><string>$G/vm/keeper.mjs</string></array>
  <key>WorkingDirectory</key><string>$G</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$H/node/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>GLASS_HOUSE_COMPUTER</key><string>host</string>
    <!-- its screen through Glass (glassdesk.dev): the viewer the screen pane shows -->
    <key>GLASS_HOUSE_GLASS_URL</key><string>https://your-mac.your-tailnet.ts.net/</string>
    <key>ACESTEP_DIR</key><string>$HOME/Glass House Keeper/ace-step-1.5</string>
    <key>GLASS_HOUSE_MUSIC_SCRIPT</key><string>$G/studio/music-server.sh</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>$K/keeper.log</string>
  <key>StandardErrorPath</key><string>$K/keeper.log</string>
</dict>
</plist>
PLIST

# the nightly backup that replaces the VM's snapshots (MS-9)
cat > "$LA/com.glasshouse.backup.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.glasshouse.backup</string>
  <key>ProgramArguments</key>
  <array><string>$NODE</string><string>$G/studio/backup.mjs</string></array>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>3</integer><key>Minute</key><integer>30</integer></dict>
  <key>StandardOutPath</key><string>$K/backup.log</string>
  <key>StandardErrorPath</key><string>$K/backup.log</string>
</dict>
</plist>
PLIST

# (A 1280x720 virtual display, studio/display/VirtualScreen.m, was tried on 26 Nov and taken out the same
# day: it took over a monitor plugged in by HDMI, mirroring it at 1280x720, and made Screen Sharing feel
# slower. Kept in the repo, not installed.)
# Terminal does not bring old windows back after a restart (Stage 18), as inside the VM
defaults write com.apple.Terminal NSQuitAlwaysKeepsWindows -bool false

[[ "${1:-}" == --write ]] && { echo "written, not loaded"; exit 0; }
for label in house nightly screen figure live keeper backup; do
  launchctl bootout "gui/$U/com.glasshouse.$label" 2>/dev/null || true
done
sleep 1
for label in screen house figure live keeper nightly backup; do
  for i in 1 2 3 4 5; do launchctl bootstrap "gui/$U" "$LA/com.glasshouse.$label.plist" 2>/dev/null && break; sleep 1; done
  printf "%-8s %s\n" "$label" "$(launchctl print "gui/$U/com.glasshouse.$label" 2>/dev/null | grep -E '^\s+state =' | head -1 | xargs)"
done
