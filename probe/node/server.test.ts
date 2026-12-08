import { mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../../lib/test-script.ts';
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

/** Asks `port` for a path, and gives the answer's status and body. */
const get = (port: number, at = '/') =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: at, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });

describe('serveOnce, as it reports and what it leaves to the answer', () => {
  it('says what failed, and leaves the status of an answer already begun', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      let seen: ServerResponse | undefined;
      const boom = new Error('mid-answer');
      const result = await once((_req, res) => {
        seen = res;
        res.writeHead(202);
        res.write('half');
        throw boom;
      });
      expect(result.code).toBe(1);
      expect(seen?.statusCode).toBe(202);
      expect(error).toHaveBeenCalledWith(boom);
    } finally {
      error.mockRestore();
    }
  });

  it('says the port on stdout, and exits the process, when given neither', async () => {
    const written: string[] = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    let exited!: (code: number) => void;
    const code = new Promise<number>((resolve) => (exited = resolve));
    const exit = vi.spyOn(process, 'exit').mockImplementation(((c: number) => {
      exited(c);
    }) as never);
    try {
      let listening!: (line: string) => void;
      const line = new Promise<string>((resolve) => (listening = resolve));
      write.mockImplementation((chunk) => {
        written.push(String(chunk));
        if (String(chunk).startsWith(LISTENING)) listening(String(chunk));
        return true;
      });
      serveOnce((_req, res) => res.end('hi'));
      const said = await line;
      expect(said).toMatch(new RegExp(`^${LISTENING}\\d+\\n$`));
      expect(await get(Number(said.slice(LISTENING.length)))).toEqual({ status: 200, body: 'hi' });
      expect(await code).toBe(0);
      expect(exit).toHaveBeenCalledWith(0);
    } finally {
      write.mockRestore();
      exit.mockRestore();
    }
  });
});

describe('server.ts, run in this process', () => {
  it('serves one request with the handler of the module it is given, then exits', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'probe-node-'));
    const entry = path.join(dir, 'entry.mjs');
    writeFileSync(entry, "export default (req, res) => res.end('from ' + req.url);\n");
    const script = fileURLToPath(new URL('./server.ts', import.meta.url));
    let listening!: (line: string) => void;
    const line = new Promise<string>((resolve) => (listening = resolve));
    const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      if (String(chunk).startsWith(LISTENING)) listening(String(chunk));
      return true;
    });
    let exited!: (code: number) => void;
    const code = new Promise<number>((resolve) => (exited = resolve));
    const exit = vi.spyOn(process, 'exit').mockImplementation(((c: number) => {
      exited(c);
    }) as never);
    try {
      expect(await runAsScript(script, [entry], {})).toBe(0);
      const said = await line;
      expect(await get(Number(said.slice(LISTENING.length)), '/x')).toEqual({
        status: 200,
        body: 'from /x',
      });
      expect(await code).toBe(0);
    } finally {
      write.mockRestore();
      exit.mockRestore();
    }
  });
});
