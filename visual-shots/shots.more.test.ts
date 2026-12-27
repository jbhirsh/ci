import { execFileSync } from 'node:child_process';
import { rmSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import { decodePatch, main, MANIFEST, MAX_PATCH_CHARS, numstatFiles, parseManifest, shotsUnder } from './shots.ts';

const SHA = 'a'.repeat(40);

describe('parseManifest: a commit that only reads as one', () => {
  it('wants the commits as text, not a list that prints as one', () => {
    const m = { version: 1, sha: SHA, base: SHA, event: 'push', mockupIssue: null };
    expect(() => parseManifest({ ...m, sha: [SHA] })).toThrow(/isn't one/);
    expect(() => parseManifest({ ...m, base: [SHA] })).toThrow(/isn't one/);
    expect(() => parseManifest({ ...m, event: ['push'] })).toThrow(/isn't one/);
    expect(() => parseManifest({ ...m, sha: undefined })).toThrow(/isn't one/);
  });
});

describe('decodePatch: the edges of base64 and of a dispatch', () => {
  it('holds exactly the most characters, which is not base64 for being a quarter short', () => {
    expect(() => decodePatch('A'.repeat(MAX_PATCH_CHARS))).toThrow(/must be base64/);
    expect(() => decodePatch('A'.repeat(MAX_PATCH_CHARS + 1))).toThrow(/at most/);
  });
  it('refuses a character that is not base64 at either end, or a length that is not whole', () => {
    expect(() => decodePatch('!AAA')).toThrow(/must be base64/);
    expect(() => decodePatch('AAA!')).toThrow(/must be base64/);
    expect(() => decodePatch('AAAAA')).toThrow(/must be base64/);
    expect(() => decodePatch('AA=A')).toThrow(/must be base64/);
    expect(decodePatch('QQ==').toString()).toBe('A');
    expect(decodePatch('QUJD').toString()).toBe('ABC');
  });
  it('counts the characters without its spaces and lines', () => {
    const half = 'A'.repeat(MAX_PATCH_CHARS - 1);
    expect(() => decodePatch(`${half} \n\t A`)).toThrow(/must be base64/);
  });
});

describe('numstatFiles: each entry in full', () => {
  it('reads counts of more than a digit, and only a whole entry', () => {
    expect(numstatFiles('12\t345\tsrc/a.ts\0')).toEqual(['src/a.ts']);
    expect(numstatFiles('1\t23\tsrc/a.ts\0')).toEqual(['src/a.ts']);
    expect(numstatFiles('zz1\t2\tsrc/a.ts\0')).toEqual([]);
    expect(numstatFiles('1\t2\0')).toEqual([]);
    expect(numstatFiles('')).toEqual([]);
  });
  it('leaves out the names a rename is missing', () => {
    expect(numstatFiles('0\t0\t\0old\0')).toEqual(['old']);
    expect(numstatFiles('0\t0\t\0\0new\0')).toEqual(['new']);
    expect(numstatFiles('0\t0\t\0old')).toEqual(['old']);
  });
});

describe('shotsUnder: sorted and each once', () => {
  it('sorts across folders and lists a file in two folders once', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'under-'));
    for (const f of ['b/z.png', 'b/a.png', 'a/m.png']) {
      mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      writeFileSync(path.join(root, f), 'x');
    }
    expect(shotsUnder(root, ['b', 'a', 'b'])).toEqual(['a/m.png', 'b/a.png', 'b/z.png']);
  });
});

describe('shots.ts as a command', () => {
  it('collects when run, with its arguments after the script, and says how many', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'app-'));
    mkdirSync(path.join(root, '.github'));
    writeFileSync(
      path.join(root, '.github/ci.json'),
      JSON.stringify({ 'visual-review': { workflow: 'v.yml', job: 'v', folders: ['shots'] } }),
    );
    mkdirSync(path.join(root, 'shots'));
    writeFileSync(path.join(root, 'shots/x.png'), 'x');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
    git('init', '-q');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'one');
    const out = path.join(mkdtempSync(path.join(tmpdir(), 'out-')), 'o');
    mkdirSync(out);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const code = await runAsScript(path.join(import.meta.dirname, 'shots.ts'), ['collect', out], {
      PATH: process.env.PATH,
      HOME: root,
      APP_ROOT: root,
      GITHUB_EVENT_NAME: 'push',
    });
    const said = log.mock.calls.map((c) => c[0]);
    log.mockRestore();
    expect(code).toBe(0);
    expect(said).toContain('1 shot(s) collected');
    expect(existsSync(path.join(out, MANIFEST))).toBe(true);
    expect(readFileSync(path.join(out, 'shots/x.png'), 'utf8')).toBe('x');
  });
});

