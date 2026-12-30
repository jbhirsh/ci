// What `generate` hands the crawl and each replay. The crawl is stood in for, so this needs no page.

import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { crawl, replay } from './crawl.ts';
import type { Offered, Seams } from './crawl.ts';
import { generate, sharedOf } from './generate.ts';
import type { Shared } from './generate.ts';
import { SIDE } from './record.ts';
import type { Json } from '../lib/test-json.ts';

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
    mouse: { move: () => Promise.resolve(undefined) },
    addInitScript: () => Promise.resolve(undefined),
    on: () => undefined,
    url: () => 'http://localhost/',
    goto: () => Promise.resolve(null),
    evaluate: () => Promise.resolve([]),
    waitForFunction: () => Promise.resolve(undefined),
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
    shoot: (name: string) => Promise<void> = () => Promise.resolve(undefined),
    checks?: NonNullable<Parameters<typeof generate>[3]>['checks'],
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
        prepare: (_, theme) => Promise.resolve(void events.push(`prepare:${theme}`)),
        ready: () => Promise.resolve(void events.push('ready')),
        shoot: (_, name) => shoot(name),
        another: () => Promise.resolve(further[next++]),
        saved: { 'app:names': '[]' },
      },
      { worker: 0, suffix: '', base, checks },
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
    await seams.prepare!(page);
    await seams.ready!(page);
    expect(events).toEqual(['prepare:dark', 'ready']);
    const lines = readFileSync(path.join(base, SIDE, 'shots-0.jsonl'), 'utf8')
      .trim()
      .split('\n');
    expect(lines.map((l) => (JSON.parse(l) as Json).generated)).toEqual([true, true, true, true]);
  });

  it('replays each key with saved data only where the key needs it, and waits for ready', async () => {
    const { events, page } = await run();
    const calls = vi.mocked(replay).mock.calls;
    expect(calls.map((c) => [c[2], c[3].saved]).sort()).toEqual([
      ['/', false],
      ['/', false],
      ['/list', true],
      ['/list', true],
    ]);
    events.length = 0;
    await calls[0][3].seams.ready!(page);
    expect(events).toEqual(['ready']);
  });

  it('writes a shot that failed into the offered list, and no line for it', async () => {
    const { base } = await run((name) => {
      if (name.includes('list')) return Promise.reject(new Error('boom'));

      return Promise.resolve();
    });
    const side = (file: string) => readFileSync(path.join(base, SIDE, file), 'utf8');
    expect((JSON.parse(side('offered-0.json')) as Json).failed).toEqual({ '/ › list': 'boom' });
    const names = side('shots-0.jsonl')
      .trim()
      .split('\n')
      .map((l) => (JSON.parse(l) as Json).name);
    expect(names).toEqual(['route-home-dark', 'route-home-light']);
  });

  it('runs a check not marked everyTheme on each key’s first theme shot alone', async () => {
    const once: string[] = [];
    await run(undefined, [{ find: (_, name) => Promise.resolve((once.push(name), '')) }]);
    expect(once.sort()).toEqual(['route-home-dark', 'route-list-dark']);
  });
});

