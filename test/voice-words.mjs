// Words of a sentence for comparing what was said with what was heard: lower case, punctuation
// gone, numbers written out to ten and the usual contractions opened, so "I've" and "I have",
// "40" and "forty" are not counted as mistakes the voice did not make.
const NUM = { 0: "zero", 1: "one", 2: "two", 3: "three", 4: "four", 5: "five", 6: "six", 7: "seven", 8: "eight", 9: "nine", 10: "ten", 40: "forty" };
const OPEN = { colour: "color", "i've": "i have", "you're": "you are", "it's": "it is", "i'm": "i am", "i'll": "i will", "that's": "that is", "don't": "do not", "can't": "can not", "won't": "will not" };

export function words(text) {
  return String(text)
    .toLowerCase()
    .replace(/[’]/g, "'")
    .split(/[^a-z0-9']+/)
    .filter(Boolean)
    .flatMap((w) => (OPEN[w] || NUM[w] || w).split(" "));
}

export function wer(said, heard) {
  const r = words(said);
  const h = words(heard);
  let d = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const next = [i];
    for (let j = 1; j <= h.length; j++) next[j] = Math.min(d[j] + 1, next[j - 1] + 1, d[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    d = next;
  }
  return d[h.length] / Math.max(r.length, 1);
}
