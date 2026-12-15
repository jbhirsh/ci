import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ghApi } from '../lib/comment.ts';
import { hashOf, images, indexText, indexWithLeft, readIndex, readLeft } from './counts.ts';
import { putBlock } from './changes.ts';
import {
  changes,
  fetchVerify,
  gitHubIo,
  ghUpload,
  main,
  MAX_PAIRS,
  MAX_RUN_PAIRS,
  pairsAt,
  uploadAllowed,
} from './run.ts';
import { runAsScript } from '../lib/test-script.ts';
import type { Api } from '../lib/comment.ts';
import type { Io } from './run.ts';

// main reaches GitHub through ghApi (the real `gh`): the main test stubs it.
vi.mock('../lib/comment.ts', async (importOriginal) => ({
  ...(await importOriginal()),
  ghApi: vi.fn(),
}));

const REPO = 'jbhirsh/app';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const D = 'd'.repeat(40);
const SLOT = '<!-- pr-changes:change:1 -->\n<!-- /pr-changes:change:1 -->';

function fakeApi(routes: Record<string, unknown>) {
  const calls: { method: string; route: string; body?: unknown; token?: string }[] = [];
  const api: Api = (method, route, body, options) => {
    calls.push({
      method,
      route,
      body,
      ...(options?.token === undefined ? {} : { token: options.token }),
    });
    const key = `${method} ${route}`;
    if (!(key in routes)) throw new Error(`unexpected ${key}`);
    return routes[key];
  };
  return { api, calls };
}

const routes = {
  [`GET repos/${REPO}/issues/5`]: { body: `## Changes\n\n${SLOT}\n` },
  [`GET repos/${REPO}/pulls/5`]: {
    head: { ref: 'feature/a', repo: { full_name: REPO } },
    labels: [],
  },
  [`GET repos/${REPO}/pulls/5/commits?per_page=100&page=1`]: [
    { sha: A, commit: { message: 'Add a\n\nbody' }, parents: [1], author: { login: 'jbhirsh' } },
    {
      sha: B,
      commit: { message: 'Refresh baselines' },
      parents: [1],
      author: { login: 'app[bot]' },
    },
    { sha: C, commit: { message: 'Merge main' }, parents: [1, 2], author: { login: 'jbhirsh' } },
    {
      sha: D,
      commit: { message: 'Bot, no author' },
      parents: [1],
      author: null,
      committer: { login: 'x[bot]' },
    },
  ],
  [`GET repos/${REPO}/commits/${A}?per_page=100&page=1`]: {
    files: [{ filename: 'src/a.ts', additions: 3, deletions: 1 }],
  },
  [`PATCH repos/${REPO}/issues/5`]: {},
};

describe('gitHubIo', () => {
  it("reads the commits except a bot's and a merge, with their files, and writes the description", () => {
    const { api, calls } = fakeApi(routes);
    const io = gitHubIo({ api, repo: REPO, number: 5, log: () => {} });
    expect(io.commits()).toEqual([
      { sha: A, subject: 'Add a', files: [{ path: 'src/a.ts', added: 3, removed: 1 }] },
    ]);
    io.write('new');
    expect(calls.at(-1)).toEqual({
      method: 'PATCH',
      route: `repos/${REPO}/issues/5`,
      body: { body: 'new' },
    });
  });

  it("counts an autofix PR's bot commits, which are all it has (ci#307)", () => {
    const { api } = fakeApi({
      ...routes,
      [`GET repos/${REPO}/pulls/5`]: {
        head: { ref: 'autofix/audit-knip-1', repo: { full_name: REPO } },
        labels: [{ name: 'autofix-audit-knip' }],
      },
      [`GET repos/${REPO}/commits/${B}?per_page=100&page=1`]: { files: [] },
      [`GET repos/${REPO}/commits/${D}?per_page=100&page=1`]: { files: [] },
    });
    const io = gitHubIo({ api, repo: REPO, number: 5, log: () => {} });
    // The bots' commits stay, a merge still goes.
    expect(io.commits().map((c) => c.sha)).toEqual([A, B, D]);
  });

  it("drops the bots' commits of a person's autofix/ branch with no label, or a fork's", () => {
    for (const pull of [
      { head: { ref: 'autofix/x', repo: { full_name: REPO } }, labels: [] },
      {
        head: { ref: 'autofix/x', repo: { full_name: 'other/app' } },
        labels: [{ name: 'autofix-audit-knip' }],
      },
      { head: { ref: 'autofix/x', repo: null }, labels: [{ name: 'autofix-audit-knip' }] },
    ]) {
      const { api } = fakeApi({ ...routes, [`GET repos/${REPO}/pulls/5`]: pull });
      const io = gitHubIo({ api, repo: REPO, number: 5, log: () => {} });
      expect(io.commits().map((c) => c.sha)).toEqual([A]);
    }
  });

  it("writes the description with the person's token only when there is one", () => {
    // An edit by the Actions token starts no workflow, so the description check
    // would stay on the description from before the fill.
    const { api, calls } = fakeApi(routes);
    gitHubIo({ api, repo: REPO, number: 5, log: () => {}, writeToken: 'person' }).write('x');
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', token: 'person' });
    gitHubIo({ api, repo: REPO, number: 5, log: () => {} }).write('y');
    expect(calls.at(-1)).not.toHaveProperty('token');
    gitHubIo({ api, repo: REPO, number: 5, log: () => {}, writeToken: '' }).write('z');
    expect(calls.at(-1)).not.toHaveProperty('token');
    // Reads never carry it.
    const io = gitHubIo({ api, repo: REPO, number: 5, log: () => {}, writeToken: 'person' });
    io.body();
    io.commits();
    for (const c of calls.slice(-3)) expect(c).not.toHaveProperty('token');
  });

  it("writes with the Actions token, once and at once, when the person's token can't write", () => {
    const patches: { token?: string }[] = [];
    const log: string[] = [];
    const api: Api = (_method, _route, _body, options) => {
      patches.push({ token: options?.token });
      if (options?.token !== undefined) throw new Error('403 Resource not accessible');
      return {};
    };
    gitHubIo({
      api,
      repo: REPO,
      number: 5,
      log: (line) => log.push(line),
      writeToken: 'person',
    }).write('x');
    expect(patches).toEqual([{ token: 'person' }, { token: undefined }]);
    expect(log.join('\n')).toMatch(
      /^::warning::pr-changes: the final write with the token failed \(403 Resource not accessible\): writing with the Actions token, so the check may stay red/,
    );
  });

  it('surfaces the error when the Actions token cannot write either', () => {
    const api: Api = () => {
      throw new Error('403 no');
    };
    const io = gitHubIo({ api, repo: REPO, number: 5, log: () => {}, writeToken: 'person' });
    expect(() => io.write('x')).toThrow('403 no');
  });
});

/**
 * The link a picture gets when "uploaded": made from its hash alone, in
 * GitHub's attachment form.
 */
const linkFor = (sha: string) =>
  `https://github.com/user-attachments/assets/${sha.slice(0, 8)}-0000-0000-0000-${sha.slice(8, 20)}`;

/**
 * An io over a description held in memory, and an upload that does what gh's
 * `--attach` does: it rewrites each `](./file)` to a link.
 */
function fakeIo({
  body,
  files = [[['src/a.ts', 3, 1]]],
  verify = () => true,
  upload = true,
  ownEdit = false,
  rewrite,
  fail = false,
}: {
  body: string;
  files?: [string, number, number][][];
  verify?: (link: string, sha: string) => boolean;
  upload?: boolean;
  ownEdit?: boolean;
  rewrite?: (file: string) => string | null;
  fail?: boolean;
}) {
  const state = {
    body,
    writes: [] as string[],
    uploads: [] as string[][],
    log: [] as string[],
    verified: [] as string[],
  };
  const commits = files.map((fs, i) => ({
    sha: `${i}`.repeat(40),
    subject: `Change ${i + 1}`,
    files: fs.map(([path, added, removed]) => ({ path, added, removed })),
  }));
  const io: Io = {
    body: () => state.body,
    write: (b) => {
      state.writes.push(b);
      state.body = b;
    },
    commits: () => commits,
    verify: async (link, sha) => {
      state.verified.push(link);
      return verify(link, sha);
    },
    upload: upload
      ? (list, staged) => {
          if (fail) throw new Error('gh failed');
          state.uploads.push(list.map((f) => f.file));
          const after = staged.replace(/\]\(\.\/([0-9a-f]{64}-\d+\.svg)\)/g, (m, file) => {
            const link = rewrite ? rewrite(file) : linkFor(file.slice(0, 64));
            return link === null ? m : `](${link})`;
          });
          // gh overwrites the description with what it was given, and what it
          // returns is the description as it then is.
          state.body = after;
          return state.body;
        }
      : null,
    ownEdit,
    log: (line) => state.log.push(line),
  };
  return { io, state };
}

