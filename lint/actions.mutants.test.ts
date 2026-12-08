import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import {
  actionPaths,
  lintAction,
  lintScripts,
  lintWorkflow,
  main,
  ownPath,
  scriptsIn,
  targetOf,
  treeAt,
} from './actions.ts';

/** A tree of these files, recording each path asked. */
const treeOf = (files: string[]) => {
  const asked: string[] = [];
  const all = new Set(['.', ...files]);
  for (const file of files) {
    for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir))
      all.add(dir);
  }
  return {
    asked,
    exists: (file: string) => (asked.push(file), all.has(file)),
    glob: (pattern: string) => files.filter((file) => path.posix.matchesGlob(file, pattern)),
  };
};

describe('ownPath, targetOf and actionPaths, on their edges', () => {
  it('reads only a string as a reference to this repo', () => {
    expect(ownPath(['jbhirsh/ci/x@main'])).toBeNull();
    expect(ownPath('jbhirsh/ci/x@main')).toBe('x');
  });
  it('is null for a document that is no mapping', () => {
    for (const doc of [null, undefined, 'x', 5, []]) expect(targetOf(doc)).toBeNull();
  });
  it('names the folder itself for the braced action_path form, and a variable by its path', () => {
    const vars = new Map([['DIR', 'sub']]);
    expect(
      actionPaths('node "${{ github.action_path }}/a.ts" $DIR/b.ts ${DIR}/c.ts', vars),
    ).toEqual([
      { token: '${{ github.action_path }}/a.ts', path: '/a.ts' },
      { token: '$DIR/b.ts', path: 'sub/b.ts' },
      { token: '${DIR}/c.ts', path: 'sub/c.ts' },
    ]);
  });
});

describe('scriptsIn, on its edges', () => {
  it('ends a heredoc at its terminator, indented or not, and not before', () => {
    const run = [
      'cat <<-EOF > out.sh',
      '\tnode dist/one.mjs',
      '\tnode dist/two.mjs',
      '\tEOF',
      'node scripts/after.mjs',
    ].join('\n');
    expect(scriptsIn(run)).toEqual(['scripts/after.mjs']);
    expect(scriptsIn("cat <<'EOF'\nnode a/one.mjs\nnode a/two.mjs\nEOF\nnode b/c.mjs")).toEqual([
      'b/c.mjs',
    ]);
    expect(scriptsIn('cat <<"EOF"\nnode a/one.mjs\nEOF\nnode b/c.mjs')).toEqual(['b/c.mjs']);
  });
  it('drops a quoted message with a space, but not a quoted word without one', () => {
    expect(scriptsIn("node 'scripts/x.ts'")).toEqual(['scripts/x.ts']);
    expect(scriptsIn('node "scripts/x.ts"')).toEqual(['scripts/x.ts']);
    expect(scriptsIn("echo 'a b' && node 'scripts/y.ts'")).toEqual(['scripts/y.ts']);
  });
  it('reads an expression as one word, however it is spelled', () => {
    expect(scriptsIn('node ${{github.workspace}}/a/b.ts')).toEqual(['$GITHUB_WORKSPACE/a/b.ts']);
    expect(scriptsIn('node ${{   github.workspace   }}/a/b.ts')).toEqual([
      '$GITHUB_WORKSPACE/a/b.ts',
    ]);
    expect(scriptsIn('node ${{ matrix.dir }}/a.ts')).toEqual(['$EXPRESSION/a.ts']);
    expect(scriptsIn('node ${{ a.b-c }}/a.ts')).toEqual(['$EXPRESSION/a.ts']);
    expect(scriptsIn('node ${{\n  a\n}}/a.ts')).toEqual(['$EXPRESSION/a.ts']);
    expect(scriptsIn('node ${{ x }}/a.ts ${{ y }}/b.ts')).toEqual(['$EXPRESSION/a.ts']);
  });
  it('strips a trailing backslash and the quotes round a word, and nothing inside it', () => {
    expect(scriptsIn('node scripts\\x/y.ts')).toEqual(['scripts\\x/y.ts']);
    expect(scriptsIn('node ""s/x.ts')).toEqual(['s/x.ts']);
    expect(scriptsIn('node s/y.ts""')).toEqual(['s/y.ts']);
    expect(scriptsIn("node s/a'b.ts")).toEqual(["s/a'b.ts"]);
    expect(scriptsIn("node s/a'b/c.ts")).toEqual(["s/a'b/c.ts"]);
    expect(scriptsIn('node "" s/x.ts')).toEqual(['s/x.ts']);
  });
  it('names no script after an option that runs code or prints, and no module for other options', () => {
    for (const flag of ['-e', '--eval', '-p', '--print', '-v', '--version', '-h', '--help']) {
      expect(scriptsIn(`node ${flag} a/b.ts`), flag).toEqual([]);
    }
    expect(scriptsIn('node --env-file config/x.env scripts/a.ts')).toEqual(['scripts/a.ts']);
    expect(scriptsIn('node --title my/name scripts/a.ts')).toEqual(['scripts/a.ts']);
  });
});

