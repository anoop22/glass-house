// Links he shares to Glass House (Stage 20, SL-2), from the iPhone's share sheet (through the door)
// or the Mac's share menu. The keeper takes each one at once and keeps it in a file on this Mac
// before answering, so a share is never lost or kept waiting while the house is busy, restarting
// or its computer is off; then it hands it to the house's Library, and again every few seconds
// until the house has it. The file is the record: one line per share, and one when it arrived.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

const RETRY_MS = 8000;

export class Shares {
  constructor({ file, house, log = () => {} }) {
    Object.assign(this, { file, house, log });
    mkdirSync(dirname(file), { recursive: true });
    this.sending = null;
    this.timer = setInterval(() => this.deliver().catch(() => {}), RETRY_MS);
    this.timer.unref?.();
  }

  records() {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  // shares not yet in the house's Library, oldest first
  pending() {
    const done = new Set();
    const shares = [];
    for (const r of this.records()) {
      if (r.delivered) done.add(r.delivered);
      else if (r.url) shares.push(r);
    }
    return shares.filter((s) => !done.has(s.id));
  }

  // One share in. Returns at once; the house gets it now if it can, or on the next try. Sage sends
  // its own id with each link (stable across its retries): a repeat of one already taken is
  // answered as taken, not kept twice. Sage's summary, plain description and save time go along.
  take({ url, note, title, from, id = null, summary = null, about = null, savedAt = null }) {
    const u = String(url || "").trim();
    if (!/^https?:\/\/\S+$/i.test(u)) throw Object.assign(new Error("That is not a web address."), { status: 400 });
    const sourceId = id ? String(id).slice(0, 80) : null;
    if (sourceId) {
      const before = this.records().find((r) => r.sourceId === sourceId);
      if (before) return { saved: true, already: true, id: before.id, waiting: this.pending().length };
    }
    const saved = savedAt && !Number.isNaN(Date.parse(savedAt)) ? new Date(savedAt).toISOString() : null;
    const cut = (v, n) => (v ? String(v).slice(0, n) : null);
    const s = { id: randomUUID(), ...(sourceId ? { sourceId } : {}), at: new Date().toISOString(), ...(saved ? { savedAt: saved } : {}), url: u.slice(0, 2000), note: cut(note, 4000), title: cut(title, 300), summary: cut(summary, 4000), about: cut(about, 6000), from: String(from || "Glass House").slice(0, 40) };
    appendFileSync(this.file, JSON.stringify(s) + "\n");
    this.log(`library: a link shared from ${s.from}, kept on the Mac: ${s.url}`);
    this.deliver().catch(() => {});
    return { saved: true, id: s.id, waiting: this.pending().length };
  }

  // one delivery pass at a time: each call runs a pass after the one before it
  deliver() {
    this.sending = (this.sending || Promise.resolve()).then(() => this.deliverAll()).catch(() => {});
    return this.sending;
  }

  async deliverAll() {
    const base = this.house();
    if (!base) return;
    try {
      for (const s of this.pending()) {
        const r = await fetch(`${base}/api/library/add`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: s.url, note: s.note, title: s.title, summary: s.summary, about: s.about, from: s.from, saved: s.savedAt || s.at, id: s.sourceId || null }),
          signal: AbortSignal.timeout(10000),
        });
        const j = await r.json().catch(() => ({}));
        if (r.status === 400) {
          // the house can't use it (not a page): recorded as given up, so it isn't tried forever
          appendFileSync(this.file, JSON.stringify({ delivered: s.id, at: new Date().toISOString(), refused: j.error || "refused" }) + "\n");
          this.log(`library: the house refused a share (${j.error}): ${s.url}`);
          continue;
        }
        if (!r.ok) break;
        appendFileSync(this.file, JSON.stringify({ delivered: s.id, at: new Date().toISOString(), file: j.link?.file || null, added: j.added }) + "\n");
        this.log(`library: in the Library: ${s.url} (${j.added ? "new" : "saved again"}; ${j.total} links)`);
      }
    } catch {
      // the house is away: the next try takes it
    }
  }
}
