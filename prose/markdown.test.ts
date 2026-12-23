import { describe, expect, it } from 'vitest';
import { markdownFindings, paragraphsOf } from './markdown.ts';
import { masked, shown, wordsIn } from './rules.ts';

const read = (...lines: string[]) => paragraphsOf(lines.join('\n')).map(shown);

describe('paragraphsOf', () => {
  it('joins the lines of a paragraph and splits at a blank line', () => {
    expect(read('One line', 'and its rest.', '', 'Two.')).toEqual(['One line and its rest.', 'Two.']);
    expect(read('One.\r', '\r', 'Two.\r')).toEqual(['One.', 'Two.']);
  });

  it('reads each list item and its wrapped lines on its own', () => {
    expect(
      read('Intro:', '- one', '  more', '* two', '+ three', '1. four', '2) five', '- [ ] six', '- [x] seven'),
    ).toEqual(['Intro:', 'one more', 'two', 'three', 'four', 'five', 'six', 'seven']);
  });

  it('reads an item with a long number or a wide gap', () => {
    expect(read('12.  twelve', '-   [ ]   box', '-not one')).toEqual(['twelve', 'box -not one']);
  });

  it('reads each table cell on its own, and no divider', () => {
    expect(read('Before', '| A b | c \\| d |', '| --- | :-: |', '| e | |', 'After')).toEqual([
      'Before',
      'A b',
      'c \\| d',
      'e',
      'After',
    ]);
    expect(read('| one<br>two<br/>three |')).toEqual(['one', 'two', 'three']);
  });

  it('leaves out headings, rules, quotes, summaries and comments', () => {
    expect(
      read(
        '# Title',
        '#',
        'Text',
        '***',
        '> quoted',
        '- - -',
        '<details><summary>Fold it</summary>',
        'Inside',
        '</details>',
      ),
    ).toEqual(['Text', 'Inside']);
    expect(read('A', '<!-- a note', 'over lines -->', 'B', '<!-- never closed', 'C')).toEqual(['A', 'B']);
    expect(read('#1 is a ticket')).toEqual(['#1 is a ticket']);
  });

  it('ends a paragraph at a line of spaces, a rule or a deeper heading', () => {
    expect(read('A', '   ', 'B', '#### Deep', 'C', '####### not one', '--- not a rule')).toEqual([
      'A',
      'B',
      'C ####### not one --- not a rule',
    ]);
    expect(read('A', '  | b', 'c')).toEqual(['A', 'b', 'c']);
  });

  it('leaves out front matter, only at the top', () => {
    expect(read('---', 'name: x', '---', 'Text')).toEqual(['Text']);
    expect(read('---', 'name: x', '---')).toEqual([]);
    expect(read('Text', '---', 'name: x', '---', 'More')).toEqual(['Text', 'name: x', 'More']);
  });

  it('leaves out fenced code, to the fence that closes it', () => {
    expect(read('A', '```sh', 'npm ci', '```', 'B')).toEqual(['A', 'B']);
    expect(read('A', '````', '```', 'x', '```', '````', 'B')).toEqual(['A', 'B']);
    expect(read('- A', '  ~~~text', '  ```', '  x', '  ~~~', '  B')).toEqual(['A', 'B']);
    expect(read('A', '```', 'never closed')).toEqual(['A']);
    expect(read('A', '```', 'x', '``` no', 'y', '```  ', 'B')).toEqual(['A', 'B']);
    expect(read('A', '~~~', 'x', '```', 'y', '~~~~', 'B')).toEqual(['A', 'B']);
    expect(read('Use ```js here', 'and stop')).toEqual(['Use ```js here and stop']);
    expect(read('1. ```sh', '   npm ci', '   ```', '2. Two', '- 1) ~~~', 'x', '~~~', 'B')).toEqual(['Two', 'B']);
    expect(read('12.   ```sh', 'x', '```', 'B', '', '- ~ not one', '- C')).toEqual(['B', '~ not one', 'C']);
    expect(read('A', '```', 'x', '- ```', 'y', '```', 'B')).toEqual(['A', 'B']);
    expect(read('~~~ a `b`', 'x', '~~~', 'B')).toEqual(['B']);
    expect(read('```one line``` here')).toEqual(['```one line``` here']);
  });

  it('leaves out code indented after a blank line, but not in a list', () => {
    expect(read('A', '', '    code', '', '    more code', '    and more', '', 'B')).toEqual(['A', 'B']);
    expect(read('    code', 'B', '', '\tcode')).toEqual(['B']);
    expect(read('A', '    goes on')).toEqual(['A goes on']);
    expect(read('- A', '', '    B', '', '    C', '', 'D', '', '    code')).toEqual(['A', 'B', 'C', 'D']);
    expect(read('- A', 'goes on', '', '    B')).toEqual(['A goes on', 'B']);
    expect(read('A', '', '   three')).toEqual(['A', 'three']);
    expect(read('- A', '', '', '    B', '', 'C two', '', '    code')).toEqual(['A', 'B', 'C two']);
    expect(read('A', '', 'four    apart')).toEqual(['A', 'four apart']);
    expect(read('- A', '', '  B two', '', '    C')).toEqual(['A', 'B two', 'C']);
  });

  it('leaves out code and quotes written as HTML, and a quote in a list item', () => {
    expect(read('A', '<pre>', 'npm ci', '</pre>', '<PRE lang="sh">x</PRE>', 'B')).toEqual(['A', 'B']);
    expect(read('<blockquote>Their words</blockquote>', '<summary class="x">Fold</summary>', 'B')).toEqual(['B']);
    expect(wordsIn(paragraphsOf('Run <code class="x">npm ci now</code> here')[0])).toBe(3);
    expect(wordsIn(paragraphsOf('Run <code>npm ci now</code> here')[0])).toBe(3);
    expect(read('- > quoted', '- B', '- 5 > 4 here')).toEqual(['B', '5 > 4 here']);
  });

  it('ends a paragraph at a block tag, not an inline one', () => {
    expect(read('<ul><li>One</li><li class="a">Two</li></ul>')).toEqual(['One', 'Two']);
    expect(read('<table><tr><td>One</td>', '<td>Two</td></tr></table>')).toEqual(['One', 'Two']);
    expect(read('A <details open>B</details> C <picture>D</picture>')).toEqual(['A', 'B', 'C D']);
  });

  it('leaves out what a tool wrote between its markers, and keeps an empty pair harmless', () => {
    expect(read('A', '<!-- pr-gif:open -->', 'Tool words', '<!-- /pr-gif:open -->', 'B')).toEqual(['A', 'B']);
    expect(read('A', '<!-- pictures:one --><!-- /pictures:one -->', 'B')).toEqual(['A', 'B']);
    for (const name of ['pr-changes:change:1', 'describe:visual-review:trips+new']) {
      expect(read('A', `<!-- ${name} -->`, 'Tool words', `<!-- /${name} -->`, 'B'), name).toEqual(['A', 'B']);
    }
    expect(read('A', '<!--pr-gif:x with words-->', 'Tool words', '<!--/pr-gif:x-->', 'B')).toEqual(['A', 'B']);
    expect(read('A', '<!--  index  -->', 'Tool words', '<!--  /index  -->', 'B')).toEqual(['A', 'B']);
    expect(read('A', '<!-- note one -->', 'B', '<!-- /other -->', 'C')).toEqual(['A', 'B', 'C']);
  });

  it('takes code, an address and a placeholder as one word each', () => {
    const one = (text: string) => wordsIn(paragraphsOf(text)[0]);
    expect(one('Run `git push -u origin` now')).toBe(3);
    expect(one('Run ``a `b` c`` now')).toBe(3);
    expect(one('See https://a.b/c_d?e=f and <https://a.b>')).toBe(4);
    expect(one('Read {{a, b}} now')).toBe(3);
    expect(read('Wrapped `code', 'span` here')).toEqual(['Wrapped `code span` here']);
    expect(read('A <!-- `x` --> b')).toEqual(['A', 'b']);
    expect(read('<!-- don`t -->', 'Use `x`', '', 'B')).toEqual(['Use `x`', 'B']);
    expect(read('A', '<!-- never `closed', '` and on')).toEqual(['A']);
    expect(read('Use `<!--` here', '', 'B')).toEqual(['Use `<!--` here', 'B']);
    expect(read('Lone ` tick', ' ', 'and ` tick')).toEqual(['Lone ` tick', 'and ` tick']);
    expect(read('Two `spaces', '   inside` it')).toEqual(['Two `spaces inside` it']);
    expect(read('(http://a.b/c) and <http://a.b/d>.')).toEqual(['(http://a.b/c) and <http://a.b/d>.']);
  });

  it('hides the whole of an address, bare or in angle brackets, and nothing after it', () => {
    const url = masked('https://a.b/c-d');
    expect(paragraphsOf('See https://a.b/c-d now.')).toEqual([`See ${url} now.`]);
    expect(paragraphsOf('See (https://a.b/c-d) now.')).toEqual([`See (${url}) now.`]);
    expect(paragraphsOf('See <https://a.b/c-d> now.')).toEqual([`See ${masked('<https://a.b/c-d>')} now.`]);
  });

  it('ends a code span at a blank line', () => {
    expect(paragraphsOf('One ` two\n\nthree ` four')).toEqual(['One ` two', 'three ` four']);
  });

  it('keeps a link by its text and drops images, tags and emphasis', () => {
    expect(read('See [the plan](https://a.b/x_(y)) and [this][ref].')).toEqual(['See the plan and this.']);
    expect(read('A [link](https://a.b/x_(yz)_w).', '', '__Bold__ and ***both***.')).toEqual([
      'A link.',
      'Bold and both.',
    ]);
    expect(read('![alt words](x.png) A <b>bold</b> **word**, *one* and _two_, snake_case.')).toEqual([
      'A bold word, one and two, snake_case.',
    ]);
  });
});

describe('markdownFindings', () => {
  const long = (n: number) => `${Array.from({ length: n }, () => 'word').join(' ')}.`;

  it('holds a text to every rule', () => {
    expect(markdownFindings(`Fine.\n\n- ${long(21)}\n- It is very odd.`).map((f) => f.problem)).toEqual([
      expect.stringContaining('21 words'),
      expect.stringContaining('"very"'),
    ]);
  });

  it('judges only what an edit adds or changes', () => {
    expect(markdownFindings('It is very odd.', 'It is very odd.')).toEqual([]);
    expect(markdownFindings(`New.\n\n${long(21)}`, long(21))).toEqual([]);
    expect(markdownFindings(`${long(21)}\n\n${long(22)}`, long(21)).map((f) => f.text)).toEqual([long(22)]);
  });
});
