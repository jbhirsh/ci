import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { importOnly, runAsScript, stepOutputs } from '../lib/test-script.ts';
import { reviewSettings } from './settings.ts';
import { testApp } from './testApp.ts';

describe('reviewSettings', () => {
  it('defaults to no guide and no skip globs', () => {
    expect(reviewSettings({ root: testApp({}) })).toEqual({
      instructions: null,
      guide: '',
      skip: [],
      advisor: null,
      skipBots: [],
    });
  });
  it('reads the guide the settings name, trimmed', () => {
    const root = testApp({
      '.github/ci.json': JSON.stringify({
        review: { instructions: '.github/claude-review.md', skip: ['src/gql/**'] },
      }),
      '.github/claude-review.md': '\n## Auth\n\nGates.\n\n',
    });
    for (const ref of [undefined, 'origin/main']) {
      expect(reviewSettings({ root, ref })).toEqual({
        instructions: '.github/claude-review.md',
        guide: '## Auth\n\nGates.',
        skip: ['src/gql/**'],
        advisor: null,
        skipBots: [],
      });
    }
  });
  it('fails on a guide that is missing, a bad path or an unknown key', () => {
    const missing = testApp({ '.github/ci.json': '{"review": {"instructions": "x.md"}}' });
    expect(() => reviewSettings({ root: missing })).toThrow("x.md, which the checkout doesn't hold");
    expect(() => reviewSettings({ root: missing, ref: 'origin/main' })).toThrow("x.md, which origin/main doesn't hold");
    for (const instructions of [3, '', '  ']) {
      const bad = testApp({ '.github/ci.json': JSON.stringify({ review: { instructions } }) });
      expect(() => reviewSettings({ root: bad })).toThrow('must be a file path');
    }
    const typo = testApp({ '.github/ci.json': '{"review": {"guide": "x.md"}}' });
    expect(() => reviewSettings({ root: typo })).toThrow('"review.guide" is not a setting');
  });
  it('reads the advisor and the bots to skip, and accepts the ignored "sdk" engine', () => {
    const root = testApp({
      '.github/ci.json': JSON.stringify({
        review: { engine: 'sdk', advisor: 'opus', skipBots: ['dependabot[bot]'] },
      }),
    });
    expect(reviewSettings({ root })).toMatchObject({
      advisor: 'opus',
      skipBots: ['dependabot[bot]'],
    });
    const off = testApp({ '.github/ci.json': '{"review": {"engine": "sdk", "advisor": null}}' });
    expect(reviewSettings({ root: off }).advisor).toBeNull();
  });
  const with_ = (review: unknown) => testApp({ '.github/ci.json': JSON.stringify({ review }) });
  it.each(['action', 'managed', null])('fails on an engine other than "sdk": %s', (engine) => {
    expect(() => reviewSettings({ root: with_({ engine }) })).toThrow(
      '"review.engine" must be "sdk", the only engine, or be left out',
    );
  });
  it.each([{ advisor: '' }, { advisor: 'Opus 5' }, { advisor: 3 }, { advisor: ['opus'] }])(
    'fails on a bad advisor: %j',
    (review) => {
      expect(() => reviewSettings({ root: with_(review) })).toThrow('"review.advisor"');
    },
  );
  it('fails on bad bots', () => {
    expect(() => reviewSettings({ root: with_({ skipBots: 'dependabot[bot]' }) })).toThrow(
      '"review.skipBots" must be a list',
    );
  });
});

describe('the command line', () => {
  // Run in process, so Stryker sees its lines run (lib/test-script.ts).
  const script = path.join(import.meta.dirname, 'settings.ts');
  const run = (root: string, configRef: string) => {
    const out = stepOutputs();
    const env = { PATH: process.env.PATH, APP_ROOT: root, CONFIG_REF: configRef };
    return runAsScript(script, [], { ...env, GITHUB_OUTPUT: out.file }).then((code) => ({
      code,
      outputs: out.read(),
    }));
  };

  it('writes the advisor and the bots, one per line, as read from CONFIG_REF', async () => {
    const committed = { advisor: 'opus', skipBots: ['dependabot[bot]', 'renovate[bot]'] };
    const root = testApp({ '.github/ci.json': JSON.stringify({ review: committed }) });
    // The working tree differs from origin/main, so each run shows which it read.
    writeFileSync(path.join(root, '.github/ci.json'), '{"review": {"skipBots": ["x[bot]"]}}');
    expect(await run(root, 'origin/main')).toEqual({
      code: 0,
      outputs: { advisor: 'opus', skip_bots: 'dependabot[bot]\nrenovate[bot]' },
    });
    expect(await run(root, '')).toEqual({
      code: 0,
      outputs: { advisor: '', skip_bots: 'x[bot]' },
    });
  });

  it('runs no command line when imported', async () => {
    expect(await importOnly(script)).toBe(undefined);
  });
});
