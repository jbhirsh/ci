// Fails when bash can't parse a `run:` script. actionlint skips action.yml, and an action's script
// first runs on main. run-lines.test.ts catches a `run:` line that YAML cuts short.

import { spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isMap, isScalar, LineCounter, parseDocument, visit } from 'yaml';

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

describe('run scripts', () => {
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
