import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { settings } from '../visual-review/settings.ts';
import {
  decodePatch,
  main,
  MANIFEST,
  MAX_PATCH_CHARS,
  mockupIssue,
  numstatFiles,
  parseManifest,
  patchProblem,
  shotsUnder,
} from './shots.ts';
import type { Settings } from '../visual-review/settings.ts';

const SHA = 'a'.repeat(40);
const s = settings({
  workflow: 'v.yml',
  job: 'v',
  folders: ['shots/*-snapshots'],
  mockupPaths: ['src/**'],
}) as Settings;

/**
 * An app checkout: a git repo with these files committed, and its settings.
 */
function app(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'app-'));
  const all = {
    '.github/ci.json': JSON.stringify({
      'visual-review': {
        workflow: 'v.yml',
        job: 'v',
        folders: ['shots/*-snapshots'],
        mockupPaths: ['src/**'],
      },
    }),
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git(['init', '-q']);
  git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.']);
  git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'one']);
  return { root, git };
}

describe('parseManifest', () => {
  it('reads what visual-shots writes', () => {
    const m = { version: 1, sha: SHA, base: SHA, event: 'push', mockupIssue: null };
    expect(parseManifest(m)).toEqual(m);
    expect(parseManifest({ ...m, event: 'workflow_dispatch', mockupIssue: 7 }).mockupIssue).toBe(7);
  });

  it('keeps a whole tree id, and drops anything else in its place', () => {
    const m = { version: 1, sha: SHA, base: SHA, event: 'push', mockupIssue: null };
    expect(parseManifest({ ...m, tree: SHA }).tree).toBe(SHA);
    expect(parseManifest({ ...m, taken: 5 }).taken).toBe(5);
    for (const taken of ['5', 1.5, null]) expect(parseManifest({ ...m, taken })).toEqual(m);
    for (const tree of ['x', `x${SHA}`, `${SHA}0`, 7, [SHA]]) {
      expect(parseManifest({ ...m, tree })).toEqual(m);
    }
  });

  it('refuses anything else', () => {
    const m = { version: 1, sha: SHA, base: SHA, event: 'push', mockupIssue: null };
    for (const bad of [
      null,
      [],
      { ...m, version: 2 },
      { ...m, sha: 'HEAD' },
      { ...m, sha: `x${SHA}` },
      { ...m, sha: `${SHA}x` },
      { ...m, base: 1 },
      { ...m, event: 'schedule' },
      { ...m, mockupIssue: 0 },
      { ...m, mockupIssue: '7' },
      { version: 1, sha: SHA, base: SHA, event: 7, mockupIssue: null },
    ]) {
      expect(() => parseManifest(bad)).toThrow(/isn't one visual-shots wrote/);
    }
  });
});

describe('mockupIssue', () => {
  it('reads digits, and nothing else', () => {
    expect(mockupIssue(undefined)).toBeNull();
    expect(mockupIssue('')).toBeNull();
    expect(mockupIssue('42')).toBe(42);
    for (const bad of ['0', '-1', '4 2', '#4', '1e3']) {
      expect(() => mockupIssue(bad)).toThrow(/issue number/);
    }
  });
});

describe('decodePatch', () => {
  it('decodes base64, spaces aside', () => {
    expect(decodePatch(Buffer.from('diff').toString('base64') + '\n').toString()).toBe('diff');
  });

  it('refuses what is not base64, or too big', () => {
    expect(() => decodePatch('not base64!')).toThrow(/must be base64/);
    expect(() => decodePatch('')).toThrow(/must be base64/);
    expect(() => decodePatch('A'.repeat(MAX_PATCH_CHARS + 4))).toThrow(/at most/);
  });
});

describe('numstatFiles', () => {
  it('reads plain entries and both sides of a rename', () => {
    expect(numstatFiles('1\t2\tsrc/a.ts\0-\t-\timg.png\0')).toEqual(['src/a.ts', 'img.png']);
    expect(numstatFiles('0\t0\t\0src/old.ts\0src/new.ts\0')).toEqual(['src/old.ts', 'src/new.ts']);
  });
});

describe('patchProblem', () => {
  it('lets a patch inside mockupPaths through', () => {
    expect(patchProblem({ files: ['src/App.tsx'], summary: '', s })).toBeNull();
  });

  it('refuses an empty patch, a rename, a mode change, and paths outside', () => {
    expect(patchProblem({ files: [], summary: '', s })).toMatch(/changes nothing/);
    expect(patchProblem({ files: ['src/a'], summary: ' rename src/{a => b} (100%)', s })).toMatch(/renames/);
    expect(patchProblem({ files: ['src/a'], summary: ' create mode 120000 src/a', s })).toMatch(/link/);
    expect(patchProblem({ files: ['src/a'], summary: ' mode change 100644 => 100755 src/a', s })).toMatch(/mode/);
    expect(patchProblem({ files: ['.github/workflows/ci.yml'], summary: '', s })).toMatch(
      /may not: \.github\/workflows\/ci\.yml/,
    );
  });
});

describe('shotsUnder', () => {
  it('lists the PNGs under the folders, ignored ones too', () => {
    const { root } = app({
      'shots/a-snapshots/x.png': 'x',
      'shots/a-snapshots/n.txt': 'n',
      'other/y.png': 'y',
    });
    expect(shotsUnder(root, s.folders)).toEqual(['shots/a-snapshots/x.png']);
  });
});

describe('main', () => {
  it("collects the shots with a PR's manifest: its head and the main it merges into", () => {
    const { root, git } = app({ 'shots/a-snapshots/x.png': 'x' });
    const id = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
    const first = git(['rev-parse', 'HEAD']).trim();
    git(['checkout', '-q', '-b', 'pr']);
    git([...id, 'commit', '-q', '--allow-empty', '-m', 'pr']);
    const head = git(['rev-parse', 'HEAD']).trim();
    git(['checkout', '-q', '-']);
    git([...id, 'commit', '-q', '--allow-empty', '-m', 'main moved']);
    const moved = git(['rev-parse', 'HEAD']).trim();
    // What actions/checkout gives a PR's run: the merge commit.
    git([...id, 'merge', '-q', '--no-ff', '-m', 'merge', 'pr']);
    const out = mkdtempSync(path.join(tmpdir(), 'out-'));
    expect(first).not.toBe(moved);
    expect(main(['collect', out], { GITHUB_EVENT_NAME: 'pull_request' }, root)).toMatch(/1 shot/);
    expect(readFileSync(path.join(out, 'shots/a-snapshots/x.png'), 'utf8')).toBe('x');
    const m = parseManifest(JSON.parse(readFileSync(path.join(out, MANIFEST), 'utf8')));
    expect(m).toMatchObject({ sha: head, base: moved, event: 'pull_request' });
    // The id itself, with no line end, or it would be dropped as malformed.
    expect(m.tree).toMatch(/^[0-9a-f]{40}$/);
    // A run the PR's job started by hand on the same merge commit records the same.
    const started = mkdtempSync(path.join(tmpdir(), 'out-'));
    main(['collect', started], { GITHUB_EVENT_NAME: 'workflow_dispatch', VISUAL_SHOTS_PR: '7' }, root);
    const same = parseManifest(JSON.parse(readFileSync(path.join(started, MANIFEST), 'utf8')));
    expect({ ...same, taken: m.taken }).toEqual(m);
    const push = mkdtempSync(path.join(tmpdir(), 'out-'));
    main(['collect', push], { GITHUB_EVENT_NAME: 'push' }, root);
    const p = parseManifest(JSON.parse(readFileSync(path.join(push, MANIFEST), 'utf8')));
    expect(p.sha).toBe(p.base);
  });

  it('says when the shots were taken, which reusing them leaves as it was', () => {
    const { root } = app({ 'shots/a-snapshots/x.png': 'x' });
    const taken = (env: Record<string, string>) => {
      const out = mkdtempSync(path.join(tmpdir(), 'out-'));
      main(['collect', out], { GITHUB_EVENT_NAME: 'push', ...env }, root);
      return parseManifest(JSON.parse(readFileSync(path.join(out, MANIFEST), 'utf8'))).taken;
    };
    const before = Date.now();
    expect(taken({})).toBeGreaterThanOrEqual(before);
    expect(taken({ VISUAL_SHOTS_TAKEN: '5' })).toBe(5);
  });

  it("collects the coverage check's sidecars beside the shots, and only json and jsonl", () => {
    const { root } = app({
      'shots/a-snapshots/x.png': 'x',
      'visual-shots/coverage/shots-0.jsonl': '{}\n',
      'visual-shots/coverage/offered-0.json': '{}',
      'visual-shots/coverage/notes.txt': 'no',
    });
    const out = mkdtempSync(path.join(tmpdir(), 'out-'));
    main(['collect', out], { GITHUB_EVENT_NAME: 'push' }, root);
    expect(readFileSync(path.join(out, 'visual-shots/coverage/shots-0.jsonl'), 'utf8')).toBe('{}\n');
    expect(readFileSync(path.join(out, 'visual-shots/coverage/offered-0.json'), 'utf8')).toBe('{}');
    expect(() => readFileSync(path.join(out, 'visual-shots/coverage/notes.txt'))).toThrow();
  });

  it("says to fetch deeper when a PR run's checkout has no merge parents", () => {
    const { root } = app({ 'shots/a-snapshots/x.png': 'x' });
    const out = mkdtempSync(path.join(tmpdir(), 'out-'));
    expect(() => main(['collect', out], { GITHUB_EVENT_NAME: 'pull_request' }, root)).toThrow(/fetch-depth: 2/);
  });

  it('applies a mockup patch inside mockupPaths, and refuses one outside', () => {
    const { root, git } = app({ 'src/a.txt': 'one\n', 'README.md': 'r\n' });
    writeFileSync(path.join(root, 'src/a.txt'), 'two\n');
    const ok = Buffer.from(git(['diff', '--binary'])).toString('base64');
    git(['checkout', '-q', '--', '.']);
    const onMain = { GITHUB_REF: 'refs/heads/main', DEFAULT_BRANCH: 'main', MOCKUP_ISSUE: '3' };
    expect(main(['mockup'], { ...onMain, MOCKUP_PATCH: ok }, root)).toMatch(/applied/);
    expect(readFileSync(path.join(root, 'src/a.txt'), 'utf8')).toBe('two\n');
    git(['checkout', '-q', '--', '.']);
    writeFileSync(path.join(root, 'README.md'), 'changed\n');
    const bad = Buffer.from(git(['diff', '--binary'])).toString('base64');
    git(['checkout', '-q', '--', '.']);
    expect(() => main(['mockup'], { ...onMain, MOCKUP_PATCH: bad }, root)).toThrow(/may not: README\.md/);
    expect(readFileSync(path.join(root, 'README.md'), 'utf8')).toBe('r\n');
  });

  it("leaves the job a mockup's issue, and collect refuses a patched job's shots without it", () => {
    const { root, git } = app({ 'src/a.txt': 'one\n', 'shots/a-snapshots/x.png': 'x' });
    writeFileSync(path.join(root, 'src/a.txt'), 'two\n');
    const patch = Buffer.from(git(['diff', '--binary'])).toString('base64');
    git(['checkout', '-q', '--', '.']);
    const envFile = path.join(mkdtempSync(path.join(tmpdir(), 'env-')), 'github-env');
    writeFileSync(envFile, '');
    main(
      ['mockup'],
      {
        GITHUB_REF: 'refs/heads/main',
        DEFAULT_BRANCH: 'main',
        MOCKUP_ISSUE: '3',
        MOCKUP_PATCH: patch,
        GITHUB_ENV: envFile,
      },
      root,
    );
    expect(readFileSync(envFile, 'utf8')).toBe('VISUAL_SHOTS_MOCKUP=3\n');
    const collect = (env: Record<string, string>) =>
      main(
        ['collect', mkdtempSync(path.join(tmpdir(), 'out-'))],
        { GITHUB_EVENT_NAME: 'workflow_dispatch', VISUAL_SHOTS_MOCKUP: '3', ...env },
        root,
      );
    // Without its issue, a mockup's shots would pass for main's.
    expect(() => collect({})).toThrow(/applied a mockup patch for #3, but .* is empty/);
    expect(() => collect({ MOCKUP_ISSUE: '4' })).toThrow(/mockup-issue is '4'/);
    expect(collect({ MOCKUP_ISSUE: '3' })).toMatch(/1 shot/);
  });

  it('refuses a mockup that would post nowhere: no issue, or not on the default branch', () => {
    const { root, git } = app({ 'src/a.txt': 'one\n' });
    writeFileSync(path.join(root, 'src/a.txt'), 'two\n');
    const patch = Buffer.from(git(['diff', '--binary'])).toString('base64');
    git(['checkout', '-q', '--', '.']);
    const onMain = { GITHUB_REF: 'refs/heads/main', DEFAULT_BRANCH: 'main', MOCKUP_PATCH: patch };
    expect(() => main(['mockup'], onMain, root)).toThrow(/mockup_issue is required/);
    expect(() => main(['mockup'], { ...onMain, MOCKUP_ISSUE: '3', GITHUB_REF: 'refs/heads/topic' }, root)).toThrow(
      /runs by hand on main only \(this run is on refs\/heads\/topic\).*run it again on main/,
    );
    expect(() => main(['mockup'], { ...onMain, MOCKUP_ISSUE: '3', DEFAULT_BRANCH: undefined }, root)).toThrow(
      /runs by hand on the default branch only/,
    );
    expect(() => main(['mockup'], { ...onMain, MOCKUP_ISSUE: '3', GITHUB_REF: undefined }, root)).toThrow(
      /this run is on no ref/,
    );
    expect(readFileSync(path.join(root, 'src/a.txt'), 'utf8')).toBe('one\n');
  });

  it('needs the settings and a known command', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'none-'));
    expect(() => main(['collect', 'x'], {}, root)).toThrow(/no visual-review key/);
    const { root: r } = app({});
    expect(() => main(['nope'], {}, r)).toThrow(/usage/);
    expect(() => main(['collect'], {}, r)).toThrow(/usage/);
    expect(existsSync(path.join(r, MANIFEST))).toBe(false);
  });

  /** One machine's checkout after its share of the run, collected as part `n`. */
  const partOf = (n: number, out: string, env: Record<string, string> = {}) => {
    const { root } = app({
      [`shots/a-snapshots/${n}.png`]: `png ${n}`,
      'visual-shots/coverage/offered-0.json': `{"part":${n}}`,
      'visual-shots/coverage/shots-0.jsonl': `{"part":${n}}\n`,
    });
    return main(['part', out, String(n)], env, root);
  };
  const tempDir = () => mkdtempSync(path.join(tmpdir(), 'parts-'));

  it('joins split parts into one run, none overwriting another', () => {
    const from = tempDir();
    expect(partOf(1, from)).toBe('1 shot(s) in part 1');
    partOf(2, from);
    // What a part's own code added beside its shots stays out of the checkout.
    mkdirSync(path.join(from, '.github'), { recursive: true });
    writeFileSync(path.join(from, '.github/ci.json'), '{}');
    const { root } = app({});
    expect(main(['join', from, '2'], {}, root)).toBe('2 shot(s) from 2 part(s)');
    const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
    for (const n of [1, 2]) {
      expect(read(`shots/a-snapshots/${n}.png`)).toBe(`png ${n}`);
      expect(read(`visual-shots/coverage/offered-0-p${n}.json`)).toBe(`{"part":${n}}`);
      expect(read(`visual-shots/coverage/shots-0-p${n}.jsonl`)).toBe(`{"part":${n}}\n`);
    }
    expect(read('.github/ci.json')).toContain('visual-review');
  });

  it('refuses to join with a part missing', () => {
    const from = tempDir();
    partOf(1, from);
    const { root } = app({});
    expect(() => main(['join', from, '2'], {}, root)).toThrow(/part 2 of 2 uploaded no shots/);
    expect(existsSync(path.join(root, 'shots/a-snapshots/1.png'))).toBe(false);
  });

  it("carries a mockup's issue from its parts to the join's job", () => {
    const from = tempDir();
    partOf(1, from, { VISUAL_SHOTS_MOCKUP: '3' });
    partOf(2, from, { VISUAL_SHOTS_MOCKUP: '3' });
    const { root } = app({});
    const envFile = path.join(tempDir(), 'github-env');
    writeFileSync(envFile, '');
    main(['join', from, '2'], { GITHUB_ENV: envFile }, root);
    expect(readFileSync(envFile, 'utf8')).toBe('VISUAL_SHOTS_MOCKUP=3\n');
    partOf(2, from, { VISUAL_SHOTS_MOCKUP: '4' });
    expect(() => main(['join', from, '2'], {}, root)).toThrow('the parts name different mockup issues: 3, 4');
  });

  it('leaves the job no issue for parts that applied no mockup', () => {
    const from = tempDir();
    partOf(1, from);
    // A part that says nothing of a mockup is no mockup's.
    writeFileSync(path.join(from, 'visual-shots-parts/2.json'), '{}');
    const { root } = app({});
    const envFile = path.join(tempDir(), 'github-env');
    writeFileSync(envFile, '');
    main(['join', from, '2'], { GITHUB_ENV: envFile }, root);
    expect(readFileSync(envFile, 'utf8')).toBe('');
  });

  it('needs a folder, and numbers parts from 1 to 99', () => {
    const { root } = app({});
    expect(() => main(['part'], {}, root)).toThrow('usage: shots.ts part <out dir> <n>');
    expect(() => main(['join'], {}, root)).toThrow('usage: shots.ts join <parts dir> <count>');
    for (const bad of ['0', 'x', 'x1', '1a', '100']) {
      expect(() => main(['part', tempDir(), bad], {}, root)).toThrow(`a part is numbered from 1 to 99, not '${bad}'`);
    }
    expect(() => main(['part', tempDir()], {}, root)).toThrow("not ''");
    expect(main(['part', tempDir(), '99'], {}, root)).toBe('0 shot(s) in part 99');
  });
});
