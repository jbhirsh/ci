// Fails when YAML cuts a `run:` line short, or when bash can't parse a `run:` script. In an unquoted
// line, ` #` starts a comment, so bash never gets the rest. That broke Claude Review's notice step in
// every app. actionlint skips action.yml, and an action's script first runs on main.

import { spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isMap, isScalar, LineCounter, parseDocument, visit } from 'yaml';

/** The lines of `text` whose `run:` value is cut at a `#`. */
function cutRuns(text: string): number[] {
  const lineCounter = new LineCounter();
  const lines: number[] = [];
  visit(parseDocument(text, { lineCounter }), {
    Pair(_key, { key, value }) {
      if (!isScalar(key) || key.value !== 'run' || !isScalar(value)) return;
      if (value.type !== 'PLAIN' || !value.range) return;
      // Only a `#` on the value's own line cuts it, not a comment on a line below.
      const [start, end] = value.range;
      if (/^[ \t]*#/.test(text.slice(end))) lines.push(lineCounter.linePos(start).line);
    },
  });
  return lines;
}

/** Why `bash -n` can't parse each `run:` script of `text`, as `line: message`. */
function brokenRuns(text: string): string[] {
  const lineCounter = new LineCounter();
  const broken: string[] = [];
  visit(parseDocument(text, { lineCounter }), {
    Pair(_key, { key, value }, ancestors) {
      if (!isScalar(key) || key.value !== 'run' || !isScalar(value)) return;
      if (typeof value.value !== 'string' || !value.range) return;
      // A step in another language is not bash's to judge.
      const step = ancestors.at(-1);
      const shell = isMap(step) ? step.get('shell') : undefined;
      if (typeof shell === 'string' && !/^(ba)?sh\b/.test(shell)) return;
      // The runner writes each expression's value in before bash reads the script.
      const script = value.value.replace(/\$\{\{[\s\S]*?\}\}/g, 'x');
      // An unclosed heredoc only warns and exits 0, so anything on stderr counts.
      const { stderr } = spawnSync('bash', ['-n'], {
        input: script,
        encoding: 'utf8',
        // A locale the machine lacks makes bash warn, which would read as a broken script.
        env: { ...process.env, LC_ALL: 'C' },
      });
      if (stderr !== '') broken.push(`${lineCounter.linePos(value.range[0]).line}: ${stderr.trim()}`);
    },
  });
  return broken;
}

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const files = globSync(['**/action.yml', '.github/workflows/*.yml', '*/callers/*.yml', 'sync/variants/*/*.yml'], {
  cwd: root,
  exclude: (name: string) => name === 'node_modules',
});
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

describe('run lines', () => {
  it('are whole in every action and workflow here', () => {
    expect(files).toContain('autofix/scheduled/publish/action.yml');
    const cut = files.flatMap((file) => cutRuns(read(file)).map((line) => `${file}:${line}: write it as \`run: |\``));
    expect(cut).toEqual([]);
  });

  it('are told apart from a block, a quoted line, a # in a word and a comment elsewhere', () => {
    const cut = ['steps:', '  - run: echo "PR #$PR"', '  - run: npm ci # why'];
    expect(cutRuns(cut.join('\n'))).toEqual([2, 3]);
    const whole = [
      'steps:',
      '  - run: |',
      '      echo "PR #$PR" # why',
      '  - run: \'echo "PR #1"\'',
      '  - run: echo a#b',
      '  - run: npm ci',
      '      # why, on a line below',
      '  - uses: actions/checkout@v7 # why',
    ];
    expect(cutRuns(whole.join('\n'))).toEqual([]);
  });
});

describe('run scripts', () => {
  it('include the actions of this repo, nested ones too', () => {
    expect(files).toContain('review/action.yml');
    expect(files).toContain('autofix/scheduled/recheck/action.yml');
  });

  it.each(files)('parse in %s', (file) => {
    expect(brokenRuns(read(file))).toEqual([]);
  });

  it('are refused when bash cannot parse them, and read as the runner would', () => {
    const broken = [
      'steps:',
      '  - run: echo "unclosed',
      '  - shell: bash',
      '    run: |',
      '      if true; then echo a',
      '  - run: |',
      '      cat <<EOF',
    ];
    expect(brokenRuns(broken.join('\n')).map((error) => Number(error.split(':')[0]))).toEqual([2, 4, 6]);
    const fine = [
      'steps:',
      '  - run: echo ${{ inputs.a || \'(\' }} "${{ github.event.number }}"',
      '  - shell: python',
      '    run: print("(")',
      '  - uses: actions/checkout@v7',
    ];
    expect(brokenRuns(fine.join('\n'))).toEqual([]);
  });
});
