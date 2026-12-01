/**
 * Subsequence match of one word with a score: consecutive letters and word
 * starts count more; null when `word` is not a subsequence of `text`.
 */
function wordScore(t: string, word: string): number | null {
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (const ch of word) {
    const at = t.indexOf(ch, ti);
    if (at < 0) return null;
    const wordStart = at === 0 || /[\s\-_./:«(]/.test(t[at - 1] ?? ' ');
    score += 1 + (at === prev + 1 ? 3 : 0) + (wordStart ? 2 : 0);
    prev = at;
    ti = at + 1;
  }
  return score;
}

/**
 * Case-insensitive fuzzy score; every space-separated word of `query` must
 * match on its own, in any order ("connect prod" finds "prod … connect").
 */
export function fuzzyScore(text: string, query: string): number | null {
  const t = text.toLowerCase();
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 0;
  let score = 0;
  for (const w of words) {
    const s = wordScore(t, w);
    if (s === null) return null;
    score += s;
  }
  // Shorter texts first when equally good.
  return score - t.length / 100;
}

export function fuzzyFilter<T>(items: T[], query: string, text: (item: T) => string): T[] {
  if (!query.trim()) return items;
  return items
    .map((item, i) => ({ item, i, s: fuzzyScore(text(item), query) }))
    .filter((x): x is { item: T; i: number; s: number } => x.s !== null)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.item);
}
