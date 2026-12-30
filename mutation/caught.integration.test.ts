import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BASELINE, EXPECTED, movedLine } from './caught.ts';
import { gitScope, main as scope, scopeFor } from './scope.ts';
import { cleanRepos, isolateGit, repo, writeFiles } from './test-repo.ts';
import { parts } from '../lib/test-parts.ts';
import { stepOutputs } from '../lib/test-script.ts';
import { SOURCE, baseline } from './test-caught.ts';
// Loads Prettier and its plugins for TypeScript, so no one test waits for them.
import 'prettier';
import 'prettier/plugins/estree';
import 'prettier/plugins/typescript';

let restore = () => {};
beforeAll(() => void (restore = isolateGit()));
afterAll(() => restore());
afterEach(() => {
  cleanRepos();
  vi.restoreAllMocks();
  delete process.env.GITHUB_OUTPUT;
});

describe('movedLine', () => {
  it.each(parts(4))('keeps every line it keeps in the order they were (part %i)', async () => {
    const lines = fc.array(fc.constantFrom('a', 'b', 'c'), { maxLength: 12 });
    await fc.assert(
      fc.property(lines, lines, (before, after) => {
        const root = mkdtempSync(path.join(tmpdir(), 'diff-'));
        writeFileSync(path.join(root, 'a'), before.map((l) => `${l}\n`).join(''));
        writeFileSync(path.join(root, 'b'), after.map((l) => `${l}\n`).join(''));
        let out = '';
        try {
          execFileSync('git', ['diff', '--no-index', '-U0', 'a', 'b'], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
        } catch (error) {
          out = (error as { stdout: string }).stdout;
        }
        const moved = before.map((text, i) => [text, movedLine(out, i + 1)] as const);
        const kept = moved.filter(([, to]) => to !== null);
        for (const [text, to] of kept) expect(after[to! - 1]).toBe(text);
        expect(kept.map(([, to]) => to)).toEqual(kept.map(([, to]) => to).toSorted((a, b) => a! - b!));
      }),
      { numRuns: 25 },
    );
  });
});

describe('a weakened test named for no source', () => {
  // App.test names App.tsx. Card.test, like most of BoardGames' and sift's, names nothing.
  const files = {
    'stryker.config.json': '{"mutate":["src/**/*.tsx"]}',
    'src/App.tsx': SOURCE,
    'src/__tests__/Card.test.tsx': "it('shows the card', () => expect(a).toBe(true));\n",
  };
  const weaken = () => {
    const app = repo(files);
    app.git('checkout', '-q', '-b', 'pr');
    app.commit({ 'src/__tests__/Card.test.tsx': "it('shows the card', () => {});\n" });
    return app;
  };

  it('mutates nothing without main results', async () => {
    const app = weaken();
    expect(await scopeFor(app.root, 'main')).toEqual({ entries: [], reason: 'none' });
  });

  it('mutates the lines it caught on main, moved as the PR moved them', async () => {
    const app = weaken();
    app.commit({ 'src/App.tsx': `// added\n${SOURCE}` });
    writeFiles(app.root, { [BASELINE]: JSON.stringify(baseline) });
    const out = stepOutputs();
    process.env.GITHUB_OUTPUT = out.file;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await scope(['main'], app.root)).toBe(0);
    // the card test caught lines 1 and 3, which the added comment moved to 2 and 4
    expect(out.read()).toEqual({
      run: 'true',
      mutate: 'src/App.tsx:2-2,src/App.tsx:4-4',
      reason: 'changed',
      retest: 'src/__tests__/Card.test.tsx',
    });
  });
});

describe('what scope.ts says and writes', () => {
  const files = {
    'stryker.config.json': '{"mutate":["src/**/*.tsx"]}',
    'src/App.tsx': SOURCE,
    'src/__tests__/Card.test.tsx': "it('shows the card', () => expect(a).toBe(true));\n",
  };
  const none = "No mutation results from main: a changed test mutates only the source it's named for.";

  it('names what it found on main, or that there was nothing to read', async () => {
    const app = repo(files);
    app.git('checkout', '-q', '-b', 'pr');
    app.commit({ 'src/__tests__/Card.test.tsx': "it('shows the card', () => {});\n" });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await scope(['main'], app.root);
    expect(log).toHaveBeenCalledWith(none);
    log.mockClear();
    writeFiles(app.root, { [BASELINE]: JSON.stringify(baseline) });
    await scope(['main'], app.root);
    expect(log).not.toHaveBeenCalledWith(none);
    expect(log).toHaveBeenCalledWith('The changed tests caught 2 mutants on main: those lines are mutated too.');
    const written = JSON.parse(readFileSync(path.join(app.root, EXPECTED), 'utf8')) as { lines: number[] }[];
    expect(written.map((c) => c.lines)).toEqual([
      [1, 1],
      [3, 3],
    ]);
    expect(gitScope(app.root, 'main', null).io.diff?.('src/none.tsx', 'x')).toBeNull();
  });
});
