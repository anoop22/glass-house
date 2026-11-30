#!/bin/zsh
# All of the voice's checks, with recorded audio only (VO-6). Writes one log: what ran, which
# recorded files the voice heard (from the voice's own log), and whether the live mic was ever
# asked for (the page's count of getUserMedia calls, which the tests refuse). Nothing is played
# aloud: the browser runs with sound muted, and spoken replies are proved by transcription.
#   tools/voice-tests.sh [out dir]      (needs the keeper, its computer and the voice running)
set -u
cd "${0:A:h}/.."
OUT="${1:-docs/evidence/stage-6/vo-6}"
NODE="${NODE:-$HOME/.nvm/versions/node/v22.22.0/bin/node}"
VLOG="$HOME/Library/Application Support/Glass House/voice.log"
mkdir -p "$OUT"
LOG="$OUT/test-log.txt"
: > "$LOG"
say() { print -r -- "$*" | tee -a "$LOG"; }
FROM=$(wc -l < "$VLOG" 2>/dev/null || echo 0)
fails=0
run() {
  say ""; say "== $1"; shift
  "$@" 2>&1 | tee -a "$LOG"
  local s=${pipestatus[1]}
  say "-- exit $s"
  (( s == 0 )) || fails=$((fails + 1))
}
say "voice tests, $(date -u +%Y-%m-%dT%H:%M:%SZ), recorded audio only"
run "unit tests (no network)" "$NODE" --test test/voice.test.mjs
run "hearing recorded clips" "$NODE" tools/voice-hear.mjs
run "speaking a reply, heard back" "$NODE" tools/voice-speak.mjs "$OUT/speak" "$(cat docs/evidence/stage-6/vo-4-reply.md)"
run "mic and speaker in the chat, Mac path" "$NODE" tools/voice-check.mjs "$OUT/mac"
run "mic and speaker in the chat, phone path" "$NODE" tools/voice-check.mjs "$OUT/phone" --phone

say ""; say "== what the voice heard during this run (its own log)"
tail -n +$((FROM + 1)) "$VLOG" | grep '"event": "heard"' > "$OUT/voice-log-heard.jsonl"
"$NODE" -e '
const lines = require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const by = {};
for (const l of lines) by[l.source] = (by[l.source] || 0) + 1;
for (const [k, n] of Object.entries(by)) console.log(`${n.toString().padStart(4)}  ${k}`);
const mic = lines.filter((l) => !l.source.startsWith("file:")).length;
console.log(`hearings: ${lines.length}; from a recorded file: ${lines.length - mic}; from anything else (the mic): ${mic}`);
process.exit(mic ? 1 : 0);' "$OUT/voice-log-heard.jsonl" | tee -a "$LOG"
(( ${pipestatus[1]} == 0 )) || fails=$((fails + 1))
for side in mac phone; do
  say "$side page: $("$NODE" -e 'const r=require(process.argv[1]).result; console.log(`live mic opened ${r.micOpened} times, getUserMedia tried ${r.micTries} times, recorded files fed: ${r.recordedFilesUsed.join(", ")}`)' "$PWD/$OUT/$side/log.json")"
done
say ""; say "failures: $fails"
exit $fails
