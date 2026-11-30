#!/bin/zsh
# The move itself (Stage 23, MS-3): everything the house knows, from the VM on the M1 Max to the Mac
# Studio, checked file for file. Run on the M1 Max:
#   zsh studio/copy.sh <backup folder on the Studio>
#
# The house inside the VM is stopped first, and the dated backup (MS-2) is taken from it then and
# checked against it, so the backup is the house as it stopped. The live copy is made from that
# backup on the Studio's own disk (no second trip over Wi-Fi), and checked against the VM again.
# The VM's streams are built from a list of files that can actually be read (studio/readable.mjs).
# Needs ~/.ssh/gh-vm.conf with hosts gh-vm (the VM, user lume) and studio (the Mac Studio).
set -eu
cd "${0:A:h}"
B="${1:?the backup folder on the Studio, e.g. ~/Glass House Backups/2026-11-26-before-move}"
SSH=(ssh -F "$HOME/.ssh/gh-vm.conf")
NODE="${GLASS_HOUSE_NODE:-$HOME/.nvm/versions/node/v22.22.0/bin/node}"
OUT="${GLASS_HOUSE_COPY_OUT:-$PWD/copy-out}"
mkdir -p "$OUT"
# what moves, from the VM user's home to his home on the Studio (same relative paths)
WHAT=(House Desktop Downloads .pi .claude .claude.json .codex .gemini .npm-global .npmrc .local .zshenv
  "Library/Application Support/Glass House" Library/Logs/glass-house.log Library/Logs/glass-house-figure.log
  Library/Logs/glass-house-live.log Library/Logs/glass-house-screen.log Library/Logs/glass-house-nightly.out)
q=""; for w in $WHAT; do q+=" ${(q)w}"; done
ONLY=""; for w in $WHAT; do ONLY+=" --only ${(q)w}"; done

echo "copying from the backup into place on the Studio"
"${SSH[@]}" studio "cd ${(q)B}/vm-home && for w in $q; do [ -e \"\$w\" ] || continue; mkdir -p \"\$HOME/\$(dirname \"\$w\")\"; ditto \"\$w\" \"\$HOME/\$w\"; done"

# the Mac side's keeper files (the pairing token, the push key, the act key, shared links, logs),
# but not its lume plumbing (computer/: the VM's VNC password, pid, shared folder) or Stage 1's
# house on the Mac (sessions/, logs/)
echo "copying the keeper's files from this Mac"
(cd "$HOME/Library/Application Support/Glass House" && tar -cf - --exclude ./computer --exclude ./sessions --exclude ./logs .) |
  "${SSH[@]}" studio 'mkdir -p "$HOME/Library/Application Support/Glass House Keeper" && cd "$HOME/Library/Application Support/Glass House Keeper" && tar -xpf -'
(cd "$HOME/Glass House" && tar -cf - .) | "${SSH[@]}" studio 'mkdir -p "$HOME/Glass House" && cd "$HOME/Glass House" && tar -xpf -'

# file for file: a manifest of everything that moved, made the same way on each side, compared
echo "manifests"
"${SSH[@]}" gh-vm 'cat > /tmp/gh-manifest.mjs' < manifest.mjs
"${SSH[@]}" gh-vm "~/House/node/bin/node /tmp/gh-manifest.mjs ~ $ONLY" > "$OUT/vm.txt"
"${SSH[@]}" studio "~/House/node/bin/node ~/glass-house/studio/manifest.mjs ~ $ONLY" > "$OUT/studio.txt"
"$NODE" manifest.mjs --compare "$OUT/vm.txt" "$OUT/studio.txt" > "$OUT/compare.txt" || true
tail -1 "$OUT/compare.txt"
