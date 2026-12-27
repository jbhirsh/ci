// What `generate` hands the crawl and each replay. The crawl is stood in for, so this needs no page.

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { crawl, replay } from './crawl.ts';
import type { Offered, Seams } from './crawl.ts';
import { generate } from './generate.ts';
import { SIDE } from './record.ts';

vi.mock('./crawl.ts', async (original) => ({
  ...(await original<typeof import('./crawl.ts')>()),
  crawl: vi.fn(),
  replay: vi.fn(),
}));

const key = (name: string, saved?: true): Offered => ({
  key: name,
  route: '/',
  path: name === '/' ? '/' : '/list',
  open: [],
  steps: [],
  ...(saved === undefined ? {} : { saved }),
});

describe('generate, what it hands the crawl and the replays', () => {
  const blank = () => ({
    mouse: { move: async () => undefined },
    addInitScript: async () => undefined,
    on: () => undefined,
    url: () => 'http://localhost/',
    goto: async () => null,
    evaluate: async () => [],
    waitForFunction: async () => undefined,
    locator: (): never => {
      throw new Error('nothing on the page to click');
    },
  });

  beforeEach(() => {
    vi.mocked(crawl).mockReset();
    vi.mocked(replay).mockReset();
    vi.mocked(crawl).mockResolvedValue({ offered: [key('/'), key('/ › list', true)], skipped: [], capped: [] });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  async function run(
    shoot: (name: string) => Promise<void> = async () => undefined,
    checks?: Parameters<typeof generate>[6],
  ) {
    const events: string[] = [];
    const further = [blank(), blank()];
    const page = blank();
    const base = mkdtempSync(path.join(tmpdir(), 'generate-'));
    let next = 0;
    await generate(
      page,
      'http://localhost',
      {
        themes: ['dark', 'light'],
        prepare: async (_, theme) => void events.push(`prepare:${theme}`),
        ready: async () => void events.push('ready'),
        shoot: (_, name) => shoot(name),
        another: async () => further[next++]!,
        saved: { 'app:names': '[]' },
      },
      0,
      '',
      base,
      checks,
    );
    return { events, page, further, base };
  }

  it('gives the crawl the first theme, the app’s ready and only the further pages', async () => {
    const { events, page, further, base } = await run();
    const [on, , seams] = vi.mocked(crawl).mock.calls[0] as [unknown, string, Seams];
    expect(on).toBe(page);
    expect(seams.more).toHaveLength(2);
    expect(seams.more![0]).toBe(further[0]);
    expect(seams.more![1]).toBe(further[1]);
    events.length = 0;
    await seams.prepare!(page as never);
    await seams.ready!(page as never);
    expect(events).toEqual(['prepare:dark', 'ready']);
    const lines = readFileSync(path.join(base, SIDE, 'shots-0.jsonl'), 'utf8')
      .trim()
      .split('\n');
    expect(lines.map((l) => JSON.parse(l).generated)).toEqual([true, true, true, true]);
  });

  it('replays each key with saved data only where the key needs it, and waits for ready', async () => {
    const { events, page } = await run();
    const calls = vi.mocked(replay).mock.calls;
    expect(calls.map((c) => [c[2], c[5]]).sort()).toEqual([
      ['/', false],
      ['/', false],
      ['/list', true],
      ['/list', true],
    ]);
    events.length = 0;
    await calls[0]![4].ready!(page as never);
    expect(events).toEqual(['ready']);
  });

  it('writes a shot that failed into the offered list, and no line for it', async () => {
    const { base } = await run(async (name) => {
      if (name.includes('list')) throw new Error('boom');
    });
    const side = (file: string) => readFileSync(path.join(base, SIDE, file), 'utf8');
    expect(JSON.parse(side('offered-0.json')).failed).toEqual({ '/ › list': 'boom' });
    const names = side('shots-0.jsonl')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l).name);
    expect(names).toEqual(['route-home-dark', 'route-home-light']);
  });

  it('runs a check not marked everyTheme on each key’s first theme shot alone', async () => {
    const once: string[] = [];
    await run(undefined, [{ find: async (_, name) => (once.push(name), '') }]);
    expect(once.sort()).toEqual(['route-home-dark', 'route-list-dark']);
  });
});
