// Times a fixed CPU task and a fixed browser task, then the probe tests, on this machine.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { webkit } from 'playwright';

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const timed = async (task: () => unknown) => {
  const t = performance.now();
  await task();
  return performance.now() - t;
};
const cpu = () => {
  let h = Buffer.alloc(64);
  for (let i = 0; i < 100_000; i++)
    h = createHash('sha256')
      .update(h)
      .update(JSON.stringify({ i, a: [i, i + 1] }))
      .digest();
};
const browser = await webkit.launch();
const page = async () => {
  const p = await browser.newPage();
  await p.setContent('<div style="font:16px sans-serif">' + '<p>the quick brown fox</p>'.repeat(300) + '</div>');
  await p.screenshot({ fullPage: true });
  await p.close();
};
const ref = async () => {
  const c: number[] = [];
  const b: number[] = [];
  for (let i = 0; i < 7; i++) {
    c.push(await timed(cpu));
    b.push(await timed(page));
  }
  return { cpu: median(c), browser: median(b) };
};
const before = await ref();
const files = [
  'zz-probe/limits.test.ts',
  'visual-review/layout-lint/page.real.test.ts',
  'visual-review/layout-lint/snapshot.test.ts',
  'visual-review/layout-lint/cli.test.ts',
  'visual-review/axe/axe-check.test.ts',
];
const rounds: unknown[] = [];
for (let i = 0; i < 4; i++) {
  spawnSync(
    'npx',
    [
      'vitest',
      'run',
      ...files,
      '--no-file-parallelism',
      '--includeTaskLocation',
      '--reporter=./test-limits/reporter.ts',
    ],
    { stdio: 'inherit', env: { ...process.env, TEST_TIMES: 'round.json' } },
  );
  rounds.push(
    JSON.parse(readFileSync('round.json', 'utf8')).tests.map(
      (t: { file: string; line: number; name: string; ms: number }) => [
        `${t.file.split('/').pop()}:${t.line} ${t.name}`,
        Math.round(t.ms),
      ],
    ),
  );
}
const after = await ref();
await browser.close();
console.log('RESULT ' + JSON.stringify({ model: os.cpus()[0].model, before, after, rounds }));
