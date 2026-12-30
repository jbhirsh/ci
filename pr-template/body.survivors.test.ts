import { beforeEach, describe, expect, it, vi } from 'vitest';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let bodyProblems: (typeof import('./body.ts'))['bodyProblems'];
let holdsText: (typeof import('./tables.ts'))['holdsText'];
let renderedLines: (typeof import('./body.ts'))['renderedLines'];
let revisionsPair: (typeof import('./body.ts'))['revisionsPair'];
beforeEach(async () => {
  vi.resetModules();
  ({ bodyProblems, renderedLines, revisionsPair } = await import('./body.ts'));
  ({ holdsText } = await import('./tables.ts'));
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
const html = (sha: string) => `<a href="https://github.com/o/r/commit/${sha}"><code>${sha.slice(0, 7)}</code></a>`;
const FRAME = ['| What changed | Why |', '| --- | --- |'];
const revision = (rows: string[], frame = FRAME) =>
  [
    '<details open>',
    `<summary><b>👉 ${html(HEAD)}</b> (current) · compare</summary>`,
    '',
    ...frame,
    ...rows,
    '',
    '</details>',
  ].join('\n');
const wrap = (inner: string) =>
  `${GOOD}\n<!-- pr-changes:revisions -->\n## Revisions\n\n${inner}\n<!-- /pr-changes:revisions -->\n`;
const revisionProblems = (body: string) => bodyProblems(body, HEAD).filter((p) => /Revisions/.test(p));
const NONE = /has no row with both cells filled/;
const ROW = '| did it | because |';

describe('the goal and the issue it names', () => {
  it('takes two spaces after closes, and an http link to the issue', () => {
    expect(bodyProblems(GOOD.replace('Closes #1.', 'Closes  #1.'))).toEqual([]);
    expect(bodyProblems(GOOD.replace('Closes #1.', 'Part of  o/r#12.'))).toEqual([]);
    expect(bodyProblems(GOOD.replace('Closes #1.', 'Closes http://github.com/o/r/issues/4'))).toEqual([]);
  });

  it('wants the Example at the start of a line, not in the middle of one', () => {
    const body = GOOD.replace('**Example:** none, a sample.', 'See **Example** here.');
    expect(bodyProblems(body).some((p) => p.includes('**Example**'))).toBe(true);
    expect(bodyProblems(body.replace('See **Example** here.', '**Example** here.'))).toEqual([]);
  });

  it('does not end the goal at a heading that is not one of the template', () => {
    const body = GOOD.replace('Closes #1.', '## Notes\n\nCloses #1.');
    expect(bodyProblems(body)).toEqual([]);
  });

  it('reads the goal under a first heading that comes after another one', () => {
    const body = `## Checklist\n\n- [x] done\n\n${GOOD.replace('\n## Checklist\n\n- [x] done\n', '')}`;
    expect(bodyProblems(body)).toEqual([
      "put the headings in the template's order: Goal, Plan, Changes, Checklist, Revisions",
    ]);
  });
});

describe('headings', () => {
  it.each(['## Goalx#', '## Goalx #x'])('%s is not the Goal heading', (line) => {
    const problems = bodyProblems(GOOD.replace('## Goal', line));
    expect(problems.some((p) => p.includes('add the heading `## Goal` or `## Problem`'))).toBe(true);
  });
  it('still reads closing hashes after a space', () => {
    expect(bodyProblems(GOOD.replace('## Goal', '## Goal ##'))).toEqual([]);
    expect(bodyProblems(GOOD.replace('## Goal', '## Goal  ##  '))).toEqual([]);
  });
});

describe('blocks a tool keeps', () => {
  it('reads a marker only when it is alone on its line', () => {
    const lines = renderedLines('<!-- pr-gif:a --> hello\nx\n<!-- /pr-gif:a -->\n', {
      keepTools: true,
    });
    expect(lines.join('\n')).not.toContain('@@tool:');
  });

  it('ends a code span at a tool block', () => {
    const lines = renderedLines('text `open\n<!-- x:y -->\nstuff\n<!-- /x:y -->\nclose` text', {
      keepTools: true,
    });
    expect(lines).toEqual(['text `open', '@@tool:x:y@@', 'close` text']);
  });

  it('keeps what follows the comment close on the line, from after the opening', () => {
    expect(renderedLines('<!-->x-->tail')).toEqual(['tail']);
    expect(renderedLines('   <!--> a --> tail')).toEqual([' tail']);
  });

  it('puts the revisions markers where they are, past their indent', () => {
    const body = '  <!-- pr-changes:revisions -->\nx\n   <!-- /pr-changes:revisions -->  \t\n';
    const pair = revisionsPair(body);
    expect(pair.starts).toEqual([2]);
    expect(pair.ends).toEqual([body.indexOf('<!-- /pr')]);
    expect(pair.at).toEqual({
      from: 2,
      to: body.indexOf('<!-- /pr') + '<!-- /pr-changes:revisions -->'.length,
    });
  });

  it('does not take a marker with text after it', () => {
    const body = '<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions --> x\n';
    expect(revisionsPair(body).ends).toEqual([]);
  });
});

describe('pictures under the changes', () => {
  const gif = (key: string) => `<!-- ${key} -->\n<!-- /${key} -->`;
  const withPair = (inner: string) =>
    GOOD.replace(
      '[`abc1234`](https://github.com/o/r/commit/abc1234)\n\nWhy.',
      `<!-- pr-changes:change:1 -->\n<!-- /pr-changes:change:1 -->\n\n- Why.\n\n${inner}`,
    ).replace('### 1. The change\n\n', '');
  const misplaced = (p: string) => p.includes('under the change it belongs to');

  it('judges a block against the Changes heading, not the first heading', () => {
    const under = withPair(gif('pr-gif:a'));
    expect(bodyProblems(under).filter(misplaced)).toEqual([]);
    const inGoal = GOOD.replace('Make it work.', `Make it work.\n\n${gif('pr-gif:a')}`);
    expect(bodyProblems(inGoal).filter(misplaced)).toHaveLength(1);
  });

  it('finds a block outside the changes when the Changes heading is missing', () => {
    const body = `## Goal\n\nMake it. Closes #1.\n\n**Example:** none, a sample.\n\n${gif('pr-gif:a')}\n\nafter\n`;
    expect(bodyProblems(body).filter(misplaced)).toHaveLength(1);
  });

  it('puts the start of a change at its numbered heading, below the Changes heading', () => {
    const early = GOOD.replace('## Changes', `### 1. Earlier\n\n## Changes\n\n${gif('pr-gif:a')}`);
    expect(bodyProblems(early).filter(misplaced)).toHaveLength(1);
  });

  it('puts the start of a change at its pair, below the Changes heading', () => {
    const pairOf = (n: number) => `<!-- pr-changes:change:${n} -->\n<!-- /pr-changes:change:${n} -->`;
    const body = GOOD.replace('Make it work.', `Make it work.\n\n${pairOf(1)}`).replace(
      '## Changes\n\n### 1. The change',
      `## Changes\n\n${gif('pr-gif:a')}\n\n### 1. The change`,
    );
    expect(bodyProblems(body).filter(misplaced)).toHaveLength(1);
  });

  it('wants a block after the pair, not before it', () => {
    const before = GOOD.replace(
      '## Changes\n\n### 1. The change',
      `## Changes\n\n${gif('pr-gif:a')}\n\n<!-- pr-changes:change:1 -->\n<!-- /pr-changes:change:1 -->\n\n- Why.\n\n### 1. The change`,
    );
    expect(bodyProblems(before).filter(misplaced)).toHaveLength(1);
  });

  it('judges only the tools own keys, from their start', () => {
    const other = gif('foo-pr-gif:a') + '\n\n' + gif('foo-describe:visual-review:a');
    expect(bodyProblems(GOOD.replace('Make it work.', `Make it work.\n\n${other}`))).toEqual([]);
  });

  it('reads a block marked stale only on its first line, from its start', () => {
    const key = 'pr-gif:a';
    const stale = (first: string) =>
      GOOD.replace(
        '[`abc1234`](https://github.com/o/r/commit/abc1234)',
        `[\`abc1234\`](https://github.com/o/r/commit/abc1234)\n\n<!-- ${key} -->\n${first}\n<!-- /${key} -->`,
      );
    const notUpdated = (p: string) => p.includes('marked "Not updated"');
    expect(bodyProblems(stale('**Not updated for `abcdef1`: failed**')).filter(notUpdated)).toHaveLength(1);
    expect(bodyProblems(stale('see **Not updated for `abcdef1`: failed**')).filter(notUpdated)).toEqual([]);
  });
});

describe('the changes', () => {
  const noCommit = (p: string) => p.includes('add its commit');
  it('does not take a short hex run for a commit', () => {
    const body = GOOD.replace('commit/abc1234)', 'commit/abc12)');
    expect(bodyProblems(body).filter(noCommit)).toHaveLength(1);
    expect(bodyProblems(GOOD.replace('commit/abc1234)', 'commit/abc1234567)'))).toEqual([]);
  });

  it.each(['pr-changes:change:1x', 'x-pr-changes:change:1'])('a %s block is not the change slot', (key) => {
    const body = GOOD.replace(
      '[`abc1234`](https://github.com/o/r/commit/abc1234)',
      `<!-- ${key} -->\nfilled\n<!-- /${key} -->`,
    );
    expect(bodyProblems(body).filter(noCommit)).toHaveLength(1);
  });

  it('keeps an odd tool key from making a pair', () => {
    const two = GOOD.replace(
      '## Checklist',
      '### 2. Second\n\n[`abc1234`](https://github.com/o/r/commit/abc1234)\n\nWhy.\n\n## Checklist',
    );
    for (const key of ['a:@@tool:pr-changes:change:5', 'pr-changes:change:5@@x']) {
      const body = two.replace('Why.\n\n### 2.', `Why.\n\n<!-- ${key} -->\nz\n<!-- /${key} -->\n\n### 2.`);
      expect(bodyProblems(body)).toEqual([]);
    }
  });

  it('takes a heading numbered with more than one digit, and no sub-heading of four hashes', () => {
    expect(bodyProblems(GOOD.replace('### 1. The change', '### 10. The change'))).toEqual([]);
    expect(bodyProblems(GOOD.replace('Why.', 'Why.\n\n#### 2. Steps\n\nnothing'))).toEqual([]);
    expect(bodyProblems(GOOD.replace('Why.', 'Why.\n\nsee ### 2. Steps\n'))).toEqual([]);
  });

  it('wants a why under a heading-numbered change only when it has a pair, not a heading', () => {
    expect(bodyProblems(GOOD.replace('\nWhy.\n', ''))).toEqual([]);
  });

  it('counts a line of spaces as no why', () => {
    const body = GOOD.replace(
      '### 1. The change\n\n[`abc1234`](https://github.com/o/r/commit/abc1234)\n\nWhy.',
      '<!-- pr-changes:change:1 -->\n[`abc1234`](https://github.com/o/r/commit/abc1234)\n<!-- /pr-changes:change:1 -->\n   \n',
    );
    expect(bodyProblems(body).some((p) => p.includes('write why'))).toBe(true);
  });

  it.each([
    '10. Why this change.',
    'Why this change.',
    '-  Why this change.',
    '- Why this change.  ',
    'Why this change.\t',
  ])('says %j is the template sample', (line) => {
    const body = GOOD.replace('\nWhy.\n', `\n${line}\n`);
    expect(bodyProblems(body).some((p) => p.includes("template's sample change"))).toBe(true);
  });

  it.each(['### 1.   The first change, as a goal', '###  1. The first change, as a goal'])(
    'says %j is the template sample',
    (line) => {
      const body = GOOD.replace('### 1. The change', line);
      expect(bodyProblems(body).some((p) => p.includes("template's sample change"))).toBe(true);
    },
  );
});

describe('the plan table sample row and the box', () => {
  const planWith = (row: string) => GOOD.replace('## Changes', `## Plan\n\n${row}\n\n## Changes`);
  const sample = (body: string) => bodyProblems(body).some((p) => p.includes("plan table's template row"));
  it.each([
    '<table><tbody><tr><td> <b> </b> </td></tr></tbody></table>',
    '|  step  |  **this PR**  |  |',
    '|s|**this PR**||',
    '|abc|**this PR**|\t|',
  ])('flags %j', (row) => {
    expect(sample(planWith(row))).toBe(true);
  });
  it('does not flag a row that is not at the start of its line', () => {
    expect(sample(planWith('x | a | **this PR** | |'))).toBe(false);
  });
  it('flags a box with no space', () => {
    expect(bodyProblems(`${GOOD}\n- [x]No visible UI change`)).toHaveLength(1);
  });
});

describe('visible attribution lines and links', () => {
  it.each(['  Requested by me', 'Requested by me', '_Requested by me_'])('flags %j', (line) => {
    expect(bodyProblems(`${line}\n${GOOD}`)).toHaveLength(1);
  });
  it.each([
    'http://claude.ai/code/session_1',
    'https://claude.ai/code/abc?x=1&thread=2',
    'https://claude.ai/code/abc?thread=2',
    'https://claude.ai/code/abc&thread=2',
  ])('flags %s', (link) => {
    expect(bodyProblems(`${GOOD}\n${link}`)).toHaveLength(1);
  });
});

describe('the revision rows', () => {
  it.each([
    ['no spaces', ['|What changed|Why|', '|---|---|']],
    ['wide', ['|  What changed  |  Why  |', '|  ---  |  ---  |']],
    ['colons', ['| What changed | Why |', '| :---: | ---: |']],
  ])('reads the frame with %s', (_, frame) => {
    expect(revisionProblems(wrap(revision([ROW], frame)))).toEqual([]);
  });

  it('reads a row that only starts like the header as a row', () => {
    const rows = ['| What changed | Why | extra |'];
    expect(revisionProblems(wrap(revision(rows)))).toEqual([]);
  });

  it('does not end the rows at a comment that starts with the end marker', () => {
    const rows = ['<!-- /pr-changes:revisions --> more', ROW];
    expect(revisionProblems(wrap(revision(rows)))).toEqual([]);
  });

  it('does not end the rows at a row that ends with the end marker', () => {
    const rows = ['| did it | because <!-- /pr-changes:revisions -->'];
    expect(revisionProblems(wrap(revision(rows)))).toEqual([]);
  });

  it('reads the rows after a summary that wraps, not inside it', () => {
    const body = wrap(
      [
        `<details open>`,
        `<summary><b>👉 ${html(HEAD)}</b> (current)`,
        '| a | b |',
        'compare</summary>',
        ...FRAME,
        '</details>',
      ].join('\n'),
    );
    expect(revisionProblems(body).some((p) => NONE.test(p))).toBe(true);
  });

  it.each([
    [`<details open>\n<summary><b>👉 ${html(HEAD)}</b> (current)\n`],
    [`<details open>\n<summary><b>👉 ${html(HEAD)}</b> (current)\n</details>\n| a | b |\n</summary>\n`],
  ])('does not read a summary that never closes', (inner) => {
    expect(revisionProblems(wrap(inner))).toEqual([]);
  });

  it('reads no rows from a one-line block', () => {
    const inner = `<details><summary><b>👉 ${html(HEAD)}</b> (current)</summary></details>\n${FRAME.join('\n')}\n${ROW}`;
    expect(revisionProblems(wrap(inner)).some((p) => NONE.test(p))).toBe(true);
  });

  it('does not read a fence in a description with bare carriage returns as the table', () => {
    const stale = revision([ROW]).replace(HEAD, 'f'.repeat(40)).split('\n').join('\r');
    const body = `## Goal\rx. Closes #1.\r\`\`\`\r${stale}\r\`\`\`\r`;
    expect(bodyProblems(body, HEAD).filter((p) => /Revisions/.test(p))).toEqual([]);
  });
});

describe('what a cell holds', () => {
  it.each(['<!-- a > b -->', '&#x41;', '&#x1F600;', '&#65;', '`-`&amp;', '<!-- a --> &amp;'])('%s is empty', (cell) => {
    expect(holdsText(cell)).toBe(false);
  });
  it.each(['<!-- abc', '``&amp;``', '`&amp;`', '<b', '<!-- <b> x'])('%s is text', (cell) => {
    expect(holdsText(cell)).toBe(true);
  });
});
