import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runTimed } from './run.ts';

const preload = pathToFileURL(path.join(import.meta.dirname, 'starts.ts')).href;
// starts programs as a test would: by both import styles
const script = `
  import cp, { execFileSync } from 'node:child_process';
  if (process.argv[1]) globalThis.__vitest_worker__ = { filepath: process.argv[1] };
  execFileSync(process.execPath, ['-e', '']);
  cp.spawnSync('second', []);
`;

function run(out: string, ...args: string[]) {
  const env = { ...process.env, TEST_STARTS: out, NODE_OPTIONS: '' };
  return spawnSync(process.execPath, [`--import=${preload}`, '--input-type=module', '-e', script, ...args], { env });
}

describe('the preload', () => {
  it('records a test file’s starts, and nothing outside a Vitest worker', () => {
    const out = path.join(tmpdir(), 'starts.jsonl');
    expect(run(out).status).toBe(0);
    expect(existsSync(out)).toBe(false);
    expect(run(out, 'a.test.ts').status).toBe(0);
    expect(
      readFileSync(out, 'utf8')
        .trim()
        .split('\n')
        .map((line): unknown => JSON.parse(line)),
    ).toEqual([
      { file: 'a.test.ts', program: process.execPath },
      { file: 'a.test.ts', program: 'second' },
    ]);
  });
});

describe('runTimed, what a run starts', () => {
  it('preloads the record and reads it back', () => {
    const script = [
      "const fs=require('fs'),cp=require('child_process');",
      "globalThis.__vitest_worker__={filepath:'a.test.ts'};cp.execFileSync(process.execPath,['-e','']);",
      "fs.writeFileSync(process.env.TEST_TIMES,'{}')",
    ].join('');
    const { times } = runTimed(['node', '-e', script, '--']);
    expect(times?.starts).toEqual([{ file: 'a.test.ts', program: process.execPath }]);
  });
});
