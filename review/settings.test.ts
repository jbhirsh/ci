import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { importOnly } from '../lib/test-script.ts';
import { reviewSettings } from './settings.ts';
import { testFolder } from './testApp.ts';

describe('reviewSettings', () => {
  it('defaults to no guide and no skip globs', () => {
    expect(reviewSettings({ root: testFolder({}) })).toEqual({
      instructions: null,
      guide: '',
      skip: [],
      advisor: null,
      skipBots: [],
    });
  });
  it('reads the advisor and the bots to skip, and accepts the ignored "sdk" engine', () => {
    const root = testFolder({
      '.github/ci.json': JSON.stringify({
        review: { engine: 'sdk', advisor: 'opus', skipBots: ['dependabot[bot]'] },
      }),
    });
    expect(reviewSettings({ root })).toMatchObject({
      advisor: 'opus',
      skipBots: ['dependabot[bot]'],
    });
    const off = testFolder({ '.github/ci.json': '{"review": {"engine": "sdk", "advisor": null}}' });
    expect(reviewSettings({ root: off }).advisor).toBeNull();
  });
  const with_ = (review: unknown) => testFolder({ '.github/ci.json': JSON.stringify({ review }) });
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

  it('runs no command line when imported', async () => {
    expect(await importOnly(script)).toBe(undefined);
  });
});
