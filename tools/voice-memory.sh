#!/bin/zsh
# Samples the voice's memory from outside every 5 s: the front's and the worker's footprint
# (macOS `footprint`, which counts swapped and compressed pages too) and RSS, and the Mac's swap.
#   tools/voice-memory.sh <seconds> > memory.tsv
END=$(( $(date +%s) + ${1:-300} ))
print "time\tfront_mb\tworker_pid\tworker_footprint_mb\tworker_rss_mb\tswap_used_mb"
while (( $(date +%s) < END )); do
  F=$(lsof -tiTCP:4874 -sTCP:LISTEN | head -1)
  W=$(pgrep -f "voice/server.py --worker" | head -1)
  fp() { [[ -n "$1" ]] && footprint "$1" 2>/dev/null | sed -n 's/.*Footprint: \([0-9.]*\) \([KMG]B\).*/\1 \2/p' | awk '{print ($2=="GB")?$1*1024:($2=="KB")?$1/1024:$1}' || print -; }
  RSS=$([[ -n "$W" ]] && ps -o rss= -p "$W" | awk '{printf "%d", $1/1024}' || print -)
  SWAP=$(sysctl -n vm.swapusage | sed -n 's/.*used = \([0-9.]*\)M.*/\1/p')
  print "$(date +%H:%M:%S)\t$(fp $F)\t${W:--}\t$(fp $W)\t$RSS\t$SWAP"
  sleep 5
done
