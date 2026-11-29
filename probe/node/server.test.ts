import { request } from 'node:http';
import { describe, expect, it } from 'vitest';
import { handlerOf, LISTENING, serveOnce } from './server.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';

type Handler = (req: IncomingMessage, res: ServerResponse) => unknown;

/** Serves one request with `handler`, sends it, and gives the answer and the exit code. */
async function once(handler: Handler, path = '/api?x=1', again?: (port: number) => Promise<void>) {
  let exited!: (code: number) => void;
  const exit = new Promise<number>((resolve) => (exited = resolve));
  const port = await new Promise<number>((resolve) =>
    serveOnce(handler, {
      log: (line) => resolve(Number(line.slice(LISTENING.length))),
      exit: (code) => exited(code),
    }),
  );
  const answer = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
  await again?.(port);
  return { ...answer, code: await exit };
}

describe('serveOnce', () => {
  it('serves the request to the handler, then exits 0 once it settled and the answer finished', async () => {
    const seen: string[] = [];
    const result = await once(async (req, res) => {
      seen.push(req.url ?? '');
      res.end('ok');
      // The handler settles after the answer: the exit waits for it.
      await Promise.resolve();
      seen.push('settled');
    });
    expect(result).toEqual({ status: 200, body: 'ok', code: 0 });
    expect(seen).toEqual(['/api?x=1', 'settled']);
  });

  it('takes no second request once the first came', async () => {
    let refused = '';
    await once(
      (_req, res) => res.end('ok'),
      '/',
      (port) =>
        new Promise<void>((resolve) => {
          const req = request({ host: '127.0.0.1', port, path: '/', agent: false }, () =>
            resolve(),
          );
          req.on('error', (error: NodeJS.ErrnoException) => {
            refused = error.code ?? '';
            resolve();
          });
          req.end();
        }),
    );
    expect(refused).toBe('ECONNREFUSED');
  });

  it('ends an answer the handler began and threw in, keeping its status, and exits 1', async () => {
    const result = await once((_req, res) => {
      res.writeHead(202);
      res.write('half');
      throw new Error('mid-answer');
    });
    expect(result).toEqual({ status: 202, body: 'half', code: 1 });
  });

  it('answers 500 and exits 1 when the handler throws before answering', async () => {
    const result = await once(() => {
      throw new Error('boom');
    });
    expect(result).toEqual({ status: 500, body: '', code: 1 });
  });

  it('exits 1, its answer kept, when the handler rejects after answering', async () => {
    const result = await once(async (_req, res) => {
      res.end('partly');
      throw new Error('late');
    });
    expect(result).toEqual({ status: 200, body: 'partly', code: 1 });
  });
});

describe('handlerOf', () => {
  it("takes the default export, or CommonJS's default.default", () => {
    const fn = () => {};
    expect(handlerOf({ default: fn })).toBe(fn);
    expect(handlerOf({ default: { default: fn } })).toBe(fn);
  });

  it('refuses a module whose default export handles nothing', () => {
    for (const module of [{}, { default: {} }, { default: 1 }, null]) {
      expect(() => handlerOf(module)).toThrow(
        "the entry's default export isn't a function that handles a request",
      );
    }
  });
});
