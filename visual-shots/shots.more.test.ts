import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import {
  decodePatch,
  MANIFEST,
  MAX_PATCH_CHARS,
  numstatFiles,
  parseManifest,
  shotsUnder,
} from './shots.ts';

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
