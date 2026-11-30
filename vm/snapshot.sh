#!/bin/zsh
# Snapshots of its computer, kept as VMs named <vm>-snap-YYYYMMDD-HHMMSS that `lume ls` lists.
#
#   snapshot.sh                 take one now, then keep only the newest $GLASS_HOUSE_KEEP (5)
#   snapshot.sh prune           prune only
#   snapshot.sh restore <snap>  make the VM a copy of <snap> again (the VM must be stopped)
#
# lume refuses to clone a running VM, and stopping it every night would cut off whatever it is
# doing. So this does what lume's clone does underneath: an APFS copy-on-write copy of the VM's
# folder (`cp -c`, under a second, costing only blocks that change later), after `sync` inside
# so nothing is left in its memory. A snapshot of a running VM is what a sudden power cut would
# leave; macOS recovers from that on boot. Each snapshot gets its own network (MAC) address, as a
# lume clone does, so lume never mistakes it for the running VM; a restored VM keeps the VM's
# own address, so it comes back on the same IP.
#
# Run nightly by launchd (vm/install.sh copies this file outside the Desktop, where launchd may
# read it without macOS asking for Desktop access). Plain zsh, python3 and the lume CLI only.
set -u
VM="${GLASS_HOUSE_VM:-glass-house}"
KEEP="${GLASS_HOUSE_KEEP:-5}"
LUME="${GLASS_HOUSE_LUME:-/opt/homebrew/bin/lume}"
HOME_DIR="${GLASS_HOUSE_LUME_HOME:-$HOME/.lume}"
LOG="${GLASS_HOUSE_DATA:-$HOME/Library/Application Support/Glass House}/computer/snapshots.log"
mkdir -p "${LOG:h}"
say() { print -r -- "$(date '+%Y-%m-%d %H:%M:%S') $*" | tee -a "$LOG"; }
running() { pgrep -f "lume run $VM( |\$)" >/dev/null; }

# set_mac <config.json> <mac|random>
set_mac() {
  /usr/bin/python3 - "$1" "$2" <<'PY'
import json, os, sys
path, mac = sys.argv[1], sys.argv[2]
if mac == "random":
    b = bytearray(os.urandom(6)); b[0] = (b[0] & 0xFC) | 0x02  # locally administered, unicast
    mac = ":".join(f"{x:02x}" for x in b)
c = json.load(open(path)); c["macAddress"] = mac
json.dump(c, open(path + ".new", "w"), indent=2); os.replace(path + ".new", path)
PY
}
mac_of() { /usr/bin/python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["macAddress"])' "$1"; }

snaps() { ls -1 "$HOME_DIR" 2>/dev/null | grep -E "^$VM-snap-[0-9]{8}-[0-9]{6}\$" | sort; }

case "${1:-take}" in
take)
  [[ -f "$HOME_DIR/$VM/config.json" ]] || { say "no VM named $VM"; exit 1; }
  if running; then
    "$LUME" ssh "$VM" sync --timeout 30 >/dev/null 2>&1 && say "flushed $VM's disk" || say "could not flush $VM's disk; copying anyway"
  fi
  NAME="$VM-snap-$(date +%Y%m%d-%H%M%S)"
  # sessions.json and .native-display-owner.json belong to the running VM's lume process
  if cp -c -R "$HOME_DIR/$VM" "$HOME_DIR/$NAME" && rm -f "$HOME_DIR/$NAME/sessions.json" "$HOME_DIR/$NAME/.native-display-owner.json" \
      && set_mac "$HOME_DIR/$NAME/config.json" random; then
    say "took $NAME"
  else
    rm -rf "$HOME_DIR/$NAME"; say "snapshot failed: $NAME"; exit 1
  fi
  ;;
restore)
  SNAP="${2:-}"
  [[ -n "$SNAP" && -f "$HOME_DIR/$SNAP/config.json" ]] || { say "no snapshot named '$SNAP'"; exit 1; }
  if running; then say "$VM is running; stop it before restoring"; exit 1; fi
  MAC=$(mac_of "$HOME_DIR/$VM/config.json")
  rm -rf "$HOME_DIR/$VM.restoring"
  cp -c -R "$HOME_DIR/$SNAP" "$HOME_DIR/$VM.restoring" && set_mac "$HOME_DIR/$VM.restoring/config.json" "$MAC" || { say "restore failed"; rm -rf "$HOME_DIR/$VM.restoring"; exit 1; }
  rm -rf "$HOME_DIR/$VM" && mv "$HOME_DIR/$VM.restoring" "$HOME_DIR/$VM"
  say "restored $VM from $SNAP"
  exit 0
  ;;
prune) ;;
*) print -u2 "usage: snapshot.sh [take|prune|restore <snapshot>]"; exit 2 ;;
esac

ALL=("${(@f)$(snaps)}")
ALL=(${ALL:#})
if (( ${#ALL} > KEEP )); then
  for old in "${ALL[@]:0:$(( ${#ALL} - KEEP ))}"; do
    rm -rf "$HOME_DIR/$old" && say "pruned $old" || say "could not prune $old"
  done
fi
