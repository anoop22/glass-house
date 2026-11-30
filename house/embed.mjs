// Meaning-based search's numbers (Stage 20, SL-3): each text turned into 384 numbers by a small
// embedding model that runs inside its computer, on its own CPU. No paid API, nothing sent out.
// The model (BAAI's bge-small-en-v1.5, 8-bit, about 34 MB) is fetched from Hugging Face once and
// kept in the house's data folder, so a deploy (npm ci) does not lose it.
import { join } from "node:path";
import { homedir } from "node:os";

const MODEL = process.env.GLASS_HOUSE_EMBED_MODEL || "Xenova/bge-small-en-v1.5";
let pipe = null;

async function load() {
  if (!pipe) {
    pipe = (async () => {
      const t = await import("@huggingface/transformers");
      t.env.cacheDir = join(process.env.GLASS_HOUSE_DATA || join(homedir(), "Library/Application Support/Glass House"), "models-cache");
      return t.pipeline("feature-extraction", MODEL, { dtype: "q8" });
    })();
    pipe.catch(() => (pipe = null));
  }
  return pipe;
}

// bge's own advice: a question is embedded with this instruction in front, a stored text without
const QUERY = "Represent this sentence for searching relevant passages: ";

// Texts to unit vectors (plain arrays), in the order given.
export async function embed(texts, { query = false } = {}) {
  const f = await load();
  const out = [];
  for (const t of texts) {
    const r = await f((query ? QUERY : "") + String(t).slice(0, 2000), { pooling: "cls", normalize: true });
    out.push(Array.from(r.data, (x) => Math.round(x * 1e5) / 1e5));
  }
  return out;
}

export const cosine = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

export const embedModel = MODEL;
