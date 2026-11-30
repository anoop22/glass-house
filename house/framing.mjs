// JSONL framing for pi's RPC pipe. Lines are split on LF bytes only: Node's readline also splits
// on U+2028/U+2029, which are legal inside JSON strings, and would cut a record in half.
export function lineSplitter(onLine) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);
    let i;
    while ((i = buf.indexOf(0x0a)) >= 0) {
      let line = buf.subarray(0, i).toString("utf8");
      buf = buf.subarray(i + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line.trim()) onLine(line);
    }
  };
}

export const frame = (obj) => JSON.stringify(obj) + "\n";
