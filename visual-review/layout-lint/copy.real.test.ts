// The copy lint's alert flag, in a real browser: only what sits inside an alert carries it.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { copyFindings } from './copy.ts';
import { sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();
const measure = async (body: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'cp-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px system-ui;background:#fff;color:#000">${body}`,
  );
  return (await read(`file://${f}`, { height: 300 })).screen;
};

describe.skipIf(!hasBrowser)('the copy lint on a real page', () => {
  it('flags an error in an alert that gives no next step', async () => {
    const bad = await measure('<div role="alert"><span>Saving failed.</span></div>');
    expect(copyFindings(bad).map((f) => f.title)).toEqual(['"Saving failed." gives no next step']);
  });

  it('passes an error in an alert that gives a next step', async () => {
    const good = await measure('<div role="alert"><span>Saving failed. Try again.</span></div>');
    expect(copyFindings(good)).toEqual([]);
  });

  it('does not take the same words outside an alert for an error message', async () => {
    const page = await measure('<p>Saving failed.</p><div role="status"><span>Saving failed.</span></div>');
    expect(copyFindings(page)).toEqual([]);
    expect(page.items.some((i) => i.alert)).toBe(false);
  });

  it('reads only a plain button: a row with a title and a value, hidden words and a checkbox row are not labels', async () => {
    const page = await measure(
      '<button style="height:44px"><span>Awards</span> <span>None yet, open the awards for this game</span></button>' +
        '<button style="height:44px">Vote<span style="position:absolute;width:1px;height:1px;overflow:hidden">for this game and its three friends</span></button>' +
        '<button role="checkbox" aria-checked="false" style="height:44px">Sort the resource cards into five stacks for the game</button>' +
        '<label style="display:block"><input type="checkbox"> Sort the resource cards into five stacks for the game</label>',
    );
    expect(copyFindings(page)).toEqual([]);
    const shown = page.items.filter((i) => i.kind === 'control').map((i) => i.shown);
    expect(shown).toEqual(['', 'Vote', undefined, undefined, undefined]);
  });

  it('flags a vague button, a sentence on one and a British spelling, as drawn', async () => {
    const page = await measure(
      '<button style="height:44px">Submit</button><button style="height:44px">Save this game for later</button><button style="height:44px" aria-label="Set Ana to 1 token with a long name">1</button><p>Pick a colour</p>',
    );
    expect(copyFindings(page).map((f) => f.title)).toEqual([
      '"Submit" does not say what it does',
      '"Save this game for later" is a sentence on a button',
      '"colour" is a British spelling',
    ]);
  });
});
