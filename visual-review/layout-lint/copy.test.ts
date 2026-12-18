// The copy lint: for each rule a passing piece and a failing one, on measured items.
import { describe, expect, it } from 'vitest';
import { AMERICAN, copyFindings, LABEL_WORDS_MAX, VAGUE_LABELS } from './copy.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, label: string, extra: Partial<Item> = {}): Item => ({
  id,
  label: `"${label}"`,
  kind: 'control',
  box: { x: 0, y: 0, w: 120, h: 44 },
  ...extra,
});
const screen = (items: Item[]): Screen => ({ width: 402, height: 800, items });
const titles = (items: Item[]) => copyFindings(screen(items)).map((f) => f.title);

describe('vague labels', () => {
  it('passes a single clear verb', () => {
    for (const label of ['Save', 'Delete', 'Done', 'Send', 'Cancel'])
      expect(titles([item('b', label)])).toEqual([]);
  });

  it.each(VAGUE_LABELS)('flags the label %s however it is cased or punctuated', (label) => {
    const shout = `${label.toUpperCase()}!`;
    expect(titles([item('a', label)])).toEqual([`"${label}" does not say what it does`]);
    expect(titles([item('b', shout)])).toEqual([`"${shout}" does not say what it does`]);
  });

  it('judges controls only: a heading that says Submit is a heading', () => {
    expect(titles([item('h', 'Submit', { kind: 'text' })])).toEqual([]);
  });

  it('leaves a field alone', () => {
    expect(titles([item('f', 'Click', { field: true })])).toEqual([]);
  });
});

describe('yes and no as the only choices', () => {
  const pair = (container: string, a = 'Yes', b = 'No') => [
    item('a', a, { container }),
    item('b', b, { container }),
  ];

  it('flags both buttons of a box that holds only Yes and No', () => {
    expect(titles(pair('dialog'))).toEqual([
      '"Yes" is one of two choices that only say yes or no',
      '"No" is one of two choices that only say yes or no',
    ]);
  });

  it('passes buttons that name their action', () => {
    expect(titles(pair('dialog', 'Delete', 'Keep'))).toEqual([]);
  });

  it('passes a Yes among more choices, or a Yes and No in different boxes', () => {
    expect(titles([...pair('dialog'), item('c', 'Maybe', { container: 'dialog' })])).toEqual([]);
    expect(
      titles([item('a', 'Yes', { container: 'one' }), item('b', 'No', { container: 'two' })]),
    ).toEqual([]);
  });

  it('passes two Yes buttons, and a lone No', () => {
    expect(titles(pair('dialog', 'Yes', 'Yes'))).toEqual([]);
    expect(titles([item('b', 'No', { container: 'dialog' })])).toEqual([]);
  });

  it('ignores items with no box to share and what is not a control', () => {
    expect(titles([item('a', 'Yes'), item('b', 'No')])).toEqual([]);
    expect(titles(pair('dialog').map((i) => ({ ...i, kind: 'text' as const })))).toEqual([]);
    expect(titles(pair('dialog').map((i) => ({ ...i, field: true })))).toEqual([]);
  });
});

describe('a sentence on a button', () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
  const shows = (text: string, extra: Partial<Item> = {}) =>
    item('b', text, { shown: text, ...extra });

  it(`passes a label of up to ${LABEL_WORDS_MAX} words and flags five`, () => {
    expect(titles([shows(words(LABEL_WORDS_MAX))])).toEqual([]);
    const five = words(LABEL_WORDS_MAX + 1);
    expect(titles([shows(five)])).toEqual([`"${five}" is a sentence on a button`]);
    expect(copyFindings(screen([shows(five)]))[0].measured).toMatch(/^5 words \(over 4\)/);
  });

  it('passes a card: a tall control holds a title and more than a label', () => {
    const long = words(9);
    expect(titles([shows(long, { box: { x: 0, y: 0, w: 300, h: 64 } })])).toHaveLength(1);
    expect(titles([shows(long, { box: { x: 0, y: 0, w: 300, h: 65 } })])).toEqual([]);
  });

  it('only warns: it never fails a screen, as a name on a card cannot be shortened', () => {
    const [found] = copyFindings(screen([shows(words(6))]));
    expect(found.severity).toBe('warning');
    const [marked] = copyFindings(
      screen([shows(words(6), { ok: [{ rule: 'copy', reason: 'Jess approved: Apple wording' }] })]),
    );
    expect(marked.severity).toBe('deliberate');
  });

  it('reads what the button shows, never its aria-label', () => {
    const named = item('b', words(9), { shown: 'Play' });
    const bare = item('i', words(9));
    expect(titles([named, bare])).toEqual([]);
  });

  it('does not count a lone symbol as a word', () => {
    expect(titles([shows('Up to 1 hr ✕'), shows('A · B · C · D')])).toEqual([]);
    expect(titles([shows('One two three four five')])).toHaveLength(1);
  });

  it('passes a field, a line of text and extra spaces', () => {
    const long = words(9);
    expect(titles([shows(long, { field: true })])).toEqual([]);
    expect(titles([shows(long, { kind: 'text' })])).toEqual([]);
    expect(titles([shows('Save the game now')])).toEqual([]);
  });
});

