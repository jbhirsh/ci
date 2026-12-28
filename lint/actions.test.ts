import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  actionPaths,
  expressions,
  lintAction,
  lintCall,
  lintScripts,
  lintWorkflow,
  main,
  names,
  ownPath,
  scriptsIn,
  targetOf,
  treeAt,
} from './actions.ts';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const always = () => true;

/**
 * A tree of these files (and their folders), which records each path asked.
 */
const treeOf = (files: string[]) => {
  const asked: string[] = [];
  const all = new Set(['.', ...files]);
  for (const file of files) {
    for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) all.add(dir);
  }
  return {
    asked,
    exists: (file: string) => (asked.push(file), all.has(file)),
    glob: (pattern: string) => (asked.push(pattern), files.filter((file) => path.posix.matchesGlob(file, pattern))),
  };
};
const noFiles = treeOf([]);

const action = (overrides: Record<string, unknown> = {}) => ({
  name: 'x',
  description: 'y',
  inputs: { token: { required: true } },
  runs: {
    using: 'composite',
    steps: [{ id: 'a', shell: 'bash', run: 'echo ${{ inputs.token }}' }],
  },
  ...overrides,
});

describe('expressions and names', () => {
  it('finds every expression, however deep', () => {
    expect(expressions({ a: ['${{ x }} and ${{ y.z }}'], b: { c: '${{ w }}' }, d: 3 })).toEqual([
      ' x ',
      ' y.z ',
      ' w ',
    ]);
  });
  it("takes a context's names, not a property of something else", () => {
    expect(names(' inputs.a && github.event.inputs.b || inputs.c-d ', 'inputs')).toEqual(['a', 'c-d']);
  });
  it('never throws on any string', async () => {
    await fc.assert(
      fc.property(fc.string(), (text) => {
        expressions(text);
        names(text, 'steps');
      }),
    );
  });
});

describe('ownPath', () => {
  it("names a path in this repo, or null for anything else's", () => {
    expect(ownPath('jbhirsh/ci/mutation/sweep-plan@main')).toBe('mutation/sweep-plan');
    expect(ownPath('jbhirsh/ci/.github/workflows/audit.yml@main')).toBe('.github/workflows/audit.yml');
    expect(ownPath('actions/checkout@v7')).toBeNull();
    expect(ownPath(undefined)).toBeNull();
    expect(ownPath('mirror/jbhirsh/ci/pins@main')).toBeNull();
  });
});

describe('lintAction', () => {
  it('passes a well-wired action', () => {
    expect(
      lintAction(
        'a/action.yml',
        action({
          outputs: { out: { value: '${{ steps.a.outputs.v }}' } },
          runs: {
            using: 'composite',
            steps: [
              { id: 'a', shell: 'bash', run: 'echo ${{ inputs.token }}' },
              { uses: 'jbhirsh/ci/b@main', with: { x: '${{ steps.a.outputs.v }}' } },
            ],
          },
        }),
        always,
        noFiles,
      ),
    ).toEqual([]);
  });
  it('names each wiring mistake', () => {
    const errors = lintAction(
      'a/action.yml',
      {
        runs: {
          using: 'node24',
          steps: [
            { name: 'one', run: 'echo ${{ inputs.nope }} ${{ steps.later.outputs.v }}' },
            { id: 'later', shell: 'bash', run: 'echo ${{ secrets.TOKEN }}', 'timeout-minutes': 5 },
            { uses: 'jbhirsh/ci/missing@main' },
          ],
        },
        outputs: { out: { value: '${{ steps.ghost.outputs.v }}' } },
      },
      (target) => target !== 'missing',
      noFiles,
    );
    expect(errors).toEqual([
      'a/action.yml: no name',
      'a/action.yml: no description',
      'a/action.yml: runs.using must be composite',
      'a/action.yml: step 1 (one): run without shell',
      'a/action.yml: step 1 (one): inputs.nope is not declared',
      'a/action.yml: step 1 (one): steps.later is not an earlier step',
      'a/action.yml: step 2: timeout-minutes is not allowed in a composite step',
      'a/action.yml: step 2: secrets are out of reach in an action; take them as inputs',
      'a/action.yml: step 3: jbhirsh/ci/missing@main names nothing here',
      'a/action.yml: output out reads steps.ghost, which no step has',
    ]);
  });
  it("refuses ${{ }} in a description, its own or an input's", () => {
    const steps = { using: 'composite', steps: [{ shell: 'bash', run: 'true' }] };
    expect(
      lintAction(
        'a/action.yml',
        {
          name: 'A',
          description: 'Runs with `if: ${{ !cancelled() }}`.',
          inputs: { x: { description: 'Defaults to ${{ github.token }}' }, y: 'odd' },
          runs: steps,
        },
        always,
        noFiles,
      ),
    ).toEqual([
      'a/action.yml: description holds ${{ }}, which the runner evaluates; write it without',
      "a/action.yml: input x's description holds ${{ }}, which the runner evaluates; write it without",
    ]);
  });
  it('refuses what is not a mapping, or has no steps', () => {
    expect(lintAction('a', [], always, noFiles)).toEqual(['a: not a YAML mapping']);
    expect(lintAction('a', action({ runs: { using: 'composite' } }), always, noFiles)).toEqual(['a: no steps']);
  });
});

