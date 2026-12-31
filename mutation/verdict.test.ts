import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SURVIVED, main, survivorsIn, withoutKnown } from './verdict.ts';
import { RESULTS } from './caught.ts';
import { main as gate } from './gate.ts';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import { SOURCE, mutant } from './test-caught.ts';
import { writeFiles } from './test-repo.ts';
import type { Mutant, Report } from './report.ts';

afterEach(() => vi.restoreAllMocks());

const survivor = (id: string, line: number, more: Partial<Mutant> = {}) =>
  mutant(id, line, { status: 'Survived', killedBy: [], ...more });
const report = (...mutants: Mutant[]): Report => ({ files: { 'src/App.tsx': { source: SOURCE, mutants } } });
const range = (first: number, last: number) => new Map([['src/App.tsx', [[first, last] as [number, number]]]]);

describe('survivorsIn', () => {
  const main = report(survivor('a', 1), survivor('b', 2, { status: 'NoCoverage' }), mutant('c', 3));
  const lines = (...args: Parameters<typeof survivorsIn>) =>
    survivorsIn(...args).map(({ key }) => (JSON.parse(key) as unknown[])[2]);

  it("takes what no test caught on main, at the PR's lines", () => {
    expect(
      lines(
        main,
        range(1, 9),
        '',
        () => '',
        () => [],
      ),
    ).toEqual([1, 2]);
    expect(
      lines(
        main,
        range(1, 9),
        '',
        () => '@@ -1,0 +2,3 @@\n+x\n+y\n+z\n',
        () => [],
      ),
    ).toEqual([1, 5]);
  });

  it('leaves out a line the PR edited, inside a longer mutant too', () => {
    expect(
      lines(
        main,
        range(1, 9),
        '',
        () => '',
        () => [[2, 2]],
      ),
    ).toEqual([1]);
    const long = report(survivor('a', 1, { location: { start: { line: 1 }, end: { line: 3 } } }));
    const at = (first: number, last: number) =>
      lines(
        long,
        range(1, 9),
        '',
        () => '',
        () => [[first, last]],
      );
    expect([at(2, 2), at(3, 5), at(4, 5), at(1, 1)]).toEqual([[], [], [1], []]);
    expect(
      lines(
        main,
        range(1, 9),
        '',
        () => '@@ -1 +1 @@\n-a\n+b\n',
        () => [],
      ),
    ).toEqual([2]);
  });

  it('takes nothing from a file that is new, mutated whole, out of scope, gone or without its source', () => {
    expect(
      lines(
        main,
        range(1, 9),
        '',
        () => '',
        () => null,
      ),
    ).toEqual([]);
    expect(
      lines(
        main,
        new Map([['src/App.tsx', null]]),
        '',
        () => '',
        () => [],
      ),
    ).toEqual([]);
    expect(
      lines(
        main,
        new Map(),
        '',
        () => '',
        () => [],
      ),
    ).toEqual([]);
    expect(
      lines(
        main,
        range(1, 9),
        '',
        () => null,
        () => [],
      ),
    ).toEqual([]);
    expect(
      lines(
        { files: { 'src/App.tsx': { mutants: [survivor('a', 1)] } } },
        range(1, 9),
        '',
        () => '',
        () => [],
      ),
    ).toEqual([]);
    expect(
      lines(
        { files: { 'src/App.tsx': { source: SOURCE } } },
        range(1, 9),
        '',
        () => '',
        () => [],
      ),
    ).toEqual([]);
    expect(
      lines(
        {},
        range(1, 9),
        '',
        () => '',
        () => [],
      ),
    ).toEqual([]);
  });
});

describe('withoutKnown', () => {
  it('drops only what still survives as it did, in that file', () => {
    const [known] = survivorsIn(
      report(survivor('a', 1)),
      range(1, 1),
      '',
      () => '',
      () => [],
    );
    const results: Report = {
      files: {
        '/r/src/App.tsx': { mutants: [survivor('1', 1), survivor('2', 2)] },
        'src/B.tsx': { mutants: [survivor('3', 1)] },
        'src/C.tsx': {},
      },
    };
    const left = withoutKnown(results, [known], '/r');
    expect(left.files?.['/r/src/App.tsx'].mutants?.map((m) => m.id)).toEqual(['2']);
    expect(left.files?.['src/B.tsx'].mutants).toHaveLength(1);
    const caught = report(mutant('1', 1));
    expect(withoutKnown(caught, [known], '').files?.['src/App.tsx'].mutants).toHaveLength(1);
    expect(withoutKnown({}, [known], '')).toEqual({ files: {} });
  });
});

