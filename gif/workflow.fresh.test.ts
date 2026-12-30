// @vitest-environment node
// PR GIFs' names, SHAs and job names. Each test loads the module
// afresh, or Stryker would miss changes to its constants.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { typescriptFor } from '../comment-only/git.ts';

// Loads TypeScript, so no one test waits for it.
typescriptFor();

let gif: typeof import('./workflow.ts');
let changes: typeof import('./changes.ts');
let runCheck: typeof import('./run-check.ts');
beforeEach(async () => {
  vi.resetModules();
  gif = await import('./workflow.ts');
  changes = await import('./changes.ts');
  runCheck = await import('./run-check.ts');
});

const SHA = 'a'.repeat(40);
const manifest = (over: object) =>
  JSON.stringify({ pr: 1, head: SHA, automatic: true, recorded: [], failed: [], ...over });

describe('a job that recorded', () => {
  const step = [{ name: 'Record the GIFs', conclusion: 'success' }];
  const ran = (name: string) => runCheck.recordedBy([{ name, conclusion: 'success', steps: step }]);

  it.each(['Record the GIFs', 'gif / Record the GIFs', 'Record and Attach GIFs'])('is %s', (name) => {
    expect(ran(name)).toBe(true);
  });

  it.each(['Record the GIFs too', 'x Record the GIFs', 'x Record and Attach GIFs', 'Record and Attach GIFs too'])(
    'is not %s',
    (name) => {
      expect(ran(name)).toBe(false);
    },
  );
});

describe('a scenario’s name', () => {
  it.each(['a', 'ab.c-d_e', '9x'])('takes %s', (name) => {
    expect(gif.readManifest(manifest({ recorded: [name] })).recorded).toEqual([name]);
    expect(changes.changedScenarios([{ file: `s/${name}.ts`, removed: false }], 's', 'web')).toEqual([`s/${name}.ts`]);
  });

  it.each(['', '-a', '.a', 'a b', 'a/b', 'a--b', '!a', 'a!'])('refuses "%s"', (name) => {
    expect(() => gif.readManifest(manifest({ recorded: [name] }))).toThrow("lists aren't scenario names");
  });

  it('is its file’s', () => {
    expect(changes.fileScenarioName('s/swipe.ts')).toBe('swipe');
  });
});

describe('a commit SHA', () => {
  it.each([`${SHA}a`, `b${SHA.slice(1)}z`, `z${SHA}`, 'a', 'g'.repeat(40)])('is never %s', (head) => {
    expect(() => gif.readManifest(manifest({ head }))).toThrow("head isn't a commit SHA");
  });
});

it('takes a manifest of up to 64 KB', () => {
  const text = manifest({});
  expect(gif.readManifest(text.padEnd(64 * 1024)).pr).toBe(1);
  expect(() => gif.readManifest(text.padEnd(64 * 1024 + 1))).toThrow('is over 64 KB');
});

it('records a new scenario and a changed one, not one whose comments alone changed', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gif-fresh-'));
  mkdirSync(path.join(root, '.github'));
  writeFileSync(path.join(root, '.github/ci.json'), JSON.stringify({ gif: { scenarios: 'gifs' } }));
  const from = 'd'.repeat(40);
  const [base, head] = ['b'.repeat(40), 'c'.repeat(40)];
  const git = (args: string[]) => {
    const asked = args.join(' ');
    if (asked === `merge-base ${base} ${head}`) return from;
    if (asked === `diff --name-status --no-renames -z ${from} ${head}`)
      return 'M\0gifs/note.ts\0M\0gifs/tap.ts\0A\0gifs/new.ts\0';
    if (asked === `diff --name-only --diff-filter=M --no-renames -z ${from} ${head}`)
      return 'gifs/note.ts\0gifs/tap.ts\0';
    const [rev, file] = asked.replace('show ', '').split(':');
    if (file === 'gifs/new.ts') throw new Error('not compared: it is new');
    const value = file === 'gifs/tap.ts' && rev === head ? 2 : 1;
    return `// ${rev}\nexport const a = ${value};\n`;
  };
  const output = path.join(root, 'out');
  const env = {
    EVENT_NAME: 'pull_request',
    PR: '12',
    BASE_SHA: base,
    HEAD_SHA: head,
    COMMENTS: '1',
    GITHUB_OUTPUT: output,
  };
  vi.stubEnv('APP_ROOT', root);
  gif.main(['changed'], { env, git, log: () => {} });
  vi.unstubAllEnvs();
  expect(readFileSync(output, 'utf8')).toContain('scenarios=gifs/new.ts gifs/tap.ts\n');
});
