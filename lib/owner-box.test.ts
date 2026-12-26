import { describe, expect, it } from 'vitest';
import { foldUnder, syncBoxes } from './owner-box.ts';
import { approvalOf } from '../visual-review/status.ts';

const screens = (wanted: boolean) => [{ label: 'Screens approved' as const, wanted }];
const BOX = '- [ ] **You:** Screens approved';
const TAIL = '<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->';
const body = (checklist: string) => `## Goal\n\n- x\n\n## Checklist\n\n${checklist}\n\n${TAIL}`;

describe('syncBoxes', () => {
  it('adds a wanted box at the end of the Checklist list, above Revisions', () => {
    expect(syncBoxes(body('- [x] done'), screens(true))).toBe(body(`- [x] done\n${BOX}`));
  });

  it('adds it after the template comment, in place of "Nothing to do."', () => {
    expect(syncBoxes(body('<!--\nadvice\n- [x] Screens approved\n-->\n\nNothing to do.'), screens(true))).toBe(
      body(`<!--\nadvice\n- [x] Screens approved\n-->\n\n${BOX}\n`),
    );
  });

  it('writes a note after the label', () => {
    expect(syncBoxes(body('- [x] done'), [{ label: 'No GIF needed', wanted: true, note: 'why' }])).toContain(
      '- [ ] **You:** No GIF needed: why',
    );
  });

  it('adds the heading when there is none, before Revisions', () => {
    expect(syncBoxes(`Mine.\n${TAIL}`, screens(true))).toBe(`Mine.\n\n## Checklist\n\n${BOX}\n\n${TAIL}`);
    expect(syncBoxes('Mine.', screens(true))).toBe(`Mine.\n\n## Checklist\n\n${BOX}`);
    expect(syncBoxes('', screens(true))).toContain(BOX);
  });

  it('keeps a box already there, its tick and text included', () => {
    const ticked = body('- [x] **You:** Screens approved: seen');
    expect(syncBoxes(ticked, screens(true))).toBe(ticked);
  });

  it('takes out an unwanted box with what is under it, ticked or not', () => {
    const had = body('- [x] done\n- [x] **You:** Screens approved\n  - sub\n- [x] after');
    expect(syncBoxes(had, screens(false))).toBe(body('- [x] done\n- [x] after'));
  });

  it('says "Nothing to do." when the box was all there was', () => {
    const left = syncBoxes(body(BOX), screens(false));
    expect(left).toContain('Nothing to do.');
    expect(approvalOf(left)).toBe('missing');
    expect(left.endsWith(TAIL)).toBe(true);
  });

  it('leaves boxes in comments and code, and a body with nothing to change', () => {
    const quoted = body(`<!--\n${BOX}\n-->\n\`\`\`\n${BOX}\n\`\`\``);
    expect(syncBoxes(quoted, screens(false))).toBe(quoted);
  });

  it("keeps GitHub's CRLF line ends", () => {
    const out = syncBoxes(body('- [x] done').replaceAll('\n', '\r\n'), screens(true));
    expect(out).toBe(body(`- [x] done\n${BOX}`).replaceAll('\n', '\r\n'));
  });

  it('reads a comment opener quoted in code as text, so the box is added once', () => {
    for (const quoted of ['- [x] the `<!--` marker is read', '```\n<!--\n```']) {
      const once = syncBoxes(body(quoted), screens(true));
      expect(approvalOf(once)).toBe('open');
      expect(syncBoxes(once, screens(true))).toBe(once);
    }
    expect(approvalOf(syncBoxes(`## Goal\n\n\`<!--\`\n\n${body('- [x] done')}`, screens(true)))).toBe('open');
  });

  it('leaves a body alone where an unclosed comment would hide the box', () => {
    for (const hidden of ['Mine.\n<!-- never closed', body('- [x] done\n<!-- never closed')]) {
      expect(syncBoxes(hidden, screens(true))).toBe(hidden);
    }
  });

  const add = (before: string) => syncBoxes(before, screens(true));
  const drop = (before: string) => syncBoxes(before, screens(false));

  it('reads only a level-two heading as the Checklist', () => {
    for (const heading of ['   ## Checklist', '##  Checklist', '##\tchecklist']) {
      expect(add(`${heading}\n\n- [x] a\n\n## Next`)).toBe(`${heading}\n\n- [x] a\n${BOX}\n\n## Next`);
    }
    for (const not of ['see ## Checklist', '    ## Checklist', '##Checklist', '##x Checklist']) {
      expect(add(not)).toBe(`${not}\n\n## Checklist\n\n${BOX}`);
    }
  });

  it('ends the Checklist at the next heading or the Revisions pair, and nowhere else', () => {
    for (const next of [
      '## Next',
      '   ## Next',
      '##\tNext',
      '<!--pr-changes:revisions-->',
      '<!--\t pr-changes:revisions \t-->',
    ]) {
      expect(add(`## Checklist\n\n- [x] a\n\n${next}`)).toBe(`## Checklist\n\n- [x] a\n${BOX}\n\n${next}`);
    }
    for (const not of ['see ## Next', '##Next', 'see <!-- pr-changes:revisions -->', '<!-- other -->']) {
      expect(add(`## Checklist\n\n- [x] a\n\n${not}`)).toBe(`## Checklist\n\n- [x] a\n\n${not}\n\n${BOX}`);
    }
    // indented as part of the item above, so the box goes after it
    expect(add('## Checklist\n\n- [x] a\n\n    ## Next')).toBe(`## Checklist\n\n- [x] a\n\n    ## Next\n${BOX}`);
  });

  it('puts a new heading above the Revisions pair only, with one blank line each side', () => {
    expect(add(`## Goal\n\nx\n\n${TAIL}`)).toBe(`## Goal\n\nx\n\n## Checklist\n\n${BOX}\n\n${TAIL}`);
    expect(add(TAIL)).toBe(`## Checklist\n\n${BOX}\n\n${TAIL}`);
    expect(add('About revisions.\n## Goal')).toBe(`About revisions.\n## Goal\n\n## Checklist\n\n${BOX}`);
  });

  it('joins a list, and starts one after prose', () => {
    for (const item of ['- a', '* a', '+ a', '1. a', '12) a', '  - a', '- a\n  more', '- a\n\tmore']) {
      expect(add(`## Checklist\n\n${item}`)).toBe(`## Checklist\n\n${item}\n${BOX}`);
    }
    for (const prose of ['a - b', 'see 1. a', 'x.\n', '1 a', 'a)', ' \nplain']) {
      const out = add(`## Checklist\n\n${prose}`);
      expect(out).toContain(`\n\n${BOX}`);
      expect(out).not.toContain(`\n\n\n${BOX}`);
    }
    expect(add('## Checklist')).toBe(`## Checklist\n\n${BOX}`);
  });

  it('takes "Nothing to do." out from the first and an indented line of the section', () => {
    expect(add('## Checklist\nNothing to do.')).toBe(`## Checklist\n\n${BOX}`);
    expect(add('## Checklist\n\n  Nothing to do.  ')).toBe(`## Checklist\n\n${BOX}\n`);
  });

  it('takes a box out of the first and last lines, and only what is indented under it', () => {
    expect(drop(`${BOX}\nnext`)).toBe('next');
    expect(drop(`first\n${BOX}`)).toBe('first');
    expect(drop(`${BOX}\n  sub\n\n  later`)).toBe('\n  later');
    expect(drop(`  ${BOX}\n  peer`)).toBe('  peer');
    expect(drop(`${BOX}\n    \n  later`)).toBe('    \n  later');
  });

  it('writes "Nothing to do." only into a section left blank', () => {
    expect(drop(`## Checklist\n\n${BOX}`)).toBe('## Checklist\n\nNothing to do.');
    expect(drop(`## Checklist\n  \n${BOX}\n \n## Next`)).toBe('## Checklist\n\nNothing to do.\n\n## Next');
    expect(drop(`## Checklist\n\n${BOX}\n\nkept`)).toBe('## Checklist\n\n\nkept');
    // a box added elsewhere never writes it
    expect(add('## Checklist\n\n## Next')).toBe(`## Checklist\n\n${BOX}\n\n## Next`);
    expect(drop('## Checklist\n\n## Next')).toBe('## Checklist\n\n## Next');
  });

  it('keeps a body it does not change as it was written, mixed line ends included', () => {
    const mixed = '- a\r\n- b\n- c';
    expect(syncBoxes(mixed, screens(false))).toBe(mixed);
  });

  it('adds a blank line before a new heading only after text', () => {
    expect(add('x\n  \n' + TAIL)).toBe(`x\n  \n## Checklist\n\n${BOX}\n\n${TAIL}`);
  });

  it('takes out a box that is there twice', () => {
    expect(drop(`${BOX}\n${BOX}\nkept`)).toBe('kept');
  });
});

