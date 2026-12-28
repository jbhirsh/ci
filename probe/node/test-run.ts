// What the unit and integration tests of run share.

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseResults } from '../results.ts';
import { run } from './run.ts';

/** Busy work at load, by count rather than time, so a profile has something to own. */
const work = (n: number) => `let x = 0; for (let i = 0; i < ${n}; i++) x = (x * 31 + i) % 1000003; export const w = x;`;

/**
 * A built app with async `(req, res)` `handler` body, loading a package and own file. `busy` is how
 * long they work at load, which only a test of a profile's rows needs.
 */
export function app(handler: string, settings: Record<string, unknown> = {}, top = '', entry?: string, busy = 1) {
  const root = mkdtempSync(path.join(tmpdir(), 'probe-node-app-'));
  const files: Record<string, string> = {
    '.github/ci.json': JSON.stringify({
      'probe-node': {
        entry: 'out/entry.mjs',
        request: {
          name: 'Games',
          path: '/api/graphql?operationName=Games',
          headers: { 'x-a': '1' },
        },
        timeout: 30,
        ...settings,
      },
    }),
    'node_modules/slowpkg/package.json': '{"name": "slowpkg", "type": "module", "main": "index.js"}',
    'node_modules/slowpkg/index.js': work(busy * 5e4),
    'out/own.mjs': work(busy * 7e3),
    'out/entry.mjs':
      entry ??
      `import 'slowpkg';
import './own.mjs';
import { appendFileSync } from 'node:fs';
${top}
const loaded = performance.now();
export default async function handler(req, res) {
${handler}
}
`,
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

/** Runs the driver on `root`: its exit code and results. */
export async function probe(root: string, more: Record<string, string> = {}, runs: Parameters<typeof run>[0] = {}) {
  const file = path.join(root, 'results.json');
  const code = await run({
    ...runs,
    root,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, PROBE_RESULTS: file, ...more },
  });
  return { code, results: parseResults(JSON.parse(readFileSync(file, 'utf8'))) };
}

export const ANSWER = `res.setHeader('Server-Timing', \`cold, loaded;dur=\${loaded.toFixed(3)}, total;dur=1.5;desc="\${Object.keys(process.env).sort().join(' ')}"\`);
  res.end('ok');`;