describe('targetOf', () => {
  it("reads an action's inputs, required meaning required with no default", () => {
    const target = targetOf({
      runs: {},
      inputs: { a: { required: true }, b: { required: true, default: 'x' }, c: {} },
    });
    expect(target).toEqual({
      inputs: new Map([
        ['a', true],
        ['b', false],
        ['c', false],
      ]),
      secrets: null,
    });
  });
  it("reads a reusable workflow's inputs and secrets, even with nothing declared", () => {
    expect(targetOf({ on: { workflow_call: null } })).toEqual({
      inputs: new Map(),
      secrets: new Map(),
    });
    expect(targetOf({ on: { workflow_call: { secrets: { key: { required: true } } } } })?.secrets).toEqual(
      new Map([['key', true]]),
    );
  });
  it('is null for anything that is neither', () => {
    expect(targetOf('x')).toBeNull();
    expect(targetOf({ on: { push: null } })).toBeNull();
  });
});

describe('lintCall', () => {
  const target = {
    inputs: new Map([
      ['a', true],
      ['b', false],
    ]),
    secrets: new Map([['s', true]]),
  };
  it('passes a call that fits', () => {
    expect(lintCall('w', target, { a: 1 }, { s: 'x' })).toEqual([]);
    expect(lintCall('w', target, { a: 1 }, 'inherit')).toEqual([]);
  });
  it('names undeclared and missing inputs and secrets', () => {
    expect(lintCall('w', target, { c: 1 }, { t: 1 })).toEqual([
      'w: passes undeclared input c',
      'w: misses required input a',
      'w: passes undeclared secret t',
      'w: misses required secret s',
    ]);
  });
});

describe('lintWorkflow', () => {
  const resolve = (target: string) =>
    target === 'tool' ? { inputs: new Map([['token', true]]), secrets: null } : null;
  it('checks every job-level and step-level call into this repo', () => {
    const doc = {
      jobs: {
        a: { uses: 'jbhirsh/ci/gone.yml@main' },
        b: {
          steps: [
            { uses: 'actions/checkout@v7' },
            { uses: 'jbhirsh/ci/tool@main', with: { token: 'x' } },
            { uses: 'jbhirsh/ci/tool@main' },
          ],
        },
      },
    };
    expect(lintWorkflow('w.yml', doc, resolve)).toEqual([
      'w.yml: job a: jbhirsh/ci/gone.yml@main names nothing here',
      'w.yml: job b step 3: misses required input token',
    ]);
    expect(lintWorkflow('w.yml', null, resolve)).toEqual(['w.yml: not a YAML mapping']);
  });
});

