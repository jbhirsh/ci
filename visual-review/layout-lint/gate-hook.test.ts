import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { logLine, run, verdict } from './gate-hook.ts';
import { pageStampOf } from './page-lint.ts';
import { hashOf, recordStamp } from './stamps.ts';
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

beforeEach(() => {
  process.env.LAYOUT_LINT_STAMPS = mkdtempSync(path.join(tmpdir(), 'stamps-'));
});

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
    expect(verdict(publish(plain)).code).toBe(2);
    recordStamp(hashOf('<p>x</p>'), true);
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
    expect(verdict(send('<p>not a review page</p>')).code).toBe(2);
    recordStamp(hashOf('<p>not a review page</p>'), true);
    expect(verdict(send('<p>not a review page</p>')).code).toBe(0);
    expect(verdict(send(42)).code).toBe(0);
  });

  it('lets through every call that is no publish of a page, even when its round was published', async () => {
    const { dir, file } = await page();
    expect(verdict(publish(file)).code).toBe(0);
    expect(verdict(publish(file)).code).toBe(2);
    expect(verdict(publish(file, { action: 'read' })).code).toBe(0);
    expect(verdict(publish(file, { asset: true })).code).toBe(0);
    expect(
      verdict(JSON.stringify({ tool_name: 'Artifact', tool_input: { action: 'list' } })).code,
    ).toBe(0);
    expect(verdict(JSON.stringify({ tool_name: 'Artifact' })).code).toBe(0);
    expect(verdict(JSON.stringify({ tool_name: 'Artifact', tool_input: null })).code).toBe(0);
    expect(verdict(JSON.stringify({ tool_input: { file_path: file } })).code).toBe(0);
    const call = (tool: string, input: unknown) =>
      verdict(JSON.stringify({ tool_name: tool, tool_input: input })).code;
    const one = { files: [{ as: 'index.html', path: file }] };
    expect(call('mcp__claude-artifacts__publish_files', one)).toBe(2);
    expect(call('xmcp__claude-artifacts__publish_files', one)).toBe(0);
    expect(call('mcp__claude-artifacts__publish_files_all', one)).toBe(0);
    expect(call('mcp__claude-artifacts__publish_files', {})).toBe(0);
    expect(call('mcp__claude-artifacts__publish_files', { files: 'index.html' })).toBe(0);
    expect(call('mcp__claude-artifacts__publish_files', { files: [{ as: 'index.html' }] })).toBe(0);
    const marked = `<meta name="layout-lint-review" content="p-2">`;
    expect(call('mcp__claude-artifacts__publish_version', { content: marked })).toBe(2);
    expect(call('xmcp__claude-artifacts__publish_version', { content: marked })).toBe(0);
    expect(call('mcp__claude-artifacts__publish_version_x', { content: marked })).toBe(0);
    expect(call('mcp__claude-artifacts__publish_version', {})).toBe(0);
    expect(dir).toBeTruthy();
  });

  it('checks only a readable html file', async () => {
    const { dir, file } = await page();
    expect(verdict(publish(file)).code).toBe(0);
    expect(verdict(publish(file)).code).toBe(2);
    for (const name of ['copy.txt', 'copy.html.txt', 'copy.xhtml.txt']) {
      const other = path.join(dir, name);
      writeFileSync(other, readFileSync(file));
      expect(verdict(publish(other)).code).toBe(0);
    }
    const htm = path.join(dir, 'copy.htm');
    writeFileSync(htm, readFileSync(file));
    expect(verdict(publish(htm)).code).toBe(2);
    expect(verdict(publish(path.join(dir, 'missing.html'))).code).toBe(0);
    const folder = path.join(dir, 'folder.html');
    mkdirSync(folder);
    expect(verdict(publish(folder)).code).toBe(0);
  });

  it('sends back a hand-made page only when lint results sit beside it', () => {
    const made = (extra?: string) => {
      const dir = mkdtempSync(path.join(tmpdir(), 'hand-'));
      const file = path.join(dir, 'a.html');
      writeFileSync(file, `<p>hand${extra ? ' ' + extra : ''}</p>`);
      if (extra) writeFileSync(path.join(dir, extra), '{}');
      return file;
    };
    for (const e of ['', ' notes.txt', ' s-lint.json.txt', ' lint.json'])
      recordStamp(hashOf(`<p>hand${e}</p>`), true);
    expect(verdict(publish(made())).code).toBe(0);
    expect(verdict(publish(made('notes.txt'))).code).toBe(0);
    expect(verdict(publish(made('s-lint.json'))).code).toBe(2);
    expect(verdict(publish(made('s-lint.json.txt'))).code).toBe(0);
    expect(verdict(publish(made('lint.json'))).code).toBe(0);
  });

  it('lets a page linted clean through even with a review page results file beside it', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'beside-'));
    const file = path.join(dir, 'plan.html');
    writeFileSync(file, '<p>plan</p>');
    writeFileSync(path.join(dir, 's-lint.json'), '{}');
    expect(verdict(publish(file)).code).toBe(2);
    recordStamp(hashOf('<p>plan</p>'), true);
    expect(verdict(publish(file)).code).toBe(0);
  });

  it('holds a page nobody linted, one edited after its lint, and one whose lint found something', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'plan-')), 'plan.html');
    writeFileSync(file, '<p>plan</p>');
    const never = verdict(publish(file));
    expect(never.code).toBe(2);
    expect(never.message).toContain('check-page');
    recordStamp(hashOf('<p>plan</p>'), false);
    expect(verdict(publish(file)).message).toContain('had findings');
    recordStamp(hashOf('<p>plan</p>'), true);
    const ok = verdict(publish(file));
    expect(ok.code).toBe(0);
    expect(ok.log).toContain('linted');
    writeFileSync(file, '<p>plan, edited</p>');
    expect(verdict(publish(file)).code).toBe(2);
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

  it('holds an edit of a live page by replaced text, whose result is a page nobody linted', () => {
    const edit = (tool: string, input: unknown = { edits: [{ old_text: 'a', new_text: 'b' }] }) =>
      verdict(JSON.stringify({ tool_name: tool, tool_input: input }));
    const held = edit('mcp__claude-artifacts__edit_version');
    expect(held.code).toBe(2);
    expect(held.message).toContain('check-page');
    expect(held.message).toContain('publish_files');
    expect(held.log).toContain('edit');
    expect(edit('mcp__claude_ai_artifacts__edit_version').code).toBe(2);
    expect(edit('xmcp__claude-artifacts__edit_version').code).toBe(0);
    expect(edit('mcp__claude-artifacts__edit_version_x').code).toBe(0);
    expect(edit('mcp__claude-artifacts__read_artifact').code).toBe(0);
    expect(edit('Artifact', { action: 'edit', old_text: 'a', new_text: 'b' }).code).toBe(2);
    expect(edit('Artifact', { action: 'read' }).code).toBe(0);
  });

  it('runs as the process does: the verdict, its log line and message, and the exit code', () => {
    const logs: string[] = [];
    const said: string[] = [];
    const go = (read: () => string) =>
      run(
        read,
        (l) => logs.push(l),
        (m) => said.push(m),
      );
    const edit = JSON.stringify({
      tool_name: 'mcp__claude-artifacts__edit_version',
      tool_input: {},
    });
    expect(go(() => edit)).toBe(2);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('Publish held');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('blocked');
    // a call that is allowed says nothing and logs nothing
    logs.length = 0;
    said.length = 0;
    expect(go(() => JSON.stringify({ tool_name: 'Bash', tool_input: {} }))).toBe(0);
    expect(logs).toEqual([]);
    expect(said).toEqual([]);
    // an input that cannot be read lets the call through, saying why
    expect(
      go(() => {
        throw new Error('no stdin');
      }),
    ).toBe(0);
    expect(said).toEqual(['artifact hook skipped: no stdin']);
    expect(logs).toEqual([]);
  });
});
