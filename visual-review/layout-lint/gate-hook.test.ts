import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { logLine, verdict } from './gate-hook.ts';
import { pageStampOf } from './page-lint.ts';
import type { Gate } from './gate.ts';
import { gateOf, readGate, stamp, startRound, writeGate } from './gate.ts';
import { lintState } from './state.ts';
import type { capture } from './capture.ts';

const grab = (async () => ({
  screen: {
    width: 402,
    height: 300,
    items: [{ id: 'a', label: 'a', kind: 'control', box: { x: 0, y: 0, w: 100, h: 50 } }],
  },
  png: Buffer.from('x'),
})) as unknown as typeof capture;
const publish = (file: string, extra = {}) =>
  JSON.stringify({ tool_name: 'Artifact', tool_input: { file_path: file, ...extra } });

async function page(marker = true) {
  const dir = mkdtempSync(path.join(tmpdir(), 'hook-'));
  await lintState({ name: 's', out: dir, url: 'b', mock: 'm', main: 'k', drift: true }, grab);
  const g = stamp(dir, ['s']);
  const file = path.join(dir, 'index.html');
  writeFileSync(
    file,
    marker ? `<meta name="layout-lint-review" content="${g.page}">` : '<p>hand made</p>',
  );
  writeGate(dir, { ...g, kind: 'screens', pageStamp: pageStampOf(file), pageClean: true });
  return { dir, file };
}

describe('the Artifact hook', () => {
  it('allows what is not a publish of a review page', async () => {
    const { file } = await page();
    expect(verdict('not json').code).toBe(0);
    expect(verdict(JSON.stringify({ tool_name: 'Bash', tool_input: {} })).code).toBe(0);
    expect(verdict(publish(file, { action: 'read' })).code).toBe(0);
    expect(verdict(publish(file, { asset: true })).code).toBe(0);
    expect(verdict(publish('/none.html')).code).toBe(0);
    const plain = path.join(mkdtempSync(path.join(tmpdir(), 'plain-')), 'a.html');
    writeFileSync(plain, '<p>x</p>');
    expect(verdict(publish(plain)).code).toBe(0);
  });

  it("reads the artifacts server's publish calls too", async () => {
    const { dir, file } = await page();
    const files = (as: string) =>
      JSON.stringify({
        tool_name: 'mcp__claude-artifacts__publish_files',
        tool_input: { files: [{ as, path: file }] },
      });
    expect(verdict(files('logo.png')).code).toBe(0);
    expect(
      verdict(
        JSON.stringify({
          tool_name: 'mcp__claude-artifacts__publish_files',
          tool_input: { files: [] },
        }),
      ).code,
    ).toBe(0);
    expect(verdict(files('index.html')).code).toBe(0);
    expect(readGate(dir)?.published).toBe(1);
    const again = verdict(files('index.html'));
    expect(again.code).toBe(2);
    expect(again.message).toContain('200 artifact publishes a day');
  });

  it('holds a review page sent as text, which has no gate beside it', () => {
    const send = (content: unknown) =>
      JSON.stringify({
        tool_name: 'mcp__claude-artifacts__publish_version',
        tool_input: { content },
      });
    const held = verdict(send('<meta name="layout-lint-review" content="p-1"><p>x</p>'));
    expect(held.code).toBe(2);
    expect(held.message).toContain('publish_files');
    expect(held.log).toContain('p-1');
    expect(verdict(send('<p>not a review page</p>')).code).toBe(0);
    expect(verdict(send(42)).code).toBe(0);
  });

  it('allows one publish for each round, and says why it holds the second', async () => {
    const { dir, file } = await page();
    expect(verdict(publish(file)).code).toBe(0);
    expect(readGate(dir)?.published).toBe(1);
    const again = verdict(publish(file));
    expect(again.code).toBe(2);
    expect(again.message).toContain('200 artifact publishes a day');
    startRound(dir, [], 0);
    expect(verdict(publish(file)).code).toBe(0);
  });

  it('holds a page that was edited after the generator linted it, or whose own lint found something', async () => {
    const { dir, file } = await page();
    writeFileSync(file, `${readFileSync(file, 'utf8')}<p>edited</p>`);
    expect(verdict(publish(file)).message).toContain('edited since the generator linted it');
    const again = await page();
    writeGate(again.dir, { ...(readGate(again.dir) as Gate), pageClean: false });
    expect(verdict(publish(again.file)).code).toBe(2);
    expect(dir).not.toBe(again.dir);
  });

  it('holds a page whose picture changed, a hand-made page beside results, and a wrong page id', async () => {
    const { dir, file } = await page();
    writeFileSync(path.join(dir, 's-lint-build.png'), 'changed');
    expect(verdict(publish(file)).message).toContain('not clean and current');
    const hand = await page(false);
    expect(verdict(publish(hand.file)).message).toContain('not made by the generator');
    writeGate(dir, { ...gateOf(dir), page: 'other' });
    expect(verdict(publish(file)).message).toContain('names this page');
  });
});

describe('logLine', () => {
  it('appends a line, and a log that cannot be written is ignored', () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'log-')), 'sub', 'p.log');
    logLine('abc allowed', 'sess', f);
    expect(readFileSync(f, 'utf8')).toMatch(/Z sess abc allowed\n$/);
    const blocker = path.join(path.dirname(f), 'file');
    writeFileSync(blocker, 'x');
    expect(() => logLine('x', 's', path.join(blocker, 'x.log'))).not.toThrow();
  });
});
