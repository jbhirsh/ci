import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { importOnly, runAsScript, stepOutputs } from '../lib/test-script.ts';
import { fakeFetch } from './fakeFetch.ts';
import { allByBots, main } from './skip.ts';

const dependabot = { author: { login: 'dependabot[bot]' } };
const claude = { author: { login: 'claude[bot]' } };

describe('allByBots', () => {
  it('is true only when every commit is one of the bots', () => {
    expect(allByBots([dependabot, dependabot], ['dependabot[bot]'])).toBe(true);
    expect(allByBots([dependabot, claude], ['dependabot[bot]'])).toBe(false);
    expect(allByBots([dependabot], ['Dependabot[bot]'])).toBe(true);
  });
  it("falls back to the committer, and counts a commit with neither as a person's", () => {
    expect(
      allByBots([{ author: null, committer: { login: 'dependabot[bot]' } }], ['dependabot[bot]']),
    ).toBe(true);
    expect(allByBots([{ author: null, committer: null }], ['dependabot[bot]'])).toBe(false);
    expect(allByBots([null, 'x'], ['dependabot[bot]'])).toBe(false);
  });
  it('is false with no bots or no commits', () => {
    expect(allByBots([dependabot], [])).toBe(false);
    expect(allByBots([], ['dependabot[bot]'])).toBe(false);
  });
});

describe('main', () => {
  const env = { REPO: 'o/r', PR: '5', GH_TOKEN: 't' };
  const commits = 'GET https://api.github.com/repos/o/r/pulls/5/commits?per_page=100';
  const pull = 'GET https://api.github.com/repos/o/r/pulls/5';

  it("skips a bot's own PR when every commit is a bot's", async () => {
    const fetchImpl = fakeFetch({
      [pull]: [200, { user: { login: 'dependabot[bot]' } }],
      [commits]: [200, [dependabot]],
    });
    expect(await main({ ...env, BOTS: 'dependabot[bot]\n' }, fetchImpl)).toBe(true);
  });
  it("reviews a person's PR whose commits claim to be a bot's", async () => {
    const fetchImpl = fakeFetch({
      [pull]: [200, { user: { login: 'mallory' } }],
      [commits]: [200, [dependabot]],
    });
    expect(await main({ ...env, BOTS: 'dependabot[bot]' }, fetchImpl)).toBe(false);
  });
  it('asks GitHub nothing with no bots, and needs the PR', async () => {
    expect(await main({ ...env, BOTS: '' }, fakeFetch({}))).toBe(false);
    await expect(main({ BOTS: 'x' }, fakeFetch({}))).rejects.toThrow('REPO and PR must be set');
  });
});

describe("main, on what a PR's data may lack or pad", () => {
  const env = { REPO: 'o/r', PR: '5', GH_TOKEN: 't' };
  const commits = 'GET https://api.github.com/repos/o/r/pulls/5/commits?per_page=100';
  const pull = 'GET https://api.github.com/repos/o/r/pulls/5';

  it('reads the bots one a line, each trimmed', async () => {
    const fetchImpl = fakeFetch({
      [pull]: [200, { user: { login: 'dependabot[bot]' } }],
      [commits]: [200, [dependabot]],
    });
    expect(await main({ ...env, BOTS: '  \n  dependabot[bot]  \n\n' }, fetchImpl)).toBe(true);
  });

  it('needs both the repository and the PR', async () => {
    await expect(main({ BOTS: 'x', REPO: 'o/r' }, fakeFetch({}))).rejects.toThrow(
      'REPO and PR must be set',
    );
    await expect(main({ BOTS: 'x', PR: '5' }, fakeFetch({}))).rejects.toThrow(
      'REPO and PR must be set',
    );
  });

  it('reviews a PR whose author is gone or has no login', async () => {
    for (const body of [{ user: null }, {}, { user: {} }, { user: { login: 7 } }]) {
      const fetchImpl = fakeFetch({ [pull]: [200, body], [commits]: [200, [dependabot]] });
      expect(await main({ ...env, BOTS: 'dependabot[bot]' }, fetchImpl)).toBe(false);
    }
  });
});

describe('skip.ts, run in this process', () => {
  it('says "false" as the skip output when no bot is named, asking GitHub nothing', async () => {
    const out = stepOutputs();
    const script = fileURLToPath(new URL('./skip.ts', import.meta.url));
    expect(await runAsScript(script, [], { BOTS: '', GITHUB_OUTPUT: out.file })).toBe(0);
    expect(out.read()).toEqual({ skip: 'false' });
  });
});

describe('importing review/skip.ts', () => {
  it('decides nothing and sets no output', async () => {
    const out = stepOutputs();
    const saved = process.env.GITHUB_OUTPUT;
    process.env.GITHUB_OUTPUT = out.file;
    try {
      await importOnly(fileURLToPath(new URL('./skip.ts', import.meta.url)));
      expect(out.read()).toEqual({});
    } finally {
      if (saved === undefined) delete process.env.GITHUB_OUTPUT;
      else process.env.GITHUB_OUTPUT = saved;
    }
  });
});
