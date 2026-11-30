#!/bin/zsh
# Builds the live view wallpaper app on this Mac and puts it on its computer as its wallpaper (vm/guest/setup-live.sh
# does the work inside). Like vm/deploy.sh, files cross in a fresh, uniquely named folder in lume's
# shared folder, removed afterwards, because the guest may see a stale view of one it has seen.
#   vm/deploy-live.sh
set -eu
cd "${0:A:h}/.."
VM="${GLASS_HOUSE_VM:-glass-house}"
LUME="${GLASS_HOUSE_LUME:-/opt/homebrew/bin/lume}"
WALL="${GLASS_HOUSE_DATA:-$HOME/Library/Application Support/Glass House}/computer/wall"
live/build.sh
F="live-$(date +%Y%m%d-%H%M%S)-$RANDOM"
OUT="$WALL/$F"
trap 'rm -rf "$OUT"' EXIT
mkdir -p "$OUT/guest"
ditto live/build/Live.app "$OUT/Live.app"
cp vm/guest/setup-live.sh vm/guest/com.glasshouse.live.plist "$OUT/guest/"
G="/Volumes/My Shared Files/wall/$F"
"$LUME" ssh "$VM" "zsh '$G/guest/setup-live.sh' '$G'" --timeout 300
