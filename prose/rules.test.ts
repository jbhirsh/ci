import { describe, expect, it } from 'vitest';
import {
  findings,
  lineOf,
  masked,
  paragraphFindings,
  quoted,
  sentencesOf,
  shown,
  wordsIn,
  type Finding,
} from './rules.ts';

const words = (n: number, word = 'word') => Array.from({ length: n }, () => word).join(' ');
const doc = (text: string) => paragraphFindings(text, { doc: true }).map((f) => f.problem);
const app = (text: string) => paragraphFindings(text, { doc: false }).map((f) => f.problem);

describe('long sentences', () => {
  it('allows 20 words and flags 21, in a doc and an app alike', () => {
    for (const judge of [doc, app]) {
      expect(judge(`${words(20)}.`)).toEqual([]);
      expect(judge(`${words(21)}.`)).toEqual(['21 words, over 20: cut words first, then split it or use a list']);
    }
  });

  it('counts each sentence on its own, and says which one is long', () => {
    expect(doc(`${words(15)}. Then ${words(15)}.`)).toEqual([]);
    expect(paragraphFindings(`Short one. Long ${words(22)}.`, { doc: false })[0].text).toBe(`Long ${words(22)}.`);
  });

  it('counts a run with a letter or a digit as a word, and parts words at a dash', () => {
    expect(wordsIn('One - two & 3 (four)')).toBe(4);
    expect(wordsIn('one—two')).toBe(2);
    expect(wordsIn('well-made, don’t')).toBe(2);
    expect(wordsIn('')).toBe(0);
  });

  it('ends no sentence at an abbreviation', () => {
    expect(sentencesOf('Use a tool, e.g. Prettier, etc. and more. Then stop.')).toEqual([
      'Use a tool, e.g Prettier, etc and more.',
      'Then stop.',
    ]);
    expect(sentencesOf('One  day.\n  Two.  …')).toEqual(['One day.', 'Two.']);
    expect(sentencesOf('Cards, dice, etc. The rest is here (dice, etc.) now. It takes approx. 5 minutes.')).toEqual([
      'Cards, dice, etc.',
      'The rest is here (dice, etc) now.',
      'It takes approx 5 minutes.',
    ]);
    expect(sentencesOf('It is us vs. Them. Then more.')).toEqual(['It is us vs Them.', 'Then more.']);
  });

  it('starts one at a digit or a small letter too', () => {
    expect(sentencesOf('Open the app. npm writes it. 20 words is the most (or so). gh runs.')).toEqual([
      'Open the app.',
      'npm writes it.',
      '20 words is the most (or so).',
      'gh runs.',
    ]);
    expect(sentencesOf(`Run ${masked('`npm ci`')}. npm writes it.`)).toHaveLength(2);
    expect(sentencesOf('At 9 a.m. they play J. smith. Wait... then go to 1.5 now.')).toEqual([
      'At 9 a.m. they play J. smith.',
      'Wait... then go to 1.5 now.',
    ]);
  });
});

describe('asides', () => {
  const problem = 'an aside of 9 words, over 8, interrupts it: give the aside its own sentence';

  it.each([
    ['brackets', `Save it (${words(9)}) and stop.`, `Save it (${words(8)}) and stop.`],
    ['em dashes', `Save it — ${words(9)} — and stop.`, `Save it — ${words(8)} — and stop.`],
    ['closed em dashes', `Save it—${words(9)}—and stop.`, `Save it—${words(8)}—and stop.`],
    ['en dashes', `Save it – ${words(9)} – and stop.`, `Save it – ${words(8)} – and stop.`],
  ])('flags one over 8 words in %s, and allows 8', (_name, bad, good) => {
    expect(app(bad)).toEqual([problem]);
    expect(app(good)).toEqual([]);
  });

  it('allows a long one that ends the sentence, and an en dash in a range', () => {
    expect(app(`Save it now (${words(12)}).`)).toEqual([]);
    expect(app(`Save it now — ${words(12)}.`)).toEqual([]);
    expect(app(`From 2–4 people to about 5–6 people ${words(9)}.`)).toEqual([]);
  });

  it('looks past a short aside for a long one', () => {
    expect(app(`Save it (${words(9)})  and stop.`)).toEqual([problem]);
    expect(app(`Save it (${words(9)})and stop.`)).toEqual([problem]);
    expect(app(`Save it (${words(9)}), and stop.`)).toEqual([problem]);
    expect(app(`Save it (${words(9)}) `.concat(masked('`npm ci`'), ' first.'))).toEqual([problem]);
    expect(app(`Save (now) it (${words(9)}) and stop.`)).toEqual([problem]);
  });
});