describe('British spellings', () => {
  it('passes the American spelling', () => {
    expect(titles([item('t', 'Your favorite color', { kind: 'text' })])).toEqual([]);
  });

  it.each(Object.entries(AMERICAN))('flags %s and says %s', (british, american) => {
    const found = copyFindings(screen([item('t', `The ${british}.`, { kind: 'text' })]));
    expect(found.map((f) => f.title)).toEqual([`"${british}" is a British spelling`]);
    expect(found[0].measured).toBe(`write "${american}": the app is American English`);
  });

  it('matches a whole word, in any case, and only once for an item', () => {
    expect(titles([item('t', 'Favourite favourites', { kind: 'text' })])).toEqual([
      '"favourite" is a British spelling',
    ]);
    expect(titles([item('t', 'Centrepiece, centred', { kind: 'text' })])).toEqual([
      '"centred" is a British spelling',
    ]);
    expect(titles([item('t', 'Concentre', { kind: 'text' })])).toEqual([]);
  });

  it('does not read what a field holds', () => {
    expect(titles([item('f', 'colour', { field: true })])).toEqual([]);
  });

  it('does not look at words that only hold a British one, or inherited object keys', () => {
    expect(titles([item('t', 'constructor toString __proto__', { kind: 'text' })])).toEqual([]);
  });
});

describe('an error with no next step', () => {
  const alert = (label: string) => item('e', label, { kind: 'text', alert: true });

  it('flags an error that only says what failed', () => {
    for (const label of [
      'Error',
      'Saving failed.',
      "We couldn't save that.",
      'Something went wrong',
      'Game not found',
    ]) {
      expect(titles([alert(label)])).toEqual([`"${label}" gives no next step`]);
    }
  });

  it('passes an error that says what to do', () => {
    for (const label of [
      'Saving failed. Try again.',
      "Couldn't load. Check your connection.",
      'Not found. Go back to the list.',
      'Something went wrong, reload the page',
    ]) {
      expect(titles([alert(label)])).toEqual([]);
    }
  });

  it('judges only what sits in an alert, and only an error', () => {
    expect(titles([item('p', 'Saving failed.', { kind: 'text' })])).toEqual([]);
    expect(titles([alert('Saved')])).toEqual([]);
  });

  it('names the next step to give', () => {
    expect(copyFindings(screen([alert('Error')]))[0].measured).toMatch(/try again/);
  });
});

describe('severity and a marked exception', () => {
  it('fails by default, and shows an approved exception as deliberate with its reason', () => {
    const [plain] = copyFindings(screen([item('b', 'Submit')]));
    expect(plain).toMatchObject({ rule: 'copy', severity: 'fix', item: 'b', reason: undefined });
    const [marked] = copyFindings(
      screen([
        item('b', 'Submit', {
          ok: [{ rule: 'copy', reason: 'Jess approved: the form is a legal one' }],
        }),
      ]),
    );
    expect(marked).toMatchObject({
      severity: 'deliberate',
      reason: 'Jess approved: the form is a legal one',
    });
    const [other] = copyFindings(
      screen([item('b', 'Submit', { ok: [{ rule: 'axe', reason: 'unrelated' }] })]),
    );
    expect(other.severity).toBe('fix');
  });

  it('reads no words from an icon or a picture, whatever its label says', () => {
    const icon = { ...item('i', ''), label: 'the icon in "Submit"' };
    const bare = { ...item('p', ''), label: 'a picture', kind: 'image' as const };
    expect(titles([icon, bare])).toEqual([]);
  });

  it('finds nothing on an empty screen', () => {
    expect(copyFindings(screen([]))).toEqual([]);
  });
});
