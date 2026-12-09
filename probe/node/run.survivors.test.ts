import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { run } from './run.ts';

describe('run, how many processes it starts', () => {
  it('loads the entry in 10 timed runs and 3 load-only runs, and no more', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'probe-node-count-'));
    const files: Record<string, string> = {
      '.github/ci.json': JSON.stringify({
        'probe-node': {
          entry: 'out/entry.mjs',
          request: { name: 'Games', path: '/api/graphql', headers: {} },
          timeout: 30,
          env: ['LOADS'],
        },
      }),
      'out/entry.mjs': `import { appendFileSync } from 'node:fs';
appendFileSync(process.env.LOADS, 'x');
export default async function handler(req, res) {
  res.setHeader('Server-Timing', 'cold, total;dur=5');
  res.end('ok');
}
`,
    };
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    const loads = path.join(root, 'loads.txt');
    writeFileSync(loads, '');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const code = await run({
        root,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          PROBE_RESULTS: path.join(root, 'results.json'),
          LOADS: loads,
        },
      });
      expect(code).toBe(0);
      expect(readFileSync(loads, 'utf8')).toHaveLength(13);
    } finally {
      error.mockRestore();
    }
  });
});
