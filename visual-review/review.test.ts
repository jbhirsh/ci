import { createHash } from 'node:crypto';
import { gifKey, gifRefs } from './before-after/gifs.ts';
import { describe, expect, it } from 'vitest';
import { PIXELS } from '../lib/pixels.ts';
import { readMark } from './status.ts';
import { testPng } from '../lib/test-pixels.ts';
import { SECTION, uploadMarker } from '../describe/describe.ts';
import { PAGE_MARK } from './table.ts';
import { BOT, review } from './review.ts';
import { UPLOAD_FORMAT } from './review-types.ts';
import type { PageRequest, Io } from './review-types.ts';
import { growth } from './review-publish.ts';
import { settings } from './settings.ts';
import type { Settings } from './settings.ts';
import {
  REPO,
  HEAD,
  BASE,
  MB,
  TICKED,
  OPEN,
  s,
  pushed,
  fake,
  PR,
  actions,
  recorded,
  firstResult,
} from './test-review.ts';

describe('review', () => {
  it('compares, hands off the pictures and the table, and passes a change the owner ticked', () => {
    const f = fake();
    expect(review(PR, { s, io: f.io })).toBe(5);
    expect(f.handoffs).toHaveLength(1);
    const { handoff, files } = f.handoffs[0];
    expect(handoff).toMatchObject({
      version: 1,
      kind: 'pr',
      number: 5,
      head: HEAD,
      run: 1,
      record: { sha: HEAD, format: UPLOAD_FORMAT, run: 1 },
      pictures: ['01.png', '02.png', '03.png'],
      assets: [],
      legacy: [],
    });
    expect(handoff.record.fingerprint).toMatch(/^[0-9a-f]{8}$/);
    expect(files.map((x) => x.name)).toEqual(handoff.pictures);
    // The before picture is main's shot and the after picture the PR's.
    expect(files.some((x) => x.bytes.equals(testPng()))).toBe(true);
    expect(files.some((x) => x.bytes.equals(testPng(10, 10, 5)))).toBe(true);
    expect(handoff.section).toContain('Visual changes: 1 screen changed');
    // Each picture by its local path, for attach to swap for its link.
    for (const p of handoff.pictures) expect(handoff.section).toContain(`src="./${p}"`);
    expect(f.posted()).toEqual({
      state: 'success',
      context: 'PR / Visual changes',
      description: expect.stringMatching(
        /^1 screen changed, approved \[vr:[0-9a-f]{8}@1000\+t~[0-9a-f]{8}\]$/,
      ) as unknown,
    });
    expect(f.enabled).toEqual([]);
    expect(f.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it("posts with the other app's token when the rule takes the status from it, and warns without one", () => {
    for (const appToken of ['t', undefined]) {
      const f = fake();
      const sent: unknown[] = [];
      const lines: string[] = [];
      const api: Io['api'] = (method, route, body, options) => {
        if (method === 'POST') sent.push(options);
        return f.io.api(method, route, body);
      };
      review(PR, { s, io: { ...f.io, api, statusApp: () => 424242, appToken, log: (l) => lines.push(l) } });
      expect(sent).toEqual([appToken ? { token: appToken } : undefined]);
      expect(lines.some((l) => l.includes('::warning::'))).toBe(!appToken);
    }
  });

  it('posts with the Actions token when the rule names no other app, even with an app token', () => {
    for (const statusApp of [undefined, () => undefined]) {
      const f = fake();
      const sent: unknown[] = [];
      const api: Io['api'] = (method, route, body, options) => {
        if (method === 'POST') sent.push(options);
        return f.io.api(method, route, body);
      };
      review(PR, { s, io: { ...f.io, api, appToken: 't', ...(statusApp ? { statusApp } : {}) } });
      expect(sent).toEqual([undefined]);
    }
  });

  it('hands off where a small change is and a zoom of it, not the screens', () => {
    const f = fake({
      shots: {
        1: { 'shots/a.png': testPng(200, 100) },
        2: { 'shots/a.png': testPng(200, 100, 3) },
      },
    });
    review(PR, { s, io: f.io });
    // Each picture is a real PNG: the zoom's crop, 30x30 pixels, enlarged 7 times.
    const sizes = f.handoffs[0].files.map(({ bytes }) => {
      const png = PIXELS.read(bytes);
      return [png.width, png.height];
    });
    expect(sizes).toEqual([
      [642, 210],
      [160, 80],
    ]);
    expect(f.handoffs[0].handoff.section).toContain('<!-- describe-part:fold:open -->');
    expect(f.handoffs[0].handoff.section).toContain('| Where | Zoom: before, after, diff |');
  });

  it("uploads nothing for the record's result, even on a new head, and renders it from the record's links", () => {
    const record = firstResult();
    const f = fake({
      body: recorded(record),
      routes: { [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [] },
    });
    review(PR, { s, io: f.io });
    const { handoff, files } = f.handoffs[0];
    expect(files).toEqual([]);
    expect(handoff.pictures).toEqual([]);
    expect(handoff.legacy).toEqual([]);
    expect(handoff.assets).toEqual(record.assets);
    expect(handoff.record).toEqual({ ...record, assets: undefined, run: 1 });
    expect(handoff.section).toContain('https://github.com/user-attachments/assets/0000aaaa-1111');
    expect(handoff.section).not.toContain('./0');
    expect(f.posted()?.state).toBe('success');
  });

  it('heads each screen with its name for a reader, on an upload and on a render from the record', () => {
    const state = 'route-rules-param-page-analyze-me-tab-game-end';
    const sidecar = Buffer.from(
      JSON.stringify({
        pngs: [`shots/${state}-phone.png`],
        path: '/rules/analyze-me',
        open: [
          { name: 'analyze-me', role: 'page' },
          { name: 'Fix #12 on www.a.b', role: 'tab' },
          { name: 'Game end', role: 'tab' },
        ],
      }),
    );
    const shot = `shots/${state}-phone.png`;
    const phones = settings({
      workflow: 'visual.yml',
      job: 'visual',
      folders: ['shots'],
      columns: [{ label: 'Phone', file: '{state}-phone.png' }],
    }) as Settings;
    const trees = {
      1: { [shot]: testPng(10, 10, 5), 'shots/coverage/shots-0.jsonl': sidecar },
      2: { [shot]: testPng() },
    };
    const first = fake({ shots: trees });
    review(PR, { s: phones, io: first.io });
    const { record, pictures, section } = first.handoffs[0].handoff;
    expect(section).toContain('<b>Analyze me, Fix #\u206012 on www\u2060.a.b, Game end</b>');
    expect(section).not.toContain(`<b>${state}</b>`);
    const again = fake({
      shots: trees,
      body: recorded({ ...record, assets: pictures.map((_, i) => `000${i}aaaa-1111`) }),
      routes: { [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [] },
    });
    review(PR, { s: phones, io: again.io });
    expect(again.handoffs[0].handoff.pictures).toEqual([]);
    expect(again.handoffs[0].handoff.section).toContain('<b>Analyze me, Fix #\u206012 on www\u2060.a.b, Game end</b>');
  });

  it('asks for the before-and-after page, and leaves room for its link, where one can be uploaded', () => {
    const f = fake();
    const asked: PageRequest[] = [];
    f.io.page = (request) => asked.push(request);
    review(PR, { s, io: f.io });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ kind: 'pr', number: 5, run: 1, over: false });
    expect(asked[0].rows.length).toBeGreaterThan(0);
    expect(f.handoffs[0].handoff.section).toContain(PAGE_MARK);
  });

  it('asks for no page with no screen to show', () => {
    const same = { 'shots/a.png': testPng() };
    const f = fake({ body: recorded(firstResult()), shots: { 1: same, 2: same } });
    const asked: PageRequest[] = [];
    f.io.page = (request) => asked.push(request);
    review(PR, { s, io: f.io });
    expect(f.handoffs).toHaveLength(1);
    expect(asked).toEqual([]);
  });

  it("links the record's page where none can be uploaded, and keeps it in the record", () => {
    const record = { ...firstResult(), page: '7.8.2027-01-01' };
    const f = fake({
      body: recorded(record),
      routes: { [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [] },
    });
    review(PR, { s, io: f.io });
    expect(f.handoffs[0].handoff.record.page).toBe(record.page);
    expect(f.handoffs[0].handoff.section).toContain('/actions/runs/7/artifacts/8)** (works until Jan 1).');
  });

  it('takes a page for gone on its last day, and asks for one only where one can be made', () => {
    const record = firstResult();
    for (const [until, asks] of [
      ['2027-01-16', 0],
      ['2027-01-15', 1],
    ] as const) {
      const f = fake({
        body: recorded({ ...record, page: `7.8.${until}` }),
        routes: { [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [] },
      });
      f.io.now = () => Date.parse('2027-01-15T00:00:00Z') / 1000;
      const asked: PageRequest[] = [];
      f.io.page = (request) => asked.push(request);
      review(PR, { s, io: f.io });
      expect(asked).toHaveLength(asks);
    }
    const none = fake({ body: recorded(record) });
    review(PR, { s, io: none.io });
    expect(none.handoffs[0].handoff.section).not.toContain(PAGE_MARK);
  });

  it('asks for another page when the description shows other GIFs than the page holds', () => {
    const record = firstResult();
    const gif = '![GIF: pad after](https://github.com/user-attachments/assets/abcdef12-0000)';
    const key = gifKey(gifRefs(gif));
    for (const [page, body, asks] of [
      ['7.8.2027-03-01', '', 0],
      ['7.8.2027-03-01', gif, 1],
      [`7.8.2027-03-01.${key}`, gif, 0],
      [`7.8.2027-03-01.${key}`, '', 1],
    ] as const) {
      const f = fake({
        body: `${recorded({ ...record, page })}\n\n${body}`,
        routes: { [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [] },
      });
      const asked: PageRequest[] = [];
      f.io.page = (request) => asked.push(request);
      review(PR, { s, io: f.io });
      expect(asked).toHaveLength(asks);
      if (asks) expect(asked[0].gifs).toEqual(gifRefs(body));
    }
  });

  it("keeps the record's page while GitHub still has it, and asks for another once it is gone", () => {
    const record = firstResult();
    for (const [until, asks] of [
      ['2027-01-01', 0],
      ['1969-01-01', 1],
    ] as const) {
      const f = fake({
        body: recorded({ ...record, page: `7.8.${until}` }),
        routes: { [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [] },
      });
      const asked: PageRequest[] = [];
      f.io.page = (request) => asked.push(request);
      review(PR, { s, io: f.io });
      expect(asked).toHaveLength(asks);
      const { section } = f.handoffs[0].handoff;
      if (asks) expect(section).toContain(PAGE_MARK);
      else expect(section).toContain(`/actions/runs/7/artifacts/8)** (works until Jan 1).`);
    }
  });

  it('uploads again for a record that lost its links, an old format or another layout', () => {
    const record = firstResult();
    for (const other of [
      { assets: [] },
      { format: 3 },
      // The app changed what counts as minor.
      { layout: 'ffffffff' },
    ]) {
      const f = fake({ body: recorded({ ...record, ...other }) });
      review(PR, { s, io: f.io });
      expect(f.handoffs[0].handoff.pictures).toHaveLength(3);
      expect(f.handoffs[0].handoff.legacy).toEqual([]);
    }
  });

  describe('over the upload limit (ci#209)', () => {
    /** BoardGames' columns, labelled as `phone` and `desktop` say. */
    const boardGames = (phone = 'Phone') =>
      settings({
        workflow: 'visual.yml',
        job: 'visual',
        folders: ['shots'],
        columns: [
          { label: phone, file: '{state}-visual-phone-webkit-linux.png' },
          { label: 'Desktop', file: '{state}-visual-webkit-linux.png' },
        ],
      }) as Settings;
    /** 20 states moved, each light on the phone and desktop and dark on the desktop, and one new. A state's dark shot is `<state>-dark`. */
    const over = () => {
      const pr: Record<string, Buffer> = {};
      const main: Record<string, Buffer> = {};
      for (let i = 0; i < 20; i++) {
        for (const name of ['visual-phone-webkit', 'visual-webkit', 'dark-visual-webkit']) {
          const file = `shots/s${String(i).padStart(2, '0')}-${name}-linux.png`;
          pr[file] = testPng(10, 10, 5);
          main[file] = testPng();
        }
      }
      for (const name of ['visual-phone-webkit', 'visual-webkit', 'dark-visual-webkit']) {
        pr[`shots/zz-new-${name}-linux.png`] = testPng();
      }
      pr['shots/zz-new-dark-visual-phone-webkit-linux.png'] = testPng();
      return { 1: pr, 2: main };
    };
    const altOf = (section: string, picture: string) => {
      const at = section.indexOf(`src="./${picture}" alt="`);
      if (at < 0) return undefined;
      const from = at + `src="./${picture}" alt="`.length;
      return section.slice(from, section.indexOf('"', from));
    };

    it('hands off the dark views first, new ones before changed ones, and names the screens left out', () => {
      const f = fake({ shots: over() });
      review(PR, { s: boardGames(), io: f.io });
      const { handoff, files } = f.handoffs[0];
      expect(files).toHaveLength(50);
      // The new screen's dark phone, then its dark desktop, then each changed screen's dark row whole.
      expect([1, 2, 3, 4].map((i) => altOf(handoff.section, `0${i}.png`))).toEqual([
        'zz-new-dark, phone, after',
        'zz-new-dark, desktop, after',
        's00-dark, desktop, after',
        's00-dark, desktop, before',
      ]);
      expect(handoff.section).toContain('Visual changes: 21 screens changed');
      expect(handoff.section).toContain('pictures not shown.**');
      expect(handoff.section).toContain('actions/runs/1)');
      // A screen with no picture keeps a line of its own, saying so.
      expect(handoff.section).toMatch(/<b>S19<\/b> · [^\n]*\n\nNot shown, too many pictures\./);
    });

    it('tells the page that there are more pictures than a description takes', () => {
      const f = fake({ shots: over() });
      const asked: PageRequest[] = [];
      f.io.page = (request) => asked.push(request);
      review(PR, { s: boardGames(), io: f.io });
      expect(asked[0].over).toBe(true);
    });

    it('counts screens, not their views, in the status', () => {
      const f = fake({ shots: over() });
      review(PR, { s: boardGames(), io: f.io });
      expect(f.handoffs[0].handoff.section).toContain('Visual changes: 21 screens changed');
      expect(f.posted()?.description).toMatch(/^21 screens changed/);
    });

    /** What a run over the limit hands off, its pictures uploaded. */
    const uploaded = () => {
      const first = fake({ shots: over() });
      review(PR, { s: boardGames(), io: first.io });
      const { record, pictures } = first.handoffs[0].handoff;
      return { ...record, assets: pictures.map((_, i) => `${String(i).padStart(4, '0')}aaaa-1111`) };
    };

    it("reuses the record's links for the same pictures", () => {
      const same = fake({ shots: over(), body: recorded(uploaded()) });
      review(PR, { s: boardGames(), io: same.io });
      expect(same.handoffs[0].files).toEqual([]);
      expect(same.handoffs[0].handoff.section).toContain('pictures not shown.**');
    });

    it('uploads again once a renamed column changes which pictures show', () => {
      const record = uploaded();
      // A phone column no longer read as a phone's: the same result, other pictures.
      const renamed = fake({ shots: over(), body: recorded(record) });
      review(PR, { s: boardGames('Small'), io: renamed.io });
      expect(renamed.handoffs[0].files).toHaveLength(50);
      expect(renamed.handoffs[0].handoff.record.layout).not.toBe(record.layout);
    });

    it('lays out a result that fits as it did before', () => {
      const f = fake();
      review(PR, { s, io: f.io });
      // Today's hash: the minor share, then each change's file and kind.
      const before = createHash('sha256').update(`${s.minor}\nshots/a.png big`).digest('hex').slice(0, 8);
      expect(f.handoffs[0].handoff.record.layout).toBe(before);
    });

    /** `moved` shots changed and `fresh` new ones, named so they sort in that order. */
    const counted = (moved: number, fresh: number) => {
      const pr: Record<string, Buffer> = {};
      const main: Record<string, Buffer> = {};
      for (let i = 0; i < moved; i++) {
        pr[`shots/m${String(i).padStart(2, '0')}.png`] = testPng(10, 10, 5);
        main[`shots/m${String(i).padStart(2, '0')}.png`] = testPng();
      }
      for (let i = 0; i < fresh; i++) pr[`shots/n${i}.png`] = testPng();
      return { 1: pr, 2: main };
    };
    /** The layout a record made before ci#209 holds: the minor share, then each row's file and kind. */
    const oldLayout = (moved: number, fresh: number) =>
      createHash('sha256')
        .update(
          [
            String(s.minor),
            ...Array.from({ length: fresh }, (_, i) => `shots/n${i}.png big`),
            ...Array.from({ length: moved }, (_, i) => `shots/m${String(i).padStart(2, '0')}.png big`),
          ].join('\n'),
        )
        .digest('hex')
        .slice(0, 8);
    /** A record of these shots' first upload, holding `layout`. */
    const madeBefore = (shots: ReturnType<typeof counted>, layout: string) => {
      const first = fake({ shots });
      review(PR, { s, io: first.io });
      const { record, pictures } = first.handoffs[0].handoff;
      const assets = pictures.map((_, i) => `${String(i).padStart(4, '0')}aaaa-1111`);
      return recorded({ ...record, layout, assets });
    };

    it('reuses a record made before ci#209 at exactly the limit, as nothing it picks has changed', () => {
      // 16 moved shots of 3 pictures each and 2 new of 1: 50.
      const shots = counted(16, 2);
      const f = fake({ shots, body: madeBefore(shots, oldLayout(16, 2)) });
      review(PR, { s, io: f.io });
      expect(f.handoffs[0].files).toEqual([]);
      expect(f.handoffs[0].handoff.record.layout).toBe(oldLayout(16, 2));
    });

    it('uploads again for a record made before ci#209 over the limit, whose links follow the old order', () => {
      const shots = counted(17, 2);
      const f = fake({ shots, body: madeBefore(shots, oldLayout(17, 2)) });
      review(PR, { s, io: f.io });
      expect(f.handoffs[0].files).toHaveLength(50);
      expect(f.handoffs[0].handoff.record.layout).not.toBe(oldLayout(17, 2));
    });

    it('counts a screen left out for pictures once, when the table is also trimmed to fit', () => {
      // 60 new long-named screens, one shot each: 50 get pictures, and their rows overflow the
      // description.
      const pr: Record<string, Buffer> = {};
      const main: Record<string, Buffer> = {};
      // Shots no column takes are named by their path, which can be long.
      const deep = ['a', 'b', 'c', 'd'].map((c) => c.repeat(250)).join('/');
      const png = testPng();
      for (let i = 0; i < 60; i++) pr[`shots/${deep}/${String(i).padStart(2, '0')}.png`] = png;
      const f = fake({ shots: { 1: pr, 2: main } });
      review(PR, { s: boardGames(), io: f.io });
      const { section } = f.handoffs[0].handoff;
      const rows = section.match(/^<b>/gm)?.length ?? 0;
      const trimmed = Number(/(?<!\d)(\d+) more screens? changed, not shown/.exec(section)?.[1]);
      expect(section).toContain('Visual changes: 60 screens changed');
      expect(section).toContain('**10 pictures not shown.**');
      expect(trimmed).toBeGreaterThan(0);
      expect(rows + trimmed).toBe(60);
    });
  });

  it('uploads once in the new form for a PR whose table came from an upload comment, which attach hides', () => {
    const record = firstResult();
    const f = fake({
      routes: {
        [`GET repos/${REPO}/issues/5/comments?per_page=100&page=1`]: [
          {
            id: 70,
            node_id: 'N',
            user: { login: 'jbhirsh' },
            body: `${uploadMarker(BOT, MB)}\nfingerprint: ${record.fingerprint}\nformat: 3\nlayout: ${record.layout}\n\n${SECTION}\ntable`,
          },
          // Not BOT_PR_TOKEN's: it doesn't count.
          {
            id: 71,
            node_id: 'X',
            user: { login: 'someone' },
            body: `${uploadMarker(BOT, MB)}\n\n${SECTION}\ntable`,
          },
        ],
      },
    });
    review(PR, { s, io: f.io });
    expect(f.handoffs[0].handoff).toMatchObject({
      legacy: ['N'],
      record: { format: UPLOAD_FORMAT },
    });
    expect(f.handoffs[0].files).toHaveLength(3);
  });

  it('fails a changed screen whose description had no Screens approved box, and keeps the mark', () => {
    const f = fake({ prBody: 'Mine.' });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
    expect(f.posted()?.description).toMatch(/^1 screen changed: tick "Screens approved"/);
    expect(f.posted()?.description).toMatch(/\[vr:[0-9a-f]{8}@\d+\+t~[0-9a-f]{8}\]$/);
  });

  it('fails a changed screen while its box is open, and leaves the description alone', () => {
    const f = fake({ prBody: OPEN, body: OPEN });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
    expect(f.posted()?.description).toMatch(/^1 screen changed: tick "Screens approved"/);
    expect(f.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  describe('the Screens approved box, there only when a screen changed', () => {
    const patched = (f: ReturnType<typeof fake>) =>
      (f.calls.find((c) => c.method === 'PATCH')?.body as { body: string } | undefined)?.body;

    it('is added, open, to a description without it', () => {
      const f = fake({ prBody: 'Mine.' });
      review(PR, { s, io: f.io });
      expect(patched(f)).toBe('Mine.\n\n## Checklist\n\n- [ ] **You:** Screens approved');
    });

    it('is taken out, ticked or not, when no screen changed', () => {
      const same = { 'shots/a.png': testPng() };
      const f = fake({ shots: { 1: same, 2: same }, prBody: TICKED, body: TICKED });
      review(PR, { s, io: f.io });
      expect(patched(f)).toBe('## Checklist\n\nNothing to do.');
      expect(f.posted()?.description).toBe('No visual changes');
    });

    it('is left as it is while there is no result', () => {
      const f = fake({ shots: { 1: null }, conclusion: 'failure', prBody: OPEN, body: OPEN });
      review(PR, { s, io: f.io });
      expect(f.calls.some((c) => c.method === 'PATCH')).toBe(false);
    });

    it("is left alone on a bot's PR", () => {
      const f = fake({ author: 'dependabot[bot]', typename: 'Bot' });
      review(PR, { s, io: f.io });
      expect(f.calls.some((c) => c.method === 'PATCH')).toBe(false);
    });
  });

  describe('what the coverage check asks (ci#317)', () => {
    const offered = (keys: string[]) =>
      Buffer.from(JSON.stringify({ offered: keys.map((key) => ({ key, steps: [] })) }));
    /** The head's shots offer a new screen the base's don't; `same` leaves the pictures alone. */
    const crawl = (same: boolean) => ({
      1: {
        'shots/a.png': same ? testPng() : testPng(10, 10, 5),
        'shots/b.png': testPng(),
        'coverage/offered-a.json': offered(['/', '/new']),
      },
      2: {
        'shots/a.png': testPng(),
        'shots/b.png': testPng(),
        'coverage/offered-a.json': offered(['/']),
      },
    });

    it('fails a new screen with no GIF, though its screens are approved', () => {
      const f = fake({ shots: crawl(false) });
      review(PR, { s, io: f.io });
      expect(f.posted()?.state).toBe('failure');
      expect(f.posted()?.description).toMatch(/^new: \/new has no GIF/);
      expect(f.posted()?.description).toMatch(/\[vr:[0-9a-f]{8}@\d+~[0-9a-f]{8}\]$/);
    });

    it('fails a PR with no changed screen too, marked so the head counts as looked at', () => {
      const f = fake({ shots: crawl(true), prBody: 'Mine.' });
      review(PR, { s, io: f.io });
      expect(f.posted()?.state).toBe('failure');
      expect(f.posted()?.description).toMatch(/^new: \/new has no GIF/);
      expect(readMark(f.posted()?.description)).not.toBeNull();
    });

    it('adds the No GIF needed box with what it would waive, and takes it out once a GIF has no use', () => {
      const f = fake({ shots: crawl(true), prBody: 'Mine.' });
      review(PR, { s, io: f.io });
      const patch = f.calls.find((c) => c.method === 'PATCH')?.body as { body: string };
      expect(patch.body).toContain('- [ ] **You:** No GIF needed: tick only if new: /new needs none');
      const stale = `${OPEN}\n- [ ] **You:** No GIF needed: old`;
      const g = fake({ prBody: stale, body: stale });
      review(PR, { s, io: g.io });
      expect((g.calls.find((c) => c.method === 'PATCH')?.body as { body: string }).body).toBe(OPEN);
    });

    it('passes once the owner ticked No GIF needed with a reason', () => {
      const body = `${TICKED}\n- [x] **You:** No GIF needed: only the crawl found it`;
      const f = fake({ shots: crawl(false), prBody: body, body });
      review(PR, { s, io: f.io });
      expect(f.posted()?.state).toBe('success');
      expect(f.posted()?.description).toMatch(/^1 screen changed, approved; GIF in place/);
    });

    it("opens every owner box on a head's first result, not only the screens one", () => {
      const ticked = `${TICKED}\n- [x] **You:** No GIF needed: old head`;
      const f = fake({ shots: crawl(false), statuses: [], prBody: ticked, body: ticked });
      review(PR, { s, io: f.io });
      expect(f.posted()?.state).toBe('failure');
      const patch = f.calls.find((c) => c.method === 'PATCH');
      expect(patch?.body).toEqual({ body: ticked.replaceAll('[x]', '[ ]') });
    });

    it("doesn't let the last head's waiver pass a new head with no changed screen", () => {
      const ticked = `${TICKED}\n- [x] **You:** No GIF needed: old head`;
      const f = fake({ shots: crawl(true), statuses: [], prBody: ticked, body: ticked });
      review(PR, { s, io: f.io });
      expect(f.posted()?.state).toBe('failure');
      expect(f.posted()?.description).toContain('has no GIF');
    });

    it("asks nothing of a bot's PR", () => {
      const f = fake({ shots: crawl(true), author: 'dependabot[bot]', typename: 'Bot' });
      review(PR, { s, io: f.io });
      expect(f.posted()?.description).toBe('No visual changes');
    });
  });

  it("opens the box again on a head's first result: a tick there is the last head's", () => {
    const f = fake({ statuses: [], prBody: TICKED, body: TICKED });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
    expect(f.posted()?.description).toMatch(/^1 screen changed: tick "Screens approved"/);
    const patch = f.calls.find((c) => c.method === 'PATCH');
    expect(patch?.body).toEqual({ body: OPEN });
  });

  it("opens a stale tick when main's shots only arrive on the second look", () => {
    const f = fake({
      statuses: [],
      prBody: TICKED,
      body: TICKED,
      routes: {
        [pushed(BASE)]: { workflow_runs: [{ id: 2, event: 'pull_request', status: 'in_progress' }] },
      },
    });
    let reads = 0;
    const api = f.io.api;
    f.io.api = (method, route, body) => {
      if (route.includes('event=push')) {
        return {
          workflow_runs: [{ id: 2, event: 'pull_request', status: ++reads === 1 ? 'in_progress' : 'completed' }],
        };
      }
      return api(method, route, body);
    };
    review(PR, { s, io: f.io });
    const posts = f.calls.filter((c) => c.method === 'POST');
    expect(posts.map((c) => (c.body as { state: string }).state)).toEqual(['pending', 'failure']);
    expect(f.calls.some((c) => c.method === 'PATCH')).toBe(true);
  });

  describe('a tick on the last head', () => {
    const files = [{ filename: 'src/a.ts', status: 'modified', sha: 's1', patch: '@@ -1 +1 @@\n+a' }];
    const BOTH = `${TICKED}\n- [x] **You:** No GIF needed: why`;
    /** What the last head's status said once ticked. */
    const approved = () => {
      const f = fake({ prBody: TICKED, body: TICKED });
      review(PR, { s, io: f.io });
      return f.posted()!.description;
    };
    /** A new head, MB the last one. */
    const rebased = (over: Parameters<typeof fake>[0] = {}, was = actions('success', approved())) =>
      fake({
        statuses: [],
        prBody: BOTH,
        body: BOTH,
        pushed: [{ beforeCommit: { oid: MB }, afterCommit: { oid: HEAD } }],
        ...over,
        routes: {
          [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [was],
          [`GET repos/${REPO}/compare/${BASE}...${MB}`]: { files },
          [`GET repos/${REPO}/compare/${BASE}...${HEAD}`]: { files: [{ ...files[0], patch: '@@ -9 +9 @@\n+a' }] },
          ...over.routes,
        },
      });
    const patched = (f: ReturnType<typeof fake>) =>
      (f.calls.find((c) => c.method === 'PATCH')?.body as { body: string } | undefined)?.body;

    it('stands after a rebase that changed no picture, and only Screens approved does', () => {
      const f = rebased();
      const logged: string[] = [];
      f.io.log = (line) => logged.push(line);
      review(PR, { s, io: f.io });
      expect(f.posted()?.state).toBe('success');
      expect(f.posted()?.description).toMatch(/^1 screen changed, approved \[vr:/);
      expect(patched(f)).toBe(TICKED);
      expect(logged).toContain('visual-review: #5 is rebased, its pictures the same: Screens approved stays ticked');
      expect(logged.some((l) => l.includes('open again'))).toBe(false);
    });

    it('is opened when the push changed the code, a picture, or what main shows', () => {
      const code = rebased({ routes: { [`GET repos/${REPO}/compare/${BASE}...${HEAD}`]: { files: [] } } });
      const main = { 'shots/a.png': testPng(), 'shots/b.png': testPng() };
      const picture = rebased({ shots: { 1: { ...main, 'shots/a.png': testPng(10, 10, 6) }, 2: main } });
      const before = rebased({
        shots: {
          1: { ...main, 'shots/a.png': testPng(10, 10, 5) },
          2: { ...main, 'shots/a.png': testPng(10, 10, 7) },
        },
      });
      for (const f of [code, picture, before]) {
        review(PR, { s, io: f.io });
        expect(f.posted()?.state).toBe('failure');
        expect(patched(f)).toBe(OPEN);
      }
    });

    it('is opened when the last head was never approved, or can no longer be compared', () => {
      const unseen = rebased({}, actions('failure', approved().replace('changed, approved', 'changed: tick')));
      review(PR, { s, io: unseen.io });
      expect(patched(unseen)).toBe(OPEN);
      const gone = rebased();
      const { api } = gone.io;
      const logged: string[] = [];
      gone.io.log = (line) => logged.push(line);
      gone.io.api = (method, route, body) => {
        if (route.endsWith(`...${MB}`)) throw new Error('gone');
        return api(method, route, body);
      };
      review(PR, { s, io: gone.io });
      expect(patched(gone)).toBe(OPEN);
      expect(logged).toContain("visual-review: couldn't compare #5 with its last head: gone");
    });

    it('is not made for an open box', () => {
      const f = rebased({ prBody: OPEN, body: OPEN });
      review(PR, { s, io: f.io });
      expect(f.posted()?.state).toBe('failure');
      expect(f.calls.some((c) => c.route.includes(`...${MB}`))).toBe(false);
    });
  });

  it('opens the box before it marks the head, so a failed edit is tried again', () => {
    const f = fake({ statuses: [], prBody: TICKED, body: TICKED });
    review(PR, { s, io: f.io });
    expect(f.calls.findIndex((c) => c.method === 'PATCH')).toBeLessThan(f.calls.findIndex((c) => c.method === 'POST'));
  });

  it('opens nothing for a PR that moved on, and keeps a tick made on a head already looked at', () => {
    const moved = fake({ statuses: [], prBody: TICKED, body: TICKED });
    const api = moved.io.api;
    let reads = 0;
    moved.io.api = (method, route, body) => {
      const got = api(method, route, body);
      return method === 'GET' && route === `repos/${REPO}/pulls/5` && ++reads > 1
        ? { head: { sha: MB }, body: TICKED }
        : got;
    };
    review(PR, { s, io: moved.io });
    expect(moved.calls.some((c) => c.method === 'PATCH')).toBe(false);
    // The same head's later runs (the owner's tick edits the description) keep the tick.
    const again = fake({ prBody: TICKED, body: TICKED });
    review(PR, { s, io: again.io });
    expect(again.posted()?.state).toBe('success');
    expect(again.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('passes a ticked change on a PR that merges itself, since the tick is the acceptance', () => {
    const f = fake({ autoMerge: { enabledAt: '1970-01-01T00:10:00Z' } });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('success');
  });

  it("asks a bot's PR for no Screens approved box", () => {
    const f = fake({ prBody: 'Bump.', typename: 'Bot' });
    review(PR, { s, io: f.io });
    const post = f.calls.find((c) => c.method === 'POST' && c.route.includes('/statuses/'));
    expect((post?.body as { state: string }).state).toBe('success');
  });

  it('hands off the summary alone when the screens went back to how main has them', () => {
    const same = { 'shots/a.png': testPng() };
    const f = fake({ shots: { 1: same, 2: same }, body: recorded(firstResult()) });
    review(PR, { s, io: f.io });
    const { handoff, files } = f.handoffs[0];
    expect(files).toEqual([]);
    expect(handoff.pictures).toEqual([]);
    expect(handoff.section).toMatch(/^Visual changes: none/);
  });

  it('trims a table too long for the description, counting its links at their full length', () => {
    const section = '<img src="./01.png"> <img src="./02.png"> <img src="./01.png">';
    // Two ids and commas, and each of three paths grown into a 79-character link.
    expect(growth(section, 2)).toBe(2 * 37 + 3 * (79 - 8));
  });

  it('takes no first look from a status anyone else posted', () => {
    const record = firstResult();
    const f = fake({
      prBody: TICKED,
      body: TICKED,
      statuses: [
        {
          id: 1,
          context: 'Visual changes',
          state: 'success',
          description: `x [vr:${record.fingerprint}@0]`,
          creator: { login: 'jbhirsh' },
        },
      ],
    });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
    expect(f.calls.some((c) => c.method === 'PATCH')).toBe(true);
  });

  it("never reads a head's first look from the description's record", () => {
    const record = firstResult();
    // A record naming a commit with a marked status: not this head's.
    const f = fake({
      statuses: [],
      prBody: TICKED,
      body: recorded({ ...record, sha: MB }),
      routes: {
        [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [
          actions('success', `x [vr:${record.fingerprint}@0]`),
        ],
      },
    });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
  });

  it('posts nothing for a head the PR has moved on from', () => {
    const f = fake({ prHead: MB });
    expect(review(PR, { s, io: f.io })).toBe(5);
    expect(f.handoffs).toEqual([]);
    expect(f.posted()).toBeUndefined();
  });

  it('hands off nothing when nothing changed and nothing was shown before', () => {
    const same = { 'shots/a.png': testPng() };
    const f = fake({ shots: { 1: same, 2: same } });
    review(PR, { s, io: f.io });
    expect(f.handoffs).toEqual([]);
    expect(f.posted()?.description).toBe('No visual changes');
  });

  it("blocks a bot's PR with auto-merge on, and leaves turning it on to enable.ts", () => {
    const f = fake({
      typename: 'Bot',
      author: 'dependabot',
      headRef: 'dependabot/npm_and_yarn/x',
      autoMerge: { enabledAt: '2026-01-01T00:00:00Z', enabledBy: { login: 'github-actions' } },
    });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
    expect(f.enabled).toEqual([5]);
  });

  it("never reads auto-merge BOT_PR_TOKEN turned on, in the owner's name, as accepting a bot's change", () => {
    // enable.ts turns Dependabot's on with the owner's token, so GitHub names the owner. Here
    // that's after first showing (1000), so an owner's own PR would be accepted.
    const f = fake({
      typename: 'Bot',
      author: 'dependabot',
      headRef: 'dependabot/npm_and_yarn/x',
      autoMerge: { enabledAt: '1970-01-01T01:00:00Z', enabledBy: { login: 'jbhirsh' } },
    });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
    expect(f.posted()?.description).toMatch(/merges itself\. Turn auto-merge off to look/);
  });

  it("blocks a bot/* branch's PR the owner opened and set to merge", () => {
    // Everything but the branch reads as the owner's own PR: the bot guard alone holds it.
    const f = fake({
      headRef: 'bot/sync-files',
      autoMerge: { enabledAt: '1970-01-01T01:00:00Z', enabledBy: { login: 'jbhirsh' } },
    });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
    expect(f.posted()?.description).toMatch(/merges itself/);
    // The same PR on a branch of the owner's own, its box ticked, goes in.
    const own = fake({
      autoMerge: { enabledAt: '1970-01-01T01:00:00Z', enabledBy: { login: 'jbhirsh' } },
    });
    review(PR, { s, io: own.io });
    expect(own.posted()?.description).toMatch(/approved/);
  });
});
