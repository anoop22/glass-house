// Sending a file to a page or an app (Stage 19, RV-3/RV-4). Every file goes with its real type and
// its length, and answers byte ranges: WebKit's and AVFoundation's players ask for a range first
// and give up on a file that comes as application/octet-stream in one piece (the promo showed as
// garbled text on the Mac and would not play on the iPhone, 24 Nov).
import { createReadStream, statSync } from "node:fs";
import { basename, extname } from "node:path";

export const TYPES = {
  ".pdf": "application/pdf",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".json": "application/json",
  ".html": "text/html; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".m4v": "video/x-m4v",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".aiff": "audio/aiff",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".zip": "application/zip",
};

export const typeOf = (name) => TYPES[extname(String(name)).toLowerCase()] || "application/octet-stream";

// One range of the form bytes=a-b, bytes=a- or bytes=-n; null for none or one we can't serve whole
// (several ranges at once: the whole file is sent instead, which a client must accept).
export function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || "").trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start;
  let end;
  if (m[1] === "") {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return { unsatisfiable: true };
  return { start, end };
}

export function sendFile(req, res, file, { name = basename(file) } = {}) {
  const size = statSync(file).size;
  const head = {
    "Content-Type": typeOf(name),
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };
  const r = parseRange(req.headers.range, size);
  if (r?.unsatisfiable) {
    res.writeHead(416, { ...head, "Content-Range": `bytes */${size}` });
    return res.end();
  }
  if (r) {
    res.writeHead(206, { ...head, "Content-Range": `bytes ${r.start}-${r.end}/${size}`, "Content-Length": r.end - r.start + 1 });
    if (req.method === "HEAD") return res.end();
    return createReadStream(file, { start: r.start, end: r.end }).pipe(res);
  }
  res.writeHead(200, { ...head, "Content-Length": size });
  if (req.method === "HEAD") return res.end();
  createReadStream(file).pipe(res);
}