describe('syncBoxes with a fold', () => {
  const fold = (...tests: string[]) => ['<details><summary>new</summary>', '', ...tests, '', '</details>'];
  const slow = (wanted: boolean, ...tests: string[]) => [
    { label: 'Slow tests approved' as const, wanted, fold: fold(...tests) },
  ];
  const SLOW = '- [ ] **You:** Slow tests approved';
  const under = (...tests: string[]) =>
    fold(...tests)
      .map((l) => (l ? `  ${l}` : l))
      .join('\n');
  const listed = (box: string, ...tests: string[]) => `${box}\n\n${under(...tests)}`;

  it('adds the box with the fold indented under it', () => {
    expect(syncBoxes(body('- [x] done'), slow(true, '- a'))).toBe(body(`- [x] done\n${listed(SLOW, '- a')}`));
  });

  it('keeps the tick while the list is the same', () => {
    const had = body(listed(SLOW.replace('[ ]', '[x]'), '- a'));
    expect(syncBoxes(had, slow(true, '- a'))).toBe(had);
  });

  it('rewrites a changed list and opens the box', () => {
    const had = body(`${listed(SLOW.replace('[ ]', '[X]'), '- a')}\n- [x] after`);
    expect(syncBoxes(had, slow(true, '- a', '- b'))).toBe(body(`${listed(SLOW, '- a', '- b')}\n- [x] after`));
  });

  it('puts the list back under a box that has lost it', () => {
    const had = body(`${SLOW}\n- [x] after`);
    expect(syncBoxes(had, slow(true, '- a'))).toBe(body(`${listed(SLOW, '- a')}\n- [x] after`));
  });

  it('takes the box out with its whole fold', () => {
    const had = body(`- [x] done\n${listed(SLOW, '- a', '- b')}\n- [x] after`);
    expect(syncBoxes(had, slow(false))).toBe(body('- [x] done\n- [x] after'));
  });

  it('reads the list under the box, and nothing without one', () => {
    expect(foldUnder(body(listed(SLOW, '- a')), 'Slow tests approved')).toEqual(fold('- a'));
    expect(foldUnder(body(SLOW), 'Slow tests approved')).toEqual([]);
    expect(foldUnder(body('- [x] done'), 'Slow tests approved')).toEqual([]);
    expect(foldUnder(SLOW, 'Slow tests approved')).toEqual([]);
    expect(foldUnder(`${SLOW}\n\n  <details>\n  open`, 'Slow tests approved')).toEqual([]);
    expect(foldUnder(`${SLOW}\n  plain\n  </details>`, 'Slow tests approved')).toEqual([]);
    expect(foldUnder(`${SLOW}\n<details>\n</details>`, 'Slow tests approved')).toEqual([]);
  });
});
