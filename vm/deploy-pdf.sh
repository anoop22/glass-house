#!/bin/zsh
# Builds Make PDF on this Mac and puts it in its computer as ~/House/MakePDF.app (Stage 19). Like
# vm/deploy-screen.sh, it crosses in a fresh, uniquely named folder in lume's shared folder.
#   vm/deploy-pdf.sh
set -eu
cd "${0:A:h}/.."
VM="${GLASS_HOUSE_VM:-glass-house}"
LUME="${GLASS_HOUSE_LUME:-/opt/homebrew/bin/lume}"
WALL="${GLASS_HOUSE_DATA:-$HOME/Library/Application Support/Glass House}/computer/wall"
pdf/build.sh
F="makepdf-$(date +%Y%m%d-%H%M%S)-$RANDOM"
OUT="$WALL/$F"
trap 'rm -rf "$OUT"' EXIT
mkdir -p "$OUT"
ditto pdf/build/MakePDF.app "$OUT/MakePDF.app"
G="/Volumes/My Shared Files/wall/$F"
"$LUME" ssh "$VM" "rm -rf ~/House/MakePDF.app && ditto '$G/MakePDF.app' ~/House/MakePDF.app && xattr -cr ~/House/MakePDF.app && codesign --verify ~/House/MakePDF.app && echo 'Make PDF is in its computer'" --timeout 120