describe('actionPaths', () => {
  it("reads each way a value names the action's folder, and a variable set to one", () => {
    const text = [
      'node "$GITHUB_ACTION_PATH/a.mjs" x',
      'node ${GITHUB_ACTION_PATH}/../b.mjs;',
      'cp ${{ github.action_path }}/c.json "$RUNNER_TEMP"',
      'npm ci --prefix "$GITHUB_ACTION_PATH/.."',
      'cd $GITHUB_ACTION_PATH && node "$CI_DIR/lib/d.mjs"',
      'echo $GITHUB_ACTION_PATHS $CI_DIRT',
      'node "$GITHUB_ACTION_PATH"/e.mjs ${X:-$GITHUB_ACTION_PATH/f.mjs}',
    ].join('\n');
    expect(actionPaths(text, new Map([['CI_DIR', '/..']]))).toEqual([
      { token: '$GITHUB_ACTION_PATH/a.mjs', path: '/a.mjs' },
      { token: '${GITHUB_ACTION_PATH}/../b.mjs', path: '/../b.mjs' },
      { token: '${{ github.action_path }}/c.json', path: '/c.json' },
      { token: '$GITHUB_ACTION_PATH/..', path: '/..' },
      { token: '$GITHUB_ACTION_PATH', path: '' },
      { token: '$CI_DIR/lib/d.mjs', path: '/../lib/d.mjs' },
      { token: '$GITHUB_ACTION_PATH"/e.mjs', path: '/e.mjs' },
      { token: '$GITHUB_ACTION_PATH/f.mjs', path: '/f.mjs' },
    ]);
  });
});

describe('scriptsIn', () => {
  it('finds the script node runs, after its options, and every glob of scripts', () => {
    const run = [
      '# node old/gone.mjs, only a comment',
      'node pins/check.mjs',
      'tests=$(node --no-warnings ci/lib/selftests.ts) || exit 1',
      'node --import ./hook.mjs "ci/lint/actions.ts" --app app',
      'node "$test" "$GITHUB_WORKSPACE/app"',
      'node -e "console.log(1)"',
      'node --version',
      'echo "no node on the PATH"',
      'for t in ci/*/selftest.{mjs,ts} lib/*.json; do :; done',
      'gzip -c dist/assets/index-*.js | wc -c',
      'node check.mjs',
    ].join('\n');
    expect(scriptsIn(run)).toEqual([
      'pins/check.mjs',
      'ci/lib/selftests.ts',
      './hook.mjs',
      'ci/lint/actions.ts',
      'ci/*/selftest.{mjs,ts}',
      'check.mjs',
    ]);
  });
});

describe('scriptsIn, read as the shell reads it', () => {
  it('leaves out comments, heredoc bodies and quoted messages', () => {
    const run = [
      'node build.mjs # then node gone/x.mjs',
      'echo "run node scripts/later.mjs"',
      "echo 'node scripts/later.mjs too'",
      'cat > out.sh <<EOF',
      'node dist/x.mjs',
      'EOF',
      'node ./after.mjs\\',
      '  --flag',
    ].join('\n');
    expect(scriptsIn(run)).toEqual(['build.mjs', './after.mjs']);
  });
  it("takes a script by its whole extension, and a glob of this repo's scripts only", () => {
    expect(scriptsIn('node a.js')).toEqual(['a.js']);
    expect(scriptsIn('node data.json')).toEqual([]);
    expect(scriptsIn('ls x/*.mts y/*.cts z/*.mjs w/*.cjs v/*.ts')).toEqual([
      'x/*.mts',
      'y/*.cts',
      'z/*.mjs',
      'w/*.cjs',
      'v/*.ts',
    ]);
    expect(scriptsIn('ls src/*.tsx lib/*.cjson')).toEqual([]);
  });
  it('checks the modules node loads by option, and reads past an option and its value', () => {
    expect(scriptsIn('node -r ./setup.cjs --import=x main.mjs')).toEqual(['./setup.cjs', 'main.mjs']);
    expect(scriptsIn('node --test-reporter spec lib/a.test.mjs')).toEqual(['lib/a.test.mjs']);
  });
});

