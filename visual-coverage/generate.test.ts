import { describe, expect, it } from 'vitest';
import { recordAnswers } from './generate.ts';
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
