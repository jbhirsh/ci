import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Suite } from '@playwright/test/reporter';
import Progress, { crashLine } from './progress.ts';

// The reporter's own stop would interrupt the test run.
let kill = vi.fn();
beforeEach(() => void (kill = vi.spyOn(process, 'kill').mockReturnValue(true) as typeof kill));
afterEach(() => vi.restoreAllMocks());

const suite = (n: number) => ({ allTests: () => new Array<object>(n).fill({}) }) as unknown as Suite;

describe('Progress', () => {
  it('counts each finished test against the total', () => {
    const lines: string[] = [];
    const reporter = new Progress({ out: (l) => lines.push(l), env: {} });
    reporter.onBegin(undefined, suite(2));
    reporter.onTestEnd({ id: 'a' });
    reporter.onTestEnd({ id: 'a' });
    reporter.onTestEnd({ id: 'b' });
    expect(lines).toEqual(['progress: 1 of 2 tests', 'progress: 1 of 2 tests', 'progress: 2 of 2 tests']);
  });

  it('says nothing for a single test', () => {
    const lines: string[] = [];
    const reporter = new Progress({ out: (l) => lines.push(l), env: {} });
    reporter.onBegin(undefined, suite(1));
    reporter.onTestEnd({ id: 'a' });
    expect(lines).toEqual([]);
  });

  it('writes to stdout by default, beside the other reporters', () => {
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const reporter = new Progress({ env: {} });
    reporter.onBegin(undefined, suite(3));
    reporter.onTestEnd({ id: 'a' });
    expect(write).toHaveBeenCalledWith('progress: 1 of 3 tests\n');
    expect(reporter.printsToStdio()).toBe(false);
    write.mockRestore();
  });
});

