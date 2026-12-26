import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import { cli, problems } from './selftest.ts';

/** A repository holding `files`, tracked. */
function app(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'ui-scope-app-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  execFileSync('git', ['-C', root, 'init', '-q'], { env });
  execFileSync('git', ['-C', root, 'add', '-A'], { env });
  return root;
}

const file = path.resolve(import.meta.dirname, 'selftest.ts');

describe('ui-scope self-test', () => {
  it('passes an app whose screenshot specs are named as the rule expects', () => {
    const root = app({
      'e2e/visual.spec.ts': 'await shoot(page);',
      'e2e/coverage/coverage.spec.ts': 'await expect(page).toHaveScreenshot();',
      'e2e/home.spec.ts': "import { REGISTER } from './visual';",
      'e2e/visual.ts': 'export const shoot = () => {};',
      '.github/workflows/ci.yml': 'uses: jbhirsh/ci/ui-scope@main\n',
    });
    const said: string[] = [];
    expect(cli([root], (line) => said.push(line))).toBe(0);
    expect(said).toEqual(['ui-scope: every screenshot spec and workflow is one the rules know.']);
  });

  it('names a spec that shoots and a workflow that calls a local one', () => {
    const root = app({
      'e2e/home.spec.ts': 'await expect(page).toHaveScreenshot();',
      'e2e/other.spec.ts': 'await shoot (page);',
      'e2e/gone.spec.ts': 'await shoot(page);',
      '.github/workflows/ci.yml': 'jobs:\n  a:\n    uses: ./.github/workflows/b.yml\n',
    });
    // Still tracked, no longer there: nothing to read.
    rmSync(path.join(root, 'e2e/gone.spec.ts'));
    expect(problems(root).map((line) => line.split(' ')[0])).toEqual([
      'e2e/home.spec.ts',
      'e2e/other.spec.ts',
      '.github/workflows/ci.yml',
    ]);
    const log = vi.fn();
    expect(cli([root], log)).toBe(1);
    expect(log).toHaveBeenCalledTimes(3);
  });

  it('names a spec that shoots through a helper it imports', () => {
    const root = app({
      'e2e/snap.ts': 'export async function snap(page) {\n  await expect(page).toHaveScreenshot();\n}\n',
      'e2e/home.spec.ts': "import { snap } from './snap';\nawait snap(page);\n",
    });
    expect(problems(root).map((line) => line.split(' ')[0])).toEqual(['e2e/home.spec.ts']);
  });

  it('names an imported spec, and a screenshot workflow that visual review does not read', () => {
    const root = app({
      'e2e/visual.ts': "import { STUB } from './phone.spec';",
      'e2e/other.ts': "await import('../e2e/home.spec.ts');",
      '.github/ci.json': '{"visual-review":{"workflow":"visual-shots.yml"}}',
      '.github/workflows/e2e.yml': '        with:\n          screenshots: shots.yml\n',
      '.github/workflows/ok.yml': '          screenshots: visual-shots.yml\n',
    });
    expect(problems(root).map((line) => line.split(' ')[0])).toEqual([
      'e2e/other.ts',
      'e2e/visual.ts',
      '.github/workflows/e2e.yml',
    ]);
  });

  it('fails, saying why, where there is no repository', () => {
    const said: string[] = [];
    expect(cli([mkdtempSync(path.join(tmpdir(), 'ui-scope-none-'))], (line) => said.push(line))).toBe(1);
    expect(said[0]).toMatch(/^ui-scope self-test failed: /);
  });

  it('runs as a script, and nothing when only imported', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await importOnly(file)).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
    expect(await runAsScript(file, [app({ 'a.txt': 'x' })], {})).toBe(0);
    log.mockRestore();
  });
});