describe('the command line', () => {
  const app = (files: Record<string, unknown>, threshold: number | null = 97) => {
    const root = mkdtempSync(path.join(tmpdir(), 'verdict-'));
    const config = { mutate: ['src/*'], thresholds: { high: 99, break: threshold }, reporters: ['json'] };
    const all = { 'stryker.config.json': config, ...files };
    writeFiles(root, Object.fromEntries(Object.entries(all).map(([name, value]) => [name, JSON.stringify(value)])));
    return root;
  };
  const killed = Array.from({ length: 9 }, (_, i) => mutant(`k${i}`, 3));
  const results = report(survivor('a', 1), ...killed);
  const known = survivorsIn(
    results,
    range(1, 1),
    '',
    () => '',
    () => [],
  );

  it('writes the config without its break threshold, with the size limit', () => {
    const root = app({});
    expect(main(['config', 'reports/x.json'], root)).toBe(0);
    expect(JSON.parse(readFileSync(path.join(root, 'reports/x.json'), 'utf8'))).toEqual({
      mutate: ['src/*'],
      thresholds: { high: 99, break: null },
      plugins: ['@stryker-mutator/*', fileURLToPath(new URL('./limit.ts', import.meta.url))],
      reporters: ['json', 'size-limit'],
    });
  });

  it("adds to the app's own plugins, and to Stryker's default reporters where it names none", () => {
    const root = app({ 'stryker.config.json': { mutate: ['src/*'], plugins: ['mine'] } });
    main(['config', 'reports/x.json'], root);
    expect(JSON.parse(readFileSync(path.join(root, 'reports/x.json'), 'utf8'))).toMatchObject({
      plugins: ['mine', fileURLToPath(new URL('./limit.ts', import.meta.url))],
      reporters: ['clear-text', 'progress', 'html', 'size-limit'],
    });
  });

  it('fails a mutant that main caught, and passes one it missed too', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(main([], app({ [RESULTS]: results }))).toBe(1);
    expect(log).toHaveBeenLastCalledWith('Mutation score 90.00%: under the 97% needed.');
    expect(main([], app({ [RESULTS]: results, [SURVIVED]: known }))).toBe(0);
    expect(log).toHaveBeenLastCalledWith(
      'Mutation score 100.00%: at least the 97% needed.\nLeft out 1 that no test caught on main either.',
    );
    expect(main([], app({ [RESULTS]: results }, 90))).toBe(0);
    const summary = path.join(app({}), 'summary');
    vi.stubEnv('GITHUB_STEP_SUMMARY', summary);
    main([], app({ [RESULTS]: results, [SURVIVED]: known }));
    vi.unstubAllEnvs();
    expect(readFileSync(summary, 'utf8')).toContain('100.00%: at least the 97% needed. Left out 1');
  });

  it('passes with nothing to score or no threshold, and fails without results', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(main([], app({ [RESULTS]: {} }))).toBe(0);
    expect(log).toHaveBeenLastCalledWith('No mutant to score.');
    expect(main([], app({}, null))).toBe(0);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(main([], app({}))).toBe(1);
    expect(error).toHaveBeenCalledWith(`No readable mutation results at ${RESULTS}.`);
  });

  it("leaves main's survivors out of the per-file gate on a PR only", () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const files = {
      '.github/ci.json': { mutation: { perFileThreshold: 95 } },
      'reports/mutation/mutation.json': results,
      [SURVIVED]: known,
    };
    expect(gate([], app(files), { MUTATE_SCOPE: 'src/App.tsx:1-3' })).toBe(0);
    expect(gate([], app(files), {})).toBe(1);
  });

  it('runs as a script, and not when imported', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const script = fileURLToPath(new URL('./verdict.ts', import.meta.url));
    const root = app({ [RESULTS]: results });
    expect(await runAsScript(script, [], { APP_ROOT: root })).toBe(1);
    expect(await runAsScript(script, ['config', 'open.json'], { APP_ROOT: root })).toBe(0);
    expect(await importOnly(script)).toBeUndefined();
  });
});
