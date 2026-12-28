import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let lintAction: (typeof import('./actions.ts'))['lintAction'];
let lintScripts: (typeof import('./actions.ts'))['lintScripts'];
let ownPath: (typeof import('./actions.ts'))['ownPath'];
let scriptsIn: (typeof import('./actions.ts'))['scriptsIn'];
beforeEach(async () => {
  vi.resetModules();
  ({ lintAction, lintScripts, ownPath, scriptsIn } = await import('./actions.ts'));
});

const treeOf = (files: string[]) => {
  const all = new Set(['.', ...files]);
  for (const file of files) {
    for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) all.add(dir);
  }
  return {
    exists: (file: string) => all.has(file),
    glob: (pattern: string) => files.filter((file) => path.posix.matchesGlob(file, pattern)),
  };
};

describe('ownPath, whole references only', () => {
  it('reads a reference that starts the value and ends the line', () => {
    expect(ownPath('x jbhirsh/ci/a@main')).toBeNull();
    expect(ownPath('jbhirsh/ci/a@main\nmore')).toBeNull();
    expect(ownPath('JBHIRSH/CI/a/b@v1')).toBe('a/b');
  });
});

describe('scriptsIn, the scripts a word names', () => {
  it('takes a script only by its whole extension, braces of extensions included', () => {
    expect(scriptsIn('node a.js.bak')).toEqual([]);
    expect(scriptsIn('node a.{mjs,cjs}')).toEqual(['a.{mjs,cjs}']);
    expect(scriptsIn('node a.{ts}')).toEqual(['a.{ts}']);
    expect(scriptsIn('node a.{ts-x}')).toEqual([]);
  });
  it('takes a glob of scripts by its extension, never a build output', () => {
    expect(scriptsIn('ls ci/*.mts ci/*.cts ci/*.mjs ci/*.cjs ci/*.ts')).toEqual([
      'ci/*.mts',
      'ci/*.cts',
      'ci/*.mjs',
      'ci/*.cjs',
      'ci/*.ts',
    ]);
    expect(scriptsIn('ls dist/*.js dist/*.xjs ci/*.ts.map ci/*.mjs.map')).toEqual([]);
    expect(scriptsIn('ls ci/*.{ts,mjs}')).toEqual(['ci/*.{ts,mjs}']);
  });
  it('reads the first word of a run, whatever follows a heredoc or a comment', () => {
    expect(scriptsIn('node a.ts')).toEqual(['a.ts']);
    expect(scriptsIn('cat <<EOF\nnode x.ts\nEOF\nnode b.ts # node c.ts')).toEqual(['b.ts']);
    expect(scriptsIn("cat <<'EOF'\nnode x.ts\nEOF\nnode b.ts")).toEqual(['b.ts']);
    expect(scriptsIn('node a.ts;node b.ts||node c.ts')).toEqual(['a.ts', 'b.ts', 'c.ts']);
  });
});

describe('lintAction, a variable set to the action folder', () => {
  const tree = treeOf(['tool/a.mjs']);
  const at = (env: Record<string, string>, run: string) =>
    lintAction(
      'tool/action.yml',
      {
        name: 'x',
        description: 'y',
        runs: { using: 'composite', steps: [{ shell: 'bash', env, run }] },
      },
      () => true,
      tree,
    );
  it('reads the bare folder, with or without space inside the braces', () => {
    for (const value of ['${{ github.action_path }}', '${{github.action_path}}']) {
      expect(at({ DIR: value }, 'node "$DIR/gone.mjs"')).toEqual([
        'tool/action.yml: step 1: $DIR/gone.mjs: no tool/gone.mjs in this repo',
      ]);
    }
  });
  it('reads a variable only when its whole value is the folder and a path', () => {
    expect(at({ DIR: 'x ${{ github.action_path }}' }, 'node "$DIR/gone.mjs"')).toEqual([]);
    expect(at({ DIR: '${{ github.action_path }} x' }, 'node "$DIR/gone.mjs"')).toEqual([]);
  });
});

describe('lintAction, step ids', () => {
  it('knows an earlier step by its string id only', () => {
    const doc = (id: unknown) => ({
      name: 'x',
      description: 'y',
      runs: {
        using: 'composite',
        steps: [
          { shell: 'bash', run: 'x', id },
          { shell: 'bash', run: 'echo ${{ steps.a.outputs.v }}' },
        ],
      },
    });
    const tree = treeOf([]);
    expect(lintAction('x/action.yml', doc('a'), () => true, tree)).toEqual([]);
    expect(lintAction('x/action.yml', doc(undefined), () => true, tree)).toEqual([
      'x/action.yml: step 2: steps.a is not an earlier step',
    ]);
  });
});

describe('lintScripts, which checkout a path is read from', () => {
  const tree = treeOf(['real/a.ts']);
  it('checks nothing in a job that checks nothing out', () => {
    const doc = { jobs: { a: { steps: [{ run: 'node nope/missing.ts' }] } } };
    expect(lintScripts('w.yml', doc, tree)).toEqual([]);
  });
  it('checks a path from the workspace only at the start of the word', () => {
    const doc = {
      jobs: {
        a: {
          steps: [{ uses: 'actions/checkout@v4' }, { run: 'node a/$GITHUB_WORKSPACE/x.ts' }],
        },
      },
    };
    expect(lintScripts('w.yml', doc, tree)).toEqual([]);
  });
});
