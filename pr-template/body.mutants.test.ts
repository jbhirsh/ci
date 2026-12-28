import { beforeEach, describe, expect, it, vi } from 'vitest';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let bodyProblems: (typeof import('./body.ts'))['bodyProblems'];
let maskFences: (typeof import('./body.ts'))['maskFences'];
let renderedLines: (typeof import('./body.ts'))['renderedLines'];
let revisionsPair: (typeof import('./body.ts'))['revisionsPair'];
beforeEach(async () => {
  vi.resetModules();
  ({ bodyProblems, maskFences, renderedLines, revisionsPair } = await import('./body.ts'));
});

const GOOD = [
  '## Goal',
  '',
  'Make it work.',
  '',
  'Closes #1.',
  '',
  '**Example:** none, a sample.',
  '',
  '## Changes',
  '',
  '### 1. The change',
  '',
  '[`abc1234`](https://github.com/o/r/commit/abc1234)',
  '',
  'Why.',
  '',
  '## Checklist',
  '',
  '- [x] done',
  '',
].join('\n');

const HEAD = 'abcdef0'.padEnd(40, '1');
const OLD = '1111111'.padEnd(40, '0');
const html = (sha: string) => `<a href="https://github.com/o/r/commit/${sha}"><code>${sha.slice(0, 7)}</code></a>`;
const mdLink = (sha: string) => `[\`${sha.slice(0, 7)}\`](https://github.com/o/r/commit/${sha})`;
const FRAME = ['| What changed | Why |', '| --- | --- |'];
const block = (sha: string, rows: string[], current = true, frame = FRAME) =>
  [
    current ? '<details open>' : '<details>',
    current
      ? `<summary><b>👉 ${html(sha)}</b> (current) · compare</summary>`
      : `<summary>${html(sha)} · Opened</summary>`,
    '',
    ...frame,
    ...rows,
    '',
    '</details>',
  ].join('\n');
const wrap = (inner: string) =>
  `${GOOD}\n<!-- pr-changes:revisions -->\n## Revisions\n\n${inner}\n<!-- /pr-changes:revisions -->\n`;
const revisions = (body: string, head = HEAD) => bodyProblems(body, head).filter((p) => /Revisions/.test(p));
const NONE = /has no row with both cells filled/;
const HALF = /an empty What changed or Why/;

describe('headings as a reader sees them', () => {
  const heading = (line: string) => bodyProblems(GOOD.replace('## Changes', line));
  const missing = (problems: string[]) => problems.some((p) => p.includes('add the heading `## Changes`'));

  it.each([
    '## Changes ##',
    '## Changes ## ',
    '## Changes  ##',
    '## Changes ##   ',
    '## Changes   ',
    '## Changes\t',
    '   ## Changes',
    '## Changes ##\t',
  ])('reads %j as the Changes heading', (line) => {
    expect(missing(heading(line))).toBe(false);
  });

  it.each(['    ## Changes', '##Changes', '## Changes#', '### Changes', '## ##', '## '])(
    'does not read %j as the Changes heading',
    (line) => {
      expect(missing(heading(line))).toBe(true);
    },
  );

  it('trims the name it looks up', () => {
    expect(missing(heading('##  Changes'))).toBe(false);
  });
});

