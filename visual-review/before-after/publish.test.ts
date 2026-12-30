import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PAGE_MARK } from '../table.ts';
import { gifKey } from './gifs.ts';
import { addPage, buildPage, uploadFile } from './publish.ts';
import type { PageRequest } from '../review-types.ts';
import type { Json } from '../../lib/test-json.ts';

const uploadArtifact = vi.fn();
vi.mock('@actions/artifact', () => ({
  DefaultArtifactClient: class {
    uploadArtifact = uploadArtifact;
  },
}));

const request: PageRequest = {
  kind: 'pr',
  number: 7,
  run: 99,
  rows: [],
  gifs: [],
  before: 'b',
  after: 'a',
  over: false,
  runUrl: 'https://github.com/o/r/actions/runs/99',
};

const handoff = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'h-'));
  writeFileSync(
    path.join(dir, 'attach.json'),
    JSON.stringify({ record: { sha: 's' }, section: `table\n\n${PAGE_MARK}` }),
  );
  return dir;
};
const read = (dir: string) => JSON.parse(readFileSync(path.join(dir, 'attach.json'), 'utf8')) as Json;
const args = (dir: string, more: object = {}) => ({
  request,
  handoffDir: dir,
  repo: 'o/App',
  runId: '55',
  api: () => ({ expires_at: '2027-03-01T10:00:00Z' }),
  build: (_: PageRequest, o: { title: string; until: string }) =>
    Promise.resolve({
      html: `${o.title} ${o.until}`,
      missing: [],
    }),
  upload: vi.fn(() => Promise.resolve(8)),
  now: Date.parse('2026-12-22T00:00:00Z'),
  ...more,
});

describe('addPage', () => {
  it('uploads the page and puts its link, and the day it ends, where the mark was', async () => {
    const dir = handoff();
    const a = args(dir);
    await addPage(a);
    const [name, file] = a.upload.mock.calls[0] as unknown as [string, string];
    expect(name).toBe('before-after-pr-7-99-1.html');
    expect(readFileSync(file, 'utf8')).toBe('App#7 Mar 22');
    expect(read(dir)).toEqual({
      record: { sha: 's', page: '55.8.2027-03-01' },
      section:
        'table\n\n**[Every screen, before and after](https://github.com/o/App/actions/runs/55/artifacts/8)** (works until Mar 1).',
    });
  });

  it('names the GIFs the page holds, and none when one is missing', async () => {
    const gifs = [{ name: 'pad', side: 'after' as const, id: 'abcdef12' }];
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    for (const [missing, page] of [
      [[], `55.8.2027-03-01.${gifKey(gifs)}`],
      [['pad after: 404'], '55.8.2027-03-01'],
    ] as const) {
      const dir = handoff();
      await addPage(
        args(dir, { request: { ...request, gifs }, build: () => Promise.resolve({ html: '', missing: [...missing] }) }),
      );
      expect(read(dir).record.page).toBe(page);
    }
    expect(log).toHaveBeenCalledExactlyOnceWith("::warning::a GIF isn't on the before-and-after page: pad after: 404");
    log.mockRestore();
  });

  it('takes the day it asked for when GitHub names none', async () => {
    const dir = handoff();
    await addPage(args(dir, { api: () => ({}) }));
    expect(read(dir).record.page).toBe('55.8.2027-03-22');
  });

  it("leaves the run's link, only when not all pictures are shown, and fails saying why", async () => {
    const upload = () => {
      return Promise.reject(new Error('no token'));
    };
    const dir = handoff();
    await expect(addPage(args(dir, { upload }))).rejects.toMatchObject({
      message: "the before-and-after page couldn't be made: no token",
      cause: expect.objectContaining({ message: 'no token' }) as unknown,
    });
    expect(read(dir)).toEqual({ record: { sha: 's' }, section: 'table\n\n' });
    const over = handoff();
    await expect(addPage(args(over, { upload, request: { ...request, over: true } }))).rejects.toThrow();
    expect(read(over).section).toBe(`table\n\n[Full set of screenshots](${request.runUrl}).`);
  });
});

describe('buildPage and uploadFile', () => {
  it('builds a page with its title and last day', async () => {
    const { html } = await buildPage(request, { title: 'App#7', until: 'Mar 22', repo: 'o/App' });
    expect(html).toContain('App#7: before and after');
    expect(html).toContain('"until":"Mar 22"');
  });

  it('uploads the one file unzipped, from its own folder, and refuses no id', async () => {
    uploadArtifact.mockResolvedValueOnce({ id: 3 }).mockResolvedValueOnce({});
    await expect(uploadFile('p.html', '/tmp/x/p.html')).resolves.toBe(3);
    expect(uploadArtifact).toHaveBeenCalledWith('p.html', ['/tmp/x/p.html'], '/tmp/x', {
      skipArchive: true,
      retentionDays: 90,
    });
    await expect(uploadFile('p.html', '/tmp/x/p.html')).rejects.toThrow('named no artifact');
  });
});
