import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { annotation, changedFindings, cli, patched, prFiles, rulesFor, scan, treeFindings } from './check.ts';

const lines = (...text: string[]) => text.map((line, i) => ({ number: i + 1, text: line }));
const found = (file: string, ...text: string[]) => scan(file, lines(...text)).map((f) => f.line);

describe('rulesFor', () => {
  it.each([
    'src/a.ts',
    'api/_x.ts',
    'shared/y.ts',
    'modules/m/a.swift',
    'public/sw.js',
    'README.md',
    'a/node_modules/b.ts',
  ])('reads nothing in %s', (file) => expect(rulesFor(file)).toEqual([]));
  it.each(['waits/check.ts', 'gif/hold.ts', 'local-review/local-review.sh'])('leaves %s be', (file) =>
    expect(rulesFor(file)).toEqual([]),
  );
  it.each([
    'src/__tests__/a.ts',
    'src/a.test.tsx',
    'e2e/a.spec.ts',
    'scripts/x.mjs',
    'x.sh',
    '.github/workflows/ci.yml',
  ])('reads %s', (file) => expect(rulesFor(file).length).toBeGreaterThan(0));
});

describe('scan, in scripts', () => {
  it.each([
    'await page.waitForTimeout(800);',
    'await page.waitForTimeout (ms);',
    'await new Promise((r) => setTimeout(r, 500));',
    'await new Promise<void>(resolve => setTimeout(resolve, delay));',
    'await new Promise((done) => { setTimeout(done, 1_000); });',
    "import { setTimeout as sleep } from 'node:timers/promises';",
    'Atomics.wait(view, 0, 0, 1000);',
    'retries: 2,',
    'retries: process.env.CI ? 1 : 0,',
    'await new Promise((r) => window.setTimeout(r, 500));',
    'await new Promise((r) => setTimeout(() => r(), 500));',
    'await new Promise(function (r) { setTimeout(r, ms); });',
    'await new Promise((resolve, reject) => setTimeout(resolve, 500));',
    'await new Promise(function (resolve, reject) { setTimeout(resolve, 500); });',
    '#pause = () => new Promise((r) => setTimeout(r, 500));',
  ])('fails %s', (line) => expect(found('scripts/a.ts', line)).toEqual([1]));

  it.each([
    'await page.waitForTimeout(0);',
    'await new Promise((r) => setTimeout(r, 0));',
    "const hung = new Promise((_, reject) => setTimeout(() => reject(new Error('hung')), 10_000));",
    'const t = setTimeout(() => controller.abort(), LIMIT);',
    'retries: 0,',
    '// await page.waitForTimeout(800);',
    ' * sleeps: new Promise((r) => setTimeout(r, 5))',
    'await gif.hold(800);',
    'x(); // was: await page.waitForTimeout(500)',
    'retries: 0 /* ci#58 */,',
  ])('passes %s', (line) => expect(found('scripts/a.ts', line)).toEqual([]));

  it('lets a test import the timers it mocks', () => {
    expect(found('a.test.ts', "import { setTimeout } from 'node:timers/promises';")).toEqual([]);
  });

  it('reads a sleep broken over lines, at its first line', () => {
    expect(found('scripts/a.ts', 'x();', 'await new Promise((r) =>', '  setTimeout(r, 9));')).toEqual([2]);
  });

  it("doesn't join lines that aren't neighbours", () => {
    const apart = [
      { number: 1, text: 'await new Promise((r) =>' },
      { number: 9, text: 'setTimeout(r, 9));' },
    ];
    expect(scan('scripts/a.ts', apart)).toEqual([]);
  });
});

describe('scan, in shell, workflows and Swift', () => {
  it.each([
    'sleep 10',
    'until ok; do sleep "$wait"; done',
    '      run: sleep 5',
    'playwright test --retries=2',
    '/bin/sleep 5',
    'sleep .5',
    'while true; do ok && break; sleep 10; done',
    '*) sleep 5 ;;',
  ])('fails %s', (line) => expect(found('a.yml', line)).toEqual([1]));
  it.each([
    'timeout 60 xcrun simctl boot',
    'timeout-minutes: 10',
    '# sleep 10',
    '      #sleep 10',
    "nohup bash -c 'while :; do ps; sleep 10; done'",
    'echo asleep 1',
    'run: node job-summary/sleep 1',
    'playwright test --retries=0',
    'echo ok # then sleep 5',
    '    - name: Let the simulator sleep 2 minutes',
  ])('passes %s', (line) => expect(found('a.sh', line)).toEqual([]));
  it.each(['Thread.sleep(forTimeInterval: 1.5)', 'usleep(500)', 'try await Task.sleep(for: .seconds(1))', 'sleep(2)'])(
    'fails %s',
    (line) => expect(found('e2e/A.swift', line)).toEqual([1]),
  );
});

