import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Runner } from './run.ts';
import { cli } from './selftest.ts';

const app = mkdtempSync(path.join(tmpdir(), 'app-'));
const gives =
  (line: number, ms = 1, status = 0, starts = [{ file: '/probe.test.mjs', program: 'node' }]): Runner =>
  () => ({
    status,
    times: {
      tests: [{ file: '/probe.test.mjs', line, name: 'excused 1', ms }],
      hooks: [{ file: '/probe.test.mjs', line: 0, name: '', ms: 0 }],
      starts,
    },
  });
const said = (run?: Runner) => {
  const log = vi.fn();
  return { code: cli([app], log, run), text: log.mock.calls.flat().join('\n') };
};

describe('cli', () => {
  it('has nothing to check without Vitest', () => {
    expect(said().text).toContain('no Vitest here');
  });

  it('passes a Vitest that gives lines and hooks, and fails one that doesn’t', () => {
    mkdirSync(path.join(app, 'node_modules/vitest'), { recursive: true });
    expect(said(gives(5))).toEqual({ code: 0, text: 'test-limits: ok' });
    expect(said(gives(4)).text).toContain('unexpected times');
    expect(said(gives(5, 1, 1)).code).toBe(1);
    expect(said(() => ({ status: 0, times: null })).code).toBe(1);
    expect(said(gives(5, 900)).text).toContain('wrong limit');
    expect(said(gives(5, 1, 0, [])).text).toContain('went unseen');
  });

  it('runs Vitest on a probe of its own, wants its one hook, and leaves no directory', () => {
    mkdirSync(path.join(app, 'node_modules/vitest'), { recursive: true });
    let probe: string[] = [];
    const run = vi.fn<Runner>((command, cwd) => {
      const dir = path.join(cwd!, command[4]);
      probe = ['probe.test.mjs', 'vitest.config.mjs'].map((f) => readFileSync(path.join(dir, f), 'utf8'));
      return { status: 0, times: { tests: [], hooks: [] } };
    });
    expect(said(run).code).toBe(1);
    const [command, cwd] = run.mock.calls[0];
    expect(command.slice(0, 4)).toEqual(['npx', 'vitest', 'run', '--root']);
    expect(command[4]).toMatch(/^test-limits-/);
    expect(cwd).toBe(app);
    expect(probe[0]).toContain("// slow-test: a probe\nit.each([1])('excused %s'");
    expect(probe[1]).toContain("include: ['*.test.mjs']");
    expect(readdirSync(app)).toEqual(['node_modules']);
    const { times } = gives(5)([]);
    expect(said(() => ({ status: 0, times: { ...times!, hooks: [] } })).text).toContain('unexpected times');
  });
});
