#!/bin/zsh
# Builds the screen helper on this Mac and puts it in its computer (vm/guest/setup-screen.sh
# does the work inside). Like vm/deploy.sh, files cross in a fresh, uniquely named folder in lume's
# shared folder, removed afterwards, because the guest may see a stale view of one it has seen.
#   vm/deploy-screen.sh
set -eu
cd "${0:A:h}/.."
VM="${GLASS_HOUSE_VM:-glass-house}"
LUME="${GLASS_HOUSE_LUME:-/opt/homebrew/bin/lume}"
WALL="${GLASS_HOUSE_DATA:-$HOME/Library/Application Support/Glass House}/computer/wall"
screen/build.sh
F="screen-$(date +%Y%m%d-%H%M%S)-$RANDOM"
OUT="$WALL/$F"
trap 'rm -rf "$OUT"' EXIT
mkdir -p "$OUT/guest"
ditto screen/build/Screen.app "$OUT/Screen.app"
cp vm/guest/setup-screen.sh vm/guest/com.glasshouse.screen.plist "$OUT/guest/"
G="/Volumes/My Shared Files/wall/$F"
"$LUME" ssh "$VM" "zsh '$G/guest/setup-screen.sh' '$G'" --timeout 300
