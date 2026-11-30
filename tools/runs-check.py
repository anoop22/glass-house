#!/usr/bin/env python3
"""Stage 21 check: the five longest runs worked out again from pi's session files by separate code
(not page/conversation.js), to set beside the house's GET /api/runs. Run inside its computer:
    python3 runs-check.py ~/Desktop/Sessions
A run: his message (not one right after a tool's answer, not the house's own deep-research word)
to the last record before his next one; timed only if it ended in a final answer. Runs it started
itself ([woke: ...]) are left out."""
import json
import os
import sys
from datetime import datetime

DEBUG = False


def when(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def text(m):
    c = m.get("content")
    if isinstance(c, str):
        return c
    return "".join(x.get("text", "") for x in c or [] if x.get("type") == "text")


def runs(path, inner):
    by_id, body = {}, []
    for line in open(path):
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if e.get("type") == "session":
            continue
        by_id[e.get("id")] = e
        body.append(e)
    chain, e = [], body[-1] if body else None
    while e:
        chain.append(e)
        e = by_id.get(e.get("parentId"))
    msgs = [e for e in reversed(chain) if e.get("type") == "message" and e["message"].get("role") != "system"]
    out, cur, prev = [], None, None
    for e in msgs:
        m = e["message"]
        said = text(m) if m["role"] == "user" else ""
        house = cur and said.startswith("[deep research:") and ("the house" in said.split("]")[0] or "resumed" in said.split("]")[0])
        if m["role"] == "user" and not (prev and prev["role"] == "toolResult") and not house:
            cur = {"start": when(e["timestamp"]), "asked": said, "end": None, "final": False, "calls": 0, "ids": set(), "models": set()}
            out.append(cur)
        elif cur:
            cur["end"] = when(e["timestamp"])
            cur["final"] = m["role"] == "assistant" and m.get("stopReason") in ("stop", "length", "error", "aborted")
            if m["role"] == "assistant":
                if m.get("model"):
                    cur["models"].add(m["model"])
                for c in m.get("content") or []:
                    if c.get("type") == "toolCall":
                        cur["calls"] += 1
                        cur["ids"].add(c["id"])
            s = (m.get("details") or {}).get("specialist") if m["role"] == "toolResult" else None
            if s:
                cur["calls"] += sum(1 for i in s.get("items", []) if i.get("k") == "tool")
                cur["models"].update(x for x in str(s.get("model") or "").split("+") if x)
        prev = m
    for r in out:
        for rec in inner:
            if rec.get("parent") in r["ids"]:
                r["calls"] += 1
                s = rec.get("specialist")
                if s:
                    r["calls"] += sum(1 for i in s.get("items", []) if i.get("k") == "tool")
                    r["models"].update(x for x in str(s.get("model") or "").split("+") if x)
    return [r for r in out if r["final"] and r["end"] and not r["asked"].startswith("[woke:")]


def main(folder):
    every = []
    for n in sorted(os.listdir(folder)):
        if not n.endswith(".jsonl"):
            continue
        ip = os.path.join(folder, "inner", n)
        inner = [json.loads(l) for l in open(ip) if l.strip()] if os.path.exists(ip) else []
        for r in runs(os.path.join(folder, n), inner):
            r["file"] = n
            every.append(r)
    every.sort(key=lambda r: r["end"] - r["start"], reverse=True)
    print(json.dumps([{"file": r["file"], "ms": round((r["end"] - r["start"]) * 1000), "calls": r["calls"], "models": sorted(r["models"]), "asked": r["asked"][:60]} for r in every[:5]], indent=1))


if __name__ == "__main__":
    main(sys.argv[1])
