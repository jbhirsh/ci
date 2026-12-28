import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { markdownFindings, paragraphsOf } from './markdown.ts';
import { masked, MAX_WORDS, paragraphFindings, quoted, sentencesOf, shown, wordsIn } from './rules.ts';

// Markdown is whatever someone typed: loose pieces of its syntax, in any order.
const piece = fc.constantFrom(
  '`',
  '```',
  '~~~',
  '|',
  '\n',
  '\n\n',
  '- ',
  '> ',
  '# ',
  '<!-- a:b -->',
  '<!-- /a:b -->',
  '<!--',
  '-->',
  '---\n',
  '(',
  ')',
  '[',
  '](x)',
  '**',
  '_',
  '"',
  '“',
  '”',
  '—',
  '. ',
  '<br>',
  '{{',
  '}}',
  'word ',
  'https://a.b ',
);
const markdown = fc.array(fc.oneof(piece, fc.string({ maxLength: 6 })), { maxLength: 60 }).map((p) => p.join(''));

describe('any text', () => {
  it('is read without a throw, as paragraphs that each hold a word or a number', async () => {
    await fc.assert(
      fc.property(markdown, (text) => {
        for (const p of paragraphsOf(text)) expect(p).toMatch(/[\p{L}\p{N}]/u);
        markdownFindings(text);
      }),
    );
  });

  it('has nothing to fix when it replaces itself', async () => {
    await fc.assert(
      fc.property(markdown, (text) => {
        expect(markdownFindings(text, text)).toEqual([]);
      }),
    );
  });

  it('comes back from a mask, and is one word behind it', async () => {
    await fc.assert(
      fc.property(fc.string({ minLength: 1 }), (text) => {
        expect(shown(masked(text))).toBe(text);
        expect(wordsIn(masked(text))).toBe(1);
      }),
    );
  });

  it('keeps its words when its quotes are hidden', async () => {
    await fc.assert(
      fc.property(fc.array(fc.constantFrom('one', 'two,', '"', '“', '”', '—', '(', ')')), (parts) => {
        const text = parts.join(' ');
        expect(shown(quoted(text)).replace(/\s/g, '')).toBe(text.replace(/\s/g, ''));
      }),
    );
  });

  it('is flagged for length exactly when a sentence of plain words passes the limit', async () => {
    await fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 40 }), { minLength: 1, maxLength: 6 }), (lengths) => {
        const text = lengths.map((n) => `Word${' word'.repeat(n - 1)}.`).join(' ');
        expect(sentencesOf(text)).toHaveLength(lengths.length);
        expect(paragraphFindings(text, { doc: true })).toHaveLength(lengths.filter((n) => n > MAX_WORDS).length);
      }),
    );
  });
});
