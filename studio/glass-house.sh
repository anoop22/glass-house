#!/bin/zsh
# Glass House on the Mac Studio, all of it at once: the keeper, the house, the screen helper, the
# figure, the live view, the nightly pass and the backup (launchd agents that studio/setup.sh wrote).
#   zsh ~/glass-house/studio/glass-house.sh stop     everything off, its ports closed, its voice ended
#   zsh ~/glass-house/studio/glass-house.sh start    everything on again
#   zsh ~/glass-house/studio/glass-house.sh status   each agent and its pid, and Glass's own state
# Stopping and starting part of it by hand left the helpers off on 27 Nov; the keeper now loads any that
# are missing when it starts (vm/host.mjs), and this keeps the two directions the same.
# Glass itself (dev.glassdesk.host, the screen pane's stream) is left running either way.
set -u
U=$(id -u)
LA="$HOME/Library/LaunchAgents"
# the screen helper before the house (the house asks it for pictures), the keeper last
AGENTS=(screen house figure live nightly backup keeper)

state() {
  # "not running" for a loaded job between its scheduled runs (nightly, backup); "off" when not loaded
  launchctl print "gui/$U/com.glasshouse.$1" 2>/dev/null | awk '/^\tstate =/ {sub(/^\tstate = /, ""); s=$0} /^\tpid =/ {p=$3} END {print (s ? (s == "not running" ? "loaded, waits for its time" : s) : "off") (p ? " (pid " p ")" : "")}'
}

case "${1:-status}" in
  stop)
    for a in keeper ${AGENTS[@]:#keeper}; do launchctl bootout "gui/$U/com.glasshouse.$a" 2>/dev/null; done
    pkill -f "glass-house/voice/server.py" 2>/dev/null
    sleep 1
    ;;
  start)
    for a in $AGENTS; do
      [[ -f "$LA/com.glasshouse.$a.plist" ]] || { echo "$a: no plist at $LA (run studio/setup.sh)"; continue; }
      launchctl print "gui/$U/com.glasshouse.$a" >/dev/null 2>&1 && continue
      # a job just booted out may not be gone yet, and bootstrap then fails with error 5: try again
      for i in 1 2 3 4 5; do launchctl bootstrap "gui/$U" "$LA/com.glasshouse.$a.plist" 2>/dev/null && break; sleep 1; done
    done
    sleep 2
    ;;
  status) ;;
  *) echo "usage: zsh $0 start|stop|status"; exit 2 ;;
esac

for a in $AGENTS; do printf "%-8s %s\n" "$a" "$(state $a)"; done
G="$HOME/.glass/bin/glass"
[[ -x "$G" ]] && printf "%-8s %s\n" glass "$("$G" status --json 2>/dev/null | /usr/bin/python3 -c 'import json,sys; s=json.load(sys.stdin); t=s.get("status",{}); print(("running" if s.get("running") else "off") + ", capturing " + str(t.get("capturing")) + ", input " + str(t.get("accessibility")))' 2>/dev/null)"