describe('one crawl shared by a project’s runs', () => {
  const offered: Offered[] = [
    { key: '/', route: '/', path: '/', open: [], steps: [] },
    {
      key: '/ › dialog:Add',
      route: '/',
      path: '/',
      open: [{ role: 'dialog', name: 'Add' }],
      steps: [{ scope: 'body', nth: 0, name: 'Add' }],
      saved: true,
    },
    { key: '/list', route: '/list', path: '/list', open: [], steps: [] },
  ];
  const crawled = { offered, skipped: ['/: "Delete" (a destructive name)'], capped: ['/list: cut'] };
  type Heard = (r: unknown) => void;
  const answer = (query: string) => ({
    request: () => ({ method: () => 'POST', postData: () => JSON.stringify({ query }) }),
    json: () => Promise.resolve({ data: { query } }),
  });
  const root = () => mkdtempSync(path.join(tmpdir(), 'shared-'));

  beforeEach(() => {
    vi.mocked(crawl).mockReset();
    vi.mocked(replay).mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  /** One run of `generate`. Its crawl and each of its replays are answered a query of their own. */
  async function run(o: { shared?: Shared; suffix?: string; base?: string } = {}) {
    const heard = vi.fn<Heard>();
    const shots: string[] = [];
    const page = {
      mouse: { move: () => Promise.resolve(undefined) },
      addInitScript: () => Promise.resolve(undefined),
      on: (event: string, cb: unknown) => void (event === 'response' && heard.mockImplementation(cb as Heard)),
      url: () => 'http://localhost/',
      goto: () => Promise.resolve(null),
      evaluate: () => Promise.resolve([]),
      waitForFunction: () => Promise.resolve(undefined),
      locator: (): never => {
        throw new Error('nothing on the page to click');
      },
    };
    vi.mocked(crawl).mockImplementation(() => {
      heard(answer('query Crawl { a }'));
      return Promise.resolve(crawled);
    });
    vi.mocked(replay).mockImplementation((_, __, at) =>
      Promise.resolve(heard(answer(`query Shot { at(path: "${at}") }`))),
    );
    const base = o.base ?? root();
    const out = await generate(
      page,
      'http://localhost',
      {
        themes: ['dark', 'light'],
        prepare: () => Promise.resolve(undefined),
        ready: () => Promise.resolve(undefined),
        shoot: (_, name) => Promise.resolve(void shots.push(name)),
      },
      { worker: 0, suffix: o.suffix ?? '-desktop-linux.png', base, checks: [], shared: o.shared },
    );
    const side = (file: string) => JSON.parse(readFileSync(path.join(base, SIDE, file), 'utf8')) as Json;
    return { ...out, base, shots, side };
  }

  it('shoots from a search what a run that crawls for itself shoots, and writes the same side files', async () => {
    const alone = await run();
    const file = path.join(root(), 'left', 'found.json');
    const search = await run({ shared: { search: file } });
    expect(search.shots).toEqual([]);
    expect(search.offered).toEqual(offered);
    expect(existsSync(path.join(search.base, SIDE))).toBe(false);
    await search.retrace({ outputPath: () => '', attachments: [] });
    // A second search writes into the folder the first made.
    await run({ shared: { search: file } });

    vi.mocked(crawl).mockClear();
    const found = await run({ shared: { found: file } });
    expect(crawl).not.toHaveBeenCalled();
    expect(found.shots).toEqual(alone.shots);
    expect(found.side('offered-0.json')).toEqual(alone.side('offered-0.json'));
    expect(found.side('answers-0.json')).toEqual(alone.side('answers-0.json'));
    const { answers } = found.side('answers-0.json') as unknown as { answers: { query: string }[] };
    expect(answers.map((a) => a.query)).toContain('query Crawl { a }');
  });

  it('fails, shooting nothing, on a search that is missing, another project’s or not whole', async () => {
    const dir = root();
    const file = path.join(dir, 'found.json');
    await expect(run({ shared: { found: file } })).rejects.toThrow('no search to shoot from');
    const whole = { project: '-desktop-linux.png', ...crawled, answers: [] };
    const bad: [unknown, string][] = [
      [null, 'is for'],
      [{ ...whole, project: '-phone-linux.png' }, "is for '-phone-linux.png'"],
      [{ ...whole, offered: [] }, 'not whole'],
      [{ ...whole, offered: undefined }, 'not whole'],
      [{ ...whole, skipped: undefined }, 'not whole'],
      [{ ...whole, capped: undefined }, 'not whole'],
      [{ ...whole, answers: undefined }, 'not whole'],
    ];
    for (const [left, why] of bad) {
      writeFileSync(file, JSON.stringify(left));
      await expect(run({ shared: { found: file }, base: dir })).rejects.toThrow(why);
    }
    expect(existsSync(path.join(dir, SIDE))).toBe(false);
  });

  it('reads which of the two a run is from the environment', () => {
    expect(sharedOf({})).toBeUndefined();
    expect(sharedOf({ VISUAL_CRAWL_SEARCH: '', VISUAL_CRAWL_FOUND: '' })).toBeUndefined();
    expect(sharedOf({ VISUAL_CRAWL_SEARCH: 'a' })).toEqual({ search: 'a' });
    expect(sharedOf({ VISUAL_CRAWL_FOUND: 'b' })).toEqual({ found: 'b' });
    expect(() => sharedOf({ VISUAL_CRAWL_SEARCH: 'a', VISUAL_CRAWL_FOUND: 'b' })).toThrow('not both');
  });
});
