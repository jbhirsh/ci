import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { describeBroken, generate, keepingMotion, recordAnswers, registerOnce, inSlice, sliceOf } from './generate.ts';
import type { Response } from './generate.ts';
import { SIDE } from './record.ts';

/** A page that hands its responses to whoever listens. */
function pageWith() {
  let listener: (r: Response) => void = () => undefined;
  return {
    page: {
      on(_event: 'response', cb: (r: Response) => void) {
        listener = cb;
      },
    },
    emit: (r: Response) => listener(r),
  };
}

const response = (method: string, postData: string | null, body: () => Promise<unknown>): Response => ({
  request: () => ({ method: () => method, postData: () => postData }),
  json: body,
});
const post = (query: unknown, body: () => Promise<unknown>) => response('POST', JSON.stringify({ query }), body);

describe('recordAnswers', () => {
  it('records the query as sent with the data it was answered with', async () => {
    const { page, emit } = pageWith();
    const answers = recordAnswers(page);
    emit(post('query A { a }', async () => ({ data: { a: 1 } })));
    expect(await answers()).toEqual([{ query: 'query A { a }', data: { a: 1 } }]);
  });

  it('waits for an answer that is still coming', async () => {
    const { page, emit } = pageWith();
    const answers = recordAnswers(page);
    emit(post('query A { a }', () => new Promise((done) => setTimeout(() => done({ data: { a: 2 } }), 0))));
    expect(await answers()).toEqual([{ query: 'query A { a }', data: { a: 2 } }]);
  });

  it('skips what is not a GraphQL POST', async () => {
    const { page, emit } = pageWith();
    const answers = recordAnswers(page);
    const body = async () => ({ data: { a: 1 } });
    emit(response('GET', JSON.stringify({ query: 'query { a }' }), body));
    emit(response('POST', null, body));
    emit(response('POST', 'not json', body));
    emit(post(7, body));
    emit(response('POST', JSON.stringify({}), body));
    expect(await answers()).toEqual([]);
  });

  it('skips an answer that cannot be read, and takes a null body as no data', async () => {
    const { page, emit } = pageWith();
    const answers = recordAnswers(page);
    emit(post('query A { a }', async () => Promise.reject(new Error('gone'))));
    emit(post('query B { b }', async () => null));
    expect(await answers()).toEqual([{ query: 'query B { b }', data: undefined }]);
  });

  it('keeps one of each identical answer', async () => {
    const { page, emit } = pageWith();
    const answers = recordAnswers(page);
    for (let i = 0; i < 3; i++) emit(post('query A { a }', async () => ({ data: { a: 1 } })));
    emit(post('query A { a }', async () => ({ data: { a: 2 } })));
    expect(await answers()).toHaveLength(2);
  });
});

describe('registerOnce', () => {
  /** A page that notes what it was given. */
  function scripted() {
    const given: unknown[][] = [];
    const page = {
      addInitScript: (script: unknown, arg?: unknown): Promise<unknown> => {
        given.push([script, arg]);
        return Promise.resolve(given.length);
      },
    };
    registerOnce(page);
    return { page, given };
  }

  it('gives the page a script once, however often it is added, and answers as the first time', async () => {
    const { page, given } = scripted();
    const pin = () => undefined;
    expect(await page.addInitScript(pin)).toBe(1);
    expect(await page.addInitScript(pin)).toBe(1);
    expect(given).toHaveLength(1);
  });

  it('tells one function from another', async () => {
    const { page, given } = scripted();
    await page.addInitScript(() => 'one');
    await page.addInitScript(() => 'two');
    expect(given).toHaveLength(2);
  });

  it('gives it again for another argument or another script, in the order first added', async () => {
    const { page, given } = scripted();
    const set = (theme: string) => theme;
    await page.addInitScript(set, 'dark');
    await page.addInitScript(set, 'light');
    await page.addInitScript(set, 'dark');
    await page.addInitScript({ content: 'a()' });
    await page.addInitScript({ content: 'b()' });
    await page.addInitScript({ content: 'a()' });
    expect(given.map(([script, arg]) => (typeof script === 'function' ? arg : script))).toEqual([
      'dark',
      'light',
      { content: 'a()' },
      { content: 'b()' },
    ]);
  });
});

