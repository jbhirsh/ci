import { execFileSync } from 'node:child_process';
import { rmSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import { main, MANIFEST } from './shots.ts';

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
    const said = log.mock.calls.map((c): unknown => c[0]);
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
