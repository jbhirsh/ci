import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { blocks } from '../describe/describe.ts';
import { attach, readHandoff } from './attach.ts';
import { parseRecord, recordLine } from './record.ts';
import type { Io } from './attach.ts';
import { HEAD, RECORD, REPO, handoff } from './test-attach-leftover.ts';

const LINK = (i: number) => `https://github.com/user-attachments/assets/0000000${i}-aaaa-bbbb-cccc-dddddddddddd`;

/** A description and a gh that attaches as gh does (rewriting the path), plus what `after` adds. */
function github(body: string, afterUpload: (text: string) => string = (t) => t) {
  const state = { body, edits: [] as string[], uploaded: false, readsAfter: 0 };
  const io: Io = {
    repo: REPO,
    dir: '',
    api: (method, route, data) => {
      if (route === `repos/${REPO}/pulls/5`) return { head: { sha: HEAD } };
      if (method === 'GET') {
        if (state.uploaded) state.readsAfter++;
        return { body: state.body, state: 'open' };
      }
      state.body = (data as { body: string }).body;
      state.edits.push(state.body);
      return {};
    },
    gh: (args) => {
      const text = readFileSync(args[args.indexOf('--body-file') + 1], 'utf8');
      const files = args.filter((_, i) => args[i - 1] === '--attach');
      state.body = afterUpload(files.reduce((t, f, i) => t.replaceAll(`](${f})`, `](${LINK(i + 1)})`), text));
      state.edits.push(state.body);
      state.uploaded = true;
      return { status: 0, stdout: '', stderr: '' };
    },
    hide: () => undefined,
    log: () => undefined,
  };
  return { io, state };
}

describe('attach: only its own block names the uploaded pictures', () => {
  it("takes each picture's link from visual review's block, not from another image of the same name", () => {
    const { h, dir } = handoff();
    const old = blocks.write('Goal.', 'visual-review', recordLine({ ...RECORD, assets: [] }));
    const foreign = `${old}\n\n![01](https://github.com/user-attachments/assets/deadbeef-0000)\n`;
    const g = github(foreign);
    g.io.dir = dir;
    expect(attach(h, g.io)).toBe('written');
    expect(parseRecord(g.state.body)?.assets).toEqual(['00000001-aaaa-bbbb-cccc-dddddddddddd']);
  });

  it('stages the record line with no assets yet, in the upload edit', () => {
    const { h, dir } = handoff();
    const g = github('Goal.');
    g.io.dir = dir;
    attach(h, g.io);
    expect(parseRecord(g.state.edits[0])).toEqual({ ...RECORD, assets: [] });
  });
});

describe('attach: what gh appended is dropped only from the body it appended to', () => {
  const appended = (t: string) => `${t.trimEnd()}\n\n![x](https://github.com/user-attachments/assets/abcdef12)\n`;

  it('drops it when nobody else edited the description meanwhile', () => {
    const { h, dir } = handoff();
    const g = github('Goal.', appended);
    g.io.dir = dir;
    attach(h, g.io);
    expect(g.state.body).not.toContain('abcdef12');
  });

  it("keeps someone else's edit made after the upload", () => {
    const { h, dir } = handoff();
    const g = github('Goal.', appended);
    g.io.dir = dir;
    const read = g.io.api;
    let n = 0;
    // the description is edited by a person right after the upload was read back
    g.io.api = (method, route, data) => {
      if (method === 'GET' && route === `repos/${REPO}/issues/5` && g.state.uploaded && ++n === 2)
        g.state.body = `${g.state.body.trimEnd()}\n\nMy note.\n`;
      return read(method, route, data);
    };
    attach(h, g.io);
    expect(g.state.body).toContain('My note.');
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('attach: what it says when it edits nothing', () => {
  it('names the head a PR has moved on from by its first seven characters', () => {
    const { h, dir } = handoff();
    const g = github('Goal.');
    g.io.dir = dir;
    const logs: string[] = [];
    g.io.log = (l) => logs.push(l);
    g.io.api = (method, route) =>
      route.endsWith('/pulls/5') ? { head: { sha: 'b'.repeat(40) } } : { body: '', state: 'open' };
    expect(attach(h, g.io)).toBe('stale');
    expect(logs).toEqual(['visual-review: #5 has moved on from aaaaaaa: edits nothing']);
  });

  it("says a mockup issue shows a newer run's table", () => {
    const { h, dir } = handoff();
    const issue = { ...h, kind: 'issue' as const, number: 9, pictures: [] };
    const newer = blocks.write('Plan.', 'visual-review', recordLine({ ...RECORD, run: 8, assets: [] }));
    const g = github(newer);
    g.io.dir = dir;
    const logs: string[] = [];
    g.io.log = (l) => logs.push(l);
    g.io.api = () => ({ body: newer, state: 'open' });
    expect(attach(issue, g.io)).toBe('stale');
    expect(logs).toEqual(['visual-review: #9 shows mockup run 8, newer than 7']);
  });
});

describe('readHandoff: text that only reads as text', () => {
  it('refuses a head or a record commit that is a list holding one', () => {
    const { h, dir } = handoff();
    const write = (over: object) => writeFileSync(path.join(dir, 'attach.json'), JSON.stringify({ ...h, ...over }));
    write({});
    expect(readHandoff(dir)?.number).toBe(5);
    write({ head: [HEAD] });
    expect(() => readHandoff(dir)).toThrow(/isn't a hand-off/);
    write({ record: { ...RECORD, sha: [HEAD] } });
    expect(() => readHandoff(dir)).toThrow(/isn't a hand-off/);
  });
});