describe('lintAction, on its edges', () => {
  const tree = treeOf(['tool/a.mjs']);
  const at = (steps: unknown[]) =>
    lintAction(
      'tool/action.yml',
      { name: 'x', description: 'y', runs: { using: 'composite', steps } },
      () => true,
      tree,
    );
  it('reads a variable set to the action folder whatever space surrounds it', () => {
    const env = { DIR: '  ${{ github.action_path }}/..  \n' };
    expect(at([{ shell: 'bash', env, run: 'node "$DIR/gone.mjs"' }])).toEqual([
      'tool/action.yml: step 1: $DIR/gone.mjs: no gone.mjs in this repo',
    ]);
  });
});

describe('lintWorkflow, on its edges', () => {
  it('skips a step that is not a mapping', () => {
    const doc = { jobs: { a: { steps: [null, 'x', 5, ['jbhirsh/ci/x@main']] } } };
    expect(lintWorkflow('w.yml', doc, () => null)).toEqual([]);
  });
});

describe('lintScripts, on its edges', () => {
  const tree = treeOf(['lint/actions.ts', 'ci/lint/actions.ts', 'sub/a.ts', 'top/b.ts']);
  const lint = (doc: Record<string, unknown>) => lintScripts('w.yml', doc, tree);
  const checkout = (given: Record<string, unknown> = {}) => ({
    uses: 'actions/checkout@v7',
    with: given,
  });
  const job = (steps: unknown[], extra: Record<string, unknown> = {}) => ({
    on: 'push',
    jobs: { a: { steps, ...extra } },
  });

  it('says a job that uses the folder above leaves the repo, whatever its spelling', () => {
    expect(lint({ jobs: { a: { uses: './..' } } })).toEqual([
      'w.yml: job a: uses ./..: leaves this repo (..)',
    ]);
    expect(lint({ jobs: { a: { uses: './../x' } } })).toEqual([
      'w.yml: job a: uses ./../x: leaves this repo (../x)',
    ]);
    expect(lint({ jobs: { a: { uses: './gone.yml' } } })).toEqual([
      'w.yml: job a: uses ./gone.yml: no gone.yml in this repo',
    ]);
  });
  it('takes the working directory of the job over the workflow, and only a string', () => {
    const run = [{ run: 'node a.ts' }];
    const defaults = (dir: unknown) => ({ run: { 'working-directory': dir } });
    expect(lint({ ...job([checkout(), ...run], { defaults: defaults('sub') }) })).toEqual([]);
    expect(
      lint({
        ...job([checkout(), ...run], { defaults: defaults('top') }),
        defaults: defaults('sub'),
      }),
    ).toEqual(['w.yml: job a step 2: runs a.ts: no top/a.ts in this repo']);
    expect(lint({ ...job([checkout(), ...run]), defaults: defaults('sub') })).toEqual([]);
    expect(lint({ ...job([checkout(), ...run]), defaults: defaults('top') })).toEqual([
      'w.yml: job a step 2: runs a.ts: no top/a.ts in this repo',
    ]);
    // Neither a number nor a missing one is a folder: from the root.
    expect(lint({ ...job([checkout(), ...run], { defaults: defaults(5) }) })).toEqual([
      'w.yml: job a step 2: runs a.ts: no a.ts in this repo',
    ]);
    expect(lint({ ...job([checkout(), ...run], { defaults: { run: 'x' } }) })).toEqual([
      'w.yml: job a step 2: runs a.ts: no a.ts in this repo',
    ]);
  });
  it('holds a path to the checkout that holds it, the deepest first', () => {
    const app = checkout({ repository: 'jbhirsh/app' });
    const ci = checkout({ repository: 'jbhirsh/ci', path: 'ci' });
    const run = { run: 'node ci/lint/gone.ts' };
    const problem = ['w.yml: job a step 3: runs ci/lint/gone.ts: no lint/gone.ts in this repo'];
    expect(lint(job([app, ci, run]))).toEqual(problem);
    expect(lint(job([ci, app, run]))).toEqual(problem);
    const deep = checkout({ repository: 'jbhirsh/app', path: 'ci/app' });
    expect(lint(job([ci, deep, app, { run: 'node ci/lint/actions.ts' }]))).toEqual([]);
    expect(lint(job([deep, ci, app, { run: 'node ci/app/x.ts' }]))).toEqual([]);
    expect(lint(job([app, deep, ci, run]))).toEqual([
      'w.yml: job a step 4: runs ci/lint/gone.ts: no lint/gone.ts in this repo',
    ]);
  });
  it("takes only this repo's name, in any case, for this repo", () => {
    const run = { run: 'node ci/gone.ts' };
    const named = (repository: string) => lint(job([checkout({ repository, path: 'ci' }), run]));
    expect(named('JBHirsh/CI')).toHaveLength(1);
    expect(named('jbhirsh/ci-fork')).toEqual([]);
    expect(named('other/jbhirsh/ci')).toEqual([]);
    expect(named('xjbhirsh/ci')).toEqual([]);
  });
  it('is no checkout unless it is actions/checkout', () => {
    const fake = { uses: 'x/actions/checkout@v4', with: { path: 'ci', repository: 'jbhirsh/ci' } };
    expect(lint(job([fake, { run: 'node ci/gone.ts' }]))).toEqual([]);
    expect(lint(job([{ run: 'node gone.ts' }]))).toEqual([]);
  });
  it('holds a path to a checkout folder only when it is inside it, or is it', () => {
    const ci = checkout({ repository: 'jbhirsh/ci', path: 'ci' });
    expect(lint(job([ci, { run: 'node tools/ci/gone.ts' }]))).toEqual([]);
    expect(lint(job([ci, { run: 'node cix/gone.ts' }]))).toEqual([]);
    expect(lint(job([ci, { run: 'node tools/x.ts' }]))).toEqual([]);
    tree.asked.length = 0;
    const nested = checkout({ repository: 'jbhirsh/ci', path: 'a/ci' });
    expect(lint(job([nested, { run: 'node a/ci' }]))).toEqual([]);
    expect(tree.asked).toContain('.');
  });
  it('reads a path in $GITHUB_WORKSPACE only when it holds no variable, and no absolute path', () => {
    const steps = [
      checkout(),
      { run: 'node $GITHUB_WORKSPACE/$X/gone.ts' },
      { run: 'node ${GITHUB_WORKSPACE}/gone.ts' },
      { run: 'node /abs/gone.ts' },
      { run: 'node gone.ts', 'working-directory': '/abs' },
      { run: 'node $X/gone.ts' },
    ];
    expect(lint(job(steps))).toEqual([
      'w.yml: job a step 3: runs ${GITHUB_WORKSPACE}/gone.ts: no gone.ts in this repo',
    ]);
  });
  it('leaves a path unchecked only after a real cd', () => {
    expect(lint(job([checkout(), { run: 'echo abcd x\nnode gone.ts' }]))).toEqual([
      'w.yml: job a step 2: runs gone.ts: no gone.ts in this repo',
    ]);
    expect(lint(job([checkout(), { run: 'echo hi && cd sub\nnode gone.ts' }]))).toEqual([]);
    expect(lint(job([checkout(), { run: '(cd sub; node gone.ts)' }]))).toEqual([]);
    expect(lint(job([checkout(), { run: 'echo|cd sub\nnode gone.ts' }]))).toEqual([]);
  });
});