describe('patched', () => {
  it('numbers the lines a patch adds or keeps in the new file', () => {
    const patch = [
      '@@ -1,3 +1,4 @@',
      ' a',
      '-b',
      '+c',
      '+d',
      ' e',
      '@@ -20 +30,2 @@',
      '+f',
      '\\ No newline at end of file',
    ];
    expect(patched(patch.join('\n'))).toEqual([
      { number: 1, text: 'a', context: true },
      { number: 2, text: 'c' },
      { number: 3, text: 'd' },
      { number: 4, text: 'e', context: true },
      { number: 30, text: 'f' },
    ]);
  });
});

describe('changedFindings', () => {
  const patch = '@@ -1 +1,2 @@\n run: true\n+run: sleep 1';
  const unread = () => {
    throw new Error('read');
  };
  it('judges only the added lines', () => {
    const files = [{ filename: 'a.sh', status: 'modified', patch: '@@ -1 +1 @@\n sleep 9' }];
    expect(changedFindings(files, unread)).toEqual([]);
    expect(changedFindings([{ filename: 'a.sh', status: 'modified', patch }], unread)).toMatchObject([{ line: 2 }]);
  });
  it('leaves an old wait beside a changed line', () => {
    const files = [{ filename: 'a.sh', status: 'modified', patch: '@@ -1,2 +1,2 @@\n sleep 9\n+echo done' }];
    expect(changedFindings(files, unread)).toEqual([]);
  });
  it('finds a split sleep the PR changes only one line of', () => {
    const split = (lines: string) => [{ filename: 'a.ts', status: 'modified', patch: `@@ -1,2 +1,2 @@\n${lines}` }];
    const second = ' await new Promise((r) =>\n-  setTimeout(r, 0));\n+  setTimeout(r, 900));';
    expect(changedFindings(split(second), unread)).toMatchObject([{ line: 1 }]);
    const delay = ' await new Promise((r) => setTimeout(r,\n-  0));\n+  900));';
    expect(changedFindings(split(delay), unread)).toMatchObject([{ line: 1 }]);
  });
  it('reads whole a file GitHub gives no patch for', () => {
    expect(changedFindings([{ filename: 'a.sh', status: 'added' }], () => 'x\nsleep 1')).toMatchObject([{ line: 2 }]);
  });
  it('reads a renamed file GitHub found too large to patch', () => {
    expect(changedFindings([{ filename: 'a.sh', status: 'renamed', changes: 900 }], () => 'sleep 1')).toHaveLength(1);
  });
  it('skips removed files, pure renames and files it never reads', () => {
    const files = [
      { filename: 'a.sh', status: 'removed', patch },
      { filename: 'b.sh', status: 'renamed', changes: 0 },
      { filename: 'src/c.ts', status: 'added' },
    ];
    expect(changedFindings(files, unread)).toEqual([]);
  });
});

describe('prFiles', () => {
  it('reads every page', () => {
    const file = { filename: 'a', status: 'added' };
    const api = vi.fn((route: string) => (route.endsWith('page=1') ? Array(100).fill(file) : [file]));
    expect(prFiles('o/r', '7', api)).toHaveLength(101);
    expect(api).toHaveBeenLastCalledWith('repos/o/r/pulls/7/files?per_page=100&page=2');
  });
});

/** A throwaway checkout with these files tracked. */
function checkout(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'waits-'));
  execFileSync('git', ['init', '-q', root]);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  execFileSync('git', ['-C', root, 'add', ...Object.keys(files)]);
  return root;
}

describe('treeFindings and cli', () => {
  it('opens only the files it scans', () => {
    const root = checkout({ 'gone.md': 'x', 'a.sh': 'true\n' });
    unlinkSync(path.join(root, 'gone.md'));
    expect(treeFindings(root)).toEqual([]);
  });

  it('scans tracked files and fails on a finding', () => {
    const root = checkout({ 'scripts/a.sh': 'sleep 1\n', 'b.md': 'sleep 1\n' });
    expect(treeFindings(root)).toMatchObject([{ file: 'scripts/a.sh', line: 1 }]);
    const out: string[] = [];
    vi.stubEnv('APP_ROOT', root);
    expect(cli(['--all'], {}, (l) => out.push(l))).toBe(1);
    expect(out).toEqual([annotation(treeFindings(root)[0]!), 'waits: 1 fixed wait(s).']);
    vi.unstubAllEnvs();
  });

  it('passes a PR that adds no wait', () => {
    const out: string[] = [];
    const env = { GITHUB_REPOSITORY: 'o/r', PR_NUMBER: '7' };
    expect(
      cli(
        [],
        env,
        (l) => out.push(l),
        () => [],
      ),
    ).toBe(0);
    expect(out).toEqual(['waits: no fixed wait.']);
  });

  it('refuses to run without a PR', () => {
    const out: string[] = [];
    expect(cli([], {}, (l) => out.push(l))).toBe(1);
    expect(out[0]).toContain('set GITHUB_REPOSITORY and PR_NUMBER');
  });
});

