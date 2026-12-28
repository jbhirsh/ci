import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { scopeFor } from './scope.ts';
import { BASELINE } from './caught.ts';
import { cleanRepos, isolateGit, repo, writeFiles } from './test-repo.ts';

describe('a PR that changes what tests share, in git', () => {
  let restore = () => {};
  beforeAll(() => void (restore = isolateGit()));
  afterAll(() => restore());
  afterEach(cleanRepos);

  const test = "import { rows } from './helpers';\nit('counts', () => expect(rows).toHaveLength(2));\n";
  const source = 'export const two = 2 > 1;\n';

  it('mutates what the tests that load a rewritten helper caught', async () => {
    const app = repo({
      'stryker.config.json': '{"mutate":["src/*.ts"]}',
      'src/a.ts': source,
      'src/__tests__/helpers.ts': 'export const rows = [1, 2];\n',
      'src/__tests__/a2.test.ts': test,
    });
    app.git('checkout', '-q', '-b', 'pr');
    app.commit({ 'src/__tests__/helpers.ts': 'export const rows = [1];\n' });
    const location = { start: { line: 1, column: 1 }, end: { line: 1, column: 5 } };
    writeFiles(app.root, {
      [BASELINE]: JSON.stringify({
        files: {
          'src/a.ts': { source, mutants: [{ id: '1', status: 'Killed', killedBy: ['t'], location }] },
        },
        testFiles: {
          'src/__tests__/a2.test.ts': { source: test, tests: [{ id: 't', location: { start: { line: 2 } } }] },
        },
      }),
    });
    expect(await scopeFor(app.root, 'main')).toMatchObject({ entries: ['src/a.ts:1-1'], reason: 'changed' });
  });
});