describe('treeAt, from another folder', () => {
  it('reads from the folder it was given, never from node_modules', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tree-'));
    mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(path.join(dir, 'src'));
    writeFileSync(path.join(dir, 'node_modules', 'pkg', 'a.ts'), '');
    writeFileSync(path.join(dir, 'src', 'a.ts'), '');
    expect(treeAt(dir).glob('**/a.ts')).toEqual(['src/a.ts']);
    expect(treeAt(dir).exists('src/a.ts')).toBe(true);
  });
});

describe('main, over a small checkout', () => {
  const make = (files: Record<string, string>) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'actions-'));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), text);
    }
    return dir;
  };
  const bare = 'name: x\n';

  it('reads action.yml files in every folder but node_modules and dot folders other than .github', () => {
    const dir = make({
      'a/action.yml': bare,
      'node_modules/p/action.yml': bare,
      '.hidden/action.yml': bare,
      '.github/actions/b/action.yml': bare,
      'not.hidden/action.yml': bare,
      'x/node_modules/action.yml': bare,
    });
    const errors = main(dir, null).filter((e) => e.endsWith('no description'));
    expect(errors.sort()).toEqual([
      '.github/actions/b/action.yml: no description',
      'a/action.yml: no description',
      'not.hidden/action.yml: no description',
    ]);
  });
  it('knows a step that names an action of this repo, or none', () => {
    const step = (uses: string) =>
      `name: x\ndescription: y\nruns:\n  using: composite\n  steps:\n    - uses: ${uses}\n`;
    const dir = make({
      'a/action.yml': step('jbhirsh/ci/b@main'),
      'b/action.yml': step('jbhirsh/ci/c@main'),
    });
    expect(main(dir, null)).toEqual(['b/action.yml: step 1: jbhirsh/ci/c@main names nothing here']);
  });
  it('lints a checkout with no workflows, an empty workflow file, and only .yml and .yaml', () => {
    expect(main(make({}), null)).toEqual([]);
    const dir = make({
      '.github/workflows/empty.yml': '',
      '.github/workflows/w.yaml': 'jobs:\n  a:\n    uses: jbhirsh/ci/gone/x@main\n',
      '.github/workflows/w.yml.bak': 'jobs:\n  a:\n    uses: jbhirsh/ci/other/x@main\n',
    });
    expect(main(dir, null)).toEqual([
      '.github/workflows/empty.yml: not a YAML mapping',
      '.github/workflows/w.yaml: job a: jbhirsh/ci/gone/x@main names nothing here',
    ]);
  });
  it("counts a workflow's name for an attach caller unless it only ever runs as called", () => {
    const attach = `name: attach\non:\n  workflow_run:\n    workflows: [Recorder]\n    types: [completed]\njobs:\n  gif:\n    uses: jbhirsh/ci/.github/workflows/pr-gif-attach.yml@main\n    secrets:\n      bot-token: \${{ secrets.BOT_PR_TOKEN }}\n`;
    const recorder = (on: string) => `name: Recorder\non: ${on}\njobs: {}\n`;
    const run = (on: string) =>
      main(
        make({
          '.github/workflows/attach.yml': attach,
          '.github/workflows/recorder.yml': recorder(on),
        }),
        null,
      ).filter((e) => e.includes('waits for'));
    expect(run('[workflow_call, workflow_dispatch]')).toEqual([]);
    expect(run('[workflow_call]')).toHaveLength(1);
    expect(run('[push]')).toEqual([]);
  });
});

describe('the command line', () => {
  afterEach(() => vi.restoreAllMocks());
  const file = new URL('./actions.ts', import.meta.url).pathname;
  const run = async (args: string[]) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const code = await runAsScript(file, args, {});
    return { code, log: log.mock.calls.flat(), error: error.mock.calls.flat() };
  };

  it('says there is no problem, and exits 0, for this repo', async () => {
    expect(await run([])).toEqual({ code: 0, log: ['actions: no problems'], error: [] });
  });
  it('lints the app it is given with --app, printing each problem and exiting 1', async () => {
    const app = mkdtempSync(path.join(tmpdir(), 'app-'));
    mkdirSync(path.join(app, '.github', 'workflows'), { recursive: true });
    writeFileSync(
      path.join(app, '.github', 'workflows', 'ci.yml'),
      'jobs:\n  a:\n    steps:\n      - uses: jbhirsh/ci/commits@main\n        with:\n          nope: 1\n',
    );
    expect(await run(['--app', app])).toEqual({
      code: 1,
      log: ['actions: 1 problem(s)'],
      error: ['.github/workflows/ci.yml: job a step 1: passes undeclared input nope'],
    });
  });
});
