// A timed run's server: imports the app's entry, serves it one request,
// and exits. run.ts starts it in a fresh process, so every run is a cold
// start:
//
//   node server.ts <entry file URL>
//
// It listens on 127.0.0.1, on a port the system picks, and prints
// LISTENING and that port on stdout once it does: run.ts sends the
// request only on that line, never after a pause. It takes one request,
// closing the server to any other, hands it to the entry's default
// export, `(req, res)`, and calls process.exit once the handler has
// settled and the response has finished, so an app's lingering handles
// (a database, a timer) can't hold it. A handler that throws or rejects
// answers 500 if it hadn't answered yet, and exits 1.
//
// The entry may be ESM or CommonJS: a CommonJS module compiled from ESM
// keeps its handler at `module.exports.default`, which import() gives as
// `default.default`.

import { createServer } from 'node:http';
import path from 'node:path';
import { finished } from 'node:stream';
import { pathToFileURL } from 'node:url';

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** The line that says the server is listening, before its port. */
export const LISTENING = 'probe-node: listening on ';

type Handler = (req: IncomingMessage, res: ServerResponse) => unknown;

/** The entry's handler, from its module: its default export, or CommonJS's `default.default`. */
export function handlerOf(module: unknown): Handler {
  const first = (module as { default?: unknown } | null)?.default;
  const inner = (first as { default?: unknown } | null | undefined)?.default;
  const handler = typeof first === 'function' ? first : inner;
  if (typeof handler !== 'function') {
    throw new Error("the entry's default export isn't a function that handles a request");
  }
  return handler as Handler;
}

/**
 * Serves one request with `handler`, then calls `exit`: 0 once it settled
 * and its response finished, 1 when it threw or rejected. Says the port
 * through `log`.
 */
export function serveOnce(
  handler: Handler,
  {
    log = (line: string) => process.stdout.write(`${line}\n`),
    exit = (code: number) => process.exit(code),
  }: { log?: (line: string) => void; exit?: (code: number) => void } = {},
): void {
  const server = createServer((req, res) => {
    server.close();
    let code = 0;
    const settled = Promise.resolve()
      .then(() => handler(req, res))
      .catch((error: unknown) => {
        console.error(error);
        code = 1;
        if (!res.headersSent) res.statusCode = 500;
        if (!res.writableEnded) res.end();
      });
    const done = new Promise<void>((resolve) => finished(res, () => resolve()));
    void Promise.all([settled, done]).then(() => exit(code));
  });
  server.listen(0, '127.0.0.1', () => {
    // Listening on a TCP port, its address is always one.
    log(`${LISTENING}${(server.address() as AddressInfo).port}`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  serveOnce(handlerOf(await import(process.argv[2])));
}
