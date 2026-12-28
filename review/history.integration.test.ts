import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { RAN_TITLE, ranMessage } from './history.ts';

it('action.yml writes the notice that reviewed() looks for', () => {
  const action = parse(readFileSync(new URL('action.yml', import.meta.url), 'utf8')) as {
    runs: { steps: { name?: string; run?: string }[] };
  };
  const step = action.runs.steps.find((s) => s.name === 'Note that this commit is being reviewed');
  const env = { ...process.env, PR: '7', BASE_REF: 'main' };
  const said = execFileSync('bash', ['-eo', 'pipefail', '-c', step?.run ?? 'false'], { env, encoding: 'utf8' });
  expect(said).toBe(`::notice title=${RAN_TITLE}::${ranMessage(7, 'main')}\n`);
});