describe("lintAction's paths", () => {
  const tree = treeOf(['tool/a.mjs', 'tool/sub/action.yml', 'lib/gh.mjs', 'tool/b.ts']);
  const at = (file: string, steps: unknown[]) =>
    lintAction(file, action({ runs: { using: 'composite', steps } }), always, tree);

  it("resolves each path from the action's folder, `..` included", () => {
    expect(
      at('tool/sub/action.yml', [
        { shell: 'bash', run: 'node "$GITHUB_ACTION_PATH/../a.mjs"' },
        { shell: 'bash', run: 'node "$GITHUB_ACTION_PATH/../../lib/gh.mjs" check' },
        { shell: 'bash', run: 'npm ci --prefix "$GITHUB_ACTION_PATH/../.."' },
        { shell: 'bash', run: 'node $GITHUB_ACTION_PATH/../*.{mjs,ts}' },
      ]),
    ).toEqual([]);
  });
  it('names the file, the step and each path that is not there', () => {
    expect(
      at('tool/sub/action.yml', [
        { name: 'Run', shell: 'bash', run: 'node "$GITHUB_ACTION_PATH/../a.ts"' },
        { shell: 'bash', run: 'node "$GITHUB_ACTION_PATH/../../../out.mjs"' },
        { shell: 'bash', run: 'node $GITHUB_ACTION_PATH/*.mjs' },
        { uses: 'some/action@v1', with: { file: '${{ github.action_path }}/gone.json' } },
      ]),
    ).toEqual([
      'tool/sub/action.yml: step 1 (Run): $GITHUB_ACTION_PATH/../a.ts: no tool/a.ts in this repo',
      'tool/sub/action.yml: step 2: $GITHUB_ACTION_PATH/../../../out.mjs: leaves this repo (../out.mjs)',
      'tool/sub/action.yml: step 3: $GITHUB_ACTION_PATH/*.mjs: nothing in this repo matches tool/sub/*.mjs',
      'tool/sub/action.yml: step 4: ${{ github.action_path }}/gone.json: no tool/sub/gone.json in this repo',
    ]);
  });
  it('follows a variable only when its whole value is the folder, however it is spaced', () => {
    const run = 'node "$DIR/gone.mjs"';
    const missing = ['tool/action.yml: step 1: $DIR/gone.mjs: no tool/gone.mjs in this repo'];
    for (const DIR of ['${{github.action_path}}', '${{  github.action_path  }}']) {
      expect(at('tool/action.yml', [{ shell: 'bash', env: { DIR }, run }]), DIR).toEqual(missing);
    }
    for (const DIR of ['x ${{ github.action_path }}', '${{ github.action_path }} x']) {
      expect(at('tool/action.yml', [{ shell: 'bash', env: { DIR }, run }]), DIR).toEqual([]);
    }
  });
  it("follows a variable a step sets to a path from the folder, as review's CI_DIR", () => {
    const env = { CI_DIR: '${{ github.action_path }}/..', OTHER: '${{ github.workspace }}/x' };
    expect(
      at('tool/action.yml', [
        { shell: 'bash', env, run: 'node "$CI_DIR/lib/gh.mjs" && node "$OTHER/y.mjs"' },
        { shell: 'bash', env, run: 'node "${CI_DIR}/lib/gone.mjs"' },
        { shell: 'bash', run: 'node "$CI_DIR/lib/gone.mjs"' },
      ]),
    ).toEqual(['tool/action.yml: step 2: ${CI_DIR}/lib/gone.mjs: no lib/gone.mjs in this repo']);
  });
});

describe('lintWorkflow and a parallel block', () => {
  it('checks the calls inside it, nested blocks too', () => {
    const steps = [{ parallel: [{ run: 'echo' }, { parallel: [{ uses: 'jbhirsh/ci/gone@main' }] }] }];
    expect(lintWorkflow('w.yml', { jobs: { a: { steps } } }, () => null)).toEqual([
      'w.yml: job a step 2: jbhirsh/ci/gone@main names nothing here',
    ]);
  });
});

