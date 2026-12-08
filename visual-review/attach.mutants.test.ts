import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import { partMarker } from '../describe/describe.ts';

const gh = vi.hoisted(() => ({ calls: [] as { args: string[]; options: unknown }[] }));
vi.mock('../lib/gh.ts', async (importActual) => ({
  ...(await importActual<typeof import('../lib/gh.ts')>()),
  commandIn: () => (args: string[], options: unknown) => {
    gh.calls.push({ args, options });
    return { status: 0, stdout: '', stderr: '' };
  },
}));

import { attach, main, readHandoff, withoutAppended } from './attach.ts';
import type { Io } from './attach.ts';
import type { Handoff } from './review.ts';

const FILE = fileURLToPath(new URL('./attach.ts', import.meta.url));
const REPO = 'jbhirsh/app';
const HEAD = 'a'.repeat(40);
const LINK = (i: number) =>
  `https://github.com/user-attachments/assets/0000000${i}-aaaa-bbbb-cccc-dddddddddddd`;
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
  const dir = mkdtempSync(path.join(tmpdir(), 'vr-attach-m-'));
  for (const p of h.pictures as string[]) writeFileSync(path.join(dir, String(p)), 'png');
  writeFileSync(path.join(dir, 'attach.json'), JSON.stringify(h));
  return { h: h as unknown as Handoff, dir };
}

afterEach(() => {
  gh.calls.length = 0;
  vi.restoreAllMocks();
});