describe('rulesFor, on names that only look alike', () => {
  it.each(['node_modules/a.ts', 'a.tsx.orig', 'a.sh.bak', 'a.yml.tpl', 'a.swift.orig'])('reads nothing in %s', (file) =>
    expect(rulesFor(file)).toEqual([]),
  );
  it.each(['a.yaml', 'a.yml', 'x_node_modules/a.ts'])('reads %s', (file) =>
    expect(rulesFor(file).length).toBeGreaterThan(0),
  );
});

describe('scan, where a comment sign is part of the line', () => {
  it('reads past a # or // that starts no comment', () => {
    expect(found('a.sh', 'echo "#1" && sleep 1')).toEqual([1]);
    expect(found('scripts/a.ts', 'const a = `x # y`; await page.waitForTimeout(5);')).toEqual([1]);
    expect(found('scripts/a.ts', "go('https://x.test'); await page.waitForTimeout(5);")).toEqual([1]);
  });
  it('drops only the comment at a line end', () => {
    expect(found('a.sh', 'x # y', 'sleep 1')).toEqual([2]);
    expect(found('a.yaml', 'x: 1 # then sleep 1')).toEqual([]);
    expect(found('a.ts', 'x(); // y', 'await page.waitForTimeout(5);')).toEqual([2]);
  });
});

describe('patched, on text that only mentions a hunk', () => {
  it('takes no number from it', () => {
    const patch = ['@@ -1 +5,2 @@', ' // @@ -1 +90 @@', '+a'].join('\n');
    expect(patched(patch)).toEqual([
      { number: 5, text: '// @@ -1 +90 @@', context: true },
      { number: 6, text: 'a' },
    ]);
  });
});

describe('the command line', () => {
  const run = (args: string[], env: Record<string, string>, cwd: string) =>
    spawnSync(process.execPath, [path.join(import.meta.dirname, 'check.ts'), ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, APP_ROOT: cwd, ...env },
    });

  it('exits 1 on a finding', () => {
    const result = run(['--all'], {}, checkout({ 'a.sh': 'sleep 1\n' }));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('waits: 1 fixed wait(s).');
  });

  it("reads the PR's files with gh", () => {
    const bin = mkdtempSync(path.join(tmpdir(), 'waits-gh-'));
    const patch = JSON.stringify([{ filename: 'a.sh', status: 'added', patch: '@@ -0,0 +1 @@\n+sleep 1' }]);
    writeFileSync(
      path.join(bin, 'gh'),
      `#!/bin/sh\n[ "$1 $2" = "api repos/o/r/pulls/7/files?per_page=100&page=1" ] || exit 2\ncat <<'END'\n${patch}\nEND\n`,
    );
    chmodSync(path.join(bin, 'gh'), 0o755);
    const env = { PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', PR_NUMBER: '7' };
    expect(run([], env, bin).stdout).toContain('::error file=a.sh,line=1');
    vi.stubEnv('PATH', env.PATH);
    expect(prFiles('o/r', '7')).toMatchObject([{ filename: 'a.sh' }]);
    // Past Node's 1 MiB default for a child's output, as a large PR's patches are.
    const big = JSON.stringify([{ filename: 'b'.repeat(1 << 21), status: 'added' }]);
    writeFileSync(path.join(bin, 'big.json'), big);
    writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\ncat '${path.join(bin, 'big.json')}'\n`);
    expect(prFiles('o/r', '7')).toHaveLength(1);
    vi.unstubAllEnvs();
  });
});

describe('cli, on a PR', () => {
  it.each([{ GITHUB_REPOSITORY: 'o/r' }, { PR_NUMBER: '7' }])('refuses with only %o', (env) => {
    expect(
      cli(
        [],
        env,
        () => {},
        () => [],
      ),
    ).toBe(1);
  });
  it('reads a file GitHub gave no patch for from the checkout', () => {
    vi.stubEnv('APP_ROOT', checkout({ 'a.sh': 'sleep 1\n' }));
    const env = { GITHUB_REPOSITORY: 'o/r', PR_NUMBER: '7' };
    expect(
      cli(
        [],
        env,
        () => {},
        () => [{ filename: 'a.sh', status: 'added' }],
      ),
    ).toBe(1);
    vi.unstubAllEnvs();
  });
});
