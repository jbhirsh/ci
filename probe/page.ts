import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { ghApi } from '../lib/comment.ts';
import { PAGE_MARK } from '../visual-review/table.ts';
import { addPage } from '../visual-review/before-after/publish.ts';

for (const [dir, shade] of [
  ['probe/before', 40],
  ['probe/after', 200],
] as const) {
  mkdirSync(dir, { recursive: true });
  const img = new PNG({ width: 40, height: 80 });
  img.data.fill(shade);
  writeFileSync(`${dir}/home-dark.png`, PNG.sync.write(img));
}
mkdirSync('probe/handoff', { recursive: true });
writeFileSync('probe/handoff/attach.json', JSON.stringify({ record: {}, section: PAGE_MARK }));
const change = { file: 'home-dark.png', kind: 'changed', ratio: 1 };
await addPage({
  request: {
    kind: 'pr',
    number: 0,
    run: 1,
    over: false,
    runUrl: 'x',
    rows: [{ label: 'home, phone', width: 160, state: 'home', size: 'phone', change }] as never,
    before: 'probe/before',
    after: 'probe/after',
  },
  handoffDir: 'probe/handoff',
  repo: process.env.GITHUB_REPOSITORY as string,
  runId: process.env.GITHUB_RUN_ID as string,
  api: ghApi,
});
console.log(readFileSync('probe/handoff/attach.json', 'utf8'));
