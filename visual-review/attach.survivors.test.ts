// attach.ts: the whole of each pattern it reads a hand-off and an uploaded image by, and the gh
// call that hides an old comment.

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { partMarker } from '../describe/describe.ts';

const run = vi.hoisted(() => ({
  calls: [] as { file: string; args: string[]; options: unknown }[],
}));
vi.mock('node:child_process', async (importActual) => ({
  ...(await importActual<typeof import('node:child_process')>()),
  execFileSync: (file: string, args: string[], options: unknown) => {
    run.calls.push({ file, args, options });
    return '';
  },
}));

import { attach, main, readHandoff } from './attach.ts';
import type { Io } from './attach.ts';
import type { Handoff } from './review.ts';

const REPO = 'jbhirsh/app';
const HEAD = 'a'.repeat(40);
const ID = '00000001-aaaa-bbbb-cccc-dddddddddddd';
const LINK = `https://github.com/user-attachments/assets/${ID}`;
const RECORD: Handoff['record'] = {
  sha: HEAD,
  fingerprint: '1234abcd',
  format: 4,
  layout: 'abcd1234',
  run: 7,
};

function handoff(over: Record<string, unknown> = {}) {
  const h = {
    version: 1,
    kind: 'pr',
    number: 5,
    head: HEAD,
    run: 7,
    record: RECORD,
    section: [partMarker('head'), 'Visual changes: 1 screen changed'].join('\n'),
    pictures: ['01.png'],
    assets: [] as string[],
    legacy: [] as string[],
    ...over,
  };
  const dir = mkdtempSync(path.join(tmpdir(), 'vr-attach-s-'));
  for (const p of h.pictures as string[]) writeFileSync(path.join(dir, String(p)), 'png');
  writeFileSync(path.join(dir, 'attach.json'), JSON.stringify(h));
  return { h: h as unknown as Handoff, dir };
}

afterEach(() => {
  run.calls.length = 0;
});

describe('readHandoff: each pattern in whole', () => {
  const refused = (over: Record<string, unknown>) => {
    const { dir } = handoff(over);
    return () => readHandoff(dir);
  };

  it('refuses a name, a commit, a fingerprint or an asset with more or less around the part that fits', () => {
    for (const over of [
      { pictures: ['01.png.bak'] },
      { pictures: ['x01.png'] },
      { pictures: ['1.png'] },
      { head: `${HEAD}0` },
      { head: `z${HEAD}` },
      { record: { ...RECORD, sha: `${HEAD}0` } },
      { record: { ...RECORD, sha: `z${HEAD}` } },
      { record: { ...RECORD, fingerprint: '1234abcd0' } },
      { record: { ...RECORD, fingerprint: 'z1234abcd' } },
      { record: { ...RECORD, layout: 'abcd12340' } },
      { record: { ...RECORD, layout: 'zabcd1234' } },
      { assets: [`${ID}!`] },
      { assets: [`z${ID}`] },
      { assets: ['-abcdef12'] },
      { assets: ['abcdef1'] },
      { assets: [`a${'b'.repeat(64)}`] },
    ])
      expect(refused(over), JSON.stringify(over)).toThrow(/isn't a hand-off/);
  });

  it('takes the longest and the shortest asset it allows', () => {
    const { dir } = handoff({ assets: ['abcdef12', `a${'b'.repeat(63)}`] });
    expect(readHandoff(dir)?.assets).toHaveLength(2);
  });
});

describe('attach: which lines are an uploaded picture', () => {
  const upload = (rewrite: (text: string) => string) => {
    const { h, dir } = handoff();
    let body = 'Goal.';
    const io: Io = {
      repo: REPO,
      dir,
      api: (method, route, data) => {
        if (route === `repos/${REPO}/pulls/5`) return { head: { sha: HEAD } };
        if (method === 'PATCH') body = (data as { body: string }).body;
        return { body };
      },
      gh: (args) => {
        body = rewrite(readFileSync(args[args.indexOf('--body-file') + 1], 'utf8'));
        return { status: 0, stdout: '', stderr: '' };
      },
      hide: () => undefined,
      log: () => undefined,
    };
    return () => attach(h, io);
  };

  it('counts a line that is the picture’s link, and no more', () => {
    expect(upload((t) => t.replace('](./01.png)', `](${LINK})`))()).toBe('written');
  });

  it('does not count a link with text before or after it on its line', () => {
    expect(upload((t) => t.replace('![01](./01.png)', `see ![01](${LINK})`))).toThrow(
      /no link for 01\.png/,
    );
    expect(upload((t) => t.replace('![01](./01.png)', `![01](${LINK}) more`))).toThrow(
      /no link for 01\.png/,
    );
  });
});

describe('main: hiding an old comment', () => {
  it('asks gh to mark it outdated, with the job’s own token and a limit on the wait', () => {
    const { dir } = handoff({ pictures: [], legacy: ['NODE1'] });
    const api = (method: string, route: string, data?: unknown) =>
      route.includes('pulls')
        ? { head: { sha: HEAD } }
        : { body: (data as { body?: string })?.body ?? '' };
    main({ HANDOFF_DIR: dir, GITHUB_REPOSITORY: REPO, KIND: 'pr', NUMBER: '5' }, { api });
    expect(run.calls).toHaveLength(1);
    const [call] = run.calls;
    expect(call.file).toBe('gh');
    expect(call.args.slice(0, 2)).toEqual(['api', 'graphql']);
    expect(call.args).toContain('id=NODE1');
    expect(call.args.join(' ')).toContain('minimizeComment');
    expect(call.options).toEqual({ stdio: ['ignore', 'ignore', 'inherit'], timeout: 30_000 });
  });
});
