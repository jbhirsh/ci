// @vitest-environment node
// passed.ts: what a screen's fingerprint covers, the record, and fetching main's list.
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../../lib/test-script.ts';
import { buildKey, evened, fetchList, gate, linesOf, unstamped, type Gh } from './passed.ts';

/** A folder holding these files. */
const tree = (files: Record<string, string>) => {
  const root = mkdtempSync(path.join(tmpdir(), 'pa-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
};

const CI = {
  'visual-review/layout-lint/rules.ts': 'rules',
  'lib/webkit.ts': 'webkit',
  'package-lock.json': '{}',
};
const APP = {
  'package-lock.json': '{}',
  'dist/assets/index-AAAAAAAA.js':
    'import("./Page-BBBBBBBB.js");release={id:`' + 'a'.repeat(40) + '`};v="5f305ca30442"',
  'dist/assets/index-AAAAAAAA.js.map': 'map one',
};
/** The same build at a later commit: only its stamps and asset hashes differ. */
const AGAIN = {
  'package-lock.json': '{}',
  'dist/assets/index-CCCCCCCC.js':
    'import("./Page-DDDDDDDD.js");release={id:`' + 'b'.repeat(40) + '`};v="69929c10b12e"',
  'dist/assets/index-CCCCCCCC.js.map': 'map two',
};

const screen = { html: '<p id="_r_4_">hi</p>', width: 402, height: 874, dark: true };

describe('unstamped and evened', () => {
  it('drops stamps and asset hashes, and keeps what a page shows', () => {
    expect(unstamped('a-AbCd_-12.css "0123456789ab" sentry-dbid-12345678-1234-1234-1234-123456789012')).toBe(
      'a-HASH.css "HEX" sentry-dbid-UUID',
    );
    expect(unstamped('color:#aabbccdd;gap-4 "cafe"')).toBe('color:#aabbccdd;gap-4 "cafe"');
    expect(unstamped('a-AbCd_-12.woff')).toBe('a-HASH.woff');
    expect(evened('for="_r_9_-name" aria-controls="_r_a1_"')).toBe('for="_r_-name" aria-controls="_r_"');
  });
});

describe('linesOf', () => {
  it('takes only whole, well-formed lines', () => {
    const key = 'f'.repeat(64);
    const good = [`passed ${key}`, `skipped ${key}`];
    expect(linesOf([`x${good[0]}`, `${good[0]}x`, good[0], good[1], 'passed f', ''].join('\n'))).toEqual(good);
    expect(linesOf('nothing')).toEqual([]);
  });
});

describe('buildKey', () => {
  const ci = tree(CI);

  it('takes files by what they hold, not by the order their hashed names list them in', () => {
    const one = tree({ ...APP, 'dist/x-AAAAAAAA.js': '1', 'dist/x-BBBBBBBB.js': '2' });
    const two = tree({ ...APP, 'dist/x-AAAAAAAA.js': '2', 'dist/x-BBBBBBBB.js': '1' });
    expect(buildKey(one, ci, {})).toBe(buildKey(two, ci, {}));
  });

  it('reads stamps only out of text files', () => {
    const built = (stamp: string) => tree({ ...APP, 'dist/a.json.br': `"${stamp.repeat(12)}"` });
    expect(buildKey(built('a'), ci, {})).not.toBe(buildKey(built('b'), ci, {}));
  });

  it.each(['ImageOS', 'ImageVersion'])("changes with the runner's %s", (name) => {
    expect(buildKey(tree(APP), ci, { [name]: '1' })).not.toBe(buildKey(tree(APP), ci, { [name]: '2' }));
  });

  it('is the same for the same build at another commit, whatever the tests and maps say', () => {
    const tested = tree({ ...CI, 'visual-review/layout-lint/rules.test.ts': 'a test' });
    expect(buildKey(tree(AGAIN), tested, {})).toBe(buildKey(tree(APP), ci, {}));
  });

  it.each([
    ['the built code', { ...APP, 'dist/assets/index-AAAAAAAA.js': 'other' }, CI, {}],
    ['a built picture', { ...APP, 'dist/logo.png': 'png' }, CI, {}],
    ["the app's lockfile", { ...APP, 'package-lock.json': '{"axe":2}' }, CI, {}],
    ["the lint's code", APP, { ...CI, 'visual-review/layout-lint/rules.ts': 'new rules' }, {}],
    ["the lint's library", APP, { ...CI, 'lib/webkit.ts': 'new' }, {}],
    ['the runner image', APP, CI, { ImageVersion: '2' }],
  ])('changes with %s', (_, app, lint, env) => {
    expect(buildKey(tree(app), tree(lint), env)).not.toBe(buildKey(tree(APP), ci, {}));
  });

  it('is nothing without a build', () => {
    expect(buildKey(tree({ 'package-lock.json': '{}' }), ci, {})).toBeNull();
  });
});

describe('gate', () => {
  const ci = tree(CI);
  const env = { LAYOUT_LINT_RECORD: 'record' };

  it('is off with nothing to record to, or no build', () => {
    expect(gate({}, tree(APP), ci)).toBeNull();
    expect(gate(env, tree({}), ci)).toBeNull();
  });

  it('records each screen, and counts as passed only what the list names', () => {
    const root = tree(APP);
    const first = gate(env, root, ci)!;
    const key = first.key(screen);
    expect(first.passed(key)).toBe(false);
    first.record('passed', key);
    const dir = path.join(root, 'record');
    const list = path.join(dir, readdirSync(dir)[0]);
    expect(readFileSync(list, 'utf8')).toBe(`passed ${key}\n`);
    const next = gate({ ...env, LAYOUT_LINT_PASSED: list }, root, ci)!;
    expect(next.passed(next.key({ ...screen, html: '<p id="_r_7_">hi</p>' }))).toBe(true);
    for (const change of [{ html: '<p>bye</p>' }, { width: 320 }, { height: 600 }, { dark: false }]) {
      expect(next.passed(next.key({ ...screen, ...change }))).toBe(false);
    }
  });

  it('reads the build once a process, and makes the folders its record needs', () => {
    const root = tree(APP);
    const nested = { LAYOUT_LINT_RECORD: 'a/b' };
    const first = gate(nested, root, ci)!;
    writeFileSync(path.join(root, 'dist/assets/index-AAAAAAAA.js'), 'rebuilt');
    expect(gate(nested, root, ci)!.key(screen)).toBe(first.key(screen));
    first.record('skipped', first.key(screen));
    expect(readdirSync(path.join(root, 'a/b'))).toHaveLength(1);
  });

  it('counts nothing as passed when the list is missing or broken', () => {
    const root = tree({ ...APP, 'broken.txt': 'passed nonsense\n<html>' });
    for (const list of [path.join(root, 'none.txt'), path.join(root, 'broken.txt')]) {
      const g = gate({ ...env, LAYOUT_LINT_PASSED: list }, root, ci)!;
      expect(g.passed(g.key(screen))).toBe(false);
    }
  });
});

describe('fetchList', () => {
  const artifact = (id: number, over: object = {}, expired = false) => ({
    expired,
    workflow_run: { id, head_branch: 'main', repository_id: 1, head_repository_id: 1, ...over },
  });
  const run = () => {
    const temp = tree({ env: '' });
    return {
      temp,
      env: {
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_REF_NAME: 'feature',
        DEFAULT_BRANCH: 'main',
        RUNNER_TEMP: temp,
        GITHUB_ENV: path.join(temp, 'env'),
      },
    };
  };

  it("downloads the newest list the default branch's own run kept", () => {
    const { temp, env } = run();
    const calls: string[][] = [];
    const gh: Gh = (args) => {
      calls.push(args);
      return JSON.stringify({
        artifacts: [
          artifact(9, { head_branch: 'feature' }),
          artifact(8, { head_repository_id: 2 }),
          artifact(7, {}, true),
          artifact(6),
          artifact(5),
        ],
      });
    };
    expect(fetchList(env, gh)).toContain('run 6');
    expect(calls[1]).toEqual([
      'run',
      'download',
      '6',
      '-n',
      'layout-passed',
      '-D',
      path.join(temp, 'layout-passed'),
      '-R',
      'o/r',
    ]);
    expect(readFileSync(env.GITHUB_ENV, 'utf8')).toBe(
      `LAYOUT_LINT_PASSED=${path.join(temp, 'layout-passed/passed.txt')}\n`,
    );
  });

  it('fetches nothing on the default branch', () => {
    const { env } = run();
    const gh: Gh = () => {
      throw new Error('not called');
    };
    expect(fetchList({ ...env, GITHUB_REF_NAME: 'main' }, gh)).toBe('the layout lint checks every screen');
  });

  it.each(['GITHUB_REPOSITORY', 'DEFAULT_BRANCH', 'RUNNER_TEMP', 'GITHUB_ENV'])(
    'fetches nothing without %s',
    (name) => {
      const gh: Gh = () => {
        throw new Error('not called');
      };
      expect(fetchList({ ...run().env, [name]: undefined }, gh)).toBe('the layout lint checks every screen');
    },
  );

  it("says so when no run of the default branch's kept a list, whatever else is listed", () => {
    const listed = JSON.stringify({ artifacts: [{ expired: false }, artifact(4, { head_branch: 'x' })] });
    expect(fetchList(run().env, () => listed)).toMatch(/^no run of main kept a list/);
    expect(fetchList(run().env, () => '{"artifacts":[]}')).toMatch(/^no run of main kept a list/);
  });

  it('checks every screen when there is no list, or it cannot be read', () => {
    const { env } = run();
    const refused: Gh = () => {
      throw new Error('Command failed: gh api x\ngh: HTTP 403\n');
    };
    expect(fetchList(env, refused)).toMatch(/^::notice::.*Command failed: gh api x; gh: HTTP 403$/);
    expect(readFileSync(env.GITHUB_ENV, 'utf8')).toBe('');
  });
});

describe('passed.ts as a command', () => {
  const file = 'visual-review/layout-lint/passed.ts';

  it('fetches with this process’s environment, running gh', async () => {
    const artifacts = JSON.stringify({ artifacts: [] });
    const bin = tree({ gh: `#!/bin/sh\necho '${artifacts}'\n` });
    chmodSync(path.join(bin, 'gh'), 0o755);
    const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const env = { GITHUB_REPOSITORY: 'o/r', DEFAULT_BRANCH: 'main', RUNNER_TEMP: bin, GITHUB_ENV: path.join(bin, 'e') };
    expect(await runAsScript(file, ['fetch'], { ...env, PATH: bin })).toBe(0);
    expect(said).toHaveBeenCalledWith('no run of main kept a list, so the layout lint checks every screen');
    said.mockRestore();
  });

  it('refuses anything but fetch', async () => {
    await expect(runAsScript(file, ['push'], {})).rejects.toThrow('usage: passed.ts fetch');
  });
});
