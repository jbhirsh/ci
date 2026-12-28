import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MIN_GH, MIN_GH_ISSUE, checkGh, ghVersion, main } from './gh.ts';
import { importOnly } from './test-script.ts';

describe('ghVersion', () => {
  it("reads gh's first line", () => {
    expect(ghVersion('gh version 2.89.0 (2026-03-26)\nhttps://…')).toEqual([2, 89, 0]);
    expect(ghVersion('not gh')).toBe(null);
  });

  it('reads each number whole, however many digits it has', () => {
    expect(ghVersion('gh version 12.104.13 (2030-01-01)')).toEqual([12, 104, 13]);
  });
});

describe('checkGh', () => {
  const at = (v: string) => () => `gh version ${v} (2026-09-01)\n`;

  it.each(['2.99.0', '2.99.1', '2.103.2', '3.0.0'])('passes %s', (v) => {
    expect(() => checkGh(at(v))).not.toThrow();
  });

  it.each([
    ['2.89.0', 'yours is 2.89.0'],
    ['2.98.9', 'yours is 2.98.9'],
    ['1.200.0', 'yours is 1.200.0'],
  ])('refuses %s, saying what to install', (v, shows) => {
    expect(() => checkGh(at(v))).toThrow(
      `install gh ≥ 2.99, which can attach files to a PR (\`gh --version\` shows yours; ${shows})`,
    );
  });

  it('refuses a missing gh', () => {
    expect(() =>
      checkGh(() => {
        throw new Error('spawn gh ENOENT');
      }),
    ).toThrow('none found');
    expect(() => checkGh(() => '')).toThrow('none found');
  });

  it.each([
    ['2.99.0', true],
    ['2.98.9', false],
    ['2.98.99', false],
    ['1.99.0', false],
    ['3.0.0', true],
    ['2.100.0', true],
    ['2.99.1', true],
  ])('weighs %s against 2.99.0 a part at a time (%s)', (v, ok) => {
    if (ok) expect(() => checkGh(at(v))).not.toThrow();
    else expect(() => checkGh(at(v))).toThrow('install gh');
  });

  it('names 2.99.0, the release that added --attach', () => {
    expect(MIN_GH).toBe('2.99.0');
  });
});

describe('checkGh, for an issue', () => {
  const at = (v: string) => () => `gh version ${v} (2026-11-01)\n`;
  const lists = () => 'Flags:\n  -a, --attach file   Attach a file\n  -b, --body string\n';

  it('passes 2.104.0 or newer whose gh issue edit lists --attach', () => {
    expect(() => checkGh(at('2.104.0'), { issue: true, help: lists })).not.toThrow();
    expect(() => checkGh(at('2.110.3'), { issue: true, help: lists })).not.toThrow();
  });

  it('finds --attach at the very start of the help too', () => {
    expect(() => checkGh(at('2.104.0'), { issue: true, help: () => '--attach file\n' })).not.toThrow();
  });

  it('refuses an older gh, and one whose gh issue edit has no --attach', () => {
    expect(() => checkGh(at('2.103.9'), { issue: true, help: lists })).toThrow(
      'install gh ≥ 2.104, which can attach files to an issue (`gh --version` shows yours; yours is 2.103.9)',
    );
    expect(() => checkGh(at('2.105.0'), { issue: true, help: () => 'Flags:\n  --add-label name\n' })).toThrow(
      'install gh ≥ 2.104, which can attach files to an issue (yours, 2.105.0, has no',
    );
    // A PR's check stays at 2.99, and never asks the issue's help.
    expect(() =>
      checkGh(at('2.99.0'), {
        help: () => {
          throw new Error('not asked');
        },
      }),
    ).not.toThrow();
  });

  it("names 2.104.0, the gh ci#144's V10 found it on", () => {
    expect(MIN_GH_ISSUE).toBe('2.104.0');
  });
});

describe('main, the command line', () => {
  const at = (v: string) => () => `gh version ${v} (2026-09-01)\n`;

  it('exits 0 for a gh that can attach, and 1 saying what to install', () => {
    const errors: string[] = [];
    const error = (line: string) => errors.push(line);
    expect(main(['check'], { version: at('2.99.0'), error })).toBe(0);
    expect(main(['check'], { version: at('2.89.0'), error })).toBe(1);
    expect(errors).toEqual([
      'install gh ≥ 2.99, which can attach files to a PR (`gh --version` shows yours; yours is 2.89.0)',
    ]);
  });

  it('says how to call it', () => {
    const errors: string[] = [];
    expect(main([], { error: (l) => errors.push(l) })).toBe(2);
    expect(main(['check', 'x'], { error: (l) => errors.push(l) })).toBe(2);
    expect(main(['x'], { error: (l) => errors.push(l) })).toBe(2);
    expect(main(['check', '--issue', 'x'], { error: (l) => errors.push(l) })).toBe(2);
    expect(errors).toEqual(Array(4).fill('usage: node lib/gh.ts check [--issue]'));
  });

  it('checks for an issue with --issue', () => {
    const errors: string[] = [];
    const error = (line: string) => errors.push(line);
    const help = () => '  --attach file\n';
    expect(main(['check', '--issue'], { version: at('2.104.0'), help, error })).toBe(0);
    expect(main(['check', '--issue'], { version: at('2.99.0'), help, error })).toBe(1);
    expect(errors[0]).toContain('which can attach files to an issue');
  });
});

describe('gh.ts, imported', () => {
  // gh.integration.test.ts runs it as a script, in a child process and in this one.
  const script = path.join(import.meta.dirname, 'gh.ts');
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs no command line when imported', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await importOnly(script)).toBe(undefined);
    expect(error).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });
});
