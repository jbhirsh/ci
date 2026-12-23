import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { readsAsSentence, textsOf } from './source.ts';

const texts = (source: string, name = 'a.tsx') => textsOf(ts, name, source).map((t) => t.text);

describe('readsAsSentence', () => {
  it('needs two words of two letters or more side by side', () => {
    expect(readsAsSentence('M2 a card X 7')).toBe(false);
  });

  it('counts a hyphenated name as a word, not a class', () => {
    expect(readsAsSentence('Auto-save Sign-in Log-in works well now')).toBe(true);
  });

  it('takes one with spaces round it, and one with a few hyphens or a time', () => {
    expect(readsAsSentence('  Tap the card to open it ')).toBe(true);
    expect(readsAsSentence('Pick a well-made card and a re-run of it')).toBe(true);
    expect(readsAsSentence('Starts at 10:30 when all are here')).toBe(true);
    expect(readsAsSentence('Add “re-roll” or (x-ray) to the list')).toBe(true);
  });

  it.each([
    'Tap the card to open it',
    '2 people can play this',
    '“Save it” again to keep it',
    'Pick one: then stop here',
  ])('takes "%s"', (text) => expect(readsAsSentence(text)).toBe(true));

  it.each([
    ['too short', 'Save the card'],
    ['no capital', 'tap the card to open it'],
    ['no two words in a row', 'A B C D E'],
    ['a drawing', 'M12 3a9 9 0 0 1 9 9 M3 12h4'],
    ['class names', 'Flex items-center text-text2 hover:bg-gold rounded-lg px-4 with some'],
    ['a class with a value', 'Text-[13px] text-[13px] w-[3px] some words'],
    ['code', 'SELECT name from games where id = ?'],
    ['a template', 'Type Query { games are here }'],
    ['a capital that comes late', 'tap The card to open it'],
    ['letters that make no words', 'A b c, d e f'],
    ['two words with a mark between', 'Save/ the/ card/ here/'],
    ['one long word and a letter', 'Saves a b c d'],
    ['a third of class names', 'Some words here text-text2 px-4 more'],
  ])('leaves out %s', (_why, text) => expect(readsAsSentence(text)).toBe(false));
});

describe('textsOf', () => {
  it('joins the text a tag holds, its inline tags and its values', () => {
    expect(texts('const a = <p>You have <b>only</b> {n} cards{" left"}.{/* note */}</p>;')).toEqual([
      'You have only X cards left.',
    ]);
    expect(texts('const a = <p>One line\n      and more</p>;')).toEqual(['One line and more']);
  });

  it('reads a block inside a block on its own', () => {
    expect(texts('const a = <div>Before<p>Inside it</p>after it<img /></div>;')).toEqual([
      'Before',
      'after it',
      'Inside it',
    ]);
    expect(texts('const a = <><span>Alone here</span></>;')).toEqual(['Alone here']);
    expect(texts('const a = <Text>Outer <Text>inner</Text></Text>;')).toEqual(['Outer inner']);
  });

  it('reads the attributes a person reads or hears, however short', () => {
    expect(
      texts('const a = <Pad aria-label="Close" hint="Taps" className="Some class words here" id="Not me at all" />;'),
    ).toEqual(['Close', 'Taps', 'Not me at all']);
    expect(texts('const a = <Pad title={"Shown as a sentence too"} />;')).toEqual(['Shown as a sentence too']);
  });

  it('knows each attribute by its whole name', () => {
    expect(
      texts('const a = <Pad subtitle="Close" titled="Close" classNames="Words that read as a sentence" />;'),
    ).toEqual(['Words that read as a sentence']);
    expect(texts('const a = <Pad title />;')).toEqual([]);
    expect(texts("const a = <Pad title='  Two\n   lines ' />;")).toEqual(['Two', 'lines']);
  });

  it('knows an inline tag by its whole name', () => {
    expect(texts('const a = <p>One <big>two</big> <TextArea>three</TextArea></p>;')).toEqual(['One', 'two', 'three']);
    expect(texts('const a = <p>One\t\t<b>two</b></p>;')).toEqual(['One two']);
  });

  it('reads a string that is a sentence, with its values, and its line', () => {
    expect(textsOf(ts, 'a.ts', 'const x = 1;\nthrow new Error(`Could not load ${name} from the site`);')).toEqual([
      { text: 'Could not load X from the site', line: 2 },
    ]);
    expect(texts("f('no'); f('key-name');", 'a.ts')).toEqual([]);
  });

  it('reads strings joined with + as one, once', () => {
    expect(texts("const a = 'One long message goes on ' + 'and on to ' + (n + ' cards here.');", 'a.ts')).toEqual([
      'One long message goes on and on to X cards here.',
    ]);
    expect(texts("const a = b + 'some words here to read' + `and ${c} more`;", 'a.ts')).toEqual([
      'Xsome words here to readand X more',
    ]);
    expect(texts("const a = 'Some words that read well by ' + n;", 'a.ts')).toEqual(['Some words that read well by X']);
    expect(texts('const a = <p>{b + c} here</p>;')).toEqual(['X here']);
    expect(texts("const a = 1 + 2; const b = 'Some words that read well' - 1;", 'a.ts')).toEqual([
      'Some words that read well',
    ]);
  });

  it('reads a string in braces once, and a value as part of the word it touches', () => {
    expect(texts("const a = <p>{'Some words that read well'}</p>;")).toEqual(['Some words that read well']);
    expect(texts("const a = <p>{'Some words ' + 'that read well'}</p>;")).toEqual(['Some words that read well']);
    expect(texts("const a = <p>{n} game{n === 1 ? '' : 's'} found</p>;")).toEqual(['X gameX found']);
    expect(texts("const a = <p>Now {b ? 'Some words that read well' : c}</p>;")).toEqual([
      'Now X',
      'Some words that read well',
    ]);
  });

  it('parts two inline tags with nothing shown between them', () => {
    expect(texts('const a = <div><span>One two</span><b>Three</b></div>;')).toEqual(['One two', 'Three']);
    expect(texts('const a = <div><span>One</span>\n  <b>Two</b> <i>three</i></div>;')).toEqual(['One', 'Two three']);
    expect(texts('const a = <p>One{" "}<b>two</b>{" "}<i>three</i></p>;')).toEqual(['One two three']);
  });

  it('leaves out imports, a quote, class names, queries and lint reasons', () => {
    expect(
      texts(
        [
          "import a from 'Some path that reads as words';",
          "export { b } from 'Some path that reads as words';",
          "const c = { quote: 'The rulebook says to do this', 'className': 'Words that read as a sentence' };",
          "const rowClass = 'Words that read as a sentence';",
          "const f = { d: 'Words that read as a sentence', 'data-x': 'Words that read as a sentence' };",
          "const d = <p data-lint-ok='Words that read as a sentence' />;",
          "const e = { note: 'Words that read as a sentence' };",
        ].join('\n'),
      ),
    ).toEqual(['Words that read as a sentence']);
  });

  it('reads a key or a name that only looks like one left out', () => {
    expect(texts("const classes = { quoted: 'Words that read as a sentence' };", 'a.ts')).toHaveLength(1);
  });

  it('reads a .ts file as TypeScript, casts included', () => {
    expect(texts("const a = <string>'Words that read as a sentence';", 'a.ts')).toEqual([
      'Words that read as a sentence',
    ]);
  });
});