describe("shots.ts: the layout lint's record travels with the shots (ci#437)", () => {
  it("goes from two parts, through join, into main's list and the job summary", () => {
    const made = () => {
      const root = mkdtempSync(path.join(tmpdir(), 'app-'));
      mkdirSync(path.join(root, '.github'));
      writeFileSync(
        path.join(root, '.github/ci.json'),
        JSON.stringify({ 'visual-review': { workflow: 'v.yml', job: 'v', folders: ['shots'] } }),
      );
      return root;
    };
    const parts = mkdtempSync(path.join(tmpdir(), 'parts-'));
    const [one, two] = ['1'.repeat(64), '2'.repeat(64)];
    for (const [n, lines] of [`passed ${one}\n`, `skipped ${two}\nnot a line\n`].entries()) {
      const root = made();
      mkdirSync(path.join(root, 'visual-shots/layout-passed'), { recursive: true });
      // both machines number their processes alike
      writeFileSync(path.join(root, 'visual-shots/layout-passed/7.txt'), lines);
      main(['part', parts, String(n + 1)], {}, root);
    }
    const joined = made();
    main(['join', parts, '2'], {}, joined);
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: joined });
    git('init', '-q');
    git('add', '.github');
    git('commit', '-q', '-m', 'one');
    const out = mkdtempSync(path.join(tmpdir(), 'out-'));
    // visual-coverage's collect asks for no list: it says nothing of the lint
    vi.stubEnv('GITHUB_STEP_SUMMARY', path.join(out, 'quiet.md'));
    main(['collect', path.join(out, 'c')], { GITHUB_EVENT_NAME: 'push' }, joined);
    expect(existsSync(path.join(out, 'quiet.md'))).toBe(false);
    const list = path.join(mkdtempSync(path.join(tmpdir(), 'list-')), 'a/b');
    const summary = path.join(out, 'summary.md');
    vi.stubEnv('GITHUB_STEP_SUMMARY', summary);
    main(['collect', path.join(out, 'o')], { GITHUB_EVENT_NAME: 'push', LAYOUT_PASSED_OUT: list }, joined);
    // a mockup's screens are not main's: it keeps no list
    const mockup = path.join(out, 'mockup-list');
    main(
      ['collect', path.join(out, 'm')],
      { GITHUB_EVENT_NAME: 'workflow_dispatch', MOCKUP_ISSUE: '7', LAYOUT_PASSED_OUT: mockup },
      joined,
    );
    expect(existsSync(mockup)).toBe(false);
    // and with nothing recorded there is no list to keep
    rmSync(path.join(joined, 'visual-shots/layout-passed'), { recursive: true });
    const none = path.join(out, 'none-list');
    main(['collect', path.join(out, 'c')], { GITHUB_EVENT_NAME: 'push', LAYOUT_PASSED_OUT: none }, joined);
    expect(existsSync(none)).toBe(false);
    vi.unstubAllEnvs();
    expect(readFileSync(path.join(list, 'passed.txt'), 'utf8')).toBe(`passed ${one}\nskipped ${two}\n`);
    expect(readFileSync(summary, 'utf8')).toBe('Layout lint: 1 screen(s) passed the lint, 1 skipped as unchanged.\n');
    expect(existsSync(path.join(out, 'o/visual-shots/layout-passed/7-p2.txt'))).toBe(true);
  });
});
