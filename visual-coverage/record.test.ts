import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pngsSince, recordCoverage } from './record.ts';
import type { Page } from './crawl.ts';

const root = () => mkdtempSync(path.join(tmpdir(), 'cov-'));
const info = (o: object = {}) => ({ title: 't', parallelIndex: 2, annotations: [], ...o });
const page = (url: string, open: unknown[] = []) =>
  ({ url: () => url, evaluate: async () => open }) as unknown as Page & { url(): string };

function shot(base: string, rel: string, at: number) {
  const f = path.join(base, 'visual-shots', rel);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, 'png');
  utimesSync(f, at / 1000, at / 1000);
}

describe('pngsSince', () => {
  it('finds nothing in a folder that does not exist yet', () => {
    expect(pngsSince(root(), 'visual-shots', 0)).toEqual([]);
  });

  it('lists the pictures written since, as paths from the root, never the sidecar', () => {
    const base = root();
    shot(base, 'a-snapshots/old.png', 1000);
    shot(base, 'a-snapshots/new.png', 5000);
    shot(base, 'coverage/x.png', 5000);
    expect(pngsSince(base, 'visual-shots', 2000)).toEqual([
      path.join('visual-shots', 'a-snapshots', 'new.png'),
    ]);
  });
});

describe('recordCoverage, the edges', () => {
  it('includes a picture written at the very moment the test started, and says nothing of why when none was given', async () => {
    const base = root();
    shot(base, 'a-snapshots/s.png', 5000);
    await recordCoverage(page('http://x/'), info(), 5000, base);
    const line = JSON.parse(
      readFileSync(path.join(base, 'visual-shots/coverage/shots-2.jsonl'), 'utf8'),
    );
    expect(line.pngs).toHaveLength(1);
    expect(line.why).toBeUndefined();
  });
});

describe('recordCoverage', () => {
  it('writes nothing for a test that took no shot', async () => {
    const base = root();
    mkdirSync(path.join(base, 'visual-shots'), { recursive: true });
    await recordCoverage(page('http://x/a'), info(), 0, base);
    expect(() => readFileSync(path.join(base, 'visual-shots/coverage/shots-2.jsonl'))).toThrow();
  });

  it('writes the page, what was open, the pictures, and how the test says it was made', async () => {
    const base = root();
    shot(base, 'a-snapshots/s.png', 5000);
    await recordCoverage(
      page('http://x/rules/catan?p=3', [{ role: 'dialog', name: 'Add' }]),
      info({ annotations: [{ type: 'why', description: 'filled' }] }),
      2000,
      base,
    );
    // A generated test writes its own lines, so the fixture adds none for it.
    await recordCoverage(
      page('http://x/'),
      info({ annotations: [{ type: 'generated' }] }),
      2000,
      base,
    );
    const lines = readFileSync(path.join(base, 'visual-shots/coverage/shots-2.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual({
      name: 't',
      path: '/rules/catan',
      open: [{ role: 'dialog', name: 'Add' }],
      pngs: [path.join('visual-shots', 'a-snapshots', 's.png')],
      generated: false,
      why: 'filled',
    });
  });
});
