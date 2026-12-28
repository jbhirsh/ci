import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { committed } from '../lib/test-programs.ts';
import { runAsScript, stepOutputs } from '../lib/test-script.ts';
import { reviewSettings } from './settings.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

describe('reviewSettings', () => {
  it('reads the guide the settings name, trimmed', () => {
    const root = committed({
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
    const missing = committed({ '.github/ci.json': '{"review": {"instructions": "x.md"}}' });
    expect(() => reviewSettings({ root: missing })).toThrow("x.md, which the checkout doesn't hold");
    expect(() => reviewSettings({ root: missing, ref: 'origin/main' })).toThrow("x.md, which origin/main doesn't hold");
    for (const instructions of [3, '', '  ']) {
      const bad = committed({ '.github/ci.json': JSON.stringify({ review: { instructions } }) });
      expect(() => reviewSettings({ root: bad })).toThrow('must be a file path');
    }
    const typo = committed({ '.github/ci.json': '{"review": {"guide": "x.md"}}' });
    expect(() => reviewSettings({ root: typo })).toThrow('"review.guide" is not a setting');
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
    const onBase = { advisor: 'opus', skipBots: ['dependabot[bot]', 'renovate[bot]'] };
    const root = committed({ '.github/ci.json': JSON.stringify({ review: onBase }) });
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
});