describe('lintScripts, what counts as a checkout', () => {
  const gone = { run: 'node gone.mjs' };
  const lint = (steps: unknown[]) => lintScripts('w.yml', { jobs: { a: { steps } } }, treeOf([]));

  it('is only a step that uses actions/checkout, named as text', () => {
    const other = { uses: 'actions/checkout@v7', with: { repository: 'jbhirsh/sift' } };
    expect(lint([gone, other])).toEqual([]);
    expect(lint([{ uses: ['actions/checkout@v7'] }, gone])).toEqual([]);
  });
});

describe('lintScripts', () => {
  const tree = treeOf([
    'pins/check.mjs',
    'lint/actions.ts',
    'a/selftest.mjs',
    'commits/action.yml',
    'sync/prepare/action.yml',
    '.github/workflows/job-reports.yml',
  ]);
  const lint = (doc: Record<string, unknown>) => lintScripts('.github/workflows/w.yml', doc, tree);
  const checkout = (given: Record<string, unknown> = {}) => ({
    uses: 'actions/checkout@v7',
    with: given,
  });

  it('refuses a step with nothing to do', () => {
    expect(lint({ on: { push: null }, jobs: { a: { steps: [{ name: 'x' }] } } })).toEqual([
      '.github/workflows/w.yml: job a step 1 (x): has neither run nor uses',
    ]);
  });

  it('reads the steps inside a parallel block', () => {
    expect(
      lint({
        on: { push: null },
        jobs: { a: { steps: [checkout(), { parallel: [{ run: 'node pins/gone.mjs' }] }] } },
      }),
    ).toEqual(['.github/workflows/w.yml: job a step 2: runs pins/gone.mjs: no pins/gone.mjs in this repo']);
  });

  it("finds each path where this repo's checkout put it", () => {
    expect(
      lint({
        on: { push: null },
        jobs: {
          root: {
            steps: [
              checkout(),
              { uses: './commits' },
              { run: 'node pins/check.mjs' },
              { run: 'node actions.ts', 'working-directory': 'lint' },
            ],
          },
          nested: {
            defaults: { run: { 'working-directory': 'ci' } },
            steps: [
              checkout({ path: 'ci' }),
              checkout({ repository: 'jbhirsh/${{ matrix.app }}', path: 'app' }),
              { uses: './ci/sync/prepare' },
              { run: 'node lint/actions.ts --app ../app' },
              { run: 'for t in */selftest.mjs; do node "$t"; done' },
              { run: 'node "$GITHUB_WORKSPACE/ci/pins/check.mjs"', 'working-directory': 'app' },
              {
                run: 'node ../app/scripts/gone.mjs && node scripts/gone.mjs',
                'working-directory': 'app',
              },
            ],
          },
          reports: { uses: './.github/workflows/job-reports.yml' },
        },
      }),
    ).toEqual([]);
  });
  it('names each path that is not there, with its job and step', () => {
    expect(
      lint({
        on: 'pull_request',
        jobs: {
          a: {
            steps: [
              checkout({ path: 'ci' }),
              { uses: './ci/gone' },
              { name: 'Run', run: 'node ci/pins/check.ts' },
              { run: 'for t in ci/*/selftest.ts; do :; done' },
              { run: 'node "${{ github.workspace }}/ci/lint/gone.mjs"' },
            ],
          },
          b: { uses: './.github/workflows/gone.yml' },
        },
      }),
    ).toEqual([
      '.github/workflows/w.yml: job a step 2: uses ./ci/gone: no gone/action.yml in this repo',
      '.github/workflows/w.yml: job a step 3 (Run): runs ci/pins/check.ts: no pins/check.ts in this repo',
      '.github/workflows/w.yml: job a step 4: runs ci/*/selftest.ts: nothing in this repo matches */selftest.ts',
      '.github/workflows/w.yml: job a step 5: runs $GITHUB_WORKSPACE/ci/lint/gone.mjs: no lint/gone.mjs in this repo',
      '.github/workflows/w.yml: job b: uses ./.github/workflows/gone.yml: no .github/workflows/gone.yml in this repo',
    ]);
  });
  it('leaves a path after a cd, or from an absolute working directory, unchecked', () => {
    const steps = [
      checkout(),
      { run: 'cd lint && node actions.ts' },
      { run: 'node gone.mjs', 'working-directory': '/tmp' },
    ];
    expect(lint({ on: 'push', jobs: { a: { steps } } })).toEqual([]);
  });
  it("leaves a reusable workflow's plain checkout to its caller, and a path built from a variable", () => {
    const steps = [checkout(), { uses: './.github/actions/theirs' }, { run: 'node scripts/x.mjs' }];
    for (const on of ['workflow_call', ['workflow_call'], { workflow_call: null }]) {
      expect(lint({ on, jobs: { a: { steps } } })).toEqual([]);
    }
    expect(
      lint({
        on: { workflow_call: null },
        jobs: {
          a: {
            steps: [
              checkout({ repository: 'jbhirsh/ci', path: 'ci' }),
              { run: 'node ci/gone.mjs' },
              { run: 'node "$DIR/gone.mjs"', 'working-directory': 'ci' },
              { run: 'node gone.mjs', 'working-directory': '${{ env.DIR }}' },
              checkout({ repository: 'jbhirsh/ci', path: '${{ env.DIR }}' }),
            ],
          },
        },
      }),
    ).toEqual(['.github/workflows/w.yml: job a step 2: runs ci/gone.mjs: no gone.mjs in this repo']);
  });
  it('reads nothing from what is not a mapping', () => {
    expect(lintScripts('w.yml', null, tree)).toEqual([]);
  });
});

