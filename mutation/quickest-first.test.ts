import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkOrder, inStrykerWorker, install, quickestFirst, type Last, type Spec } from './quickest-first.ts';
import { selftest } from './selftest.ts';
import { cleanRepos, isolateGit, repo } from './test-repo.ts';

const spec = (moduleId: string, groupOrder = 0, name = 'a'): Spec => ({
  moduleId,
  project: { name, config: { sequence: { groupOrder } } },
});

const order = (specs: Spec[], results: Record<string, Last> = {}, sizes: Record<string, number> = {}) =>
  quickestFirst(
    specs,
    (s) => results[s.moduleId],
    (s) => sizes[s.moduleId] ?? 0,
  ).map((s) => s.moduleId);

describe('quickestFirst', () => {
  it('runs the quickest file first', () => {
    const results = { slow: { duration: 900 }, quick: { duration: 5 } };
    expect(order([spec('slow'), spec('quick')], results)).toEqual(['quick', 'slow']);
    expect(order([spec('quick'), spec('slow')], results)).toEqual(['quick', 'slow']);
  });

  it('runs files with no time yet first, smallest first, then the rest', () => {
    const results = { quick: { duration: 1 }, slow: { duration: 900 } };
    const specs = [spec('slow'), spec('quick'), spec('big'), spec('small')];
    const sizes = { big: 500, small: 20 };
    expect(order(specs, results, sizes)).toEqual(['small', 'big', 'quick', 'slow']);
    expect(order([...specs].reverse(), results, sizes)).toEqual(['small', 'big', 'quick', 'slow']);
  });

  it("keeps Vitest's groups, then its projects, ahead of any time", () => {
    const results = { first: { duration: 900 }, second: { duration: 1 } };
    expect(order([spec('second', 1), spec('first', 0)], results)).toEqual(['first', 'second']);
    expect(order([spec('second', 0, 'b'), spec('first', 0, 'a')], results)).toEqual(['first', 'second']);
  });

  it('leaves the list it was given alone', () => {
    const specs = [spec('b'), spec('a')];
    quickestFirst(
      specs,
      () => undefined,
      (s) => (s.moduleId === 'a' ? 1 : 2),
    );
    expect(specs.map((s) => s.moduleId)).toEqual(['b', 'a']);
  });
});

describe('install', () => {
  it("sorts the app's Vitest by its cached times, and by size before there are any", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'order-'));
    const big = path.join(dir, 'big.test.ts');
    const small = path.join(dir, 'small.test.ts');
    const timed = path.join(dir, 'timed.test.ts');
    writeFileSync(big, 'x'.repeat(100));
    writeFileSync(small, 'x');
    class BaseSequencer {
      ctx = {
        cache: {
          getTestSpecificationResult: (s: Spec) => (s.moduleId === timed ? { duration: 1 } : undefined),
        },
      };
      async sort(files: Spec[]) {
        return files;
      }
    }
    const asked: string[] = [];
    const installed = await install('/app', async (name, root) => {
      asked.push(`${name} ${root}`);
      return { BaseSequencer };
    });
    expect(installed).toBe(true);
    expect(asked).toEqual(['vitest/node /app']);
    const sorted = await new BaseSequencer().sort([spec(timed), spec(big), spec(small)]);
    expect(sorted.map((s) => s.moduleId)).toEqual([small, big, timed]);
  });

  it('keeps the order of a Vitest whose cache has no times by specification', async () => {
    class BaseSequencer {
      ctx = { cache: {} };
      async sort(files: Spec[]) {
        return [...files].reverse();
      }
    }
    expect(await install('/app', async () => ({ BaseSequencer }))).toBe(true);
    const sorted = await new BaseSequencer().sort([spec('a'), spec('b')]);
    expect(sorted.map((s) => s.moduleId)).toEqual(['b', 'a']);
  });

  it('does nothing for an app with no Vitest, or one without the sequencer', async () => {
    expect(
      await install('/app', async () => {
        throw new Error('Cannot find module');
      }),
    ).toBe(false);
    expect(await install('/app', async () => ({}))).toBe(false);
    expect(await install('/app', async () => ({ BaseSequencer: { prototype: {} } }))).toBe(false);
  });
});

describe('checkOrder', () => {
  /** A made-up app listing Vitest under `key`, with `code` as its `vitest/node`. */
  const app = (key: string, code?: string, version = '5.0.4') => {
    const root = mkdtempSync(path.join(tmpdir(), 'check-'));
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ [key]: { vitest: '5.0.0' } }));
    if (code === undefined) return root;
    const vitest = path.join(root, 'node_modules', 'vitest');
    mkdirSync(vitest, { recursive: true });
    writeFileSync(
      path.join(vitest, 'package.json'),
      JSON.stringify({ version, type: 'module', exports: { './node': './node.js' } }),
    );
    writeFileSync(path.join(vitest, 'node.js'), code);
    return root;
  };
  const sequencer = 'export class BaseSequencer { async sort(f) { return f; } }';

  it("sets the order on the app's own Vitest, however it lists it", async () => {
    expect(await checkOrder(app('dependencies', sequencer))).toBe('set');
    expect(await checkOrder(app('devDependencies', sequencer))).toBe('set');
  });

  it('fails a Vitest too old to give times, comparing versions as numbers', async () => {
    await expect(checkOrder(app('devDependencies', sequencer, '5.0.3'))).rejects.toThrow(
      "the app's Vitest 5.0.3 can't be reordered: it needs 5.0.4 or newer",
    );
    expect(await checkOrder(app('devDependencies', sequencer, '5.0.10'))).toBe('set');
  });

  it('fails a Vitest it cannot reorder, and skips an app without one', async () => {
    await expect(checkOrder(app('devDependencies'))).rejects.toThrow(
      "the app's Vitest has no BaseSequencer to reorder",
    );
    expect(await checkOrder(app('peerDependencies'))).toBe('skipped: no Vitest');
    expect(await checkOrder(mkdtempSync(path.join(tmpdir(), 'bare-')))).toBe('skipped: no Vitest');
  });
});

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

describe('inStrykerWorker', () => {
  const env = { STRYKER_MUTATOR_WORKER: '0' };

  it("is true only in Stryker's own worker process", () => {
    expect(inStrykerWorker('/x/child-proxy/child-process-proxy-worker.js', env)).toBe(true);
    expect(inStrykerWorker('/x/child-proxy/child-process-proxy-worker.js', {})).toBe(false);
    expect(inStrykerWorker('/x/some-test-child.js', env)).toBe(false);
    expect(inStrykerWorker(undefined, env)).toBe(false);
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
