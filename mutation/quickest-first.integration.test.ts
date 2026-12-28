import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { selftest } from './selftest.ts';
import { cleanRepos, isolateGit, repo } from './test-repo.ts';

describe('the self-test', () => {
  it('checks the order', async () => {
    const restore = isolateGit();
    const lines: string[] = [];
    try {
      await selftest(repo({ 'stryker.config.json': '{"mutate":["src/**/*.ts"]}' }).root, (line) => lines.push(line));
    } finally {
      restore();
      cleanRepos();
    }
    expect(lines).toContain('ok    quickest tests first: skipped: no Vitest');
  });
});

describe('as a preload', () => {
  /** A made-up app whose Vitest says, in a worker, whether its sequencer was replaced. */
  const run = (script: string, worker: boolean) => {
    const app = mkdtempSync(path.join(tmpdir(), 'app-'));
    const vitest = path.join(app, 'node_modules', 'vitest');
    mkdirSync(vitest, { recursive: true });
    writeFileSync(path.join(app, 'package.json'), '{"type":"module"}');
    writeFileSync(path.join(vitest, 'package.json'), '{"type":"module","exports":{"./node":"./node.js"}}');
    writeFileSync(
      path.join(vitest, 'node.js'),
      'export class BaseSequencer { async sort(f) { return f; } }\nBaseSequencer.original = BaseSequencer.prototype.sort;',
    );
    writeFileSync(
      path.join(app, script),
      "const { BaseSequencer } = await import('./node_modules/vitest/node.js');\n" +
        'console.log(BaseSequencer.prototype.sort !== BaseSequencer.original);',
    );
    const env = { ...process.env, STRYKER_MUTATOR_WORKER: '0' };
    if (!worker) delete (env as Record<string, string | undefined>).STRYKER_MUTATOR_WORKER;
    const preload = pathToFileURL(path.join(import.meta.dirname, 'quickest-first.ts')).href;
    return execFileSync(process.execPath, ['--import', preload, script], { cwd: app, env, encoding: 'utf8' }).trim();
  };

  it('replaces the sequencer in a Stryker worker', () => {
    expect(run('child-process-proxy-worker.js', true)).toBe('true');
  });

  it.each([
    ["Stryker's script outside a worker", 'child-process-proxy-worker.js', false],
    ['another script in a worker', 'other.js', true],
  ])('leaves the sequencer alone in %s', (_, script, worker) => {
    expect(run(script, worker)).toBe('false');
  });
});
