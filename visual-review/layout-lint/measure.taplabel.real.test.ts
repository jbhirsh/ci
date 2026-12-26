// A tap on a label's words ticks its box, so they are part of the box's tap area. A control of its
// own inside the label takes its own taps.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const row = (name: string, inside: string) =>
  `<label style="display:flex;align-items:center;gap:12px;min-height:44px;margin:24px 40px">
<input type="checkbox" aria-label="${name}" style="width:22px;height:22px;margin:0;flex:none">${inside}</label>`;

describe.skipIf(!hasBrowser)('a control with a label, in a real browser', () => {
  it('counts the label for a checkbox or radio, and nothing else', async () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'taplabel-')), 'index.html');
    writeFileSync(
      f,
      `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px system-ui;background:#000;color:#fff">
${row('Words', '<span>One of them went alone</span>')}
${row('Button', '<button type="button" style="width:120px;height:44px">About</button>')}
${row('Role', '<div role="button" style="width:120px;height:44px">About</div>')}
<div style="display:flex;align-items:center;margin:24px 40px">
<input type="radio" id="far" aria-label="Apart" style="width:22px;height:22px;margin:0">
<label for="far" style="min-height:44px;width:120px;padding-left:12px">A label beside it</label></div>
<label style="display:block;margin:24px 40px">A caption over a list
<select aria-label="List" style="display:block;height:24px"><option>One</option></select></label>`,
    );
    const { screen } = await read(`file://${f}`, { height: 500 });
    const tap = (label: string) => screen.items.find((i) => i.label.includes(label) && i.tap)!.tap!;
    expect(tap('Words').w).toBeGreaterThanOrEqual(44);
    expect(tap('Apart').w).toBeGreaterThanOrEqual(44);
    expect(tap('Button').w).toBeLessThan(44);
    expect(tap('Role').w).toBeLessThan(44);
    expect(tap('List').h).toBeLessThan(44);
  });
});
