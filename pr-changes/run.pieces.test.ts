// What run.ts's parts answer by themselves, and main and the command line around them.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ghApi } from '../lib/comment.ts';
import type { Api } from '../lib/comment.ts';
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
import type { Io } from './run.ts';
import { runAsScript } from '../lib/test-script.ts';
import { A, B, REPO, SLOT, routes, fakeApi, linkFor, fakeIo, WHERE, DESC } from './test-run.ts';

// main reaches GitHub through ghApi (the real `gh`): the main test stubs it.
vi.mock('../lib/comment.ts', async (importOriginal) => ({
  ...(await importOriginal()),
  ghApi: vi.fn(),
}));

/** Answers the PR's body, then each route in `routes`. */
const answerBody = (routes: Record<string, unknown>, body: unknown) =>
  vi.mocked(ghApi).mockImplementation((method, route) => {
    const key = `${method} ${route}`;
    if (key === `GET repos/${REPO}/issues/5`) return { body };
    if (!(key in routes)) throw new Error(`unexpected ${key}`);
    return routes[key];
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
    globalThis.fetch = () => Promise.resolve(new Response(text, { status }));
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
      globalThis.fetch = () => {
        return Promise.reject(new Error('timed out'));
      };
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
    globalThis.fetch = () => {
      return Promise.reject(new Error('down'));
    };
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
    expect(uploadAllowed({})).toEqual({ ok: false, why: expect.stringMatching(/no token/) as unknown });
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
    // An own-edit run with an index block uploads nothing, so
    // no `gh` runs: it fills plain counts and writes.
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
    globalThis.fetch = (_url: unknown, options?: RequestInit) => {
      init = options;
      return Promise.resolve(new Response('abc', { status: 200 }));
    };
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
  const staging = (inner: string) => `<!-- pr-changes:staging -->\n${inner}\n<!-- /pr-changes:staging -->`;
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
    const many = Array.from({ length: MAX_PAIRS - 1 }, (_, i) => [`f${i}.ts`, i + 1, 0] as [string, number, number]);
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
  const answer = (body: unknown) => answerBody(routes, body);

  it('says why it will not upload, and writes the counts as plain text', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    answer(DESC);
    expect(await main(env())).toBe(true);
    expect(log).toHaveBeenCalledWith('::notice::pr-changes: no token that may attach, so the counts are plain text');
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
    globalThis.fetch = () => Promise.resolve(new Response('x', { status: 404 }));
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
    globalThis.fetch = () => Promise.resolve(new Response('abc', { status: 200 }));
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
  const many = Array.from({ length: MAX_PAIRS + 5 }, (_, i) => [`f${i}.ts`, i + 1, 0] as [string, number, number]);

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
    // With every pair shown, a character more in the description is one more in the write.
    const room = 60_000 - (await run(0)).len;
    let lo = room - 400;
    let hi = room + 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if ((await run(mid)).pics > 80) lo = mid;
      else hi = mid;
    }
    const last = await run(lo);
    expect(last.pics).toBeGreaterThan(80);
    expect((await run(lo + 1)).pics).toBeLessThanOrEqual(80);
    expect(last.warned).toEqual([]);
    expect(last.len).toBeLessThanOrEqual(60_000);
    // The reserve is the index's real size within a few hundred characters.
    expect(last.len).toBeGreaterThan(60_000 - 300);
  });
});

describe('changes: the level uploaded for is the level the write shows', () => {
  const files = Array.from({ length: 80 }, (_, i) => [`dir/file${i}.ts`, (i % 10) + 1, 1] as [string, number, number]);
  const at = async (pad: number) => {
    const { io, state } = fakeIo({ body: `${DESC}\n${'x'.repeat(pad)}\n`, files: [files] });
    await changes(io, WHERE);
    return {
      len: state.body.length,
      shown: (state.body.match(/<picture>/g) ?? []).length > 80,
      uploaded: state.uploads.flat().length,
    };
  };

  /** The most padding `past` still holds for. With every pair shown, a character more in the description is one more in the write. */
  const flip = async (past: (r: Awaited<ReturnType<typeof at>>) => boolean, over: number) => {
    const room = 60_000 - (await at(0)).len;
    let lo = room - 400;
    let hi = room + over;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (past(await at(mid))) lo = mid;
      else hi = mid;
    }
    return lo;
  };

  it('uploads every pair as far as the write shows them, and a few characters on', async () => {
    const shownTo = await flip((r) => r.shown, 1);
    // The estimate of the index the write adds is over its real size, by under 300.
    const last = await at(shownTo);
    expect(last.shown).toBe(true);
    expect(last.uploaded).toBeGreaterThan(2);
    expect((await at(shownTo + 1)).shown).toBe(false);
    expect((await at(shownTo + 300)).uploaded).toBeLessThanOrEqual(2);
  });

  it('uploads both sizes of every pair up to one length, and only the total past it', async () => {
    const uploadedTo = await flip((r) => r.uploaded > 2, 301);
    // Both sizes of the ten different pairs of the files, and of the commit's total.
    expect((await at(uploadedTo)).uploaded).toBe(22);
    // Only the commit's total, in both sizes.
    expect((await at(uploadedTo + 1)).uploaded).toBe(2);
  });
});

describe('main with a token', () => {
  afterEach(() => vi.unstubAllEnvs());
  const indexed = `## Changes\n\n${SLOT}\n\n<!-- pr-changes:index -->\n\n<!-- /pr-changes:index -->\n`;
  const answer = (body: unknown) => answerBody(routes, body);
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
});

describe('the command line', () => {
  it('runs main when the file is the script, and fails on a missing repo', async () => {
    const file = new URL('./run.ts', import.meta.url).pathname;
    await expect(runAsScript(file, [], { GITHUB_REPOSITORY: 'nope', NUMBER: '1' })).rejects.toThrow(
      /needs GITHUB_REPOSITORY and NUMBER/,
    );
  });
});