describe('treeAt', () => {
  it('reads files and globs from a checkout, never node_modules', () => {
    const tree = treeAt(root);
    expect(tree.exists('lint/actions.ts')).toBe(true);
    expect(tree.exists('lint/gone.mjs')).toBe(false);
    expect(tree.glob('*/selftest.{mjs,ts}')).toContain('sync/selftest.ts');
    expect(tree.glob('**/node_modules/**/*.mjs')).toEqual([]);
  });
});

describe('main', () => {
  it('finds no problem in this repo', () => {
    expect(main(root, null)).toEqual([]);
  });

  /** What this repo's own PR GIF workflows call. */
  const GIFS = {
    folders: ['gif', 'lib', 'apt-install', 'playwright-install'],
    workflows: ['pr-gif.yml', 'pr-gif-attach.yml'],
  };
  /**
   * Runs `check` on a copy of these folders and workflows of this repository. They call nothing outside
   * them, so the lint finds nothing in them. Copying and reading the whole repository takes longer than the rest.
   */
  const onCopy = (check: (copy: string) => void, { folders, workflows } = GIFS) => {
    const copy = mkdtempSync(path.join(tmpdir(), 'ci-'));
    try {
      for (const file of [...folders, ...workflows.map((name) => path.join('.github', 'workflows', name))])
        cpSync(path.join(root, file), path.join(copy, file), { recursive: true });
      check(copy);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  };

  it('fails on a script one action.yml and one workflow run, once it is renamed', () => {
    const folders = ['commits', 'job-summary', 'lint', 'mutation', 'pins', 'prose', 'test-limits', 'waits'];
    onCopy(
      (copy) => {
        expect(main(copy, null)).toEqual([]);
        renameSync(path.join(copy, 'pins', 'check.ts'), path.join(copy, 'pins', 'check.mjs'));
        expect(main(copy, null)).toEqual([
          'pins/action.yml: step 2 (Check for pins without a reason): $GITHUB_ACTION_PATH/check.ts: no pins/check.ts in this repo',
          '.github/workflows/ci.yml: job check step 9 (Pins (pins/check.ts, as the apps run it)): runs pins/check.ts: no pins/check.ts in this repo',
        ]);
      },
      { folders: [...GIFS.folders, ...folders], workflows: ['ci.yml'] },
    );
  });
  it.each<[string, (caller: string) => string, unknown[]]>([
    ['passes one that keeps them', (caller) => caller, []],
    [
      'finds one with the wrong token',
      (caller) => caller.replace(/bot-token: .*/, 'bot-token: ${{ secrets.BOT_PR_TOKEN }}'),
      [expect.stringMatching(/^\.github\/workflows\/gifs\.yml: job gif: .*bot-token/)],
    ],
    [
      'finds one that calls the workflow by its path here',
      (caller) =>
        caller
          .replace('jbhirsh/ci/.github/workflows/pr-gif.yml@main', './.github/workflows/pr-gif.yml')
          .replace(/secrets:\n(?:.*\n)*.*bot-token: .*/, 'secrets: inherit'),
      [
        '.github/workflows/gifs.yml: job gif: call `jbhirsh/ci/.github/workflows/pr-gif.yml@main`, as the apps do, not `./.github/workflows/pr-gif.yml`, which no rule here checks',
      ],
    ],
  ])("holds this repo's own GIF callers to their rules: %s", (_, change, problems) => {
    onCopy((copy) => {
      const caller = readFileSync(path.join(root, 'lint', 'fixtures', 'pr-gif-caller.yml'), 'utf8');
      const file = path.join(copy, '.github', 'workflows', 'gifs.yml');
      writeFileSync(file, change(caller));
      const found = main(copy, null);
      expect(found).toEqual(problems);
    });
  });
  it.each<[string, boolean, string[]]>([
    // Only the reusable pr-gif.yml is named "PR GIFs" now.
    [
      "doesn't take a reusable workflow's name for one an attach caller can wait for",
      false,
      [
        '.github/workflows/gifs-attach.yml: job gif: workflow_run waits for "PR GIFs", which no workflow of the app is named',
      ],
    ],
    ['takes the name of the workflow that calls it', true, []],
  ])('%s', (_, called, problems) => {
    onCopy((copy) => {
      const dir = path.join(copy, '.github', 'workflows');
      const attach = readFileSync(path.join(root, 'lint', 'fixtures', 'pr-gif-attach-caller.yml'), 'utf8');
      writeFileSync(path.join(dir, 'gifs-attach.yml'), attach);
      if (called)
        writeFileSync(
          path.join(dir, 'gifs.yml'),
          readFileSync(path.join(root, 'lint', 'fixtures', 'pr-gif-caller.yml'), 'utf8'),
        );
      expect(main(copy, null)).toEqual(problems);
    });
  });
  it("lints an app's calls into this repo", () => {
    const app = mkdtempSync(path.join(tmpdir(), 'app-'));
    mkdirSync(path.join(app, '.github', 'workflows'), { recursive: true });
    writeFileSync(
      path.join(app, '.github', 'workflows', 'ci.yml'),
      'jobs:\n  a:\n    steps:\n      - uses: jbhirsh/ci/commits@main\n        with:\n          nope: 1\n',
    );
    onCopy(
      (copy) => {
        expect(main(copy, app)).toEqual(['.github/workflows/ci.yml: job a step 1: passes undeclared input nope']);
      },
      { folders: ['commits'], workflows: [] },
    );
  });

  /** Lints an app that holds the callers this repo gives the apps, each changed by `change`. */
  const appFound = (change: (name: string, text: string) => string) => {
    const app = mkdtempSync(path.join(tmpdir(), 'app-'));
    mkdirSync(path.join(app, '.github', 'workflows'), { recursive: true });
    const put = (name: string, file: string) =>
      writeFileSync(
        path.join(app, '.github', 'workflows', name),
        change(file, readFileSync(path.join(root, 'gif', 'callers', file), 'utf8')),
      );
    put('pr-gif.yml', 'pr-gif.yml');
    put('pr-gif-manual.yml', 'pr-gif-manual.yml');
    put('pr-gif-attach.yml', 'pr-gif-attach.yml');
    let errors: string[] = [];
    onCopy((copy) => {
      errors = main(copy, app);
    });
    return errors;
  };
  it("passes an app's GIF callers that keep their rules", () => {
    expect(appFound((_, text) => text)).toEqual([]);
  });
  it('finds a GIF caller that waits for a name no workflow of the app has', () => {
    const renamed = appFound((name, text) =>
      name === 'pr-gif.yml' ? text.replace(/^name: PR GIFs$/m, 'name: Renamed') : text,
    );
    expect(renamed.join('\n')).toMatch(/waits for "PR GIFs"/);
  });
  it('names a workflow with no `name:` by its path', () => {
    const unnamed = appFound((name, text) =>
      name === 'pr-gif.yml'
        ? text.replace(/^name: PR GIFs$/m, '')
        : text.replace('workflows: [PR GIFs]', 'workflows: [.github/workflows/pr-gif.yml]'),
    );
    expect(unnamed).toEqual([]);
  });
});

// Loaded afresh for each test, as the patterns are built at load. A mutation run switches a mutant
// on only in code a test runs.
describe("the module's patterns", () => {
  let actions: typeof import('./actions.ts');
  beforeEach(async () => {
    vi.resetModules();
    actions = await import('./actions.ts');
  });

  it.each([
    ['node a.js', ['a.js']],
    ['node a.mjs', ['a.mjs']],
    ['ls a/*.ts', ['a/*.ts']],
    ['node a.jsx', []],
    ['node x.{mjs,ts}', ['x.{mjs,ts}']],
    ['ls a/*.mjs b/*.mts', ['a/*.mjs', 'b/*.mts']],
    ['ls a/*.mjs.bak', []],
    ['node -e ./x.mjs', []],
  ])('reads the scripts of %j', (run, found) => {
    expect(actions.scriptsIn(run)).toEqual(found);
  });

  it('takes all of an expression, its new lines too', () => {
    expect(actions.expressions('${{ a b\n}}')).toEqual([' a b\n']);
  });

  it('takes a `uses:` of this repo only when it is the whole value', () => {
    expect(actions.ownPath('jbhirsh/ci/pins@main')).toBe('pins');
    expect(actions.ownPath('mirror/jbhirsh/ci/pins@main')).toBeNull();
    expect(actions.ownPath('jbhirsh/ci/pins@main\nx')).toBeNull();
  });

  it.each([
    ['${{github.action_path}}', 'gone.mjs'],
    ['${{  github.action_path  }}', 'gone.mjs'],
    ['${{ github.action_path }}', 'gone.mjs'],
    ['${{ github.action_path }}/sub', 'sub/gone.mjs'],
    ['x ${{ github.action_path }}', null],
    ['${{ github.action_path }} x', null],
  ])('follows a variable set to %j only when that is the folder', (DIR, gone) => {
    const runs = { using: 'composite', steps: [{ shell: 'bash', env: { DIR }, run: 'node "$DIR/gone.mjs"' }] };
    expect(actions.lintAction('tool/action.yml', action({ runs }), always, treeOf(['tool/sub/a.mjs']))).toEqual(
      gone === null ? [] : [`tool/action.yml: step 1: $DIR/gone.mjs: no tool/${gone} in this repo`],
    );
  });

  it('reads the workspace only at the start of a path', () => {
    const steps = [{ uses: 'actions/checkout@v7' }, { run: 'node x/$GITHUB_WORKSPACE/a.mjs' }];
    expect(actions.lintScripts('w.yml', { jobs: { a: { steps } } }, treeOf([]))).toEqual([]);
  });

  it('leaves out a checkout into a folder named by an expression', () => {
    const steps = [{ uses: 'actions/checkout@v7', with: { path: '${{ matrix.app }}' } }, { run: 'node gone.mjs' }];
    expect(actions.lintScripts('w.yml', { jobs: { a: { steps } } }, treeOf([]))).toEqual([]);
  });
});

describe('actions.ts as a command', () => {
  // with no argument: actions.mutants.test.ts
  it('lints this repo and an app with no workflow', async () => {
    vi.resetModules();
    vi.doMock('../lib/entry.ts', () => ({ isMain: () => true }));
    const argv = process.argv;
    process.argv = ['node', 'actions.ts', '--app', 'lint/fixtures'];
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await import('./actions.ts');
    expect(log).toHaveBeenCalledWith('actions: no problems');
    process.argv = argv;
    process.exitCode = 0;
    log.mockRestore();
    vi.doUnmock('../lib/entry.ts');
  });
});
