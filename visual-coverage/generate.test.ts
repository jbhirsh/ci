import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { describeBroken, generate, keepingMotion, recordAnswers, registerOnce } from './generate.ts';
import type { Response } from './generate.ts';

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
  /** A page that notes what it was really given. */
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
      addInitScript: async () => void registered++,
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
