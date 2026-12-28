import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript, stepOutputs } from '../lib/test-script.ts';
import { testApp } from '../review/testApp.ts';
import { autofixSettings, DEFAULT_CANNOT_RUN, DEFAULT_CHECKS } from './settings.ts';

const app = (autofix: unknown) => testApp({ '.github/ci.json': JSON.stringify({ autofix }) });

describe('autofixSettings', () => {
  it('defaults when the app has no key', () => {
    expect(autofixSettings({ root: testApp({}) })).toEqual({
      ciFixChecks: DEFAULT_CHECKS,
      reviewFixChecks: DEFAULT_CHECKS,
      cannotRun: DEFAULT_CANNOT_RUN,
      exempt: {},
      advisor: null,
    });
  });
  it("takes the app's lists, the review checks defaulting to the CI ones", () => {
    const root = app({ ciFixChecks: ['`a`', '`b`'], cannotRun: ['E2E'] });
    expect(autofixSettings({ root, ref: 'origin/main' })).toEqual({
      ciFixChecks: ['`a`', '`b`'],
      reviewFixChecks: ['`a`', '`b`'],
      cannotRun: ['E2E'],
      exempt: {},
      advisor: null,
    });
    const both = app({ ciFixChecks: ['`a`'], reviewFixChecks: ['`make check`'] });
    expect(autofixSettings({ root: both }).reviewFixChecks).toEqual(['`make check`']);
  });
  it('takes exemptions with their reasons', () => {
    expect(autofixSettings({ root: app({ exempt: { 'PR pictures': 'pictures' } }) }).exempt).toEqual({
      'PR pictures': 'pictures',
    });
  });
  it.each([
    { exempt: ['PR pictures'] },
    { exempt: { 'PR pictures': ' ' } },
    { exempt: null },
    // A string's characters are strings too, and a number has no values:
    // each is refused by its type.
    { exempt: 'pictures' },
    { exempt: 3 },
    // Every reason, not only one, and each a string.
    { exempt: { 'PR pictures': 'pictures', Docs: '' } },
    { exempt: { 'PR pictures': 3 } },
  ])('refuses exemptions without their reasons: %j', ({ exempt }) => {
    expect(() => autofixSettings({ root: app({ exempt }) })).toThrow('"autofix.exempt" must map');
  });
  it('refuses a bad list or an unknown key', () => {
    expect(() => autofixSettings({ root: app({ ciFixChecks: 'npm test' }) })).toThrow(
      '"autofix.ciFixChecks" must be a list',
    );
    expect(() => autofixSettings({ root: app({ checks: [] }) })).toThrow('"autofix.checks" is not a setting');
  });
  it('reads the advisor, accepts the ignored "sdk" engine, and refuses bad ones', () => {
    expect(autofixSettings({ root: app({ engine: 'sdk', advisor: 'opus' }) })).toMatchObject({
      advisor: 'opus',
    });
    for (const engine of ['action', 'claude']) {
      expect(() => autofixSettings({ root: app({ engine }) })).toThrow('"autofix.engine"');
    }
    expect(() => autofixSettings({ root: app({ advisor: 'Opus!' }) })).toThrow('"autofix.advisor"');
  });
});

describe('the command line', () => {
  // Run in process, so Stryker sees its lines run (lib/test-script.ts).
  const script = path.join(import.meta.dirname, 'settings.ts');
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const run = async (root: string, configRef: string) => {
    const out = stepOutputs();
    const env = { PATH: process.env.PATH, APP_ROOT: root, CONFIG_REF: configRef };
    const code = await runAsScript(script, [], { ...env, GITHUB_OUTPUT: out.file });
    return { code, outputs: out.read() };
  };

  it('writes the advisor as read from CONFIG_REF, or from the checkout without one', async () => {
    const root = app({ advisor: 'opus' });
    // The working tree differs from origin/main, so each run shows which it read.
    writeFileSync(path.join(root, '.github/ci.json'), '{"autofix": {}}');
    expect(await run(root, 'origin/main')).toEqual({ code: 0, outputs: { advisor: 'opus' } });
    expect(await run(root, '')).toEqual({ code: 0, outputs: { advisor: '' } });
  });

  it('runs no command line when imported', async () => {
    // With no GITHUB_OUTPUT (the tests' own), setOutput would print its line.
    const write = vi.spyOn(process.stdout, 'write');
    expect(await importOnly(script)).toBe(undefined);
    expect(write).not.toHaveBeenCalledWith(expect.stringContaining('advisor='));
  });
});