/** GitHub's statuses on one commit, newest first, and the reporter's posts to them. */
function github(rows: { description: string; login?: string }[] = [], left?: number) {
  const statuses = rows.map(({ description, login = 'github-actions[bot]' }) => ({
    context: 'Shots',
    description,
    creator: { login },
    target_url: run,
  }));
  const posts: string[] = [];
  const states: string[] = [];
  const calls: string[] = [];
  const fetch = ((url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    if (init.method === 'POST') {
      const body = JSON.parse(init.body as string) as { description: string; state: string; target_url: string };
      expect(body.state).toBe(body.description.includes('crashed') ? 'failure' : 'pending');
      states.push(body.state);
      posts.push(body.description);
      statuses.unshift({
        context: 'Shots',
        description: body.description,
        creator: { login: 'github-actions[bot]' },
        target_url: body.target_url,
      });
    }
    const headers = new Headers(left === undefined ? {} : { 'x-ratelimit-remaining': String(left) });
    return Promise.resolve({ ok: true, headers, json: () => Promise.resolve(statuses) });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, posts, states, calls, statuses };
}

const run = 'https://github.com/o/r/actions/runs/7';
const rows = (counts: string[]) => counts.map((c) => `Screenshots: ${c}`);

const env = {
  GITHUB_SERVER_URL: 'https://github.com',
  GITHUB_RUN_ID: '7',
  ROW_TOKEN: 't',
  ROW_CONTEXT: 'Shots',
  ROW_PART: '2',
  GITHUB_REPOSITORY: 'o/r',
  GITHUB_SHA: 'abc',
};

describe("Progress, the PR's row", () => {
  it('writes its own part beside the others, at most once a minute, then how it ended', async () => {
    const hub = github([{ description: 'Screenshots: P3 finding · P1 4/9' }, { description: 'P1 1/9' }]);
    let time = 0;
    const reporter = new Progress({ out: () => {}, env, fetch: hub.fetch, now: () => time });
    reporter.onBegin(undefined, suite(1));
    reporter.onStdOut('finding routes: 3 so far\n');
    reporter.onStdOut('other output\n');
    time = 30_000;
    reporter.onStdOut('shot 1 of 8 (visual-webkit)\n');
    time = 60_000;
    reporter.onStdOut(Buffer.from('shot 2 of 8\nshot 3 of 8\n'));
    await reporter.onEnd({ status: 'passed' });
    expect(hub.posts).toEqual(
      rows(['P1 4/9 · P2 finding · P3 finding', 'P1 4/9 · P2 3/8 · P3 finding', 'P1 4/9 · P2 done · P3 finding']),
    );
    expect(hub.calls[0]).toBe('GET https://api.github.com/repos/o/r/commits/abc/statuses?per_page=100');
  });

  it("counts tests when there is no crawl, and starts afresh from other text or another account's", async () => {
    const hub = github([{ description: 'P1 9/9', login: 'ci[bot]' }, { description: 'Screenshots: taking them' }]);
    const reporter = new Progress({ out: () => {}, env, fetch: hub.fetch, now: () => 0 });
    reporter.onBegin(undefined, suite(3));
    reporter.onTestEnd({ id: 'a' });
    await reporter.onEnd({ status: 'failed' });
    expect(hub.posts).toEqual(rows(['P2 1/3', 'P2 failed']));
  });

  it('writes the last count back once if another part wrote over it', async () => {
    const hub = github();
    const overwriting = (async (url: string, init: RequestInit) => {
      const answer = await hub.fetch(url, init);
      if (init.method === 'POST' && hub.posts.length === 1) {
        hub.statuses.unshift({
          context: 'Shots',
          description: 'P1 2/9',
          creator: { login: 'github-actions[bot]' },
          target_url: run,
        });
      }
      return answer;
    }) as typeof globalThis.fetch;
    const reporter = new Progress({ env, fetch: overwriting });
    await reporter.onEnd({ status: 'passed' });
    expect(hub.posts).toEqual(rows(['P2 done', 'P1 2/9 · P2 done']));
  });

  it('says once that it could not write, and carries on', async () => {
    const lines: string[] = [];
    const fetch = (() => Promise.resolve({ ok: false, status: 403 })) as unknown as typeof globalThis.fetch;
    const reporter = new Progress({ out: (l) => lines.push(l), env, fetch, now: () => 0 });
    reporter.onStdOut('shot 1 of 2\n');
    await reporter.onEnd({ status: 'passed' });
    expect(lines).toEqual(["progress: couldn't update the PR's row: Error: HTTP 403"]);
  });

  it("leaves the repo's last calls to other jobs, but for how it ended", async () => {
    const hub = github([], 12);
    let time = 0;
    const reporter = new Progress({ out: () => {}, env, fetch: hub.fetch, now: () => time });
    reporter.onStdOut('shot 1 of 9\n');
    await new Promise((resolve) => setTimeout(resolve, 0));
    time = 60_000;
    reporter.onStdOut('shot 2 of 9\n');
    await reporter.onEnd({ status: 'passed' });
    expect(hub.posts).toEqual(rows(['P2 1/9', 'P2 done']));
  });

  it("starts afresh under an earlier run's counts, as after a reset the CI app posted", async () => {
    const hub = github([{ description: 'P1 done · P3 done' }]);
    Object.assign(hub.statuses[0] as object, { target_url: 'https://github.com/o/r/actions/runs/6' });
    hub.statuses.unshift({
      context: 'Shots',
      description: 'Screenshots: taking them',
      creator: { login: 'ci[bot]' },
      target_url: run,
    });
    await new Progress({ env, fetch: hub.fetch }).onEnd({ status: 'passed' });
    expect(hub.posts).toEqual(rows(['P2 done']));
  });

  it('writes nothing without a token, as on main and in a mockup', async () => {
    const hub = github();
    const reporter = new Progress({ env: { ...env, ROW_TOKEN: '' }, fetch: hub.fetch });
    reporter.onBegin(undefined, suite(2));
    reporter.onStdOut('shot 1 of 2\n');
    await reporter.onEnd({ status: 'passed' });
    expect(hub.calls).toEqual([]);
  });
});

describe('Progress, what it reads and sends', () => {
  it("takes only a line's own start as the crawl's count, however big", async () => {
    const hub = github([], 300);
    let time = 0;
    const reporter = new Progress({ out: () => {}, env, fetch: hub.fetch, now: () => time });
    reporter.onStdOut('the last shot 1 of 9\n');
    reporter.onStdOut('shot 12 of 140\n');
    await new Promise((resolve) => setTimeout(resolve, 0));
    // With exactly the spare left, it still posts. A test's end doesn't replace the crawl's count.
    time = 60_000;
    reporter.onStdOut('shot 13 of 140\n');
    reporter.onBegin(undefined, suite(2));
    time = 120_000;
    reporter.onTestEnd({ id: 'a' });
    await reporter.onEnd({ status: 'passed' });
    expect(hub.posts).toEqual(rows(['P2 12/140', 'P2 13/140', 'P2 done']));
  });

  it('says it could not write when only the last count fails', async () => {
    const lines: string[] = [];
    const fetch = (() => Promise.resolve({ ok: false, status: 403 })) as unknown as typeof globalThis.fetch;
    await new Progress({ out: (l) => lines.push(l), env, fetch }).onEnd({ status: 'passed' });
    expect(lines).toHaveLength(1);
  });

  it("signs its calls, and reads only the row's own status, whoever set the others", async () => {
    const statuses = [
      { context: 'Other', description: 'P1 1/2', creator: { login: 'github-actions[bot]' }, target_url: run },
      { context: 'Shots', description: 'P3 1/2', creator: null, target_url: run },
      { context: 'Shots', description: 'P4 1/2', creator: { login: 'github-actions[bot]' }, target_url: run },
    ];
    const posts: string[] = [];
    const headers: unknown[] = [];
    const fetch = ((_url: string, init: RequestInit) => {
      headers.push(init.headers);
      if (init.method === 'POST') {
        const { description } = JSON.parse(init.body as string) as { description: string };
        posts.push(description);
        statuses.unshift({ context: 'Shots', description, creator: { login: 'github-actions[bot]' }, target_url: run });
      }
      return Promise.resolve({ ok: true, headers: new Headers(), json: () => Promise.resolve(statuses) });
    }) as unknown as typeof globalThis.fetch;
    await new Progress({ env, fetch }).onEnd({ status: 'passed' });
    expect(posts).toEqual(rows(['P2 done · P4 1/2']));
    expect(headers[0]).toEqual({ authorization: 'Bearer t', accept: 'application/vnd.github+json' });
  });
});

describe('crashLine', () => {
  it("names the screen and the error's first line, and no page or browser that went", () => {
    expect(crashLine('home-dark', new Error('missing value\n    at inkBox'))).toBe(
      'screenshot check crashed: home-dark: missing value',
    );
    expect(crashLine('a', 'x'.repeat(301))).toBe(`screenshot check crashed: a: ${'x'.repeat(300)}`);
    expect(crashLine('a', new Error('Target page, context or browser has been closed'))).toBe('');
    expect(crashLine('a', new Error('page.evaluate: Target crashed'))).toBe('');
  });
});

describe('Progress, a check that crashed', () => {
  const crash = `shot 3 of 9\n${crashLine('home-dark', new Error('missing value'))}\n`;

  it('stops its own run once, and marks the row red', async () => {
    const hub = github();
    const lines: string[] = [];
    const stop = vi.fn();
    const reporter = new Progress({ out: (l) => lines.push(l), env, fetch: hub.fetch, stop });
    reporter.onStdOut(crash);
    reporter.onStdOut(crash);
    await reporter.onEnd({ status: 'interrupted' });
    expect(stop).toHaveBeenCalledOnce();
    expect(lines).toEqual(['::error::This run is stopping, as a screenshot check crashed: home-dark: missing value']);
    expect(hub.posts).toEqual(rows(['P2 crashed', 'P2 crashed']).slice(0, hub.posts.length));
    expect(new Set(hub.states)).toEqual(new Set(['failure']));
  });

  it('interrupts its own process, as Ctrl-C does', () => {
    new Progress({ out: () => {}, env: {} }).onStdOut(crash);
    expect(kill).toHaveBeenCalledWith(process.pid, 'SIGINT');
  });

  it('writes the row at once, however lately it wrote, and counts no further', async () => {
    const hub = github();
    let time = 0;
    const reporter = new Progress({ out: () => {}, env, fetch: hub.fetch, now: () => time, stop: () => {} });
    reporter.onStdOut('shot 1 of 9\n');
    reporter.onStdOut(crash);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(hub.posts).toEqual(rows(['P2 1/9', 'P2 crashed']));
    time = 60_000;
    reporter.onStdOut('shot 4 of 9\n');
    await reporter.onEnd({ status: 'interrupted' });
    expect(hub.posts.slice(2).every((post) => post === 'Screenshots: P2 crashed')).toBe(true);
  });

  it('stops without a row too, as on main', async () => {
    const stop = vi.fn();
    const hub = github();
    const reporter = new Progress({ out: () => {}, env: {}, fetch: hub.fetch, stop });
    reporter.onStdOut(crash);
    await reporter.onEnd({ status: 'interrupted' });
    expect(stop).toHaveBeenCalledOnce();
    expect(hub.calls).toEqual([]);
  });

  it("stops a job that starts after another's crash, and keeps the row red", async () => {
    const hub = github([{ description: 'Screenshots: P3 crashed' }]);
    const stop = vi.fn();
    const lines: string[] = [];
    const reporter = new Progress({ out: (l) => lines.push(l), env, fetch: hub.fetch, stop });
    reporter.onBegin(undefined, suite(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stop).toHaveBeenCalledOnce();
    expect(lines).toEqual([
      "::error::Stopping: another job's screenshot check crashed. Re-run failed jobs once it's fixed.",
    ]);
    await reporter.onEnd({ status: 'interrupted' });
    expect(hub.posts).toEqual(rows(['P2 stopped · P3 crashed']));
    expect(hub.states).toEqual(['failure']);
  });

  it('stops at its next count after a crash elsewhere', async () => {
    const hub = github();
    const stop = vi.fn();
    const reporter = new Progress({ out: () => {}, env, fetch: hub.fetch, stop, now: () => 0 });
    hub.statuses.unshift({
      context: 'Shots',
      description: 'Screenshots: P3 crashed',
      creator: { login: 'github-actions[bot]' },
      target_url: run,
    });
    reporter.onStdOut('shot 1 of 9\n');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stop).toHaveBeenCalledOnce();
  });

  it('lets a job that already ended finish, and keeps the row red', async () => {
    const hub = github([{ description: 'Screenshots: P3 crashed' }]);
    const stop = vi.fn();
    await new Progress({ env, fetch: hub.fetch, stop }).onEnd({ status: 'passed' });
    expect(stop).not.toHaveBeenCalled();
    expect(hub.states).toEqual(['failure']);
  });

  it("starts a re-run's row afresh", async () => {
    const hub = github([{ description: 'Screenshots: P3 crashed' }]);
    const stop = vi.fn();
    const reporter = new Progress({ env: { ...env, GITHUB_RUN_ATTEMPT: '2' }, fetch: hub.fetch, stop });
    reporter.onBegin(undefined, suite(2));
    await reporter.onEnd({ status: 'passed' });
    expect(stop).not.toHaveBeenCalled();
    expect(hub.posts).toEqual(rows(['P2 done']));
  });
});