describe('the plan table', () => {
  const plan = (text: string) => GOOD.replace('## Changes', `## Plan\n\n${text}\n\n## Changes`);
  const mine = '<tbody><tr></tr><tr><td>a</td></tr></tbody>';

  it('reads a Markdown row, indented or not, as a Markdown table', () => {
    for (const row of ['| a | b |', '  | a | b |', '\t| a | b |', '| a | b |  ']) {
      const found = bodyProblems(plan(`<table>${mine}</table>\n${row}`));
      expect(found[0]).toMatch(/HTML table/);
    }
  });

  it('does not take a line that only has pipes at one end for a table row', () => {
    for (const row of ['x | a | b |', '| a | b | x', '| a | b ', 'a | b']) {
      expect(bodyProblems(plan(`<table>${mine}</table>\n${row}`))).toEqual([]);
    }
  });

  it('reads one Markdown row among prose lines', () => {
    const found = bodyProblems(plan(`<table>${mine}</table>\nprose\n| a | b |\nmore prose`));
    expect(found[0]).toMatch(/HTML table/);
    expect(bodyProblems(plan(`<table>${mine}</table>\nprose\nmore prose`))).toEqual([]);
  });

  it('wants an empty row first in this PR body, even indented, and no step to share a body', () => {
    expect(bodyProblems(plan('<table><tbody>\n  <tr>  </tr><tr><td>a</td></tr></tbody></table>'))).toEqual([]);
    expect(bodyProblems(plan('<table><tbody>x<tr></tr><tr><td>a</td></tr></tbody></table>'))[0]).toMatch(
      /empty `<tr><\/tr>`/,
    );
    expect(bodyProblems(plan('<table><tbody><tr></tr></tbody><tbody><tr></tr></tbody></table>'))[0]).toMatch(
      /empty `<tr><\/tr>`/,
    );
  });

  it('allows steps one to a body, and flags two in one', () => {
    const steps = (n: number) => `<tbody>${'<tr><td>a</td></tr>'.repeat(n)}</tbody>`;
    expect(bodyProblems(plan(`<table>${steps(1)}${mine}</table>`))).toEqual([]);
    expect(bodyProblems(plan(`<table>${steps(2)}${mine}</table>`))).toHaveLength(1);
    expect(bodyProblems(plan(`<table>${steps(1)}${steps(1)}${mine}</table>`))).toEqual([]);
    expect(bodyProblems(plan(`<table>${mine}<tbody><tr> <td>a</td><tr>\n<td>b</td></tbody></table>`))).toHaveLength(1);
  });
});

