import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ownPngs, partsNow, pngsSince, recordCoverage, suffixOf } from './record.ts';
import type { Page } from './crawl.ts';
import type { Json } from '../lib/test-json.ts';

const root = () => mkdtempSync(path.join(tmpdir(), 'cov-'));
const info = (o: object = {}) => ({
  title: 't',
  parallelIndex: 2,
  project: { name: 'p' },
  annotations: [],
  ...o,
});
const page = (url: string, open: unknown[] = []) =>
  ({ url: () => url, evaluate: () => Promise.resolve(open) }) as unknown as Page & { url(): string };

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
    expect(pngsSince(base, 'visual-shots', 2000)).toEqual([path.join('visual-shots', 'a-snapshots', 'new.png')]);
  });
});

describe('recordCoverage, the edges', () => {
  it('includes a picture written at the very moment the test started, and says nothing of why when none was given', async () => {
    const base = root();
    shot(base, 'a-snapshots/s.png', 5000);
    await recordCoverage(page('http://x/'), info(), 5000, base);
    const line = JSON.parse(readFileSync(path.join(base, 'visual-shots/coverage/shots-2.jsonl'), 'utf8')) as Json;
    expect(line.pngs).toHaveLength(1);
    expect(line.why).toBeUndefined();
  });
});

describe('recordCoverage', () => {
  it('marks what a test annotated `owner` shows, as the crawl marks her screens', async () => {
    const base = root();
    shot(base, 'a-snapshots/s.png', 5000);
    await recordCoverage(
      page('http://x/', [{ role: 'dialog', name: 'Edit' }]),
      info({ annotations: [{ type: 'owner' }] }),
      2000,
      base,
    );
    const line = JSON.parse(readFileSync(path.join(base, 'visual-shots/coverage/shots-2.jsonl'), 'utf8')) as Json;
    expect(line.open).toEqual([
      { role: 'dialog', name: 'Edit' },
      { role: 'as', name: 'owner' },
    ]);
  });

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
    await recordCoverage(page('http://x/'), info({ annotations: [{ type: 'generated' }] }), 2000, base);
    const lines = readFileSync(path.join(base, 'visual-shots/coverage/shots-2.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Json);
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

describe('suffixOf', () => {
  it('is the project and the platform, then the extension', () => {
    expect(suffixOf({ name: 'visual-phone' })).toBe(`-visual-phone-${process.platform}.png`);
  });
});

describe('ownPngs', () => {
  const S = '-p-linux.png';
  const at = (f: string) => path.join('visual-shots', f);

  it('keeps only the pictures named for the test, with or without a theme', () => {
    const all = ['rules-dark', 'rules-light', 'rules', 'rules-loading-dark', 'ruless-dark', 'other-dark'];
    expect(
      ownPngs(
        all.map((n) => at(n + S)),
        'rules',
        S,
      ),
    ).toEqual(['rules-dark', 'rules-light', 'rules'].map((n) => at(n + S)));
  });

  it('leaves out a picture of another project', () => {
    expect(ownPngs([at('a-dark-q-linux.png'), at('a-dark-p-linux.png')], 'a', S)).toEqual([at('a-dark-p-linux.png')]);
  });

  it('keeps every picture when none is named for the test', () => {
    const all = [at('x' + S), at('y' + S)];
    expect(ownPngs(all, 'z', S)).toEqual(all);
  });

  it('is what a recorded line holds', async () => {
    const base = root();
    shot(base, 'a-snapshots/t-dark-p-' + process.platform + '.png', 5000);
    shot(base, 'a-snapshots/u-dark-p-' + process.platform + '.png', 5000);
    await recordCoverage(page('http://x/'), info(), 0, base);
    const line = JSON.parse(readFileSync(path.join(base, 'visual-shots/coverage/shots-2.jsonl'), 'utf8')) as Json;
    expect(line.pngs).toEqual([path.join('visual-shots', 'a-snapshots', `t-dark-p-${process.platform}.png`)]);
  });
});

describe('the labelled parts', () => {
  const at = { width: 402, parts: [{ name: 'toolbar', x: 0, y: 0, w: 402, h: 44 }] };
  const answering = (parts: () => unknown) =>
    ({
      url: () => 'http://x/',
      evaluate: (script: string) => Promise.resolve(script.includes('data-lint-name') ? parts() : []),
    }) as unknown as Page & { url(): string };
  const line = async (title: string, file: string, parts: () => unknown) => {
    const base = root();
    shot(base, `a-snapshots/${file}`, 5000);
    await recordCoverage(answering(parts), info({ title }), 0, base);
    return JSON.parse(readFileSync(path.join(base, 'visual-shots/coverage/shots-2.jsonl'), 'utf8')) as Json;
  };
  const file = `home-dark-p-${process.platform}.png`;

  it('are written for a test whose pictures are of one screen', async () => {
    await expect(line('home', file, () => at)).resolves.toMatchObject(at);
  });

  it('are left out when one picture of several is of another screen, or the page answers nothing', async () => {
    const base = root();
    shot(base, `a-snapshots/${file}`, 5000);
    shot(base, `a-snapshots/home-light-p-${process.platform}.png`, 5000);
    await recordCoverage(
      answering(() => at),
      info({ title: 'home' }),
      0,
      base,
    );
    await expect(line('home', file, () => undefined)).resolves.not.toHaveProperty('parts');
  });

  it('are left out when only some pictures are named for the test', async () => {
    const base = root();
    shot(base, `a-snapshots/${file}`, 5000);
    shot(base, `a-snapshots/other-p-${process.platform}.png`, 5000);
    await recordCoverage(
      answering(() => at),
      info({ title: 'nothing' }),
      0,
      base,
    );
    const written = readFileSync(path.join(base, 'visual-shots/coverage/shots-2.jsonl'), 'utf8');
    expect(JSON.parse(written) as Json).not.toHaveProperty('parts');
  });

  it('are left out for pictures of several screens, and when reading them fails', async () => {
    await expect(line('tour', file, () => at)).resolves.not.toHaveProperty('parts');
    const broken = () => {
      throw new Error('page closed');
    };
    await expect(line('home', file, broken)).resolves.not.toHaveProperty('parts');
  });
});

describe('partsNow', () => {
  const answering = (answer: () => unknown) => ({ evaluate: () => Promise.resolve(answer()) }) as unknown as Page;
  it('gives the width and parts, each empty when the page answers nothing', async () => {
    await expect(partsNow(answering(() => ({ width: 1, parts: [] })))).resolves.toStrictEqual({ width: 1, parts: [] });
    await expect(partsNow(answering(() => undefined))).resolves.toStrictEqual({ width: undefined, parts: undefined });
  });
  it('gives nothing at all when the page cannot be read', async () => {
    const broken = answering(() => {
      throw new Error('closed');
    });
    await expect(partsNow(broken)).resolves.toStrictEqual({});
  });
});
