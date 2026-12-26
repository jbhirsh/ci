// Fails when YAML cuts a `run:` line short. In an unquoted one, ` #` starts a comment, so bash never
// gets the rest. That broke Claude Review's notice step in every app. actionlint skips action.yml.

import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isScalar, LineCounter, parseDocument, visit } from 'yaml';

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

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

describe('run lines', () => {
  it('are whole in every action and workflow here', () => {
    const files = globSync(['**/action.yml', '.github/workflows/*.yml', '*/callers/*.yml', 'sync/variants/*/*.yml'], {
      cwd: root,
      exclude: (name: string) => name === 'node_modules',
    });
    expect(files).toContain('autofix/scheduled/publish/action.yml');
    const cut = files.flatMap((file) =>
      cutRuns(readFileSync(path.join(root, file), 'utf8')).map((line) => `${file}:${line}: write it as \`run: |\``),
    );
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
