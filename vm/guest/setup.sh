#!/bin/zsh
# Runs inside its computer (over lume ssh, from vm/deploy.sh). Puts the house in ~/House with its
# own Node, sets up the Desktop folders, places the sign-in if one was sent, and has launchd start
# the house at login. Safe to run again: it never overwrites the files in Desktop/Me.
#   setup.sh <folder the Mac copied into the shared folder>
set -eu
SRC="$1"
NODE_V=v22.22.0
H="$HOME/House"
mkdir -p "$H"

if [[ ! -x "$H/node/bin/node" || "$("$H/node/bin/node" -v)" != $NODE_V ]]; then
  echo "Installing Node $NODE_V"
  T=$(mktemp -d)
  TGZ="node-$NODE_V-darwin-arm64.tar.gz"
  curl -fsSL -o "$T/$TGZ" "https://nodejs.org/dist/$NODE_V/$TGZ"
  curl -fsSL -o "$T/SHASUMS256.txt" "https://nodejs.org/dist/$NODE_V/SHASUMS256.txt"
  (cd "$T" && grep " $TGZ\$" SHASUMS256.txt | shasum -a 256 -c -)
  rm -rf "$H/node" && mkdir -p "$H/node"
  tar -xzf "$T/$TGZ" --strip-components 1 -C "$H/node"
  rm -rf "$T"
fi
export PATH="$H/node/bin:$PATH"

for d in house page; do rsync -a --delete "$SRC/$d/" "$H/$d/"; done
cp "$SRC/package.json" "$SRC/package-lock.json" "$H/"
(cd "$H" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)

D="$HOME/Desktop"
mkdir -p "$D/Me/how-to" "$D/Diary" "$D/Inbox" "$D/Outbox" "$D/Sessions"
for f in "$SRC"/guest/Me/*.md; do [[ -e "$D/Me/${f:t}" ]] || cp "$f" "$D/Me/"; done
# skills Anoop gives the house himself (not downloaded, so they don't wait as a card): vm/guest/give-skill.mjs
for k in "$SRC"/guest/Me/how-to/*(N/); do "$H/node/bin/node" "$SRC/guest/give-skill.mjs" "$k" "$D/Me/how-to" "$H"; done

if [[ -f "$SRC/auth.json" ]]; then
  mkdir -p "$HOME/.pi/agent" && chmod 700 "$HOME/.pi/agent"
  install -m 600 "$SRC/auth.json" "$HOME/.pi/agent/auth.json"
  rm -f "$SRC/auth.json"
  echo "Sign-in placed in ~/.pi/agent/auth.json"
fi

# pi's own settings: code mode on (DREAM 14), keeping whatever else is there
mkdir -p "$HOME/.pi/agent" && chmod 700 "$HOME/.pi/agent"
"$H/node/bin/node" -e '
const f = process.argv[1], fs = require("fs");
let s = {}; try { s = JSON.parse(fs.readFileSync(f, "utf8")); } catch {}
const t = new Set(s.defaultTools || []); t.add("+codemode"); s.defaultTools = [...t];
fs.writeFileSync(f, JSON.stringify(s, null, 2) + "\n");' "$HOME/.pi/agent/settings.json"

# Terminal does not bring old windows back after a restart (Stage 18): the house opens its own work
# windows, and copies of old ones came back as bare shells
defaults write com.apple.Terminal NSQuitAlwaysKeepsWindows -bool false

PLIST="$HOME/Library/LaunchAgents/com.glasshouse.house.plist"
mkdir -p "${PLIST:h}"
sed "s|HOME_DIR|$HOME|g" "$SRC/guest/com.glasshouse.house.plist" > "$PLIST"
U=$(id -u)
launchctl bootout "gui/$U/com.glasshouse.house" 2>/dev/null || true
# bootout returns before the old job is fully gone; bootstrap then fails with error 5, so retry
for i in 1 2 3 4 5; do launchctl bootstrap "gui/$U" "$PLIST" 2>/dev/null && break; sleep 1; done
launchctl print "gui/$U/com.glasshouse.house" >/dev/null

# the nightly pass (roll-ups, dreaming): loaded here, so it also runs once now (RunAtLoad), which
# catches up anything due
N="$HOME/Library/LaunchAgents/com.glasshouse.nightly.plist"
sed "s|HOME_DIR|$HOME|g" "$SRC/guest/com.glasshouse.nightly.plist" > "$N"
launchctl bootout "gui/$U/com.glasshouse.nightly" 2>/dev/null || true
for i in 1 2 3 4 5; do launchctl bootstrap "gui/$U" "$N" 2>/dev/null && break; sleep 1; done
launchctl print "gui/$U/com.glasshouse.nightly" >/dev/null
echo "House installed: $("$H/node/bin/node" -v), pi $(node "$H/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js" --version)"