const WHERE = { repo: REPO, number: 5 };
const DESC = `## Changes\n\n${SLOT}\n`;

describe('changes', () => {
  it('draws the counts as pictures, uploading each distinct pair once, and writes once', async () => {
    const { io, state } = fakeIo({ body: DESC });
    expect(await changes(io, WHERE)).toBe(true);
    // One pair (+3 −1) in the title and on the one file: two images, uploaded once.
    expect(state.uploads).toHaveLength(1);
    expect(state.uploads[0]).toHaveLength(2);
    for (const file of state.uploads[0]) expect(file).toMatch(/^[0-9a-f]{64}-(12|14)\.svg$/);
    expect(state.writes).toHaveLength(1);
    const out = state.body;
    expect(out).toContain('<picture>');
    expect(out).toContain('alt="+3 −1"');
    expect(out).not.toContain('<!-- pr-changes:staging -->');
    expect(out).not.toContain('](./');
    expect(readIndex(out).size).toBe(2);
  });

  it('writes nothing the second time, and uploads nothing', async () => {
    const { io, state } = fakeIo({ body: DESC });
    await changes(io, WHERE);
    state.uploads.length = 0;
    const before = state.writes.length;
    expect(await changes(io, WHERE)).toBe(false);
    expect(state.uploads).toHaveLength(0);
    expect(state.writes).toHaveLength(before);
  });

  it('reuses a picture the index names, once its bytes check out, with no upload', async () => {
    const [small, large] = images(3, 1);
    const links = new Map([
      [small.sha, linkFor(small.sha)],
      [large.sha, linkFor(large.sha)],
    ]);
    const body = `${DESC}\n${putBlock('', 'index', indexText(links))}`;
    const { io, state } = fakeIo({ body, verify: (_link, sha) => links.has(sha) });
    await changes(io, WHERE);
    expect(state.uploads).toHaveLength(0);
    expect(state.body).toContain(linkFor(small.sha));
    expect(state.verified).toHaveLength(2);
  });

  it('uploads again a picture whose link does not answer with its bytes', async () => {
    const [small, large] = images(3, 1);
    const stale = new Map([
      [small.sha, linkFor(small.sha)],
      [large.sha, linkFor(large.sha)],
    ]);
    const body = `${DESC}\n${putBlock('', 'index', indexText(stale))}`;
    const { io, state } = fakeIo({ body, verify: () => false });
    await changes(io, WHERE);
    expect(state.uploads).toHaveLength(1);
    expect(state.body).toContain('<picture>');
  });

  it('keeps a picture the description shows when a run that may not upload cannot verify it', async () => {
    const [small, large] = images(3, 1);
    const links = new Map([
      [small.sha, linkFor(small.sha)],
      [large.sha, linkFor(large.sha)],
    ]);
    const body = `${DESC}\n${putBlock('', 'index', indexText(links))}`;
    // The first run draws and indexes them.
    const first = fakeIo({ body, verify: () => true });
    await changes(first.io, WHERE);
    expect(first.state.body).toContain('<picture>');
    // The run the upload's own edit wakes may not upload, and the link's fetch fails.
    const second = fakeIo({ body: first.state.body, verify: () => false, upload: false });
    await changes(second.io, WHERE);
    expect(second.state.uploads).toHaveLength(0);
    // Nothing is written: the description, pictures and index, is what it was.
    expect(second.state.writes).toEqual([]);
    expect(second.state.body).toBe(first.state.body);
    expect(second.state.log.join('\n')).toMatch(/kept a picture the description shows/);
  });

  it("draws the counts for an edit from the token's own account, and its own edit then does nothing", async () => {
    // An author's edit, made with the token's account, before anything was uploaded.
    const first = fakeIo({ body: DESC, ownEdit: true });
    await changes(first.io, WHERE);
    expect(first.state.uploads).toHaveLength(1);
    expect(first.state.body).toContain('<picture>');
    // The upload's own edit wakes a run that finds the index: nothing to upload or write,
    // whatever its fetch of a link says.
    const second = fakeIo({ body: first.state.body, verify: () => false, ownEdit: true });
    await changes(second.io, WHERE);
    expect(second.state.uploads).toHaveLength(0);
    expect(second.state.writes).toEqual([]);
    expect(second.state.body).toBe(first.state.body);
  });

  it.each([
    ['throws', { fail: true }],
    ['returns no link', { rewrite: () => null }],
  ])(
    "marks a failed upload, so the run its edit wakes under the token's account tries nothing (%s)",
    async (_name, options) => {
      // The attempt may have edited the description before it failed, which wakes an own-edit run.
      const first = fakeIo({ body: DESC, ...options });
      await changes(first.io, WHERE);
      expect(first.state.uploads.length).toBeLessThanOrEqual(1);
      expect(first.state.body).toContain('pr-changes:index');
      expect(first.state.body).not.toContain('<picture>');
      const second = fakeIo({ body: first.state.body, ownEdit: true, ...options });
      await changes(second.io, WHERE);
      expect(second.state.uploads).toHaveLength(0);
      expect(second.state.writes).toEqual([]);
      // A push's run, which isn't an own edit, tries again.
      const third = fakeIo({ body: first.state.body });
      await changes(third.io, WHERE);
      expect(third.state.uploads).toHaveLength(1);
      expect(third.state.body).toContain('<picture>');
    },
  );

  it('leaves pairs a hand edit added to a description with an index plain, and says so', async () => {
    const drawn = fakeIo({ body: DESC });
    await changes(drawn.io, WHERE);
    const edited = drawn.state.body.replace(
      '<!-- /pr-changes:change:1 -->',
      `<!-- /pr-changes:change:1 -->\n\n${SLOT.replace(/1/g, '2')}`,
    );
    const more = fakeIo({
      body: edited,
      files: [[['src/a.ts', 3, 1]], [['src/b.ts', 5, 0]]],
      ownEdit: true,
    });
    await changes(more.io, WHERE);
    expect(more.state.uploads).toHaveLength(0);
    expect(more.state.log.join('\n')).toMatch(/may not upload/);
  });

  it('ends in two runs when the token is a person and the final write wakes an own-edit run', async () => {
    // A push's run (no index yet) uploads and writes the final description; the edit
    // wakes a run under the token's own account, which finds the index and writes nothing.
    const first = fakeIo({ body: DESC });
    await changes(first.io, WHERE);
    expect(first.state.writes).toHaveLength(1);
    const woken = fakeIo({ body: first.state.body, ownEdit: true, verify: () => false });
    await changes(woken.io, WHERE);
    expect(woken.state.writes).toEqual([]);
    expect(woken.state.uploads).toEqual([]);
    // Without a token the first run only fills plain text and no index. A run woken by
    // an own edit then uploads once; the run its edit wakes finds the index and stops.
    const plain = fakeIo({ body: DESC, upload: false });
    await changes(plain.io, WHERE);
    expect(plain.state.body).not.toContain('pr-changes:index');
    const draws = fakeIo({ body: plain.state.body, ownEdit: true });
    await changes(draws.io, WHERE);
    expect(draws.state.uploads).toHaveLength(1);
    const stops = fakeIo({ body: draws.state.body, ownEdit: true, verify: () => false });
    await changes(stops.io, WHERE);
    expect(stops.state.writes).toEqual([]);
    expect(stops.state.uploads).toEqual([]);
  });

  it('still re-attaches a shown picture that fails its check, when the run may upload', async () => {
    const [small, large] = images(3, 1);
    const links = new Map([
      [small.sha, linkFor(small.sha)],
      [large.sha, linkFor(large.sha)],
    ]);
    const first = fakeIo({
      body: `${DESC}\n${putBlock('', 'index', indexText(links))}`,
      verify: () => true,
    });
    await changes(first.io, WHERE);
    const again = fakeIo({ body: first.state.body, verify: () => false });
    await changes(again.io, WHERE);
    expect(again.state.uploads).toHaveLength(1);
  });

  it('still drops, to plain text, a link no picture of the description uses, when it cannot verify it', async () => {
    const [small, large] = images(3, 1);
    const links = new Map([
      [small.sha, linkFor(small.sha)],
      [large.sha, linkFor(large.sha)],
    ]);
    const body = `${DESC}\n${putBlock('', 'index', indexText(links))}`;
    const { io, state } = fakeIo({ body, verify: () => false, upload: false });
    await changes(io, WHERE);
    expect(state.body).not.toContain('<picture>');
    expect(state.body).toContain('+3 −1');
  });

  it('draws only the missing size of a pair that is half there', async () => {
    const [small, large] = images(3, 1);
    const body = `${DESC}\n${putBlock('', 'index', indexText(new Map([[small.sha, linkFor(small.sha)]])))}`;
    const { io, state } = fakeIo({ body, verify: (_l, sha) => sha === small.sha });
    await changes(io, WHERE);
    expect(state.uploads).toEqual([[large.file]]);
  });

  it('draws a pair as plain counts, and indexes no link, while only its large size is there', async () => {
    const [small, large] = images(3, 1);
    const body = `${DESC}\n${putBlock('', 'index', indexText(new Map([[large.sha, linkFor(large.sha)]])))}`;
    const { io, state } = fakeIo({ body, verify: (_l, sha) => sha === large.sha, upload: false });
    await changes(io, WHERE);
    expect(state.body).not.toContain('<picture>');
    expect(state.body).toContain('+3 −1');
    expect(readIndex(state.body).has(large.sha)).toBe(false);
    expect(readIndex(state.body).has(small.sha)).toBe(false);
  });

  it('never uses a forged index entry: a link of any other form, or one in the wrong place', async () => {
    const [small, large] = images(3, 1);
    const forged = `<!-- ${small.sha}=not-a-link ${large.sha}=${'e'.repeat(36)} -->`;
    const body = `${DESC}\n${putBlock('', 'index', forged)}`;
    // Every fetch would "check out": only what is read decides.
    const { io, state } = fakeIo({ body, verify: () => true });
    await changes(io, WHERE);
    expect(state.verified).toHaveLength(0);
    expect(state.body).not.toContain('not-a-link');
    expect(state.body).not.toContain('e'.repeat(36));
    expect(state.uploads).toHaveLength(1);
  });

  it('ignores a picture planted outside its own blocks', async () => {
    const [small] = images(3, 1);
    const planted = `![${small.sha}](${linkFor('f'.repeat(64))})`;
    const { io, state } = fakeIo({ body: `${DESC}\n${planted}\n`, verify: () => true });
    await changes(io, WHERE);
    expect(state.verified).toHaveLength(0);
    expect(state.body).not.toContain(`srcset="${linkFor('f'.repeat(64))}"`);
    expect(state.uploads).toHaveLength(1);
  });

  it('leaves an example of its markers in a code fence alone, and writes its own block after', async () => {
    const example =
      '```\n<!-- pr-changes:index -->\n<!-- pr-changes:staging -->\n<!-- /pr-changes:staging -->\n<!-- /pr-changes:index -->\n```';
    const { io, state } = fakeIo({ body: `${DESC}\n${example}\n` });
    await changes(io, WHERE);
    expect(state.body).toContain(example);
    expect(readIndex(state.body).size).toBe(2);
    expect(state.body.endsWith('<!-- /pr-changes:index -->\n')).toBe(true);
  });

  it('leaves the counts plain, and says so, when the run may not upload', async () => {
    const { io, state } = fakeIo({ body: DESC, upload: false });
    await changes(io, WHERE);
    expect(state.body).not.toContain('<picture>');
    expect(state.body).toContain('+3 −1');
    expect(state.log.join()).toMatch(/may not upload/);
  });

  it("leaves a pair plain, with no staging block left, when its picture doesn't come back", async () => {
    const { io, state } = fakeIo({ body: DESC, rewrite: () => null });
    await changes(io, WHERE);
    expect(state.body).not.toContain('<picture>');
    expect(state.body).not.toContain('pr-changes:staging');
    expect(state.body).not.toContain('](./');
    expect(state.log.join()).toMatch(/no link came back/);
  });

  it('keeps an edit a person made between the upload and the write', async () => {
    const { io, state } = fakeIo({ body: DESC });
    const upload = io.upload;
    io.upload = (list, staged, was) => {
      const after = (upload as NonNullable<typeof upload>)(list, staged, was);
      state.body = `Mine, edited.\n${after}`;
      return after;
    };
    await changes(io, WHERE);
    expect(state.body.startsWith('Mine, edited.')).toBe(true);
    expect(state.body).toContain('<picture>');
  });

  it('uploads every missing pair in one run, MAX_PAIRS an edit, and the next run uploads nothing', async () => {
    // 38 file pairs and the title's: more than one edit's worth, as on ci#201.
    const many = Array.from(
      { length: 38 },
      (_, i) => [`f${i}.ts`, i + 1, 0] as [string, number, number],
    );
    const staged: string[] = [];
    const first = fakeIo({ body: DESC, files: [many] });
    const upload = first.io.upload as NonNullable<Io['upload']>;
    first.io.upload = (list, body, was) => {
      staged.push(body);
      return upload(list, body, was);
    };
    await changes(first.io, WHERE);
    expect(first.state.uploads.map((u) => u.length)).toEqual([2 * MAX_PAIRS, 2 * 14]);
    expect(new Set(first.state.uploads.flat()).size).toBe(2 * 39);
    // The second edit is made from what the first left: its links are in the index.
    const firstLinks = readIndex(
      staged[0].replace(/\]\(\.\/([0-9a-f]{64})-\d+\.svg\)/g, (_m, sha) => `](${linkFor(sha)})`),
    );
    expect(firstLinks.size).toBe(2 * MAX_PAIRS);
    for (const [sha, link] of firstLinks)
      expect(staged[1]).toContain(indexText(new Map([[sha, link]])).slice(5, -4));
    expect(staged[1]).not.toContain(`](./${first.state.uploads[0][0]})`);
    // Written once, every pair a picture.
    expect(first.state.writes).toHaveLength(1);
    expect(first.state.body.match(/<picture>/g)).toHaveLength(39);
    expect(first.state.body).not.toContain('](./');
    expect(first.state.body).not.toContain('pr-changes:staging');
    expect(readIndex(first.state.body).size).toBe(2 * 39);
    expect(first.state.log.join()).not.toMatch(/plain text/);
    // The run its write wakes, and a push's, upload nothing and write nothing.
    for (const ownEdit of [true, false]) {
      const next = fakeIo({ body: first.state.body, files: [many], ownEdit });
      expect(await changes(next.io, WHERE)).toBe(false);
      expect(next.state.uploads).toEqual([]);
    }
  });

  it('uploads at most MAX_RUN_PAIRS pairs a run, and the run its write wakes uploads the rest', async () => {
    // MAX_RUN_PAIRS files and the title's pair: one over.
    const many = Array.from(
      { length: MAX_RUN_PAIRS },
      (_, i) => [`f${i}.ts`, i + 1, 0] as [string, number, number],
    );
    const title = (MAX_RUN_PAIRS * (MAX_RUN_PAIRS + 1)) / 2;
    const first = fakeIo({ body: DESC, files: [many] });
    await changes(first.io, WHERE);
    expect(first.state.uploads.flat()).toHaveLength(2 * MAX_RUN_PAIRS);
    for (const u of first.state.uploads) expect(u.length).toBeLessThanOrEqual(2 * MAX_PAIRS);
    expect(first.state.log.join()).toMatch(
      new RegExp(
        `${MAX_RUN_PAIRS + 1} new pairs of counts, over the ${MAX_RUN_PAIRS} a run uploads`,
      ),
    );
    expect(first.state.body.match(/<picture>/g)).toHaveLength(MAX_RUN_PAIRS);
    expect(first.state.body).toContain(`changed +${title} −0`);
    expect(readLeft(first.state.body)).toBe(1);
    // The write wakes a run under the token's own account: the mark lets it upload the one left.
    const woken = fakeIo({ body: first.state.body, files: [many], ownEdit: true });
    await changes(woken.io, WHERE);
    expect(woken.state.uploads).toEqual([images(title, 0).map((i) => i.file)]);
    expect(woken.state.body.match(/<picture>/g)).toHaveLength(MAX_RUN_PAIRS + 1);
    expect(readLeft(woken.state.body)).toBe(0);
    // A woken run whose signed-out fetches fail (a link just attached can answer 404 for a
    // moment) keeps the pictures the description shows, and uploads only the one left.
    const blind = fakeIo({
      body: first.state.body,
      files: [many],
      ownEdit: true,
      verify: () => false,
    });
    await changes(blind.io, WHERE);
    expect(blind.state.uploads).toEqual([images(title, 0).map((i) => i.file)]);
    expect(blind.state.body.match(/<picture>/g)).toHaveLength(MAX_RUN_PAIRS + 1);
    // And the run that write wakes does nothing.
    const done = fakeIo({ body: woken.state.body, files: [many], ownEdit: true });
    expect(await changes(done.io, WHERE)).toBe(false);
    expect(done.state.uploads).toEqual([]);
  });

  it("keeps the first edit's pictures, and warns, when a later edit's upload fails", async () => {
    const many = Array.from(
      { length: 38 },
      (_, i) => [`f${i}.ts`, i + 1, 0] as [string, number, number],
    );
    const { io, state } = fakeIo({ body: DESC, files: [many] });
    const upload = io.upload as NonNullable<Io['upload']>;
    let edits = 0;
    io.upload = (list, body, was) => {
      if (++edits === 2) throw new Error('gh failed');
      return upload(list, body, was);
    };
    await changes(io, WHERE);
    expect(edits).toBe(2);
    expect(state.log.join()).toMatch(
      new RegExp(
        `attaching the pictures failed after ${MAX_PAIRS} pair\\(s\\) \\(gh failed\\): the other 14 stay plain text`,
      ),
    );
    expect(state.body.match(/<picture>/g)).toHaveLength(MAX_PAIRS);
    expect(readIndex(state.body).size).toBe(2 * MAX_PAIRS);
    expect(state.body).not.toContain('pr-changes:staging');
    expect(state.body).not.toContain('](./');
    // The pairs after the first edit's are plain text: the largest is the title's.
    expect(state.body).toContain('+38 −0');
    // It made progress, so it marks what is left, and the run its write wakes under the
    // token's own account uploads only that, in one edit.
    expect(readLeft(state.body)).toBe(14);
    const next = fakeIo({ body: state.body, files: [many], ownEdit: true });
    await changes(next.io, WHERE);
    expect(next.state.uploads.map((u) => u.length)).toEqual([2 * 14]);
    expect(next.state.body.match(/<picture>/g)).toHaveLength(39);
    expect(readLeft(next.state.body)).toBe(0);
  });

  it('cannot loop: a woken run that makes no progress clears the mark, and the run after tries nothing', async () => {
    const many = Array.from(
      { length: 38 },
      (_, i) => [`f${i}.ts`, i + 1, 0] as [string, number, number],
    );
    // A push's run whose second edit fails leaves 14 pairs marked.
    const first = fakeIo({ body: DESC, files: [many] });
    const upload = first.io.upload as NonNullable<Io['upload']>;
    let edits = 0;
    first.io.upload = (list, body, was) => {
      if (++edits === 2) throw new Error('gh failed');
      return upload(list, body, was);
    };
    await changes(first.io, WHERE);
    expect(readLeft(first.state.body)).toBe(14);
    // Every later upload fails. The woken run tries once, and its upload's own edit
    // already carries no mark, so the runs that edit wakes upload nothing.
    let body = first.state.body;
    const attempts: number[] = [];
    for (let run = 0; run < 3; run++) {
      const woken = fakeIo({ body, files: [many], ownEdit: true, fail: true });
      let tries = 0;
      const failing = woken.io.upload as NonNullable<Io['upload']>;
      woken.io.upload = (list, staged, was) => {
        tries++;
        expect(readLeft(staged)).toBe(0);
        return failing(list, staged, was);
      };
      await changes(woken.io, WHERE);
      attempts.push(tries);
      if (run > 0) expect(woken.state.writes).toEqual([]);
      body = woken.state.body;
    }
    expect(attempts).toEqual([1, 0, 0]);
    expect(readLeft(body)).toBe(0);
    expect(body.match(/<picture>/g)).toHaveLength(MAX_PAIRS);
    // A push's run, not an own edit, still tries again.
    const push = fakeIo({ body, files: [many] });
    await changes(push.io, WHERE);
    expect(push.state.uploads.map((u) => u.length)).toEqual([2 * 14]);
  });

  it("marks only progress: a run that uploads nothing new leaves no mark, and an author's forged mark buys one try", async () => {
    // A forged mark on a description whose index was written: an own-edit run tries once.
    const drawn = fakeIo({ body: DESC, upload: false });
    await changes(drawn.io, WHERE);
    const forged = putBlock(drawn.state.body, 'index', '<!-- left=999 -->');
    const woken = fakeIo({ body: forged, ownEdit: true, fail: true });
    await changes(woken.io, WHERE);
    expect(woken.state.log.join()).toMatch(/attaching the pictures failed/);
    expect(readLeft(woken.state.body)).toBe(0);
    const after = fakeIo({ body: woken.state.body, ownEdit: true, fail: true });
    expect(await changes(after.io, WHERE)).toBe(false);
    expect(after.state.log.join()).not.toMatch(/attaching the pictures failed/);
  });

  it('never grows a mark: a woken run marks only fewer pairs than the mark that woke it', async () => {
    const many = Array.from(
      { length: 38 },
      (_, i) => [`f${i}.ts`, i + 1, 0] as [string, number, number],
    );
    // Every pair plain, and a mark of 1 (forged, or from a run that saw less missing).
    const drawn = fakeIo({ body: DESC, files: [many], upload: false });
    await changes(drawn.io, WHERE);
    const marked = putBlock(drawn.state.body, 'index', '<!-- left=1 -->');
    // The woken run gets one edit's worth in, then fails: 14 left, more than the mark.
    const woken = fakeIo({ body: marked, files: [many], ownEdit: true });
    const upload = woken.io.upload as NonNullable<Io['upload']>;
    let edits = 0;
    woken.io.upload = (list, body, was) => {
      if (++edits === 2) throw new Error('gh failed');
      return upload(list, body, was);
    };
    await changes(woken.io, WHERE);
    expect(woken.state.body.match(/<picture>/g)).toHaveLength(MAX_PAIRS);
    expect(readLeft(woken.state.body)).toBe(0);
    expect(woken.state.log.join()).toMatch(/failed after 25 pair\(s\) \(gh failed\): the other 14/);
  });

  it('keeps an edit a person saves between two upload edits', async () => {
    const many = Array.from(
      { length: 38 },
      (_, i) => [`f${i}.ts`, i + 1, 0] as [string, number, number],
    );
    const { io, state } = fakeIo({ body: DESC, files: [many] });
    const upload = io.upload as NonNullable<Io['upload']>;
    let edits = 0;
    io.upload = (list, body, was) => {
      const after = upload(list, body, was);
      if (++edits === 1) state.body = `Mine, edited.\n${after}`;
      return after;
    };
    await changes(io, WHERE);
    expect(edits).toBe(2);
    expect(state.body.startsWith('Mine, edited.')).toBe(true);
    expect(state.body.match(/<picture>/g)).toHaveLength(39);
  });

  it('keeps a mark it found when it may not upload, and writes nothing for it', async () => {
    const drawn = fakeIo({ body: DESC, upload: false });
    await changes(drawn.io, WHERE);
    const marked = putBlock(drawn.state.body, 'index', '<!-- left=1 -->');
    const run = fakeIo({ body: marked, upload: false });
    expect(await changes(run.io, WHERE)).toBe(false);
    expect(readLeft(run.state.body)).toBe(1);
  });

  it('steps down to titles-only pictures, then plain totals, as the description grows', async () => {
    // Ten distinct pairs, so the cap on new pairs a run uploads isn't what limits it.
    const many = Array.from(
      { length: 80 },
      (_, i) => [`dir/file${i}.ts`, (i % 10) + 1, 1] as [string, number, number],
    );
    const run = async (pad: number) => {
      const { io, state } = fakeIo({ body: `${DESC}\n${'x'.repeat(pad)}\n`, files: [many] });
      await changes(io, WHERE);
      return state.body;
    };
    const full = await run(100);
    expect(full.match(/<picture>/g)?.length).toBeGreaterThan(80);
    const titles = await run(30_000);
    expect(titles.match(/<picture>/g)).toHaveLength(1);
    expect(titles).toContain('files changed <picture>');
    const totals = await run(59_000);
    expect(totals).not.toContain('<picture>');
    expect(totals).not.toContain('<details>');
    for (const out of [full, titles, totals]) expect(out.length).toBeLessThanOrEqual(60_000);
  });

  it('reads the description again before the upload, so an edit made while it checked is kept', async () => {
    const [small, large] = images(3, 1);
    const stale = new Map([
      [small.sha, linkFor(small.sha)],
      [large.sha, linkFor(large.sha)],
    ]);
    const body = `${DESC}\n${putBlock('', 'index', indexText(stale))}`;
    let edited = false;
    const { io, state } = fakeIo({
      body,
      verify: () => {
        // A person saves a change while the links are being checked.
        if (!edited) {
          edited = true;
          state.body = `Edited meanwhile.\n${state.body}`;
        }
        return false;
      },
    });
    await changes(io, WHERE);
    expect(state.body.startsWith('Edited meanwhile.')).toBe(true);
    expect(state.uploads).toHaveLength(1);
  });

  it('keeps the counts plain, warns, and leaves no staging block, when the upload fails', async () => {
    const { io, state } = fakeIo({ body: DESC, fail: true });
    await changes(io, WHERE);
    expect(state.log.join()).toMatch(/attaching the pictures failed \(gh failed\)/);
    expect(state.body).not.toContain('<picture>');
    expect(state.body).not.toContain('pr-changes:staging');
    expect(state.body).toContain('+3 −1');
  });

  it('finds what was uploaded when the final write failed, and uploads nothing again', async () => {
    const { io, state } = fakeIo({ body: DESC });
    const write = io.write;
    io.write = () => {
      throw new Error('write failed');
    };
    await expect(changes(io, WHERE)).rejects.toThrow('write failed');
    expect(state.body).toContain('pr-changes:staging');
    io.write = write;
    state.uploads.length = 0;
    await changes(io, WHERE);
    expect(state.uploads).toHaveLength(0);
    expect(state.body).not.toContain('pr-changes:staging');
    expect(state.body).toContain('<picture>');
  });

  it('writes nothing on the run after an upload that added to a reused set', async () => {
    const first = fakeIo({ body: DESC, files: [[['a.ts', 5, 0]]] });
    await changes(first.io, WHERE);
    // A push adds a file: the +5 −0 pair is reused, and +1 −0 is new.
    const two = [
      [
        ['a.ts', 5, 0],
        ['b.ts', 1, 0],
      ],
    ] as [string, number, number][][];
    const second = fakeIo({ body: first.state.body, files: two });
    await changes(second.io, WHERE);
    const third = fakeIo({ body: second.state.body, files: two });
    expect(await changes(third.io, WHERE)).toBe(false);
    expect(third.state.uploads).toHaveLength(0);
  });

  it('says a mismatch in the log and in the slot, once', async () => {
    const { io, state } = fakeIo({ body: DESC, files: [] });
    expect(await changes(io, WHERE)).toBe(true);
    expect(state.log.filter((l) => l.startsWith('::warning::'))).toHaveLength(1);
    expect(state.body).toContain('⚠️ **pr-changes:**');
    expect(await changes(io, WHERE)).toBe(false);
  });

  it('reads no commit for a description with no slot', async () => {
    const { io } = fakeIo({ body: 'No slots.' });
    io.commits = () => {
      throw new Error('read commits');
    };
    expect(await changes(io, WHERE)).toBe(false);
  });

  it('works the edit out again when a person changed the description meanwhile', async () => {
    const { io, state } = fakeIo({ body: DESC, upload: false });
    const reads = [
      DESC,
      DESC,
      `Mine, edited.\n${DESC}`,
      `Mine, edited.\n${DESC}`,
      `Mine, edited.\n${DESC}`,
    ];
    io.body = () => reads.shift() ?? state.body;
    expect(await changes(io, WHERE)).toBe(true);
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0]).toContain('Mine, edited.');
  });

  it('gives up when the description keeps changing', async () => {
    const { io } = fakeIo({ body: DESC, upload: false });
    let n = 0;
    io.body = () => `v${n++}\n${SLOT}`;
    io.write = () => {
      throw new Error('wrote');
    };
    await expect(changes(io, WHERE)).rejects.toThrow(/kept changing/);
  });

  it('stops when the slots are gone on a later read', async () => {
    const { io, state } = fakeIo({ body: DESC, upload: false });
    const reads = [DESC, DESC, 'Slots removed.'];
    io.body = () => reads.shift() ?? 'Slots removed.';
    io.write = () => {
      throw new Error('wrote');
    };
    expect(await changes(io, WHERE)).toBe(false);
    expect(state.writes).toHaveLength(0);
  });
});