describe('the rules for docs alone', () => {
  it.each(['absolutely', 'Quite', 'really', 'totally', 'very'])('flags "%s"', (word) => {
    expect(doc(`It is ${word} good.`)).toEqual([`"${word}" adds nothing: cut it`]);
    expect(app(`It is ${word} good.`)).toEqual([]);
  });

  it('allows words that carry meaning', () => {
    expect(doc('Every one is actually and completely delivered.')).toEqual([]);
    expect(doc('The label is absolutely positioned. It is not quite the same. It isn’t quite it.')).toEqual([]);
    expect(doc('It is knot quite.')).toHaveLength(1);
  });

  it.each([
    "It's not just a check, it's a promise.",
    'This isn’t merely a tool — it’s a habit.',
    'It is not simply fast, but safe.',
    'I hope this helps!',
    "It's worth noting that it runs.",
    'We delve into the code.',
    'It’s worth noting that it runs.',
    'It is not merely big;they’re all big.',
    "They aren't simply cards: they're friends.",
    'A game changer.',
    'A seamlessly made card.',
    'A seamless card.',
  ])('flags the stock phrase in "%s"', (text) => {
    expect(doc(text)).toEqual([expect.stringMatching(/^".+" is a stock phrase: say the fact plainly$/)]);
    expect(app(text)).toEqual([]);
  });

  it('allows plain uses of the same words', () => {
    expect(doc('It checks not just docs. It is a script, but a small one.')).toEqual([]);
    expect(doc('It is not just here. We looked. So, but no.')).toEqual([]);
    expect(doc('The plan is not simple, and it is long.')).toEqual([]);
  });

  it('allows 6 sentences in a paragraph and flags 7', () => {
    const paragraph = (n: number) => Array.from({ length: n }, () => 'It runs.').join(' ');
    expect(doc(paragraph(6))).toEqual([]);
    expect(app(paragraph(7))).toEqual([]);
    expect(paragraphFindings(paragraph(7), { doc: true })).toEqual([
      {
        text: paragraph(7),
        problem: 'a paragraph of 7 sentences, over 6: split it by topic, or use a list',
      },
    ]);
  });
});

describe('quoted words', () => {
  it('count as themselves up to three, and as one word past that', () => {
    expect(wordsIn(quoted('Tap "Save it now" twice.'))).toBe(5);
    expect(wordsIn(quoted('Tap "Save it right now" twice.'))).toBe(3);
    expect(wordsIn(quoted('Tap “Save it right now” twice.'))).toBe(3);
    expect(wordsIn(quoted('See "- Sifted" there.'))).toBe(3);
    expect(wordsIn(quoted('See "a  -  (b)  (c)" there.'))).toBe(5);
    expect(wordsIn(quoted('See "one two 3" there.'))).toBe(5);
    expect(shown(quoted('See "one  two" there.'))).toBe('See "one two" there.');
  });

  it('are read by no rule', () => {
    expect(doc('The words “really”, “very” and "I hope this helps" are flagged.')).toEqual([]);
    expect(app(`Keep "Sift — Removed", ${words(9)}, "Sift — Removed" here.`)).toEqual([]);
  });

  it('end a sentence when their last mark does', () => {
    expect(sentencesOf(quoted('It says "wait until it is done." Then go.'))).toHaveLength(2);
    expect(sentencesOf(quoted('It says "wait until it is done" and goes.'))).toHaveLength(1);
  });

  it('take no inch mark or lone quote for a quotation', () => {
    expect(quoted('A 5" by 7" card')).toBe('A 5" by 7" card');
    expect(quoted('One " alone')).toBe('One " alone');
  });
});

describe('masked and shown', () => {
  it('hide a text as one word and turn it back', () => {
    const hidden = masked('`a — (b) c.`');
    expect(wordsIn(hidden)).toBe(1);
    expect(shown(`Run ${hidden} now`)).toBe('Run `a — (b) c.` now');
    expect(shown(masked('“é” 🎲'))).toBe('“é” □');
    expect(shown(masked('\uffff'))).toBe('□');
  });
});

describe('findings and lineOf', () => {
  it('judge each paragraph in order', () => {
    expect(findings(['Fine.', `${words(21)}.`, 'It is very odd.'], { doc: true }).map((f) => f.problem)).toEqual([
      expect.stringContaining('21 words'),
      expect.stringContaining('"very"'),
    ]);
  });

  it('print the text as written, cut at 160 characters', () => {
    const line = (text: string) => lineOf({ text, problem: 'P' } satisfies Finding);
    expect(line(`Run ${masked('`x y`')}\n  now`)).toBe('"Run `x y` now": P');
    expect(line('a'.repeat(160))).toBe(`"${'a'.repeat(160)}": P`);
    expect(line('a'.repeat(161))).toBe(`"${'a'.repeat(159)}…": P`);
  });
});