describe('readHandoff shapes', () => {
  const refused = (over: Record<string, unknown>) => {
    const { dir } = handoff(over);
    return () => readHandoff(dir);
  };
  it('reads a hand-off for an issue, and a legacy id of any length', () => {
    const { dir } = handoff({ kind: 'issue', legacy: ['MDE6SXNzdWVDb21tZW50MTIzNDU2'] });
    expect(readHandoff(dir)?.kind).toBe('issue');
    expect(readHandoff(dir)?.legacy).toEqual(['MDE6SXNzdWVDb21tZW50MTIzNDU2']);
  });
  it('refuses a version, a run, a fingerprint or a layout that is not right', () => {
    for (const over of [
      { version: 2 },
      { run: 0 },
      { run: 1.5 },
      { number: 1.5 },
      { record: { ...RECORD, fingerprint: 12345678 } },
      { record: { ...RECORD, layout: 12345678 } },
      { record: { ...RECORD, layout: 'zz' } },
      { record: { ...RECORD, sha: 'abc' } },
      { record: { ...RECORD, format: 0 } },
      { record: { ...RECORD, run: 0 } },
      { record: undefined },
      { head: 5 },
      { legacy: [5] },
      { legacy: [' x'] },
      { legacy: ['x '] },
      { legacy: ['x y'] },
      { legacy: 'x' },
      { assets: [5] },
      { assets: 'x' },
      { pictures: [5] },
    ])
      expect(refused(over), JSON.stringify(over)).toThrow(/isn't a hand-off/);
  });
});

describe('withoutAppended in detail', () => {
  it('keeps a body that does not start with what was meant, even when only images follow its length', () => {
    expect(withoutAppended(`xx![x](${LINK(1)})`, 'ab')).toBe(`xx![x](${LINK(1)})`);
  });
  it('cuts several images in a row, and leaves text that follows them', () => {
    expect(withoutAppended(`A\n![x](${LINK(1)})\n![y](${LINK(2)})\n`, 'A\n')).toBe('A\n');
    expect(withoutAppended(`A\n![x](${LINK(1)})\nmine`, 'A\n')).toBe(`A\n![x](${LINK(1)})\nmine`);
    expect(withoutAppended(`A\nmine ![x](${LINK(1)})`, 'A\n')).toBe(`A\nmine ![x](${LINK(1)})`);
  });
});

function github(body: string) {
  const logs: string[] = [];
  const hidden: string[] = [];
  const io: Io = {
    repo: REPO,
    dir: '',
    api: (method, route, data) => {
      if (route === `repos/${REPO}/pulls/5`) return { head: { sha: HEAD } };
      if (method === 'PATCH') body = (data as { body: string }).body;
      return { body, state: 'open' };
    },
    gh: () => ({ status: 0, stdout: '', stderr: '' }),
    hide: (id) => hidden.push(id),
    log: (l) => logs.push(l),
  };
  return { io, logs, hidden, body: () => body };
}

describe('attach logs and reads only its own block', () => {
  it('says how many old upload comments it hid, and nothing when there are none', () => {
    const { h } = handoff({ pictures: [], assets: ['0000000a-1111'], legacy: ['N1', 'N2'] });
    const g = github('Goal.');
    attach(h, g.io);
    expect(g.hidden).toEqual(['N1', 'N2']);
    expect(g.logs).toContain('visual-review: hid 2 upload comment(s) from before ci#144');
    const none = handoff({ pictures: [], assets: ['0000000a-1111'] });
    const g2 = github('Goal.');
    attach(none.h, g2.io);
    expect(g2.logs.filter((l) => l.includes('upload comment'))).toEqual([]);
  });
  it('says why it edits nothing: a closed issue, a newer run', () => {
    const issue = handoff({ kind: 'issue', number: 9, pictures: [] });
    const closed: Io = {
      ...github('x').io,
      api: () => ({ state: 'closed', body: '' }),
    };
    const logs: string[] = [];
    closed.log = (l) => logs.push(l);
    expect(attach(issue.h, closed)).toBe('stale');
    expect(logs).toEqual(['visual-review: #9 is no open issue now: edits nothing']);
  });
});

describe('main wiring', () => {
  const env = (over: Record<string, string>) => ({
    GITHUB_REPOSITORY: REPO,
    KIND: 'pr',
    NUMBER: '5',
    ...over,
  });
  it('refuses a missing folder and a repository that is not owner/name', () => {
    const { dir } = handoff();
    expect(() => main(env({ HANDOFF_DIR: '' }))).toThrow(/needs HANDOFF_DIR/);
    for (const repo of ['a/b/c', '!a/b', 'a b/c', 'a', '/b', 'a/'])
      expect(() => main(env({ HANDOFF_DIR: dir, GITHUB_REPOSITORY: repo }))).toThrow(
        /needs HANDOFF_DIR/,
      );
    expect(() => main({ HANDOFF_DIR: dir, KIND: 'pr', NUMBER: '5' })).toThrow(/needs HANDOFF_DIR/);
  });
  it('says so when the review handed nothing off', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const api = () => ({ total_count: 0 });
    expect(main(env({ HANDOFF_DIR: path.join(tmpdir(), 'vr-none-m') }), { api })).toBeNull();
    expect(log).toHaveBeenCalledWith(
      'visual-review: the review handed nothing off: nothing to attach',
    );
  });
  it('runs gh with the upload token as GH_TOKEN, keeping the rest of the environment', () => {
    const { dir } = handoff();
    const api = (_m: string, route: string) =>
      route.includes('pulls') ? { head: { sha: HEAD } } : { body: '', state: 'open' };
    expect(() =>
      main(env({ HANDOFF_DIR: dir, UPLOAD_TOKEN: 'tok-123' }), { api, hide: () => undefined }),
    ).toThrow();
    expect(gh.calls.length).toBeGreaterThan(0);
    const options = gh.calls[0].options as { env: Record<string, string> };
    expect(options.env.GH_TOKEN).toBe('tok-123');
    expect(options.env.PATH).toBe(process.env.PATH);
  });
  it('needs the upload token only to upload pictures', () => {
    const { dir } = handoff();
    expect(() => main(env({ HANDOFF_DIR: dir }))).toThrow(/BOT_PR_TOKEN is missing/);
  });
});

describe('attach.ts as a command', () => {
  it('prints how many pictures the hand-off has, or 0', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { dir } = handoff({ pictures: ['01.png', '02.png'] });
    await runAsScript(FILE, ['pictures'], { HANDOFF_DIR: dir });
    await runAsScript(FILE, ['pictures'], { HANDOFF_DIR: mkdtempSync(path.join(tmpdir(), 'e-')) });
    await runAsScript(FILE, ['pictures'], { HANDOFF_DIR: path.join(tmpdir(), 'vr-absent-m') });
    await runAsScript(FILE, ['pictures'], {});
    expect(log.mock.calls.map((c) => c[0])).toEqual([2, 0, 0, 0]);
  });
  it('attaches when asked for nothing in particular, and fails for want of its folder', async () => {
    await expect(runAsScript(FILE, [], {})).rejects.toThrow(/needs HANDOFF_DIR/);
    await expect(runAsScript(FILE, ['other'], {})).rejects.toThrow(/needs HANDOFF_DIR/);
  });
});