describe('pairsAt', () => {
  const commit = {
    sha: A,
    subject: 's',
    files: [
      { path: 'a', added: 1, removed: 2 },
      { path: 'b', added: 1, removed: 2 },
      { path: 'c', added: 3, removed: 0 },
    ],
  };
  it('is each title pair and file pair once at full, only titles at titles, none at totals', () => {
    expect(pairsAt([commit], 'full')).toEqual([
      [1, 2],
      [3, 0],
      [5, 4],
    ]);
    expect(pairsAt([commit], 'titles')).toEqual([[5, 4]]);
    expect(pairsAt([commit], 'totals')).toEqual([]);
  });
});

describe('fetchVerify', () => {
  const sha = hashOf('abc');
  const stub = (status: number, text: string) => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response(text, { status })) as typeof fetch;
    return () => {
      globalThis.fetch = real;
    };
  };
  it('says why a link failed, as a notice', async () => {
    const lines: string[] = [];
    const real = globalThis.fetch;
    try {
      let restore = stub(404, 'x');
      expect(await fetchVerify('https://x/y', sha, (l) => lines.push(l))).toBe(false);
      restore();
      restore = stub(200, 'abd');
      expect(await fetchVerify('https://x/y', sha, (l) => lines.push(l))).toBe(false);
      restore();
      globalThis.fetch = (async () => {
        throw new Error('timed out');
      }) as typeof fetch;
      expect(await fetchVerify('https://x/y', sha, (l) => lines.push(l))).toBe(false);
    } finally {
      globalThis.fetch = real;
    }
    expect(lines).toEqual([
      '::notice::pr-changes: https://x/y answered 404, not its bytes',
      '::notice::pr-changes: https://x/y answered with other bytes than were attached',
      '::notice::pr-changes: https://x/y did not answer (timed out)',
    ]);
  });

  it('is true for a 200 whose bytes hash to the image, false for another body or status or a failure', async () => {
    let restore = stub(200, 'abc');
    expect(await fetchVerify('https://x/y', sha)).toBe(true);
    restore();
    restore = stub(200, 'abd');
    expect(await fetchVerify('https://x/y', sha)).toBe(false);
    restore();
    restore = stub(404, 'abc');
    expect(await fetchVerify('https://x/y', sha)).toBe(false);
    restore();
    const real = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('down');
    }) as typeof fetch;
    expect(await fetchVerify('https://x/y', sha)).toBe(false);
    globalThis.fetch = real;
  });
});

