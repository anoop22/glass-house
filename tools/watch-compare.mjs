// HS-3 check against a live house: page A watches from before the prompt, page B connects
// mid-run. Each rebuilds the conversation with the page's own code (page/conversation.js). At the
// end, B's catch-up plus live events must equal A's events since the run began, and both must draw
// the same blocks.
//   node tools/watch-compare.mjs "prompt" [joinAfterMs]
import { Conversation } from "../page/conversation.js";

const base = `http://127.0.0.1:${process.env.GLASS_HOUSE_PORT || 4870}`;
const [text, joinAfter = "2500"] = process.argv.slice(2);

function watch(name) {
  const w = { name, snapshot: null, live: [], conv: null, settled: null };
  w.done = new Promise((resolve) => {
    fetch(`${base}/api/stream`).then(async (res) => {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const msg = JSON.parse(buf.slice(6, i));
          buf = buf.slice(i + 2);
          if (msg.kind === "snapshot" && !w.snapshot) {
            w.snapshot = msg;
            w.conv = Conversation.from(msg);
          } else if (msg.kind === "pi" && w.snapshot) {
            w.live.push(msg.ev);
            w.conv.apply(msg.ev);
            if (msg.ev.type === "agent_settled") {
              w.settled = Date.now();
              reader.cancel();
              return resolve(w);
            }
          }
        }
      }
    });
  });
  return w;
}

const a = watch("A");
await new Promise((r) => setTimeout(r, 300));
await fetch(`${base}/api/prompt`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
await new Promise((r) => setTimeout(r, Number(joinAfter)));
const b = watch("B");
await Promise.all([a.done, b.done]);

const deltas = (evs) => evs.filter((e) => e.assistantMessageEvent?.type?.endsWith("_delta")).map((e) => e.assistantMessageEvent.delta);
const aRun = a.live;
const bRun = [...(b.snapshot.run?.events || []), ...b.live];
const same = JSON.stringify(aRun) === JSON.stringify(bRun);
const blocksA = JSON.stringify(a.conv.blocks());
const blocksB = JSON.stringify(b.conv.blocks());
console.log(`A watched from the start: ${aRun.length} events, ${deltas(aRun).length} deltas`);
console.log(`B joined after ${joinAfter} ms: caught up on ${b.snapshot.run?.events.length ?? 0} events, then ${b.live.length} live`);
console.log(`B's history from the file: ${b.snapshot.history.length} messages (A's: ${a.snapshot.history.length})`);
console.log(`event streams identical: ${same}`);
console.log(`deltas identical, in order: ${JSON.stringify(deltas(aRun)) === JSON.stringify(deltas(bRun))}`);
console.log(`drawn blocks identical: ${blocksA === blocksB}`);
const reply = a.conv.blocks().filter((x) => x.type === "text").map((x) => x.text).join("\n");
console.log(`reply (${reply.length} chars): ${reply.slice(0, 160).replace(/\n/g, " ")}…`);
process.exit(same && blocksA === blocksB ? 0 : 1);
