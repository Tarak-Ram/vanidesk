import { KnowledgeEntry } from './types';

const STOP_WORDS = new Set(
  'a about after an and any are at be before can do does for from have how if i in is it me my of on or our please so that the there this to we what when where which will with you your'.split(
    ' ',
  ),
);

/** Lowercase words without stop words. A plural "s" is dropped so "prices" matches "price". */
function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1 && !STOP_WORDS.has(w))
      .map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)),
  );
}

/** Keyword search: each query word scores 2 if it is in the title and 1 if it is in the text. */
export function searchKnowledge(entries: KnowledgeEntry[], query: string, k = 3): KnowledgeEntry[] {
  const want = [...words(query)];
  return entries
    .map((e) => {
      const title = words(e.title);
      const text = words(e.text);
      return { e, score: want.reduce((n, w) => n + (title.has(w) ? 2 : 0) + (text.has(w) ? 1 : 0), 0) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map(({ e }) => ({ title: e.title, text: e.text }));
}
