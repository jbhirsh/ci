import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importOnly } from '../lib/test-script.ts';
import { testFolder } from '../review/testApp.ts';
import { autofixSettings, DEFAULT_CANNOT_RUN, DEFAULT_CHECKS } from './settings.ts';

const app = (autofix: unknown) => testFolder({ '.github/ci.json': JSON.stringify({ autofix }) });

describe('autofixSettings', () => {
  it('defaults when the app has no key', () => {
    expect(autofixSettings({ root: testFolder({}) })).toEqual({
      ciFixChecks: DEFAULT_CHECKS,
      reviewFixChecks: DEFAULT_CHECKS,
      cannotRun: DEFAULT_CANNOT_RUN,
      exempt: {},
      advisor: null,
    });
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

  it('runs no command line when imported', async () => {
    // With no GITHUB_OUTPUT (the tests' own), setOutput would print its line.
    const write = vi.spyOn(process.stdout, 'write');
    expect(await importOnly(script)).toBe(undefined);
    expect(write).not.toHaveBeenCalledWith(expect.stringContaining('advisor='));
  });
});
