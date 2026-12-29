import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { stepOutputs } from '../lib/test-script.ts';
import { gitScope, main } from './scope2.ts';
import { cleanRepos, isolateGit, repo } from './test-repo.ts';

describe('against git, on its edges', () => {
  let restore: () => void;
  beforeAll(() => {
    restore = isolateGit();
  });
  afterAll(() => restore());
  afterEach(() => {
    cleanRepos();
    delete process.env.GITHUB_OUTPUT;
    vi.restoreAllMocks();
  });

  const base = {
    'stryker.config.json': '{"mutate":["src/**/*.ts"]}',
    'src/kept.ts': 'export const a = 1;\n',
    'src/gone.ts': 'export const g = 1;\n',
  };

  it('lists the changed files without a blank one, and the touched ones with the removed', () => {
    const app = repo(base);
    app.git('checkout', '-q', '-b', 'pr');
    app.commit({ 'src/kept.ts': 'export const a = 2;\n', 'src/new.ts': 'export const n = 1;\n' }, ['src/gone.ts']);
    const { changed, touched, io } = gitScope(app.root, 'main', null);
    expect(changed).toEqual(['src/kept.ts', 'src/new.ts']);
    expect(touched).toEqual(['src/gone.ts', 'src/kept.ts', 'src/new.ts']);
    expect(io.ranges('src/new.ts')).toBeNull();
    expect(io.ranges('src/kept.ts')).toEqual([[1, 1]]);
  });

  it('writes run=false when nothing is to be mutated', async () => {
    const app = repo(base);
    app.git('checkout', '-q', '-b', 'pr');
    app.commit({ 'README.md': 'x' });
    const out = stepOutputs();
    process.env.GITHUB_OUTPUT = out.file;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await main(['main'], app.root)).toBe(0);
    expect(log).toHaveBeenCalledWith('No mutable lines and nothing in the Stryker setup changed: Stryker is skipped.');
    expect(out.read()).toEqual({ run: 'false', mutate: '', reason: 'none' });
  });
});