describe('the changes and their blocks', () => {
  const pair = (n: number, inner = '') => `<!-- pr-changes:change:${n} -->\n${inner}<!-- /pr-changes:change:${n} -->`;
  const title = (n: number) => `**${n}. Do a thing** [\`abc1234\`](https://github.com/o/r/commit/abc1234)\n`;
  const withChanges = (changes: string) =>
    GOOD.replace(/### 1\. The change[\s\S]*?\n\n## Checklist/, () => `${changes}\n\n## Checklist`);
  const gif = (key = 'pr-gif:swipe', inner = '') => `<!-- ${key} -->\n${inner}<!-- /${key} -->`;

  it('says a GIF or screen block is outside the changes when there is no Changes section', () => {
    const body = `## Goal\n\nWords.\n\nCloses #1.\n\n**Example:** none, a sample.\n\n${gif()}\n`;
    expect(bodyProblems(body).filter((p) => /under the change it belongs to/.test(p))).toHaveLength(1);
  });

  it('puts the block under the change: after the heading and before the next section', () => {
    const ok = withChanges(`${pair(1, title(1))}\n\n- Why.\n\n${gif()}`);
    expect(bodyProblems(ok)).toEqual([]);
    const outside = `${ok}\n${gif('pr-gif:other')}\n`;
    expect(bodyProblems(outside)).toHaveLength(1);
  });

  it('says the block belongs under a change when it stands first of all, on the change line', () => {
    const before = withChanges(`${gif()}\n${pair(1, title(1))}\n\n- Why.`);
    expect(bodyProblems(before)).toHaveLength(1);
    const headed = GOOD.replace('### 1. The change', `${gif()}\n### 1. The change`);
    expect(bodyProblems(headed)).toHaveLength(1);
    const after = GOOD.replace('Why.', `Why.\n\n${gif()}`);
    expect(bodyProblems(after)).toEqual([]);
    const screen = GOOD.replace('Why.', `Why.\n\n${gif('describe:visual-review:home')}`);
    expect(bodyProblems(screen)).toEqual([]);
    const screenAbove = GOOD.replace('## Changes', `${gif('describe:visual-review:home')}\n\n## Changes`);
    expect(bodyProblems(screenAbove)[0]).toMatch(/put the screen block `describe:visual-review:home`/);
  });

  it('starts a change at a numbered heading that is not the Changes heading itself', () => {
    const body = `### 1. Above\n\n${GOOD.replace('### 1. The change\n', '### 1. The change\n\n' + gif() + '\n')}`;
    expect(bodyProblems(body).filter((p) => /pr-gif:swipe/.test(p))).toEqual([]);
    const heading = GOOD.replace('## Changes\n', '## Changes\n### 1. At once\n');
    expect(bodyProblems(heading).some((p) => /Changes/.test(p) && /add the heading/.test(p))).toBe(false);
  });

  it('names the GIF key without its prefix, for a local path and a stale block', () => {
    const local = GOOD.replace('Why.', 'Why.\n\n<!-- pr-gif:swipe -->\n![x](./pr-gif/x.gif)\n<!-- /pr-gif:swipe -->');
    expect(bodyProblems(local)).toEqual([
      "the GIF for `swipe` didn't attach, so it is still a local path: re-run PR GIFs for it",
    ]);
    const stale = GOOD.replace(
      'Why.',
      'Why.\n\n<!-- pr-gif:swipe -->\n\n\n**Not updated for `abc1234`: it failed**\n<!-- /pr-gif:swipe -->',
    );
    expect(bodyProblems(stale)).toEqual([
      'the GIF for `swipe` is marked "Not updated": its latest recording failed, so it shows old behaviour. Re-run PR GIFs for it',
    ]);
    // The first line with text decides, not a later one, and not a blank one.
    const later = GOOD.replace(
      'Why.',
      'Why.\n\n<!-- pr-gif:swipe -->\nfine\n**Not updated for `abc1234`: it failed**\n<!-- /pr-gif:swipe -->',
    );
    expect(bodyProblems(later)).toEqual([]);
    const spaced = GOOD.replace(
      'Why.',
      'Why.\n\n<!-- pr-gif:swipe -->\n   \n**Not updated for `abc1234`: it failed**\n<!-- /pr-gif:swipe -->',
    );
    expect(bodyProblems(spaced)).toHaveLength(1);
  });

  it('a screen block is not a GIF: no local path or stale judgement', () => {
    const screen = GOOD.replace(
      'Why.',
      'Why.\n\n<!-- describe:visual-review:home -->\n![x](./pr-gif/x.gif)\n**Not updated for `abc1234`: x**\n<!-- /describe:visual-review:home -->',
    );
    expect(bodyProblems(screen)).toEqual([]);
  });

  it('reads the numbers of the pairs in the message, in order', () => {
    const body = GOOD.replace(
      /### 1\. The change[\s\S]*?\n\n## Checklist/,
      () => `${pair(2, title(2))}\n\n- A.\n\n${pair(1, title(1))}\n\n- B.\n\n## Checklist`,
    );
    expect(bodyProblems(body)).toEqual([
      'number the change pairs 1, 2, 3… in the order they appear (they are 2, 1): the changes tool puts the Nth commit in the pair numbered N',
    ]);
  });

  it('does not number-check a single in-order change, or a heading-led one', () => {
    expect(bodyProblems(withChanges(`${pair(1, title(1))}\n\n- Why.`))).toEqual([]);
    const mixed = withChanges(`### 2. B\n\n${pair(2, title(2))}\n\n${pair(1, title(1))}\n\n- Why.`);
    expect(bodyProblems(mixed)).toEqual([]);
  });

  it('wants the why under a pair after the first line of its part, not in its title', () => {
    expect(bodyProblems(withChanges(pair(1, title(1))))).toHaveLength(1);
    expect(bodyProblems(withChanges(`${pair(1, title(1))}\n   \n\t\n`))).toHaveLength(1);
    expect(bodyProblems(withChanges(`${pair(1, title(1))}\n   x`))).toEqual([]);
  });

  it('matches a pair only when it is the whole of its line, with a number from one up', () => {
    const slotted = (key: string) => withChanges(`<!-- ${key} -->\n${title(1)}<!-- /${key} -->\n\n- Why.`);
    expect(bodyProblems(slotted('pr-changes:change:1'))).toEqual([]);
    expect(bodyProblems(slotted('pr-changes:change:10'))).toEqual([
      'number the change pairs 1, 2, 3… in the order they appear (they are 10): the changes tool puts the Nth commit in the pair numbered N',
    ]);
    expect(bodyProblems(slotted('pr-changes:change:0'))[0]).toMatch(/add a change/);
    expect(bodyProblems(slotted('pr-changes:change:1x'))[0]).toMatch(/add a change/);
  });

  it('puts a numbered heading above the pair with its own number only', () => {
    // A numbered sub-heading with another number is the why, not the change.
    const body = withChanges(`### 2. Steps\n\n${pair(1, title(1))}`);
    expect(bodyProblems(body)).toEqual([
      'under change 1, write why: bullets (or numbered steps) under its `<!-- pr-changes:change:1 -->` pair, since the changes tool writes only the title, the commit and the files',
    ]);
    // A heading above an earlier pair does not lead a later pair of the same number.
    const two = withChanges(`### 1. First\n\n${pair(1, title(1))}\n\n- One.\n\n${pair(1, title(1))}`);
    expect(bodyProblems(two)).toEqual([
      'under change 1, write why: bullets (or numbered steps) under its `<!-- pr-changes:change:1 -->` pair, since the changes tool writes only the title, the commit and the files',
    ]);
  });

  it('reads two-digit heading numbers whole', () => {
    expect(bodyProblems(withChanges(`### 12. Big\n\n${pair(12, title(12))}`))).toEqual([]);
    const wrong = withChanges(`### 12. Big\n\n${pair(1, title(1))}`);
    expect(bodyProblems(wrong)).toHaveLength(1);
    const headingOnly = withChanges('### 12. Big\n\n[`abc1234`](https://github.com/o/r/commit/abc1234)');
    expect(bodyProblems(headingOnly)).toEqual([]);
  });

  it('flags the sample change heading, and only a numbered heading with a body', () => {
    const sample = (heading: string) =>
      bodyProblems(GOOD.replace('### 1. The change', heading)).some((p) => /sample change/.test(p));
    expect(sample('### 1. The first change, as a goal')).toBe(true);
    expect(sample('### 1. The first change, as a goal   ')).toBe(true);
    expect(sample('   ### 1. The first change, as a goal')).toBe(true);
    expect(sample('### 12. The first change, as a goal')).toBe(true);
    expect(sample('###   3.\tThe first change, as a goal')).toBe(true);
    expect(sample('    ### 1. The first change, as a goal')).toBe(false);
    expect(sample('### 1.The first change, as a goal')).toBe(false);
    expect(sample('### The first change, as a goal')).toBe(false);
    expect(sample('### 1. Another one')).toBe(false);
    expect(sample('### 1. Not The first change, as a goal')).toBe(false);
  });

  it('counts a heading of two digits or spaced out as a change', () => {
    for (const heading of ['### 10. A change', '###  1. A change', '### 1.  A change', '### 1.\tA change']) {
      expect(bodyProblems(GOOD.replace('### 1. The change', heading))).toEqual([]);
    }
    expect(bodyProblems(GOOD.replace('### 1. The change', '### 1.A change'))[0]).toMatch(/add a change/);
    expect(bodyProblems(GOOD.replace('### 1. The change', '### x. A change'))[0]).toMatch(/add a change/);
  });

  it('knows the section end for the issue and goal even when the first heading is not first', () => {
    const noGoal = GOOD.replace(
      '## Goal\n\nMake it work.\n\nCloses #1.\n\n**Example:** none, a sample.',
      '## Goal\n\n   \n',
    );
    expect(bodyProblems(noGoal)).toEqual([
      'write the goal (or the problem) under the first heading: a sentence of what this gives whom',
      expect.stringMatching(/\*\*Example\*\*/),
    ]);
    const noIssue = GOOD.replace('Closes #1.', 'It is done.');
    expect(bodyProblems(noIssue)).toHaveLength(1);
    const without = GOOD.replace('## Goal\n\nMake it work.\n\nCloses #1.\n\n', '');
    expect(bodyProblems(without)).toEqual(['add the heading `## Goal` or `## Problem`']);
    const plan = GOOD.replace('## Goal', '## Plan\n\nIt is done.\n\n## Goal');
    expect(bodyProblems(plan).filter((p) => /goal's issue/.test(p))).toEqual([]);
  });

  it('wants an Example under Goal, Problem or a change, and counts none under Plan or Checklist', () => {
    const bare = GOOD.replace('**Example:** none, a sample.\n\n', '');
    for (const body of [bare, bare.replace('## Goal', '## Problem')]) {
      expect(bodyProblems(body)[0]).toMatch(/\*\*Example\*\*/);
      expect(bodyProblems(body.replace('Why.', '**Example**'))).toEqual([]);
      expect(bodyProblems(body.replace('- [x] done', '**Example**'))[0]).toMatch(/Example/);
    }
    const planFirst = bare.replace('## Goal', '## Plan\n\nx\n\n## Goal');
    expect(bodyProblems(planFirst).some((p) => /Example/.test(p))).toBe(true);
  });

  it('keeps a section to the next known heading, however near', () => {
    const body = GOOD.replace('## Changes', 'Closes #9.\n## Changes');
    expect(bodyProblems(body)).toEqual([]);
    const sameLine = GOOD.replace('Closes #1.\n\n', '\n').replace('## Changes', 'Closes #1.\n## Changes');
    expect(bodyProblems(sameLine)).toEqual([]);
  });
});

describe("Revisions' current revision, rows and frame", () => {
  const rows = (...r: string[]) => r;

  it('reads an unclosed summary to the end of the description as no block', () => {
    const body = wrap(`<details open>\n<summary><b>👉 ${html(HEAD)}</b> (current) · compare`);
    expect(revisions(body)).toEqual([]);
  });

  it('stops looking for the summary close at a block end, whatever its indent', () => {
    const body = wrap(
      `<details open>\n<summary><b>👉 ${html(HEAD)}</b> (current) · compare\n  </details>\n<summary>x</summary>\n| a | |\n`,
    );
    expect(revisions(body)).toEqual([]);
    const next = wrap(
      `<details open>\n<summary><b>👉 ${html(HEAD)}</b> (current) · compare\n  <details>\n<summary>x</summary>\n| a | |\n`,
    );
    expect(revisions(next)).toEqual([]);
  });

  it('reads an indented single-line details block as a block with no rows', () => {
    const one = (tail: string, line: string) => wrap(`${line}\n\n${FRAME.join('\n')}\n| a | b |\n${tail}`);
    const summary = `<summary><b>👉 ${html(HEAD)}</b> (current)</summary>`;
    expect(revisions(one('', `<details>${summary}</details>`))[0]).toMatch(NONE);
    expect(revisions(one('', `  <details>${summary}</details>`))[0]).toMatch(NONE);
    expect(revisions(one('', `<details>${summary}</details>   `))[0]).toMatch(NONE);
    // Text after the closing tag: the block goes on.
    expect(revisions(one('', `<details>${summary}</details> x`))).toEqual([]);
    // A summary on a line that is not the details line: the block goes on.
    expect(revisions(one('', `${summary}</details>`))).toEqual([]);
    expect(revisions(one('', `${summary} <details>x</details>`))).toEqual([]);
  });

  it('does not take a wrapped summary for a block of one line', () => {
    const body = wrap(
      `<details open><summary><b>👉 ${html(HEAD)}</b> (current) </details>\n</summary>\n\n${FRAME.join('\n')}\n| a | b |\n\n</details>`,
    );
    expect(revisions(body)).toEqual([]);
  });

  it('flags a block with no rows and no frame as having no filled row only', () => {
    const empty = block(HEAD, [], true, []);
    expect(revisions(wrap(empty))).toHaveLength(1);
    expect(revisions(wrap(empty))[0]).toMatch(NONE);
  });

  it('wants the header above the rule: a rule alone is not a frame', () => {
    const found = revisions(wrap(block(HEAD, rows('| a | b |'), true, ['| --- | --- |'])));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/put the header/);
    expect(found[0]).toContain('`abcdef0`');
    expect(revisions(wrap(block(HEAD, rows('| a | b |'), true, ['| What changed | Why |'])))[0]).toMatch(
      /put the header/,
    );
    expect(revisions(wrap(block(HEAD, rows('| a | b |'), true, [])))[0]).toMatch(/put the header/);
    // A rule before the header does not count.
    expect(
      revisions(wrap(block(HEAD, rows('| a | b |'), true, ['| --- | --- |', '| What changed | Why |'])))[0],
    ).toMatch(/put the header/);
  });

  it('reads rows by their trimmed lines, indented too', () => {
    const indented = wrap(
      block(
        HEAD,
        rows('   | a | b |'),
        true,
        FRAME.map((l) => `  ${l}  `),
      ),
    );
    expect(revisions(indented)).toEqual([]);
    const ends = wrap(`${block(HEAD, rows('| a | b |')).replace('</details>', '   </details>   ')}\n| c | |`);
    expect(revisions(ends)).toEqual([]);
    const upper = wrap(`${block(HEAD, rows('| a | b |')).replace('</details>', '</DETAILS>')}\n| c | |`);
    expect(revisions(upper)).toEqual([]);
    const lower = wrap(`${block(HEAD, rows('| a | b |'))}\n| c | |`);
    expect(revisions(lower)).toEqual([]);
  });

  it('ends a block at a details tag at the line start only, and at an indented end marker', () => {
    const inCode = block(HEAD, rows('| Wrap in <details> tag | Why it is |'));
    expect(revisions(wrap(inCode))).toEqual([]);
    const next = block(HEAD, rows('| a | b |', '<details>', '| c | |'));
    expect(revisions(wrap(next))).toEqual([]);
    const indentedNext = block(HEAD, rows('| a | b |', '   <details>', '| c | |'));
    expect(revisions(wrap(indentedNext))).toEqual([]);
    const marker = `${block(HEAD, rows('| a | b |')).replace('\n</details>', '')}\n  <!-- /pr-changes:revisions -->`;
    expect(revisions(`${GOOD}\n<!-- pr-changes:revisions -->\n${marker}\n| c | |\n`)).toEqual([]);
  });

  it('does not read rows in a multi-line comment, and reads them after its end', () => {
    const body = wrap(block(HEAD, rows('<!-- hidden', '| Real | filled |', '-->')));
    expect(revisions(body)[0]).toMatch(NONE);
    const closeOnSameLine = wrap(block(HEAD, rows('<!-- one line -->', '| Real | filled |')));
    expect(revisions(closeOnSameLine)).toEqual([]);
    const after = wrap(block(HEAD, rows('<!-- hidden', '-->', '| Real | filled |')));
    expect(revisions(after)).toEqual([]);
    // A line that merely ends with an opening mark opens nothing.
    const ending = wrap(block(HEAD, rows('x <!--', '| Real | filled |')));
    expect(revisions(ending)).toEqual([]);
    // The mark's own `-->` must come after its `<!--`: `<!-->` is not closed by itself.
    const notClosed = wrap(block(HEAD, rows('<!-->', '| Real | filled |', '-->')));
    expect(revisions(notClosed)[0]).toMatch(NONE);
  });

  it('picks the earliest current revision among shapes, whichever the order', () => {
    const md = (sha: string) => `| **👉 ${mdLink(sha)}** (current)<br>w | y |`;
    const summary = (sha: string) => block(sha, rows('| a | b |'));
    const sumFirst = wrap(`${summary(HEAD)}\n\n${FRAME.join('\n')}\n${md(OLD)}`);
    expect(revisions(sumFirst)).toEqual([]);
    const mdFirst = wrap(`${FRAME.join('\n')}\n${md(HEAD)}\n\n${summary(OLD)}`);
    expect(revisions(mdFirst)).toEqual([]);
  });

  it('reads no rows for a current row that is not in a summary, even if the last line closes one', () => {
    const md = `| **👉 ${mdLink(HEAD)}** (current)<br>w | y |`;
    const body = `${GOOD}\n<!-- pr-changes:revisions -->\n## Revisions\n\n${FRAME.join('\n')}\n${md}\n<!-- /pr-changes:revisions -->\n</summary>`;
    expect(revisions(body)).toEqual([]);
  });

  it('finds the current summary after several tool tables before it', () => {
    const old = (sha: string, n: number) =>
      block(
        sha,
        Array.from({ length: n }, (_, i) => `| row ${i} | because ${i} |`),
        false,
      );
    const older = [
      old('2222222'.padEnd(40, '2'), 3),
      old('3333333'.padEnd(40, '3'), 5),
      `<details>\n<summary><b>${html('4444444'.padEnd(40, '4'))}</b> · bold</summary>\n\n${FRAME.join('\n')}\n| x | y |\n\n</details>`,
      old('5555555'.padEnd(40, '5'), 2),
    ];
    const current = block(HEAD, rows('| a | b |', '| c | |', '| | d |'));
    const found = revisions(wrap([...older, current].join('\n\n')));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(HALF);
    expect(found[0]).toContain('2 rows have');
    // The same, with the current revision between tables, so rows are read from where it stands.
    const between = revisions(wrap([older[0], current, older[1]].join('\n\n')));
    expect(between[0]).toMatch(HALF);
    const filledAfter = [older[0], block(HEAD, rows('| a | b |')), old(OLD, 1)];
    expect(revisions(wrap(filledAfter.join('\n\n')))).toEqual([]);
  });

  it('takes the bold tool block out of the way too, and keeps the length arithmetic right', () => {
    const boldOld = `<details>\n<summary><b>${html(OLD)}</b> · x</summary>\n\n${FRAME.join('\n')}\n| aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa | bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb |\n\n</details>`;
    const plainOld = `<details>\n<summary>${html(OLD)} · x</summary>\n\n${FRAME.join('\n')}\n| aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa | bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb |\n\n</details>`;
    const current = block(HEAD, rows('| c | |'));
    for (const body of [
      [boldOld, plainOld, boldOld, plainOld, current],
      [plainOld, plainOld, plainOld, current],
      [boldOld, boldOld, current],
      [boldOld, plainOld, current, plainOld],
    ]) {
      expect(revisions(wrap(body.join('\n\n')))).toHaveLength(1);
    }
  });
});

describe('fences, markers and comments', () => {
  it('closes a fence only by a line of its own character, at least as long, and nothing after', () => {
    const masked = maskFences('```\na\n~~~\nb\n```x\nc\n```\nd');
    expect(masked.split('\n')[7]).toBe('d');
    expect(masked.split('\n')[6]).toBe('   ');
    expect(masked.split('\n')[5]).toBe(' ');
    const short = maskFences('````\na\n```\nb\n````\nd');
    expect(short.split('\n')[5]).toBe('d');
    expect(short.split('\n')[3]).toBe(' ');
    const indented = maskFences('```\na\n    ```\nb\n```\nd');
    expect(indented.split('\n')[5]).toBe('d');
    const spaced = maskFences('```\na\n```   \nd');
    expect(spaced.split('\n')[3]).toBe('d');
    const tilde = maskFences('~~~\na\n```\n~~~~\nd');
    expect(tilde.split('\n')[4]).toBe('d');
  });

  it('keeps the carriage returns when it blanks fenced lines', () => {
    expect(maskFences('```\r\nab\r\n```\r\nc')).toBe('   \r\n  \r\n   \r\nc');
  });

  it('finds the pair only as exactly one start before one end', () => {
    const at = (body: string) => revisionsPair(body).at;
    expect(at('<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->')).not.toBeNull();
    expect(at('<!-- pr-changes:revisions -->')).toBeNull();
    expect(at('<!-- /pr-changes:revisions -->')).toBeNull();
    expect(at('<!-- /pr-changes:revisions -->\n<!-- pr-changes:revisions -->')).toBeNull();
    expect(
      at('<!-- pr-changes:revisions -->\n<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->'),
    ).toBeNull();
    expect(
      at('<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->\n<!-- /pr-changes:revisions -->'),
    ).toBeNull();
    expect(at('<!-- pr-changes:revisions --><!-- /pr-changes:revisions -->')).toBeNull();
    const pair = revisionsPair('<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->');
    expect(pair.at).toEqual({ from: 0, to: 29 + 1 + 30 });
  });

  it('asks for a clean pair after a push: one marker alone is not one', () => {
    const only = `${GOOD}\n<!-- pr-changes:revisions -->\n`;
    expect(bodyProblems(only, undefined, { pushed: true })[0]).toMatch(/keep exactly one/);
    const end = `${GOOD}\n<!-- /pr-changes:revisions -->\n`;
    expect(bodyProblems(end, undefined, { pushed: true })[0]).toMatch(/keep exactly one/);
    const twice = `${GOOD}\n<!-- pr-changes:revisions -->\n<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->\n`;
    expect(bodyProblems(twice, undefined, { pushed: true })[0]).toMatch(/keep exactly one/);
    const reversed = `${GOOD}\n<!-- /pr-changes:revisions -->\n<!-- pr-changes:revisions -->\n`;
    expect(bodyProblems(reversed, undefined, { pushed: true })[0]).toMatch(/keep exactly one/);
    const none = bodyProblems(GOOD, undefined, { pushed: true });
    expect(none[0]).toMatch(/has no `<!-- pr-changes:revisions -->`/);
  });

  it('reads CRLF bodies, a lone carriage return, and nothing else, as line breaks', () => {
    expect(renderedLines('a\r\nb\rc')).toEqual(['a', 'b', 'c']);
    expect(renderedLines('a\r\r\nb')).toEqual(['a', '', 'b']);
    expect(renderedLines(null)).toEqual(['']);
  });

  it('closes a fence only at its own kind of line, and an unclosed one runs to the end', () => {
    expect(renderedLines('a\n```\nb\n~~~\nc')).toEqual(['a', '']);
    expect(renderedLines('a\n```\nb\n```\nc')).toEqual(['a', '', 'c']);
    expect(renderedLines('a\n```\nb\n``\nc\n```\nd')).toEqual(['a', '', 'd']);
    expect(renderedLines('a\n~~~\nb\n```\n~~~~\nd')).toEqual(['a', '', 'd']);
    expect(renderedLines('```\n```')).toEqual(['']);
    expect(renderedLines('```\nx')).toEqual(['']);
  });

  it('closes a comment at its own line or a later one, after the opening mark', () => {
    expect(renderedLines('<!-- a -->after')).toEqual(['after']);
    expect(renderedLines('<!-- a\nb -->after\nc')).toEqual(['after', 'c']);
    expect(renderedLines('<!-->\nx\n-->after')).toEqual(['after']);
    expect(renderedLines('<!--->x\ny')).toEqual(['']);
    expect(renderedLines('  <!-- a -->  x')).toEqual(['  x']);
    expect(renderedLines('<!-- a\n<!-- b -->c')).toEqual(['c']);
    expect(renderedLines('<!-- a\nb\nc')).toEqual(['']);
  });

  it('does not read a tool end marker before its start, nor one of another key', () => {
    const body = '<!-- /x:y -->\n<!-- x:y -->\nin\n<!-- /x:z -->\nstill\n<!-- /x:y -->\nafter';
    const seen: [string, string[], number][] = [];
    expect(renderedLines(body, { onBlock: (k, inner, at) => seen.push([k, inner, at]) })).toEqual(['', '', 'after']);
    expect(seen).toEqual([['x:y', ['in', '<!-- /x:z -->', 'still'], 1]]);
  });

  it('pairs each start with the next end after it, once per marker', () => {
    const body = '<!-- x:y -->\na\n<!-- /x:y -->\nmid\n<!-- x:y -->\nb\n<!-- /x:y -->\nz';
    const seen: string[][] = [];
    expect(renderedLines(body, { onBlock: (_k, inner) => seen.push(inner) })).toEqual(['', 'mid', '', 'z']);
    expect(seen).toEqual([['a'], ['b']]);
    // A start with its end on its own line: the end is not before it.
    const same = '<!-- x:y -->\n<!-- /x:y -->';
    expect(renderedLines(same)).toEqual(['']);
    // An end marker with trailing text is no end.
    expect(renderedLines('<!-- x:y -->\n<!-- /x:y --> x\nrest', { keepTools: true })).toEqual(['', ' x', 'rest']);
    // An indented end marker is an end.
    expect(renderedLines('<!-- x:y -->\n  <!-- /x:y -->\nrest')).toEqual(['', 'rest']);
  });

  it('ends a paragraph at a tool marker line, with spans not carried across', () => {
    const lines = renderedLines('a `b\n<!-- x:y -->\nc`\n<!-- /x:y -->\nd', { keepTools: true });
    expect(lines).toEqual(['a `b', '@@tool:x:y@@', 'd']);
    expect(renderedLines('a `b\nc` d')).toEqual(['a ', ' d']);
    expect(renderedLines('x @@tool:y@@', { keepTools: true })).toEqual(['x @ @tool:y@ @']);
  });

  it('reads backtick runs and comments inside a paragraph', () => {
    expect(renderedLines('a ``b ` c`` d')).toEqual(['a  d']);
    expect(renderedLines('a `b` `` c')).toEqual(['a  `` c']);
    expect(renderedLines('a ```x`` y``` z')).toEqual(['a  z']);
    expect(renderedLines('a <!--> b -->c')).toEqual(['a c']);
    expect(renderedLines('a <!-- b <!-- c d')).toEqual(['a <!-- b <!-- c d']);
    expect(renderedLines('a <!-- b\nc --> d')).toEqual(['a ', ' d']);
    expect(renderedLines('<!-- a --> b <!-- never')).toEqual([' b <!-- never']);
    expect(renderedLines('x <!-- 1 --> <!-- 2 --> y')).toEqual(['x   y']);
    expect(renderedLines('x <!-- never <!-- 2 --> y')).toEqual(['x  y']);
    expect(renderedLines('``a`b``c`')).toEqual(['c`']);
  });
});
