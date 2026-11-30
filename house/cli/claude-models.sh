#!/bin/zsh
# Claude Code has no command that lists its models, but it says which model each of its own short
# names (opus, sonnet, haiku, fable) stands for today: its first event names it, before any model
# call is made. The app is stopped as soon as that line is out, so nothing is spent.
# Prints "<model id> <short name>" per line.
D=$(mktemp -d)
trap 'rm -rf $D' EXIT
cd $D
print -r -- '{"type":"user","message":{"role":"user","content":"."}}' > one.jsonl
for a in opus sonnet haiku fable; do
  ( sleep 20 ) | cat one.jsonl - | claude -p --input-format stream-json --output-format stream-json --verbose \
    --model $a --tools "" --strict-mcp-config --setting-sources "" --no-session-persistence > $a.out 2>/dev/null &
  for i in {1..100}; do sleep 0.1; grep -q '"subtype":"init"' $a.out && break; done
  pkill -f -- "--model $a --tools" 2>/dev/null
  id=$(grep -o '"model":"[^"]*"' $a.out | head -1 | cut -d'"' -f4)
  [[ -n $id ]] && print -r -- "$id $a"
done
