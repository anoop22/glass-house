#!/bin/zsh
# Copies the house into its computer and (re)starts it there (vm/guest/setup.sh does the work
# inside). Files go through lume's shared folder in a fresh, uniquely named folder, removed
# afterwards, because the guest may see a stale view of a folder it has seen before.
#   vm/deploy.sh             the house's code and the Desktop folders
#   vm/deploy.sh --sign-in   also pi's OpenRouter sign-in (only that entry, never shown)
set -eu
cd "${0:A:h}/.."
VM="${GLASS_HOUSE_VM:-glass-house}"
LUME="${GLASS_HOUSE_LUME:-/opt/homebrew/bin/lume}"
WALL="${GLASS_HOUSE_DATA:-$HOME/Library/Application Support/Glass House}/computer/wall"
F="deploy-$(date +%Y%m%d-%H%M%S)-$RANDOM"
OUT="$WALL/$F"
trap 'rm -rf "$OUT"' EXIT
mkdir -p "$OUT/guest"
rsync -a house page "$OUT/"
# the public half of the key that signs his yes to an action held as him (vm/actkey.mjs)
PUB="$("${GLASS_HOUSE_NODE:-$HOME/.nvm/versions/node/v22.22.0/bin/node}" vm/actkey.mjs)"
cp "$PUB" "$OUT/house/act-key.pub"
cp package.json package-lock.json "$OUT/"
rsync -a vm/guest/ "$OUT/guest/"
if [[ "${1:-}" == --sign-in ]]; then
  umask 077
  /usr/bin/python3 - "$HOME/paperclip-local/pi-agent/auth.json" "$OUT/auth.json" <<'PY'
import json, sys
src, dst = sys.argv[1], sys.argv[2]
entry = json.load(open(src))["openrouter"]
json.dump({"openrouter": entry}, open(dst, "w"))
PY
fi
G="/Volumes/My Shared Files/wall/$F"
"$LUME" ssh "$VM" "zsh '$G/guest/setup.sh' '$G'" --timeout 900