describe('generate', () => {
  it('registers what prepare adds once, though prepare runs before every load', async () => {
    let registered = 0;
    let prepared = 0;
    const page = {
      // The adapter's own calls carry no script here; the crawl's carry its timer tracking.
      addInitScript: async (script?: unknown) => void (script === undefined && registered++),
      on: () => undefined,
      url: () => 'http://localhost/',
      goto: async () => ({ headers: () => ({ 'content-type': 'text/html' }) }),
      evaluate: async () => [],
      waitForFunction: async () => undefined,
      locator: (): never => {
        throw new Error('nothing on the page to click');
      },
    };
    await generate(
      page,
      'http://localhost',
      {
        themes: ['dark', 'light'],
        prepare: async (p) => {
          prepared++;
          await p.addInitScript();
        },
        ready: async () => undefined,
        shoot: async () => undefined,
      },
      0,
      '',
      mkdtempSync(path.join(tmpdir(), 'generate-')),
    );
    expect(prepared).toBeGreaterThan(1);
    expect(registered).toBe(1);
  });

  it('shoots only its slice of the keys, and lists all the crawl offered', async () => {
    let suffix = '';
    const shoot = async (slice?: { index: number; of: number }) => {
      const base = mkdtempSync(path.join(tmpdir(), 'generate-'));
      const shot: string[] = [];
      let moved = 0;
      const page = {
        mouse: { move: async (x: number, y: number) => void (x === 0 && y === 0 && moved++) },
        addInitScript: async () => undefined,
        on: () => undefined,
        url: () => 'http://localhost/',
        goto: async () => ({ headers: () => ({ 'content-type': 'text/html' }) }),
        evaluate: async () => [],
        waitForFunction: async () => undefined,
        locator: (): never => {
          throw new Error('nothing on the page to click');
        },
      };
      const adapter = {
        themes: ['dark'],
        prepare: async () => undefined,
        ready: async () => undefined,
        shoot: async (_: unknown, name: string) => void shot.push(name),
      };
      const { offered } = await generate(page, 'http://localhost', adapter, 0, suffix, base, [], slice);
      return { offered: offered.length, shot, moved };
    };
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const whole = await shoot();
    expect(whole.shot.length).toBe(whole.offered);
    // The log says the routes found, then each shot out of the slice's exact total.
    expect(log.mock.calls.flat()).toEqual([
      'finding routes: 1 so far',
      ...whole.shot.map((_, i) => `shot ${i + 1} of ${whole.offered}`),
    ]);
    log.mockRestore();
    // A project's name tells two projects' counts apart in one job's log.
    suffix = '-visual-webkit-linux.png';
    const named = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await shoot();
    expect(named.mock.calls.flat()).toContain(`shot 1 of ${whole.offered} (visual-webkit)`);
    named.mockRestore();
    suffix = '';
    // The pointer goes to the corner before each shot of a slice, and is left alone in a whole run.
    expect(whole.moved).toBe(0);
    const halves = [await shoot({ index: 1, of: 2 }), await shoot({ index: 2, of: 2 })];
    expect(halves.map((h) => h.offered)).toEqual([whole.offered, whole.offered]);
    expect(halves.map((h) => h.moved)).toEqual(halves.map((h) => h.shot.length));
    expect(halves.flatMap((h) => h.shot).sort()).toEqual([...whole.shot].sort());
  });
});

