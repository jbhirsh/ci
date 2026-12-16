import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { capture } from './capture.ts';
import type { Gate } from './gate.ts';
import { readGate, stamp, writeGate } from './gate.ts';
import { logLine, verdict } from './gate-hook.ts';
import { pageStampOf } from './page-lint.ts';
import { hashOf, recordStamp } from './stamps.ts';
import { lintState } from './state.ts';

const grab = (async () => ({
  screen: {
    width: 402,
    height: 300,
    items: [{ id: 'a', label: 'a', kind: 'control', box: { x: 0, y: 0, w: 100, h: 50 } }],
  },
  png: Buffer.from('x'),
})) as unknown as typeof capture;
const publish = (file: unknown, over: Record<string, unknown> = {}) =>
  JSON.stringify({ tool_name: 'Artifact', tool_input: { file_path: file, ...over } });

async function page(marker = true, name = 'index.html') {
  const dir = mkdtempSync(path.join(tmpdir(), 'hookx-'));
  await lintState({ name: 's', out: dir, url: 'b', mock: 'm', main: 'k', drift: true }, grab);
  const g = stamp(dir, ['s']);
  const file = path.join(dir, name);
  writeFileSync(
    file,
    marker ? `<meta name="layout-lint-review" content="${g.page}">` : '<p>hand made</p>',
  );
  writeGate(dir, { ...g, kind: 'screens', pageStamp: pageStampOf(file), pageClean: true });
  return { dir, file, id: g.page };
}

describe('what the hook leaves alone', () => {
  it('lets through a call with no input, another tool, and a read of a page, without publishing', async () => {
    const { dir, file } = await page();
    expect(verdict(JSON.stringify({ tool_name: 'Artifact' }))).toEqual({ code: 0, message: '' });
    expect(
      verdict(JSON.stringify({ tool_name: 'Other', tool_input: { file_path: file } })),
    ).toEqual({
      code: 0,
      message: '',
    });
    expect(verdict(publish(file, { action: 'list' }))).toEqual({ code: 0, message: '' });
    expect(verdict(publish(file, { asset: 'a.png' }))).toEqual({ code: 0, message: '' });
    expect(readGate(dir)?.published).toBe(0);
  });

  it('lets through a path that is not a string, or not an html file', async () => {
    const { dir } = await page();
    expect(verdict(publish(5))).toEqual({ code: 0, message: '' });
    expect(verdict(publish(null))).toEqual({ code: 0, message: '' });
    const txt = path.join(dir, 'index.html.txt');
    writeFileSync(txt, '<p>x</p>');
    expect(verdict(publish(txt)).code).toBe(0);
    const htmlx = path.join(dir, 'index.htmlx');
    writeFileSync(htmlx, '<p>x</p>');
    expect(verdict(publish(htmlx)).code).toBe(0);
  });

  it('judges .htm and .HTML pages too', async () => {
    const htm = await page(false, 'a.htm');
    expect(verdict(publish(htm.file)).code).toBe(2);
    const up = await page(false, 'A.HTML');
    expect(verdict(publish(up.file)).code).toBe(2);
    const marked = await page(true, 'm.htm');
    expect(verdict(publish(marked.file)).code).toBe(0);
  });
});

beforeEach(() => {
  process.env.LAYOUT_LINT_STAMPS = mkdtempSync(path.join(tmpdir(), 'stamps-'));
});

describe('a page with no marker', () => {
  it('is sent back when only a gate sits beside it, or only lint results', async () => {
    const onlyGate = await page(false);
    for (const f of readdirSync(onlyGate.dir))
      if (f.endsWith('-lint.json')) rmSync(path.join(onlyGate.dir, f));
    expect(readGate(onlyGate.dir)).toBeTruthy();
    expect(verdict(publish(onlyGate.file)).code).toBe(2);

    const onlyResults = await page(false);
    rmSync(path.join(onlyResults.dir, 'gate.json'));
    expect(readdirSync(onlyResults.dir).some((f) => f.endsWith('-lint.json'))).toBe(true);
    const v = verdict(publish(onlyResults.file));
    expect(v.code).toBe(2);
    expect(v.log).toMatch(/^- blocked a review page not made by the generator/);
  });

  it('is left alone when a file merely ends differently from -lint.json', async () => {
    const { dir, file } = await page(false);
    rmSync(path.join(dir, 'gate.json'));
    for (const f of readdirSync(dir)) if (f.endsWith('-lint.json')) rmSync(path.join(dir, f));
    writeFileSync(path.join(dir, '-lint.json.bak'), '{}');
    // it is a plain page, so only a lint of its bytes lets it through
    expect(verdict(publish(file)).log).toMatch(/blocked the page was never linted/);
    recordStamp(hashOf(readFileSync(file)), true);
    expect(verdict(publish(file)).code).toBe(0);
  });

  it('names a marked page in the log of a block', async () => {
    const { dir, file, id } = await page();
    writeFileSync(path.join(dir, 's-lint-build.png'), 'changed');
    expect(verdict(publish(file)).log).toMatch(new RegExp(`^${id} blocked `));
  });
});

describe('logLine defaults', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env.CLAUDE_SESSION_ID = saved.CLAUDE_SESSION_ID;
    process.env.LAYOUT_LINT_PUBLISH_LOG = saved.LAYOUT_LINT_PUBLISH_LOG;
    if (saved.CLAUDE_SESSION_ID === undefined) delete process.env.CLAUDE_SESSION_ID;
    if (saved.LAYOUT_LINT_PUBLISH_LOG === undefined) delete process.env.LAYOUT_LINT_PUBLISH_LOG;
  });

  it('writes to the log the environment names, for the session it names, making every folder', () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'logx-')), 'a', 'b', 'p.log');
    process.env.LAYOUT_LINT_PUBLISH_LOG = f;
    process.env.CLAUDE_SESSION_ID = 'sess-9';
    logLine('one');
    expect(readFileSync(f, 'utf8')).toMatch(/Z sess-9 one\n$/);
    delete process.env.CLAUDE_SESSION_ID;
    logLine('two');
    expect(readFileSync(f, 'utf8')).toMatch(/Z - two\n$/);
  });
});

describe('more of the hook', () => {
  it('lets through an html path that cannot be read (a folder)', async () => {
    const { dir } = await page();
    const folder = path.join(dir, 'folder.html');
    mkdirSync(folder);
    expect(verdict(publish(folder))).toEqual({ code: 0, message: '' });
  });
  it('reads the marker with any run of spaces between its parts', async () => {
    const { dir, file, id } = await page();
    writeFileSync(file, `<meta  name="layout-lint-review"   content="${id}">`);
    writeGate(dir, { ...(readGate(dir) as Gate), pageStamp: pageStampOf(file), pageClean: true });
    expect(verdict(publish(file)).code).toBe(0);
    const again = await page();
    writeFileSync(again.file, `<meta\nname="layout-lint-review"\ncontent="${again.id}">`);
    writeGate(again.dir, {
      ...(readGate(again.dir) as Gate),
      pageStamp: pageStampOf(again.file),
      pageClean: true,
    });
    expect(verdict(publish(again.file)).code).toBe(0);
  });
});
