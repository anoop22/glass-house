#!/bin/zsh
# Runs a shell script inside its computer in the logged-in session, where the keychain is open
# (Claude Code and agy keep their sign-ins there, so a plain `lume ssh` sees them signed out).
# The script goes in through lume's shared folder; a one-shot launch agent runs it and is removed
# after. Its output (stdout and stderr) is printed here.
#   tools/gui-run.sh <script.sh> [timeout seconds, default 300]
set -eu
cd "${0:A:h}/.."
VM="${GLASS_HOUSE_VM:-glass-house}"
LUME="${GLASS_HOUSE_LUME:-/opt/homebrew/bin/lume}"
WALL="${GLASS_HOUSE_DATA:-$HOME/Library/Application Support/Glass House}/computer/wall"
SCRIPT="$1"
LIMIT="${2:-300}"
ID="guirun-$(date +%Y%m%d-%H%M%S)-$RANDOM"
OUT="$WALL/$ID"
trap 'rm -rf "$OUT"' EXIT
mkdir -p "$OUT"
cp "$SCRIPT" "$OUT/job.sh"
G="/Volumes/My Shared Files/wall/$ID"
"$LUME" ssh "$VM" "
set -e
D=\$HOME/.gui-run/$ID; mkdir -p \$D; cp '$G/job.sh' \$D/job.sh
P=\$HOME/Library/LaunchAgents/com.glasshouse.$ID.plist
cat > \$P <<PL
<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">
<plist version=\"1.0\"><dict>
<key>Label</key><string>com.glasshouse.$ID</string>
<key>ProgramArguments</key><array><string>/bin/zsh</string><string>-c</string><string>zsh \$D/job.sh > \$D/out.txt 2>&1; echo \\\$? > \$D/done</string></array>
<key>RunAtLoad</key><true/>
</dict></plist>
PL
launchctl bootstrap gui/\$(id -u) \$P
n=0; while [ ! -f \$D/done ] && [ \$n -lt $LIMIT ]; do sleep 1; n=\$((n+1)); done
launchctl bootout gui/\$(id -u)/com.glasshouse.$ID 2>/dev/null || true
rm -f \$P
cat \$D/out.txt
echo \"[exit \$(cat \$D/done 2>/dev/null || echo timeout)]\"
rm -rf \$D
" --timeout $((LIMIT + 60))
