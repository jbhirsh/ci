import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Runner } from './run.ts';
import { cli } from './selftest.ts';

const app = mkdtempSync(path.join(tmpdir(), 'app-'));
const gives =
  (line: number, ms = 1, status = 0): Runner =>
  () => ({
    status,
    times: {
      tests: [{ file: '/probe.test.mjs', line, name: 'excused 1', ms }],
      hooks: [{ file: '/probe.test.mjs', line: 0, name: '', ms: 0 }],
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
    expect(said(gives(4))).toEqual({ code: 0, text: 'test-limits: ok' });
    expect(said(gives(3)).text).toContain('unexpected times');
    expect(said(gives(4, 1, 1)).code).toBe(1);
    expect(said(() => ({ status: 0, times: null })).code).toBe(1);
    expect(said(gives(4, 900)).text).toContain('wrong limit');
  });
});
