/**
 * The writing rules a script can judge (ci#406): text in, findings out, with no file or network.
 * The writing guide in `claude-rules/CLAUDE.md` holds the rest, which takes a reader.
 *
 * Every text is held to the limits a sentence has:
 *   - at most 20 words;
 *   - at most 8 words in an aside, in brackets or between dashes, that a sentence carries on after.
 * Text on GitHub and in the repos' docs (`doc`) is held to three more:
 *   - at most 6 sentences in a paragraph;
 *   - none of five filler words ("actually" and "completely" are left out: they carry meaning);
 *   - no stock AI phrase.
 *
 * Code and quoted words are no prose: `markdown.ts` and `quoted` below hide them from the rules.
 */

export const MAX_WORDS = 20;
export const MAX_ASIDE = 8;
export const MAX_SENTENCES = 6;

// "Not quite" and "absolutely positioned" carry meaning.
const FILLER = /\b(?:absolutely(?! position)|(?<!(?:\bnot|n['’]t) )quite|really|totally|very)\b/i;

const STOCK = [
  /(?:\bnot|n['’]t) (?:just|merely|simply)\b[^.!?]{2,80}?(?:,|;|—|:) ?(?:but|it['’]s|it is|they['’]re|they are)\b/i,
  /\b(?:I hope this helps|let me know if you|great question|as an AI|it['’]s worth noting|it is worth noting|it is important to note|in conclusion)\b/i,
  /\b(?:delv(?:e|es|ing)|tapestry|testament to|pivotal|seamless(?:ly)?|game[- ]chang(?:er|ing)|groundbreaking)\b/i,
];

export interface Finding {
  /** the sentence, or the whole paragraph, that breaks a rule */
  text: string;
  /** what is wrong, and how to fix it */
  problem: string;
}

const splitter = new Intl.Segmenter('en', { granularity: 'sentence' });

// Code and quoted words go through the checks behind a capital C, so that a sentence that opens with
// them still starts a new one. Each character is moved into Unicode's private range, where no rule
// and no sentence break can see it.
const PRIVATE = 0xf0000;

/** A text as one word that `shown` turns back. A character past Unicode's first plane becomes "□". */
export function masked(text: string): string {
  const moved = [...text].map((c) => {
    const at = c.codePointAt(0) as number;
    return String.fromCodePoint(PRIVATE + (at < 0xffff ? at : 0x25a1));
  });
  return `C${moved.join('')}`;
}

/** A text with what `masked` hid back in it. */
export function shown(text: string): string {
  return text.replace(/C([\u{f0000}-\u{fffff}]+)/gu, (_m, moved: string) =>
    [...moved].map((c) => String.fromCodePoint((c.codePointAt(0) as number) - PRIVATE)).join(''),
  );
}

/**
 * Words between quotation marks are someone else's, so no rule reads them: up to three count as
 * themselves, more as one word. The closing mark stays, as a full stop before it ends the sentence.
 */
export function quoted(text: string): string {
  return text.replace(/“[^“”]*”|(?<![\p{L}\p{N}])"[^"]*"(?![\p{L}\p{N}])/gu, (q) => {
    const [end] = /[.!?]?["”]$/.exec(q) as RegExpExecArray;
    const inside = q.slice(0, q.length - end.length);
    const words = inside.split(/(?<=[\p{L}\p{N}].*)\s+(?=[^\s\p{L}\p{N}]*[\p{L}\p{N}])/u);
    return (words.length > 3 ? masked(inside) : words.map(masked).join(' ')) + end;
  });
}

/** How many words a text has: runs between spaces that hold a letter or a digit. A dash parts two words. */
export function wordsIn(text: string): number {
  return text.split(/[\s—]/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/** Where a sentence starts with a digit or a small letter ("npm then writes it"), which the splitter runs on past. */
const LOWER_START = /(?<=(?:[\p{L}\p{N}]{2}|[)\u{f0000}-\u{fffff}])\.) (?=[\p{Ll}\p{N}])/u;

/** A paragraph's sentences. */
export function sentencesOf(text: string): string[] {
  // A full stop in an abbreviation ends no sentence, but "etc." can also be a sentence's last word.
  const flat = text.replace(/\s+/g, ' ').replace(/\b(e\.g|i\.e|vs|approx|etc(?!\. \p{Lu}))\.(?=[ ,)])/gu, '$1');
  return [...splitter.segment(flat)]
    .flatMap((s) => s.segment.split(LOWER_START))
    .map((s) => s.trim())
    .filter((s) => wordsIn(s) > 0);
}

/** The words of each aside the sentence goes on after. */
function asides(sentence: string): string[] {
  return [...sentence.matchAll(/\(([^()]*)\)(?=[\s,;:]*[\p{L}\p{N}])|(?:—| – )([^—–]*)(?:—| – )/gu)].map(
    (m) => m[1] ?? m[2],
  );
}

/** What is wrong with one paragraph's writing. `doc` adds the rules app text isn't held to. */
export function paragraphFindings(paragraph: string, { doc }: { doc: boolean }): Finding[] {
  const out: Finding[] = [];
  const sentences = sentencesOf(quoted(paragraph));
  for (const text of sentences) {
    const count = wordsIn(text);
    if (count > MAX_WORDS) {
      out.push({
        text,
        problem: `${count} words, over ${MAX_WORDS}: cut words first, then split it or use a list`,
      });
    }
    const long = asides(text).find((a) => wordsIn(a) > MAX_ASIDE);
    if (long !== undefined) {
      out.push({
        text,
        problem: `an aside of ${wordsIn(long)} words, over ${MAX_ASIDE}, interrupts it: give the aside its own sentence`,
      });
    }
    if (!doc) continue;
    const filler = FILLER.exec(text);
    if (filler) out.push({ text, problem: `"${filler[0]}" adds nothing: cut it` });
    const stock = STOCK.map((re) => re.exec(text)).find((m) => m !== null);
    if (stock) out.push({ text, problem: `"${stock[0]}" is a stock phrase: say the fact plainly` });
  }
  if (doc && sentences.length > MAX_SENTENCES) {
    out.push({
      text: paragraph,
      problem: `a paragraph of ${sentences.length} sentences, over ${MAX_SENTENCES}: split it by topic, or use a list`,
    });
  }
  return out;
}

/** What is wrong in each paragraph, in order. */
export function findings(paragraphs: string[], kind: { doc: boolean }): Finding[] {
  return paragraphs.flatMap((p) => paragraphFindings(p, kind));
}

/** A finding as one line: the text, cut at 160 characters, then what to do. */
export function lineOf({ text, problem }: Finding): string {
  const flat = shown(text).replace(/\s+/g, ' ');
  return `"${flat.length > 160 ? `${flat.slice(0, 159)}…` : flat}": ${problem}`;
}