describe('generate, over one page or several', () => {
  const run = async (more: boolean, files: (name: string) => string[], suffix = '-visual-linux.png') => {
    const base = mkdtempSync(path.join(tmpdir(), 'generate-'));
    mkdirSync(path.join(base, 'visual-shots'));
    let moved = 0;
    const blank = () => ({
      mouse: { move: async () => void moved++ },
      addInitScript: async () => undefined,
      on: () => undefined,
      url: () => 'http://localhost/',
      goto: async () => ({ headers: () => ({ 'content-type': 'text/html' }) }),
      evaluate: async () => [],
      waitForFunction: async () => undefined,
      locator: (): never => {
        throw new Error('nothing on the page to click');
      },
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await generate(
      blank(),
      'http://localhost',
      {
        themes: ['dark', 'light'],
        prepare: async () => undefined,
        ready: async () => undefined,
        shoot: async (_, name) => {
          for (const file of files(name)) {
            const at = path.join(base, 'visual-shots', file);
            writeFileSync(at, '');
            // Surely newer than the shot's start, whatever the file system's clock rounds to.
            const later = new Date(Date.now() + 60_000);
            utimesSync(at, later, later);
          }
        },
        another: more ? async () => blank() : undefined,
      },
      0,
      suffix,
      base,
    );
    const logged = log.mock.calls.flat();
    log.mockRestore();
    const lines = readFileSync(path.join(base, SIDE, 'shots-0.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { pngs: string[] });
    return { logged, moved, lines };
  };

  it('counts every theme of every key', async () => {
    const { logged } = await run(false, () => []);
    expect(logged).toContain('shot 1 of 2 (visual)');
  });

  it('names the project by what is between the suffix’s ends alone', async () => {
    const { logged } = await run(false, () => [], '-a.png-b-linux.png');
    expect(logged).toContain('shot 1 of 2 (a.png-b)');
  });

  it('keeps a lone page’s new picture, whatever its name', async () => {
    const { lines, moved } = await run(false, () => ['other.png']);
    expect(lines[0].pngs).toEqual([path.join('visual-shots', 'other.png')]);
    expect(moved).toBe(0);
  });

  it('keeps only a shot’s own picture beside other pages, each hovering from the corner', async () => {
    const { lines, moved } = await run(true, (name) => [`${name}-visual-linux.png`, `stray-${name}.png`]);
    expect(lines.map((l) => l.pngs.length)).toEqual([1, 1]);
    expect(lines.every((l) => !l.pngs[0].includes('stray'))).toBe(true);
    expect(moved).toBe(2);
  });
});

describe('generate, its checks', () => {
  it('lets each watch every page before its loads, then finds on the first theme under the shot’s name', async () => {
    const watched: unknown[] = [];
    const found: string[] = [];
    const blank = () => ({
      mouse: { move: async () => undefined },
      addInitScript: async () => undefined,
      on: () => undefined,
      url: () => 'http://localhost/',
      goto: async () => ({ headers: () => ({ 'content-type': 'text/html' }) }),
      evaluate: async () => [],
      waitForFunction: async () => undefined,
      locator: (): never => {
        throw new Error('nothing on the page to click');
      },
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { broken } = await generate(
      blank(),
      'http://localhost',
      {
        themes: ['dark', 'light'],
        prepare: async () => undefined,
        ready: async () => undefined,
        shoot: async () => undefined,
        another: async () => blank(),
      },
      0,
      '',
      mkdtempSync(path.join(tmpdir(), 'generate-')),
      [
        {
          watch: (p) => void watched.push(p),
          find: async (_, name) => {
            found.push(name);
            return 'too small';
          },
        },
      ],
    );
    log.mockRestore();
    expect(new Set(watched).size).toBe(3);
    expect(found).toHaveLength(1);
    expect(broken).toEqual({ [found[0]]: 'too small' });
  });

  it('runs a check marked atEnd once, after every other check, on the last theme', async () => {
    const ran: string[] = [];
    const themes = new Map<unknown, string>();
    const blank = () => ({
      mouse: { move: async () => undefined },
      addInitScript: async () => undefined,
      on: () => undefined,
      url: () => 'http://localhost/',
      goto: async () => ({ headers: () => ({ 'content-type': 'text/html' }) }),
      evaluate: async () => [],
      waitForFunction: async () => undefined,
      locator: (): never => {
        throw new Error('nothing on the page to click');
      },
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const check = (label: string, extra: { everyTheme?: boolean; atEnd?: boolean }) => ({
      ...extra,
      find: async (p: unknown) => {
        ran.push(`${label} ${themes.get(p)}`);
        return '';
      },
    });
    await generate(
      blank(),
      'http://localhost',
      {
        themes: ['dark', 'light'],
        prepare: async (p, theme) => void themes.set(p, theme),
        ready: async () => undefined,
        shoot: async () => undefined,
      },
      0,
      '',
      mkdtempSync(path.join(tmpdir(), 'generate-')),
      [check('lint', { atEnd: true }), check('keys', {}), check('axe', { everyTheme: true })],
    );
    log.mockRestore();
    expect(ran).toEqual(['keys dark', 'axe dark', 'axe light', 'lint light']);
  });
});

describe('generate, for an app that describes its owner', () => {
  const run = async (owner: boolean) => {
    const base = mkdtempSync(path.join(tmpdir(), 'generate-'));
    const calls: string[] = [];
    const page = {
      addInitScript: async () => undefined,
      on: () => undefined,
      url: () => 'http://localhost/',
      goto: async () => ({ headers: () => ({ 'content-type': 'text/html' }) }),
      // What her switch shows: a button the visitor lacks.
      evaluate: async (expr: string) =>
        expr.includes('data-crawl')
          ? {
              open: [],
              controls: calls.includes('switch')
                ? [{ name: 'Mine', kind: 'A', sig: 'a', presses: false, mode: false, href: '' }]
                : [],
              headings: [],
              shape: '',
            }
          : [],
      waitForFunction: async () => undefined,
      locator: (): never => {
        throw new Error('nothing on the page to click');
      },
    };
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { offered } = await generate(
      page,
      'http://localhost',
      {
        themes: ['dark'],
        prepare: async () => void calls.splice(0),
        ready: async () => undefined,
        shoot: async () => undefined,
        owner: owner
          ? {
              switch: async (p) => void (p === page && calls.push('switch')),
              settled: async (p) => void (p === page && calls.push('settled')),
            }
          : undefined,
      },
      0,
      '',
      base,
    );
    log.mockRestore();
    const written = JSON.parse(readFileSync(path.join(base, SIDE, 'offered-0.json'), 'utf8')) as { owner: boolean };
    return { keys: offered.map((o) => o.key), owner: written.owner, settled: calls.includes('settled') };
  };

  it('offers her screens and records that it did', async () => {
    expect(await run(true)).toEqual({ keys: ['/', '/ › as:owner'], owner: true, settled: true });
  });

  it('offers none for an app without one', async () => {
    expect(await run(false)).toEqual({ keys: ['/'], owner: false, settled: false });
  });

  it('leaves her answers out of the ones the fixture check reads', async () => {
    const base = mkdtempSync(path.join(tmpdir(), 'generate-'));
    let emit: (r: Response) => void = () => undefined;
    const answer = (query: string) => emit(post(query, async () => ({ data: {} })));
    let switched = false;
    const page = {
      addInitScript: async () => undefined,
      // The answers' listener alone: the crawl listens for requests on the same page.
      on: (event: string, cb: (r: never) => void) => {
        if (event === 'response') emit = cb as (r: Response) => void;
      },
      url: () => 'http://localhost/',
      goto: async () => {
        // A load after her switch is a visitor's again.
        answer(switched ? 'query Later { c }' : 'query Visitor { a }');
        return { headers: () => ({ 'content-type': 'text/html' }) };
      },
      evaluate: async (expr: string) =>
        expr.includes('data-crawl') ? { open: [], controls: [], headings: [], shape: '' } : [],
      waitForFunction: async () => undefined,
      locator: (): never => {
        throw new Error('nothing on the page to click');
      },
    };
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await generate(
      page,
      'http://localhost',
      {
        themes: ['dark'],
        prepare: async () => undefined,
        ready: async () => undefined,
        shoot: async () => undefined,
        owner: {
          switch: async () => {
            switched = true;
            answer('query Hers { b }');
          },
          settled: async () => undefined,
        },
      },
      0,
      '',
      base,
    );
    log.mockRestore();
    const written = JSON.parse(readFileSync(path.join(base, SIDE, 'answers-0.json'), 'utf8')) as {
      answers: { query: string }[];
    };
    expect(written.answers.map((a) => a.query)).toEqual(['query Visitor { a }', 'query Later { c }']);
  });
});

describe('the checks of a generated shot', () => {
  it('words what broke, by shot', () => {
    expect(describeBroken({ 'route-home-dark': 'label: no name', 'route-home-light': 'contrast' })).toBe(
      '2 generated shot(s) broke a rule:\n\nroute-home-dark\nlabel: no name\n\nroute-home-light\ncontrast',
    );
  });
});

describe('keepingMotion', () => {
  const moving = (reduced: boolean) => {
    const set: string[] = [];
    return {
      set,
      page: {
        evaluate: async () => reduced,
        emulateMedia: async (o: { reducedMotion: 'reduce' | 'no-preference' }) => void set.push(o.reducedMotion),
      },
    };
  };

  it.each([
    [true, 'reduce'],
    [false, 'no-preference'],
  ])('returns what the check found and puts reduced motion back (%s)', async (reduced, after) => {
    const { page, set } = moving(reduced);
    expect(await keepingMotion(page, async () => 'found')).toBe('found');
    expect(set).toEqual([after]);
  });

  it('puts it back when the check throws', async () => {
    const { page, set } = moving(false);
    await expect(keepingMotion(page, () => Promise.reject(new Error('gone')))).rejects.toThrow('gone');
    expect(set).toEqual(['no-preference']);
  });
});

describe('sliceOf', () => {
  it('reads a part of the run, and takes nothing as the whole run', () => {
    expect(sliceOf('2/3')).toEqual({ index: 2, of: 3 });
    expect(sliceOf('1/1')).toEqual({ index: 1, of: 1 });
    expect(sliceOf(undefined)).toBeUndefined();
    expect(sliceOf('')).toBeUndefined();
  });

  it.each(['3/2', '0/2', '1/0', '2', '1/10', '11/11', 'x1/2', '1/2x', ' 1/2'])('refuses %j', (text) => {
    expect(() => sliceOf(text)).toThrow(`VISUAL_CRAWL_SLICE is '${text}': give it as 1/2, 2/2 and so on`);
  });
});

describe('inSlice', () => {
  const keys = Array.from({ length: 200 }, (_, n) => `/page/${n}`);

  it('gives every key to exactly one part, and each part a share', () => {
    const parts = [1, 2, 3].map((index) => keys.filter((k) => inSlice(k, { index, of: 3 })));
    expect(parts.flat().sort()).toEqual([...keys].sort());
    for (const part of parts) expect(part.length).toBeGreaterThan(40);
  });

  it('keeps every key without a slice', () => {
    expect(keys.every((k) => inSlice(k, undefined))).toBe(true);
  });
});