describe('ghUpload', () => {
  it("gives the person's token to the attach call alone, and names files by hash and size", () => {
    const calls: { args: string[]; token: string | undefined }[] = [];
    const [small] = images(3, 1);
    const staged = `x\n<!-- pr-changes:staging -->\n![${small.sha}](./${small.file})\n<!-- /pr-changes:staging -->`;
    const after = staged.replace(`./${small.file}`, linkFor(small.sha));
    const upload = ghUpload({
      repo: REPO,
      number: 5,
      token: 'PERSON',
      dir: '/tmp/pr-changes-test-' + process.pid,
      view: () => after,
      log: () => {},
      run: (args, options) => {
        calls.push({ args, token: options?.env?.GH_TOKEN });
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    expect(upload([small], staged, 'x')).toBe(after);
    expect(calls).toHaveLength(1);
    expect(calls[0].token).toBe('PERSON');
    expect(calls[0].args).toContain('--attach');
    expect(calls[0].args).toContain(`./${small.file}`);
    expect(small.file).toMatch(/^[0-9a-f]{64}-12\.svg$/);
  });
});

describe('uploadAllowed', () => {
  it('needs a token', () => {
    expect(uploadAllowed({})).toEqual({ ok: false, why: expect.stringMatching(/no token/) });
    expect(uploadAllowed({ UPLOAD_TOKEN: '' }).ok).toBe(false);
    expect(uploadAllowed({ UPLOAD_TOKEN: 't' }).ok).toBe(true);
  });

  it("marks the run woken by the token's own edit, and only that one", () => {
    const base = { UPLOAD_TOKEN: 't', TOKEN_LOGIN: 'owner' };
    const own = (env: Record<string, string>) => {
      const verdict = uploadAllowed({ ...base, ...env });
      return verdict.ok && verdict.ownEdit;
    };
    expect(own({ EVENT_ACTION: 'edited', SENDER: 'owner' })).toBe(true);
    expect(own({ EVENT_ACTION: 'edited', SENDER: 'someone' })).toBe(false);
    expect(own({ EVENT_ACTION: 'synchronize', SENDER: 'owner' })).toBe(false);
    expect(own({ EVENT_ACTION: 'opened', SENDER: 'owner' })).toBe(false);
    expect(own({ EVENT_ACTION: 'edited' })).toBe(false);
  });
});

describe('main', () => {
  it('refuses a missing repository or number', async () => {
    await expect(main({})).rejects.toThrow(/needs GITHUB_REPOSITORY and NUMBER/);
  });

  it("writes the description with the person's token alone, after taking it out of the environment", async () => {
    // An own-edit run on a description with an index block uploads nothing, so no `gh`
    // runs: it fills plain counts and writes.
    const indexed = `## Changes\n\n${SLOT}\n\n<!-- pr-changes:index -->\n\n<!-- /pr-changes:index -->\n`;
    const env = {
      GITHUB_REPOSITORY: REPO,
      NUMBER: '5',
      UPLOAD_TOKEN: 'person',
      TOKEN_LOGIN: 'owner',
      EVENT_ACTION: 'edited',
      SENDER: 'owner',
    };
    const calls: { method: string; route: string; token?: string; tokenInEnv: boolean }[] = [];
    vi.mocked(ghApi).mockImplementation((method, route, _body, options) => {
      calls.push({ method, route, token: options?.token, tokenInEnv: 'UPLOAD_TOKEN' in env });
      const key = `${method} ${route}`;
      if (key === `GET repos/${REPO}/issues/5`) return { body: indexed };
      if (!(key in routes)) throw new Error(`unexpected ${key}`);
      return routes[key];
    });
    await main(env);
    const patch = calls.filter((c) => c.method === 'PATCH');
    expect(patch).toHaveLength(1);
    expect(patch[0]).toMatchObject({ token: 'person', tokenInEnv: false });
    for (const c of calls.filter((x) => x.method !== 'PATCH')) {
      expect(c.token).toBeUndefined();
      expect(c.tokenInEnv).toBe(false);
    }
    expect('UPLOAD_TOKEN' in env).toBe(false);
  });
});

describe('pairsAt order and empty commits', () => {
  it('sorts equal additions by removals, and ignores a commit with no files', () => {
    const commit = {
      sha: A,
      subject: 's',
      files: [
        { path: 'a', added: 1, removed: 9 },
        { path: 'b', added: 1, removed: 2 },
        { path: 'c', added: 1, removed: 5 },
      ],
    };
    expect(pairsAt([commit], 'full')).toEqual([
      [1, 2],
      [1, 5],
      [1, 9],
      [3, 16],
    ]);
    const empty = { sha: B, subject: 'e', files: [] };
    expect(pairsAt([empty], 'titles')).toEqual([]);
    expect(pairsAt([empty, commit], 'titles')).toEqual([[3, 16]]);
  });
});

describe('fetchVerify request', () => {
  it('follows redirects and gives up after a timeout signal', async () => {
    const real = globalThis.fetch;
    let init: RequestInit | undefined;
    globalThis.fetch = (async (_url: unknown, options?: RequestInit) => {
      init = options;
      return new Response('abc', { status: 200 });
    }) as typeof fetch;
    try {
      expect(await fetchVerify('https://x/y', hashOf('abc'))).toBe(true);
    } finally {
      globalThis.fetch = real;
    }
    expect(init?.redirect).toBe('follow');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('ghUpload files and cleanup', () => {
  const [small] = images(3, 1);
  const staging = (inner: string) =>
    `<!-- pr-changes:staging -->\n${inner}\n<!-- /pr-changes:staging -->`;
  const make = (view: () => string, run: Parameters<typeof ghUpload>[0]['run']) =>
    ghUpload({
      repo: REPO,
      number: 5,
      token: 'T',
      dir: path.join(tmpdir(), `pr-changes-m-${process.pid}`, 'nested', 'dir'),
      view,
      log: () => {},
      run,
    });
  const ok = { status: 0, stdout: '', stderr: '' };

  it('writes each file into a folder it makes, and removes the folder afterwards', () => {
    const seen: { exists: boolean; text: string }[] = [];
    const dir = path.join(tmpdir(), `pr-changes-m-${process.pid}`, 'nested', 'dir');
    const upload = make(
      () => `x\n${staging(`![${small.sha}](${linkFor(small.sha)})`)}`,
      (_args, options) => {
        const file = path.join(dir, small.file);
        seen.push({
          exists: existsSync(file),
          text: existsSync(file) ? readFileSync(file, 'utf8') : '',
        });
        void options;
        return ok;
      },
    );
    upload([small], 'body', 'x');
    expect(seen).toEqual([{ exists: true, text: small.svg }]);
    expect(existsSync(dir)).toBe(false);
  });

  it('removes the folder when gh fails too', () => {
    const dir = path.join(tmpdir(), `pr-changes-m-${process.pid}`, 'nested', 'dir');
    const upload = make(
      () => '',
      () => {
        throw new Error('gh broke');
      },
    );
    expect(() => upload([small], 'body', 'x')).toThrow(/attaching to #5 stopped/);
    expect(existsSync(dir)).toBe(false);
  });

  it('judges only the staging block for a reference left local', () => {
    const left = `![${small.sha}](./${small.file})`;
    // A leftover outside the block is not this run's; no block at all is no leftover.
    const outside = `${left}\n${staging('')}`;
    expect(
      make(
        () => outside,
        () => ok,
      )([small], 'body', 'x'),
    ).toBe(outside);
    expect(
      make(
        () => left,
        () => ok,
      )([small], 'body', 'x'),
    ).toBe(left);
    expect(() =>
      make(
        () => staging(left),
        () => ok,
      )([small], 'body', 'x'),
    ).toThrow(/referenced locally/);
  });
});

describe('uploadAllowed own edit', () => {
  it('needs a sender before it takes an edit for the token’s own', () => {
    const verdict = uploadAllowed({ UPLOAD_TOKEN: 't', EVENT_ACTION: 'edited' });
    expect(verdict).toEqual({ ok: true, ownEdit: false });
  });
});

describe('changes at the edges of an upload', () => {
  it('uploads exactly MAX_RUN_PAIRS pairs in whole edits, with no note and no empty edit', async () => {
    const many = Array.from(
      { length: MAX_RUN_PAIRS - 1 },
      (_, i) => [`f${i}.ts`, i + 1, 0] as [string, number, number],
    );
    const run = fakeIo({ body: DESC, files: [many] });
    await changes(run.io, WHERE);
    expect(run.state.uploads.map((u) => u.length)).toEqual([
      2 * MAX_PAIRS,
      2 * MAX_PAIRS,
      2 * MAX_PAIRS,
      2 * MAX_PAIRS,
    ]);
    expect(run.state.log.join()).not.toMatch(/a run uploads/);
    expect(readLeft(run.state.body)).toBe(0);
  });

  it('makes one edit for exactly MAX_PAIRS pairs', async () => {
    const many = Array.from(
      { length: MAX_PAIRS - 1 },
      (_, i) => [`f${i}.ts`, i + 1, 0] as [string, number, number],
    );
    const run = fakeIo({ body: DESC, files: [many] });
    await changes(run.io, WHERE);
    expect(run.state.uploads.map((u) => u.length)).toEqual([2 * MAX_PAIRS]);
  });

  it('puts only the links it checked into the index it uploads from', async () => {
    const [small] = images(3, 1);
    const [other] = images(9, 9);
    const forged = indexText(
      new Map([
        [small.sha, linkFor(small.sha)],
        [other.sha, linkFor(other.sha)],
      ]),
    );
    const body = putBlock(
      DESC,
      'index',
      forged.replace(/^<!-- pr-changes:index -->\n?|\n?<!-- \/pr-changes:index -->$/g, ''),
    );
    const run = fakeIo({ body, verify: (_link, sha) => sha === small.sha });
    const staged: string[] = [];
    const upload = run.io.upload as NonNullable<Io['upload']>;
    run.io.upload = (files, text, was) => {
      staged.push(text);
      return upload(files, text, was);
    };
    await changes(run.io, WHERE);
    expect(staged).toHaveLength(1);
    expect(staged[0]).toContain(`${small.sha}=`);
    expect(staged[0]).not.toContain(other.sha);
  });

  it('says nothing about pairs when every picture is already there and the run may not upload', async () => {
    const first = fakeIo({ body: DESC });
    await changes(first.io, WHERE);
    const next = fakeIo({ body: first.state.body, upload: false });
    next.state.body = first.state.body;
    expect(await changes(next.io, WHERE)).toBe(false);
    expect(next.state.log).toEqual([]);
  });

  it('does not take a link from a description that merely says "undefined"', async () => {
    const run = fakeIo({ body: `${DESC}\n"undefined"\n`, upload: false });
    await changes(run.io, WHERE);
    expect(run.state.log.join()).toMatch(/1 pair\(s\) of counts have no picture/);
  });
});

describe('main outside Actions', () => {
  const env = (extra: Record<string, string> = {}) => ({
    GITHUB_REPOSITORY: REPO,
    NUMBER: '5',
    ...extra,
  });
  const answer = (body: unknown) =>
    vi.mocked(ghApi).mockImplementation((method, route) => {
      const key = `${method} ${route}`;
      if (key === `GET repos/${REPO}/issues/5`) return { body };
      if (!(key in routes)) throw new Error(`unexpected ${key}`);
      return routes[key];
    });

  it('says why it will not upload, and writes the counts as plain text', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    answer(DESC);
    expect(await main(env())).toBe(true);
    expect(log).toHaveBeenCalledWith(
      '::notice::pr-changes: no token that may attach, so the counts are plain text',
    );
    log.mockRestore();
  });

  it('reads a description with no body as empty', async () => {
    answer(null);
    expect(await main(env())).toBe(false);
  });
});

describe('gitHubIo defaults and writes', () => {
  it('writes the body with the person’s token, and again with the Actions token when that fails', () => {
    const calls: { body: unknown; token?: string }[] = [];
    const api: Api = (_m, _r, body, options) => {
      calls.push({ body, token: options?.token });
      if (options?.token !== undefined) throw new Error('403');
      return {};
    };
    gitHubIo({ api, repo: REPO, number: 5, log: () => {}, writeToken: 'person' }).write('text');
    expect(calls).toEqual([
      { body: { body: 'text' }, token: 'person' },
      { body: { body: 'text' }, token: undefined },
    ]);
  });

  it('is not an own-edit run, has no upload, and checks links with fetchVerify, logging why', async () => {
    const { api } = fakeApi(routes);
    const lines: string[] = [];
    const io = gitHubIo({ api, repo: REPO, number: 5, log: (l) => lines.push(l) });
    expect(io.ownEdit).toBe(false);
    expect(io.upload).toBeNull();
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response('x', { status: 404 })) as typeof fetch;
    try {
      expect(await io.verify('https://x/y', hashOf('x'))).toBe(false);
    } finally {
      globalThis.fetch = real;
    }
    expect(lines).toEqual(['::notice::pr-changes: https://x/y answered 404, not its bytes']);
  });

  it('keeps a commit whose author and committer are both missing', () => {
    const { api } = fakeApi({
      ...routes,
      [`GET repos/${REPO}/pulls/5/commits?per_page=100&page=1`]: [
        { sha: A, commit: { message: 'Anon' }, parents: [1], author: null, committer: null },
      ],
    });
    expect(gitHubIo({ api, repo: REPO, number: 5, log: () => {} }).commits()).toHaveLength(1);
  });

  it('logs nothing when the link answers with the bytes', async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response('abc', { status: 200 })) as typeof fetch;
    const lines: string[] = [];
    try {
      expect(await fetchVerify('https://x/y', hashOf('abc'), (l) => lines.push(l))).toBe(true);
    } finally {
      globalThis.fetch = real;
    }
    expect(lines).toEqual([]);
  });
});

describe('ghUpload when its folder is already gone', () => {
  it('still returns, and still throws gh’s own error', () => {
    const dir = path.join(tmpdir(), `pr-changes-gone-${process.pid}`);
    const [small] = images(3, 1);
    const upload = ghUpload({
      repo: REPO,
      number: 5,
      token: 'T',
      dir,
      view: () => '',
      log: () => {},
      run: () => {
        rmSync(dir, { recursive: true, force: true });
        throw new Error('gh broke');
      },
    });
    expect(() => upload([small], 'body', 'x')).toThrow(/attaching to #5 stopped/);
  });
});

describe('changes: marks, levels and slots', () => {
  const pairFiles: [string, number, number][] = [
    ['a.ts', 3, 1],
    ['b.ts', 5, 2],
  ];

  it('leaves no index block for a PR whose commits change no file', async () => {
    const run = fakeIo({ body: DESC, files: [[]] });
    await changes(run.io, WHERE);
    expect(run.state.body).not.toContain('pr-changes:index');
    expect(run.state.uploads).toEqual([]);
  });

  it('uploads nothing when the slots do not match the commits', async () => {
    const run = fakeIo({
      body: `${DESC}\n<!-- pr-changes:change:2 -->\n<!-- /pr-changes:change:2 -->\n`,
    });
    await changes(run.io, WHERE);
    expect(run.state.uploads).toEqual([]);
    expect(run.state.log.join()).toMatch(/places change slots/);
  });

  it('counts only the pairs still missing a size, and draws a half-there pair as plain text', async () => {
    const lost = images(5, 2)[1].file;
    const run = fakeIo({
      body: DESC,
      files: [pairFiles],
      rewrite: (file) => (file === lost ? null : linkFor(file.slice(0, 64))),
    });
    await changes(run.io, WHERE);
    expect(run.state.body).not.toContain('alt="+5 −2"');
    expect(run.state.body).toContain('alt="+3 −1"');
    expect(readLeft(run.state.body)).toBe(1);
  });

  const partial = (io: Io, state: { body: string }) => {
    let calls = 0;
    const upload = io.upload as NonNullable<Io['upload']>;
    io.upload = (files, text, was) => {
      calls += 1;
      if (calls === 2) throw new Error('gh failed');
      return upload(files, text, was);
    };
    return state;
  };
  const many = Array.from(
    { length: MAX_PAIRS + 5 },
    (_, i) => [`f${i}.ts`, i + 1, 0] as [string, number, number],
  );

  it('marks what a failed second edit left, for an own-edit run with no index too', async () => {
    const run = fakeIo({ body: DESC, files: [many], ownEdit: true });
    partial(run.io, run.state);
    await changes(run.io, WHERE);
    expect(readLeft(run.state.body)).toBe(6);
  });

  it('bounds a mark by the pairs missing, for a run that is not an own-edit one', async () => {
    const marked = putBlock(DESC, 'index', indexWithLeft(new Map(), 1));
    const run = fakeIo({ body: marked, files: [many] });
    partial(run.io, run.state);
    await changes(run.io, WHERE);
    expect(readLeft(run.state.body)).toBe(6);
  });

  it('drops a mark when this run has nothing missing and may not upload', async () => {
    const first = fakeIo({ body: DESC });
    await changes(first.io, WHERE);
    const known = readIndex(first.state.body);
    const marked = putBlock(first.state.body, 'index', indexWithLeft(known, 2));
    const next = fakeIo({ body: marked, upload: false });
    expect(await changes(next.io, WHERE)).toBe(true);
    expect(readLeft(next.state.body)).toBe(0);
  });

  it('removes an index nobody could verify, rather than leaving an empty block', async () => {
    const [small] = images(3, 1);
    const claimed = putBlock(DESC, 'index', indexText(new Map([[small.sha, linkFor(small.sha)]])));
    const run = fakeIo({ body: claimed, upload: false, verify: () => false });
    await changes(run.io, WHERE);
    expect(run.state.body).not.toContain('pr-changes:index');
  });

  it('stops, writing nothing, when a later read has no slots but an index', async () => {
    const [small] = images(3, 1);
    const gone = `Slots removed.\n${putBlock('', 'index', indexText(new Map([[small.sha, linkFor(small.sha)]])))}`;
    const { io, state } = fakeIo({ body: DESC, upload: false });
    const reads = [DESC, DESC, gone];
    io.body = () => reads.shift() ?? gone;
    io.write = () => {
      throw new Error('wrote');
    };
    expect(await changes(io, WHERE)).toBe(false);
    expect(state.writes).toHaveLength(0);
  });

  it('chooses the picture level as tightly as the final write allows', async () => {
    const files = Array.from(
      { length: 80 },
      (_, i) => [`dir/file${i}.ts`, (i % 10) + 1, 1] as [string, number, number],
    );
    const run = async (pad: number) => {
      const { io, state } = fakeIo({ body: `${DESC}\n${'x'.repeat(pad)}\n`, files: [files] });
      await changes(io, WHERE);
      return {
        len: state.body.length,
        pics: (state.body.match(/<picture>/g) ?? []).length,
        warned: state.log.filter((l) => l.includes('warning')),
      };
    };
    let lo = 0;
    let hi = 60_000;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if ((await run(mid)).pics > 80) lo = mid;
      else hi = mid;
    }
    const last = await run(lo);
    expect(last.warned).toEqual([]);
    expect(last.len).toBeLessThanOrEqual(60_000);
    // The reserve is the index's real size within a few hundred characters.
    expect(last.len).toBeGreaterThan(60_000 - 300);
  });
});

describe('changes: the level uploaded for is the level the write shows', () => {
  const files = Array.from(
    { length: 80 },
    (_, i) => [`dir/file${i}.ts`, (i % 10) + 1, 1] as [string, number, number],
  );
  const at = async (pad: number) => {
    const { io, state } = fakeIo({ body: `${DESC}\n${'x'.repeat(pad)}\n`, files: [files] });
    await changes(io, WHERE);
    return {
      shown: (state.body.match(/<picture>/g) ?? []).length > 80,
      uploaded: state.uploads.flat().length,
    };
  };

  it('stops uploading every pair within a few characters of where the write stops showing them', async () => {
    const flip = async (past: (r: Awaited<ReturnType<typeof at>>) => boolean) => {
      let lo = 0;
      let hi = 60_000;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (past(await at(mid))) lo = mid;
        else hi = mid;
      }
      return lo;
    };
    const shownTo = await flip((r) => r.shown);
    const uploadedTo = await flip((r) => r.uploaded > 2);
    // Both sizes of the ten different pairs of the files, and of the commit's total.
    expect((await at(uploadedTo)).uploaded).toBe(22);
    // Only the commit's total, in both sizes.
    expect((await at(uploadedTo + 1)).uploaded).toBe(2);
    // The estimate of the index the write adds is a little over its real size, never far.
    expect(uploadedTo).toBeGreaterThanOrEqual(shownTo);
    expect(uploadedTo - shownTo).toBeLessThan(300);
  });
});

describe('main with a token', () => {
  afterEach(() => vi.unstubAllEnvs());
  const indexed = `## Changes\n\n${SLOT}\n\n<!-- pr-changes:index -->\n\n<!-- /pr-changes:index -->\n`;
  const answer = (body: string) =>
    vi.mocked(ghApi).mockImplementation((method, route) => {
      const key = `${method} ${route}`;
      if (key === `GET repos/${REPO}/issues/5`) return { body };
      if (!(key in routes)) throw new Error(`unexpected ${key}`);
      return routes[key];
    });
  const withGh = (script: string) => {
    const bin = mkdtempSync(path.join(tmpdir(), 'main-gh-'));
    const stub = path.join(bin, 'gh');
    writeFileSync(stub, `#!/bin/sh\n${script}\n`);
    chmodSync(stub, 0o755);
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    return bin;
  };
  const env = (extra: Record<string, string>) => ({
    GITHUB_REPOSITORY: REPO,
    NUMBER: '5',
    UPLOAD_TOKEN: 'person',
    TOKEN_LOGIN: 'owner',
    ...extra,
  });

  it('on its own edit of an indexed description, may not upload, and says nothing of a missing token', async () => {
    answer(indexed);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await main(env({ EVENT_ACTION: 'edited', SENDER: 'owner' }));
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => /may not upload/.test(l))).toBe(true);
    expect(lines.some((l) => /no token that may attach|undefined/.test(l))).toBe(false);
    log.mockRestore();
  });

  it('on a push, attaches through gh in the runner folder, for this repo and PR, and reads the description back', async () => {
    answer(indexed);
    const bin = withGh('echo "$PWD $*" >> "$LOG_FILE"');
    const logFile = path.join(bin, 'calls.txt');
    vi.stubEnv('LOG_FILE', logFile);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const runner = mkdtempSync(path.join(tmpdir(), 'runner-'));
    await main(env({ EVENT_ACTION: 'synchronize', SENDER: 'owner', RUNNER_TEMP: runner }));
    const called = readFileSync(logFile, 'utf8');
    expect(called).toContain(`${runner}/pr-changes `);
    expect(called).toContain(`pr edit 5 --repo ${REPO} --body-file`);
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => /attaching the pictures failed/.test(l))).toBe(false);
    expect(lines.some((l) => /no link came back/.test(l))).toBe(true);
    log.mockRestore();
  });
});

describe('the command line', () => {
  it('runs main when the file is the script, and fails on a missing repo', async () => {
    const file = new URL('./run.ts', import.meta.url).pathname;
    await expect(runAsScript(file, [], { GITHUB_REPOSITORY: 'nope', NUMBER: '1' })).rejects.toThrow(
      /needs GITHUB_REPOSITORY and NUMBER/,
    );
  });
});
