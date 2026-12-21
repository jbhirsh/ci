// The harder conditions (WCAG 1.4.4, 1.4.10, 1.4.12), in a real WebKit page: a piece that breaks
// under one is found, the same piece mended is clean (ci#317).
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { capture, NARROW } from './capture.ts';
import type { Condition } from './capture.ts';
import { stressFindings } from './rules.ts';

const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const page = (body: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'st-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><body style="margin:0;font:14px/1.2 system-ui;background:#fff;color:#000"><main><h1 style="font-size:20px;margin:8px">Hi</h1>${body}</main>`,
  );
  return `file://${f}`;
};
const under = async (body: string, condition: Condition) => {
  const width = condition === 'a 320px screen' ? NARROW : 402;
  const { screen } = await capture(
    page(body),
    [],
    width,
    700,
    undefined,
    undefined,
    false,
    undefined,
    false,
    condition,
  );
  return stressFindings([{ condition, build: screen }]).map((f) => f.title);
};

describe.skipIf(!hasBrowser)('the harder conditions, in a real browser', () => {
  const label = (style: string) =>
    `<div style="margin:8px;${style}"><span>Save your changes</span></div>`;

  it('finds a label a fixed box cuts off once text is twice the size, and passes one that grows', async () => {
    const fixed = label('width:120px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis');
    const grows = label('width:120px');
    expect((await under(fixed, 'text at 200%')).length).toBeGreaterThan(0);
    expect(await under(grows, 'text at 200%')).toEqual([]);
  });

  it('doubles nested text once: a child that inherits its size is not doubled twice', async () => {
    const nested =
      '<p style="margin:8px;width:160px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Hello <b>bold</b></p>';
    expect(await under(nested, 'text at 200%')).toEqual([]);
  });

  it('leaves display text of 40px or more at its size, and still doubles text under it', async () => {
    const big =
      '<div style="margin:8px;width:150px;overflow:hidden;white-space:nowrap;font-size:48px">12:34</div>';
    const small =
      '<div style="margin:8px;width:150px;overflow:hidden;white-space:nowrap;font-size:39px">12:34</div>';
    expect(await under(big, 'text at 200%')).toEqual([]);
    expect((await under(small, 'text at 200%')).length).toBeGreaterThan(0);
  });

  it('passes the same fixed box at the normal size, so only the condition breaks it', async () => {
    const fixed = label('width:200px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis');
    const { screen } = await capture(page(fixed), [], 402, 700);
    expect(stressFindings([{ condition: 'text at 200%', build: screen }])).toEqual([]);
  });

  it('finds a piece too wide for a 320px screen, and passes one that fits it', async () => {
    const wide = '<button style="margin:8px;width:400px;height:44px">Go</button>';
    const fits =
      '<button style="margin:8px;max-width:calc(100% - 16px);width:400px;height:44px">Go</button>';
    expect((await under(wide, 'a 320px screen')).length).toBeGreaterThan(0);
    expect(await under(fits, 'a 320px screen')).toEqual([]);
  });

  it('finds lines that fixed-height boxes cut once text spacing is raised (WCAG 1.4.12), and passes a box that grows', async () => {
    const text = 'Draft cards across three ages to build a wonder and win';
    const fixed = `<p style="margin:8px;width:200px;height:34px;overflow:hidden;line-height:1.2">${text}</p>`;
    const grows = `<p style="margin:8px;width:200px;line-height:1.2">${text}</p>`;
    expect((await under(fixed, 'text spacing (WCAG 1.4.12)')).length).toBeGreaterThan(0);
    expect(await under(grows, 'text spacing (WCAG 1.4.12)')).toEqual([]);
  });

  it('doubles every run of words, and leaves a single word and a script alone', async () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'st-')), 'index.html');
    writeFileSync(
      f,
      '<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><body><main><h1>Hi</h1><p id="a">two words</p><p id="b">Save</p><style id="c">p{margin:0}</style></main>',
    );
    const { screen } = await capture(
      `file://${f}`,
      [],
      402,
      700,
      undefined,
      undefined,
      false,
      undefined,
      false,
      'text twice as long',
    );
    const labels = screen.items.map((i) => i.label);
    expect(labels).toContain('"two words two words"');
    expect(labels).toContain('"Save"');
    expect(labels).not.toContain('"Save Save"');
  });

  it('puts a 30-letter name in what the page marks as typed in, and nothing else', async () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'st-')), 'index.html');
    writeFileSync(
      f,
      '<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><body><main><h1>Hi</h1><span data-lint-input>Ann</span><p>Ann</p>',
    );
    const { screen } = await capture(
      `file://${f}`,
      [],
      402,
      700,
      undefined,
      undefined,
      false,
      undefined,
      false,
      'a long name',
    );
    const labels = screen.items.map((i) => i.label);
    expect(labels).toContain('"Wolfeschlegelsteinhausenberger"');
    expect(labels).toContain('"Ann"');
  });
});
