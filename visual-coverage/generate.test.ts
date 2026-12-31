import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  reasonOf,
  faults,
  generate,
  keepingMotion,
  recordAnswers,
  registerOnce,
  inSlice,
  sliceOf,
  toReplay,
  MAX_TRACES,
} from './generate.ts';
import type { Response } from './generate.ts';
import { SIDE } from './record.ts';

/** A page that hands its responses to whoever listens. */
function pageWith() {
  const listener = vi.fn<(r: Response) => void>();
  return {
    page: {
      on(_event: 'response', cb: (r: Response) => void) {
        listener.mockImplementation(cb);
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

/** A page with nothing on it, which answers every load. */
const blank = () => ({
  mouse: { move: () => Promise.resolve(undefined) },
  addInitScript: () => Promise.resolve(undefined),
  on: () => undefined,
  url: () => 'http://localhost/',
  goto: () => Promise.resolve({ headers: () => ({ 'content-type': 'text/html' }) }),
  evaluate: () => Promise.resolve([]),
  waitForFunction: () => Promise.resolve(undefined),
  locator: (): never => {
    throw new Error('nothing on the page to click');
  },
});

describe('recordAnswers', () => {
  it('records the query as sent with the data it was answered with', async () => {
    const { page, emit } = pageWith();
    const answers = recordAnswers(page);
    emit(post('query A { a }', () => Promise.resolve({ data: { a: 1 } })));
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
    const body = () => Promise.resolve({ data: { a: 1 } });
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
    emit(post('query B { b }', () => Promise.resolve(null)));
    expect(await answers()).toEqual([{ query: 'query B { b }', data: undefined }]);
  });

  it('keeps one of each identical answer', async () => {
    const { page, emit } = pageWith();
    const answers = recordAnswers(page);
    for (let i = 0; i < 3; i++) emit(post('query A { a }', () => Promise.resolve({ data: { a: 1 } })));
    emit(post('query A { a }', () => Promise.resolve({ data: { a: 2 } })));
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
      addInitScript: (script?: unknown) => Promise.resolve(void (script === undefined && registered++)),
      on: () => undefined,
      url: () => 'http://localhost/',
      goto: () => Promise.resolve({ headers: () => ({ 'content-type': 'text/html' }) }),
      evaluate: () => Promise.resolve([]),
      waitForFunction: () => Promise.resolve(undefined),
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
        ready: () => Promise.resolve(undefined),
        shoot: () => Promise.resolve(undefined),
      },
      { worker: 0, suffix: '', base: mkdtempSync(path.join(tmpdir(), 'generate-')) },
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
        mouse: { move: (x: number, y: number) => Promise.resolve(void (x === 0 && y === 0 && moved++)) },
        addInitScript: () => Promise.resolve(undefined),
        on: () => undefined,
        url: () => 'http://localhost/',
        goto: () => Promise.resolve({ headers: () => ({ 'content-type': 'text/html' }) }),
        evaluate: () => Promise.resolve([]),
        waitForFunction: () => Promise.resolve(undefined),
        locator: (): never => {
          throw new Error('nothing on the page to click');
        },
      };
      const adapter = {
        themes: ['dark'],
        prepare: () => Promise.resolve(undefined),
        ready: () => Promise.resolve(undefined),
        shoot: (_: unknown, name: string) => Promise.resolve(void shot.push(name)),
      };
      const { offered } = await generate(page, 'http://localhost', adapter, {
        worker: 0,
        suffix,
        base,
        checks: [],
        slice,
      });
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
      mouse: { move: () => Promise.resolve(void moved++) },
      addInitScript: () => Promise.resolve(undefined),
      on: () => undefined,
      url: () => 'http://localhost/',
      goto: () => Promise.resolve({ headers: () => ({ 'content-type': 'text/html' }) }),
      evaluate: () => Promise.resolve([]),
      waitForFunction: () => Promise.resolve(undefined),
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
        prepare: () => Promise.resolve(undefined),
        ready: () => Promise.resolve(undefined),
        shoot: (_, name) => {
          for (const file of files(name)) {
            const at = path.join(base, 'visual-shots', file);
            writeFileSync(at, '');
            // Surely newer than the shot's start, whatever the file system's clock rounds to.
            const later = new Date(Date.now() + 60_000);
            utimesSync(at, later, later);
          }

          return Promise.resolve();
        },
        another: more ? () => Promise.resolve(blank()) : undefined,
      },
      { worker: 0, suffix, base },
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

describe('reasonOf', () => {
  it('keeps the first line and the last three of the call log, without colour codes', () => {
    const log = [
      'click: Timeout',
      '  Call log:  ',
      '\x1b[2m  - waiting\x1b[22m',
      '  - resolved',
      '',
      '  - not stable',
      '  - retrying',
      '   ',
    ];
    expect(reasonOf(new Error(log.join('\n')))).toBe('click: Timeout\n- resolved\n- not stable\n- retrying');
  });

  it('keeps what an expect says above its log', () => {
    const message = [
      'expect(page).toHaveScreenshot(expected) failed',
      '',
      'Timeout: 15000ms',
      'Failed to take two consecutive stable screenshots.',
      '',
      'Call log:',
      '  - taking page screenshot',
    ];
    expect(reasonOf(new Error(message.join('\n')))).toBe(
      'expect(page).toHaveScreenshot(expected) failed\nTimeout: 15000ms\n' +
        'Failed to take two consecutive stable screenshots.\n- taking page screenshot',
    );
  });

  it('cuts long lines and a long head, and takes what was thrown when it is no error', () => {
    expect(reasonOf(`${'a'.repeat(400)}\nb\nc\nd\ne\nf`)).toBe(`${'a'.repeat(300)}\nb\nc\nd\ne`);
  });
});

describe('generate, a crashed page', () => {
  /** A run of one screen in two themes. `dies` numbers the shots' loads that crash their page. */
  const run = async (
    dies: readonly number[],
    {
      more = true,
      themes = ['dark', 'light'],
      broken = false,
      midMove = false,
      stuck = false,
    }: {
      more?: boolean;
      themes?: string[];
      broken?: boolean;
      /** Crashes inside the first shot's mouse move, which then never returns. */
      midMove?: boolean;
      stuck?: boolean;
    } = {},
  ) => {
    const base = mkdtempSync(path.join(tmpdir(), 'generate-'));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const logged = () => log.mock.calls.flat().join('\n');
    let loads = 0;
    let made = 0;
    let recorded = 0;
    const watched = new Set<unknown>();
    const blank = () => {
      let dead = false;
      let crash: () => void = () => undefined;
      made++;
      return {
        // As WebKit does: a call on a crashed page's mouse never returns.
        mouse: {
          move: () => {
            if (midMove) {
              midMove = false;
              dead = true;
              crash();
            }
            return dead ? new Promise<void>(() => undefined) : Promise.resolve();
          },
        },
        addInitScript: () => Promise.resolve(undefined),
        on: (event: string, cb: (arg: never) => void) => {
          if (event === 'crash') crash = cb as () => void;
          if (event === 'response') recorded++;
        },
        url: () => 'http://localhost/',
        goto: () => {
          if (dead || (logged().includes('shot 1 of') && dies.includes(++loads))) {
            dead = true;
            crash();
            return Promise.reject(new Error('page.goto: Page crashed'));
          }
          return Promise.resolve({ headers: () => ({ 'content-type': 'text/html' }) });
        },
        evaluate: () => Promise.resolve([]),
        waitForFunction: () => Promise.resolve(undefined),
        locator: (): never => {
          throw new Error('nothing on the page to click');
        },
      };
    };
    const shot: string[] = [];
    const { failed } = await generate(
      blank(),
      'http://localhost',
      {
        themes,
        prepare: () => Promise.resolve(undefined),
        ready: () => Promise.resolve(undefined),
        shoot: (_, name) => {
          if (stuck) return Promise.reject(new Error('shoot: Timeout\nCall log:\n  - element is not stable'));
          shot.push(name);

          return Promise.resolve();
        },
        another: more ? () => Promise.resolve(blank()) : undefined,
        strays: () => {
          if (broken) throw new Error('the fixture broke');
          return [];
        },
      },
      {
        worker: 0,
        suffix: '',
        base,
        checks: [
          { watch: (p) => void watched.add(p), find: () => Promise.resolve('') },
          { find: () => Promise.resolve('') },
        ],
        slice: { index: 1, of: 1 },
      },
    );
    const said = logged();
    log.mockRestore();
    return { failed: Object.values(failed), shot: shot.sort(), said, made, recorded, watched: watched.size };
  };

  it('shoots the screen again on a new page', async () => {
    const { failed, shot, said, made } = await run([1]);
    expect(failed).toEqual([]);
    expect(shot).toHaveLength(2);
    expect(said).toContain('shooting it again on a new one');
    expect(said).not.toContain('did not open');
    expect(made).toBeGreaterThan(1);
  });

  it('says in the log why a screen did not open', async () => {
    const { failed, said } = await run([], { themes: ['dark'], stuck: true });
    expect(failed).toEqual(['shoot: Timeout\n- element is not stable']);
    expect(said).toContain('route-home-dark: did not open: shoot: Timeout');
  });

  it('gives up a call the crash cuts off, which never returns', async () => {
    const { failed, shot, said } = await run([], { midMove: true });
    expect(failed).toEqual([]);
    expect(shot).toHaveLength(2);
    expect(said).toContain('shooting it again on a new one');
  });

  it('keeps the new page for later shots, its answers recorded and its checks watching', async () => {
    const { failed, shot, made, recorded, watched } = await run([1], { themes: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] });
    expect(failed).toEqual([]);
    expect(shot).toHaveLength(7);
    expect({ made, recorded, watched }).toEqual({ made: 4, recorded: 4, watched: 4 });
  });

  it('throws what the run itself throws on a live page', async () => {
    const log = vi.spyOn(console, 'log');
    await expect(run([], { themes: ['dark'], broken: true })).rejects.toThrow('the fixture broke');
    log.mockRestore();
  });

  it('fails a screen whose second page crashes too', async () => {
    const { failed, said } = await run([1, 2, 3, 4]);
    expect(failed).toEqual(['the page crashed twice']);
    expect(said).toContain('the page crashed again');
  });

  it('fails the screens, and calls nothing, when the app offers no other page', async () => {
    const { failed, shot, made } = await run([1], { more: false });
    expect(failed).toEqual([expect.stringContaining('the app offers no other')]);
    expect(shot).toEqual([]);
    expect(made).toBe(1);
  });
});

describe('generate, its checks', () => {
  it('lets each watch every page before its loads, then finds on the first theme under the shot’s name', async () => {
    const watched: unknown[] = [];
    const found: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { broken } = await generate(
      blank(),
      'http://localhost',
      {
        themes: ['dark', 'light'],
        prepare: () => Promise.resolve(undefined),
        ready: () => Promise.resolve(undefined),
        shoot: () => Promise.resolve(undefined),
        another: () => Promise.resolve(blank()),
      },
      {
        worker: 0,
        suffix: '',
        base: mkdtempSync(path.join(tmpdir(), 'generate-')),
        checks: [
          {
            watch: (p) => void watched.push(p),
            find: (_, name) => {
              found.push(name);
              return Promise.resolve('too small');
            },
          },
        ],
      },
    );
    log.mockRestore();
    expect(new Set(watched).size).toBe(3);
    expect(found).toHaveLength(1);
    expect(broken).toEqual({ [found[0]]: 'too small' });
  });

  it('runs a check marked atEnd once, after every other check, on the last theme', async () => {
    const ran: string[] = [];
    const themes = new Map<unknown, string>();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const check = (label: string, extra: { everyTheme?: boolean; atEnd?: boolean }) => ({
      ...extra,
      find: (p: unknown) => {
        ran.push(`${label} ${themes.get(p)}`);
        return Promise.resolve('');
      },
    });
    await generate(
      blank(),
      'http://localhost',
      {
        themes: ['dark', 'light'],
        prepare: (p, theme) => Promise.resolve(void themes.set(p, theme)),
        ready: () => Promise.resolve(undefined),
        shoot: () => Promise.resolve(undefined),
      },
      {
        worker: 0,
        suffix: '',
        base: mkdtempSync(path.join(tmpdir(), 'generate-')),
        checks: [check('lint', { atEnd: true }), check('keys', {}), check('axe', { everyTheme: true })],
      },
    );
    log.mockRestore();
    expect(ran).toEqual(['keys dark', 'axe dark', 'axe light', 'lint light']);
  });
});

describe('generate, a screen that breaks', () => {
  /** One run, both themes, over a page with one key. */
  async function broke(shoot: () => Promise<void>, checks?: NonNullable<Parameters<typeof generate>[3]>['checks']) {
    const page = {
      addInitScript: () => Promise.resolve(undefined),
      on: () => undefined,
      url: () => 'http://localhost/',
      goto: () => Promise.resolve({ headers: () => ({ 'content-type': 'text/html' }) }),
      evaluate: () => Promise.resolve([]),
      waitForFunction: () => Promise.resolve(undefined),
      locator: (): never => {
        throw new Error('nothing on the page to click');
      },
    };
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const out = await generate(
      page,
      'http://localhost',
      {
        themes: ['dark', 'light'],
        prepare: () => Promise.resolve(undefined),
        ready: () => Promise.resolve(undefined),
        shoot,
      },
      { worker: 0, suffix: '', base: mkdtempSync(path.join(tmpdir(), 'generate-')), checks },
    );
    const lines = log.mock.calls.map(String);
    log.mockRestore();
    return { ...out, lines };
  }

  it('reports a shot that failed, its error kept to 300 characters', async () => {
    const out = await broke(() => {
      return Promise.reject(new Error('x'.repeat(400)));
    });
    expect(out.failed).toEqual({ '/': 'x'.repeat(300) });
    expect(out.broken).toEqual({});
  });

  it('keeps the text of a thing thrown that is not an error', async () => {
    const out = await broke(() => {
      return Promise.resolve().then(() => {
        throw 'plain text' as unknown;
      });
    });
    expect(out.failed).toEqual({ '/': 'plain text' });
  });

  it('fails on a screen that was not shot, naming it, before what broke', () => {
    const none = mkdtempSync(path.join(tmpdir(), 'faults-'));
    const broke = '1 generated shot(s) broke a rule:\n\nroute-a\ncontrast';
    expect(faults({ failed: {}, broken: {} }, none)).toBe('');
    expect(faults({ failed: { '/': 'Timeout', '/a': 'gone' }, broken: {} }, none)).toBe(
      '2 screen(s) the search found were not shot:\n\n/\nTimeout\n\n/a\ngone',
    );
    expect(faults({ failed: {}, broken: { 'route-a': 'contrast' } }, none)).toBe(broke);
    expect(faults({ failed: { '/': 'Timeout' }, broken: { 'route-a': 'contrast' } }, none)).toBe(
      `1 screen(s) the search found were not shot:\n\n/\nTimeout\n\n${broke}`,
    );
  });

  it('leaves a screen with a reasoned exception to the comparison', () => {
    const app = mkdtempSync(path.join(tmpdir(), 'faults-'));
    const failed = { '/why': 'Timeout', '/blank': 'Timeout' };
    writeFileSync(
      path.join(app, 'visual-coverage.json'),
      JSON.stringify({ exceptions: { '/why': 'needs a camera', '/blank': ' ' } }),
    );
    expect(faults({ failed, broken: {} }, app)).toBe('1 screen(s) the search found were not shot:\n\n/blank\nTimeout');
    for (const text of ['not json', '{}']) {
      writeFileSync(path.join(app, 'visual-coverage.json'), text);
      expect(faults({ failed, broken: {} }, app)).toContain('2 screen(s)');
    }
  });

  it('finds nothing broken with no checks given', async () => {
    expect((await broke(() => Promise.resolve(undefined))).broken).toEqual({});
  });

  it('lists what broke by shot, a check that threw included', async () => {
    let shot = '';
    const out = await broke(
      () => Promise.resolve(undefined),
      [
        { everyTheme: true, find: (_, name) => Promise.resolve(`contrast in ${(shot = name)}`) },
        {
          find: () => {
            return Promise.reject(new Error(`page gone${'.'.repeat(400)}`));
          },
        },
        { everyTheme: true, find: () => Promise.reject(new Error('Target crashed')) },
      ],
    );
    expect(shot).toBe('route-home-light');
    expect(out.broken).toEqual({
      'route-home-dark': `contrast in route-home-dark\na check did not run: page gone${'.'.repeat(291)}\na check did not run: Target crashed`,
      'route-home-light': 'contrast in route-home-light\na check did not run: Target crashed',
    });
    // A broken page is still shot, so it is not a key the run could not shoot.
    expect(out.failed).toEqual({});
    // A check that crashed says so for the run to stop (progress.ts); what a check found does not.
    expect(out.lines.filter((line) => line.startsWith('screenshot check crashed'))).toEqual([
      `screenshot check crashed: route-home-dark: page gone${'.'.repeat(291)}`,
    ]);
    // A page that crashed under a check says nothing.
    expect(out.lines).not.toContain('');
  });
});

describe('generate, for an app that describes its owner', () => {
  const run = async (owner: boolean) => {
    const base = mkdtempSync(path.join(tmpdir(), 'generate-'));
    const calls: string[] = [];
    const page = {
      addInitScript: () => Promise.resolve(undefined),
      on: () => undefined,
      url: () => 'http://localhost/',
      goto: () => Promise.resolve({ headers: () => ({ 'content-type': 'text/html' }) }),
      // What her switch shows: a button the visitor lacks.
      evaluate: (expr: string) =>
        Promise.resolve(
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
        ),
      waitForFunction: () => Promise.resolve(undefined),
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
        prepare: () => Promise.resolve(void calls.splice(0)),
        ready: () => Promise.resolve(undefined),
        shoot: () => Promise.resolve(undefined),
        owner: owner
          ? {
              switch: (p) => Promise.resolve(void (p === page && calls.push('switch'))),
              settled: (p) => Promise.resolve(void (p === page && calls.push('settled'))),
            }
          : undefined,
      },
      { worker: 0, suffix: '', base },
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
    const emit = vi.fn<(r: Response) => void>();
    const answer = (query: string) => emit(post(query, () => Promise.resolve({ data: {} })));
    let switched = false;
    const page = {
      addInitScript: () => Promise.resolve(undefined),
      // The answers' listener alone: the crawl listens for requests on the same page.
      on: (event: string, cb: (r: never) => void) => {
        if (event === 'response') emit.mockImplementation(cb as (r: Response) => void);
      },
      url: () => 'http://localhost/',
      goto: () => {
        // A load after her switch is a visitor's again.
        answer(switched ? 'query Later { c }' : 'query Visitor { a }');
        return Promise.resolve({ headers: () => ({ 'content-type': 'text/html' }) });
      },
      evaluate: (expr: string) =>
        Promise.resolve(expr.includes('data-crawl') ? { open: [], controls: [], headings: [], shape: '' } : []),
      waitForFunction: () => Promise.resolve(undefined),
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
        prepare: () => Promise.resolve(undefined),
        ready: () => Promise.resolve(undefined),
        shoot: () => Promise.resolve(undefined),
        owner: {
          switch: () => {
            switched = true;
            answer('query Hers { b }');

            return Promise.resolve();
          },
          settled: () => Promise.resolve(undefined),
        },
      },
      { worker: 0, suffix: '', base },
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
    const none = mkdtempSync(path.join(tmpdir(), 'faults-'));
    const broken = { 'route-home-dark': 'label: no name', 'route-home-light': 'contrast' };
    expect(faults({ failed: {}, broken }, none)).toBe(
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
        evaluate: () => Promise.resolve(reduced),
        emulateMedia: (o: { reducedMotion: 'reduce' | 'no-preference' }) =>
          Promise.resolve(void set.push(o.reducedMotion)),
      },
    };
  };

  it.each([
    [true, 'reduce'],
    [false, 'no-preference'],
  ])('returns what the check found and puts reduced motion back (%s)', async (reduced, after) => {
    const { page, set } = moving(reduced);
    expect(await keepingMotion(page, () => Promise.resolve('found'))).toBe('found');
    expect(set).toEqual([after]);
  });

  it('puts it back when the check throws', async () => {
    const { page, set } = moving(false);
    await expect(keepingMotion(page, () => Promise.reject(new Error('gone')))).rejects.toThrow('gone');
    expect(set).toEqual(['no-preference']);
  });
});

describe('toReplay', () => {
  const failed = ['a', 'a', 'b', 'c', 'c'].map((key, i) => ({ key, i }));

  it('takes one of each key before any key twice, up to the limit, and leaves the rest', () => {
    const { chosen, rest } = toReplay(failed, 4);
    expect(chosen.map((f) => f.i)).toEqual([0, 2, 3, 1]);
    expect(rest.map((f) => f.i)).toEqual([4]);
  });

  it(`replays ${MAX_TRACES} at most`, () => {
    const many = Array.from({ length: MAX_TRACES + 2 }, (_, i) => ({ key: `${i}` }));
    expect(toReplay(many).chosen).toHaveLength(MAX_TRACES);
    expect(toReplay(many).rest).toHaveLength(2);
  });
});

describe('generate, the trace of a failed screen', () => {
  const themes = ['one', 'two', 'three'];
  const long = 'x'.repeat(400);

  /** A run over a page with one key, where every theme's check fails, and its replays by a fake tracer. */
  async function failing(
    o: {
      /** what the check finds, on a shot or on its replay */
      find?: (name: string) => string;
      start?: () => Promise<void>;
      replayReady?: (nth: number) => Promise<void>;
      shootFails?: string;
      strays?: readonly string[];
      exceptions?: Record<string, string>;
    } = {},
  ) {
    const started: unknown[] = [];
    const stopped: string[] = [];
    const pictured: unknown[] = [];
    const strays: string[] = [];
    let replaying = false;
    let replays = 0;
    const page = {
      addInitScript: () => Promise.resolve(undefined),
      on: () => undefined,
      url: () => 'http://localhost/',
      goto: () => Promise.resolve({ headers: () => ({ 'content-type': 'text/html' }) }),
      evaluate: () => Promise.resolve([]),
      waitForFunction: () => Promise.resolve(undefined),
      locator: (): never => {
        throw new Error('nothing on the page to click');
      },
      screenshot: (options: unknown) => Promise.resolve(void pictured.push(options)),
      context: () => ({
        tracing: {
          start: async (options: unknown) => {
            started.push(options);
            await o.start?.();
          },
          stop: ({ path: file }: { path: string }) => Promise.resolve(void stopped.push(file)),
        },
      }),
    };
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const atEnd: string[] = [];
    const base = mkdtempSync(path.join(tmpdir(), 'generate-'));
    if (o.exceptions) writeFileSync(path.join(base, 'visual-coverage.json'), JSON.stringify(o));
    const run = await generate(
      page,
      'http://localhost',
      {
        themes,
        prepare: () => Promise.resolve(undefined),
        ready: async () => {
          if (replaying) await o.replayReady?.(++replays);
        },
        shoot: (_, name) => {
          if (!name.endsWith('one')) return Promise.resolve();
          strays.push(...(o.strays ?? []));
          if (o.shootFails) return Promise.reject(new Error(o.shootFails));

          return Promise.resolve();
        },
        ...(o.strays ? { strays: () => strays } : {}),
      },
      {
        worker: 0,
        suffix: '',
        base,
        checks: [
          { everyTheme: true, find: (_, name) => Promise.resolve(o.find ? o.find(name) : 'broken') },
          { atEnd: true, find: (_, name) => Promise.resolve((atEnd.push(name), '')) },
        ],
      },
    );
    log.mockClear();
    replaying = true;
    const attachments: { name: string; contentType: string; path?: string }[] = [];
    const retrace = (limit?: number) => run.retrace({ outputPath: (...parts) => parts.join('/'), attachments }, limit);
    const said = () => log.mock.calls.flat() as string[];
    return { retrace, said, log, started, stopped, pictured, attachments, atEnd };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('runs a check marked atEnd on the last of several themes', async () => {
    const run = await failing();
    expect(run.atEnd).toEqual(['route-home-three']);
  });

  it('records and says nothing when nothing failed', async () => {
    const run = await failing({ find: () => '' });
    await run.retrace();
    expect(run.attachments).toEqual([]);
    expect(run.said()).toEqual([]);
  });

  it('says when a replay does not reproduce the failure', async () => {
    const run = await failing({ find: (name) => (name.endsWith('-replay') ? '' : 'flickers') });
    await run.retrace();
    expect(run.said()[0]).toContain('route-home-one: the replay did not reproduce the failure');
  });

  it('replays a screen the app caught straying, though no check failed it', async () => {
    const run = await failing({ find: () => '', strays: ['query Unstubbed'] });
    await run.retrace();
    expect(run.stopped).toEqual(['replay/trace-route-home-one.zip']);
  });

  it('records pictures and snapshots, pictures the screen as the shot did, and leaves no timer behind', async () => {
    const run = await failing();
    vi.useFakeTimers();
    await run.retrace();
    expect(vi.getTimerCount()).toBe(0);
    expect(run.started).toEqual(themes.map(() => ({ screenshots: true, snapshots: true })));
    expect(run.pictured).toEqual(themes.map(() => ({ animations: 'disabled', caret: 'hide' })));
    expect(run.stopped).toEqual(themes.map((t) => `replay/trace-route-home-${t}.zip`));
    expect(run.attachments[0]).toEqual({ name: 'trace', contentType: 'application/zip', path: run.stopped[0] });
  });

  it('tells a replay that failed another way from one that failed the same way', async () => {
    const run = await failing({ find: (name) => (name === 'route-home-two-replay' ? 'other' : 'broken') });
    await run.retrace();
    expect(run.said()).toEqual([
      'trace 1 of 3, route-home-one: the replay failed the same way',
      'trace 2 of 3, route-home-two: the replay failed differently:\nother',
      'trace 3 of 3, route-home-three: the replay failed the same way',
    ]);
  });

  it('keeps a replay’s long error to 300 characters', async () => {
    const run = await failing({ replayReady: () => Promise.reject(new Error(long)) });
    await run.retrace();
    expect(run.said()[0]).toBe(`trace 1 of 3, route-home-one: the replay did not finish: ${'x'.repeat(300)}`);
    expect(run.attachments).toHaveLength(3);
  });

  it('says why there is no trace when tracing cannot start', async () => {
    const run = await failing({ start: () => Promise.reject(new Error(long)) });
    await run.retrace();
    expect(run.said()[0]).toBe(`trace 1 of 3, route-home-one: no trace: ${'x'.repeat(300)}`);
    expect(run.attachments).toEqual([]);
  });

  it('names every screen after a hung replay as left without a trace', async () => {
    const run = await failing({ replayReady: () => new Promise(() => undefined) });
    vi.useFakeTimers();
    const done = run.retrace(5000);
    await vi.advanceTimersByTimeAsync(5000);
    await done;
    expect(run.said()).toEqual([
      'trace 1 of 3, route-home-one: the replay did not finish: it was still running after 5 s',
      'no trace for 2 more failed screen(s): route-home-two, route-home-three',
    ]);
  });

  it('replays a screen that could not be shot, for its trace', async () => {
    const run = await failing({ find: () => '', shootFails: 'boom' });
    await run.retrace();
    expect(run.stopped).toEqual(['replay/trace-route-home-one.zip']);
    expect(run.said()[0]).toContain('route-home-one: the replay did not reproduce the failure');
  });

  it('leaves an excused screen that could not be shot without a trace', async () => {
    const run = await failing({ find: () => '', shootFails: 'boom', exceptions: { '/': 'needs a camera' } });
    await run.retrace();
    expect(run.stopped).toEqual([]);
  });

  it('replays a screen that could not be shot but strayed', async () => {
    const run = await failing({ find: () => '', shootFails: 'boom', strays: ['query Unstubbed'] });
    await run.retrace();
    expect(run.stopped).toEqual(['replay/trace-route-home-one.zip']);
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
