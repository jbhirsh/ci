import { describe, expect, it, vi } from 'vitest';
import { MAX_CHARS } from '../lib/comment.ts';
import { runAsScript } from '../lib/test-script.ts';
import { gitHubIo, headingBefore, revisions } from './revisions-run.ts';
import { parseTable } from './revisions.ts';
import type { Io, Pull } from './revisions-run.ts';
import type { Api } from '../lib/comment.ts';

// body.ts is loaded here, outside any test, and every later fresh import gets this copy: run again
// inside a test, its module-level patterns count as covered by that test alone, so Stryker tries
// their mutants against it and not against body.ts's own tests.
const body = await vi.importActual<typeof import('../pr-template/body.ts')>('../pr-template/body.ts');
vi.doMock('../pr-template/body.ts', () => body);

const REPO = 'o/r';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const PAIR = '<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->';
const BODY = `## Goal\n\nMake it work. More.\n\n## Changes\n\n### 1. c\n\nwhy\n\n## Checklist\n\nNothing to do.\n\n${PAIR}\n`;
const sha = (n: number) => n.toString(16).padStart(2, '0').repeat(20);
const forced = (id: string) => ({ event: 'head_ref_force_pushed', commit_id: id });
const tableOf = (out: string) =>
  parseTable(/<!-- pr-changes:revisions -->([\s\S]*)<!-- \/pr-changes:revisions -->/.exec(out)?.[1] ?? '', REPO);

function fake({
  body: first,
  pull,
  ...over
}: Partial<Omit<Io, 'body' | 'pull'>> & { body?: string; pull?: Partial<Pull> } = {}) {
  let body = first ?? BODY;
  const logs: string[] = [];
  const writes: string[] = [];
  const io: Io = {
    pull: () => ({
      state: 'open',
      author: 'person',
      headRef: 'feature',
      headSha: B,
      headRepo: REPO,
      ...pull,
    }),
    body: () => body,
    commits: () => [{ sha: '2', subject: 'Second', skipped: false }],
    compare: () => ({ status: 'ahead', behindBy: 0, base: A, shas: ['2'] }),
    timeline: () => [],
    pushed: () => true,
    write: (b) => {
      writes.push(b);
      body = b;
    },
    canWrite: true,
    log: (l) => logs.push(l),
    ...over,
  };
  return { io, logs, writes, body: () => body };
}
const run = (f: ReturnType<typeof fake>, before: string | null = A) => revisions(f.io, { repo: REPO, before });

describe('headingBefore', () => {
  it('reads only what is before the position', () => {
    expect(headingBefore('x\n<!-- m -->\n## Revisions\n', 0)).toBe(false);
    expect(headingBefore('x\n## Revisions\n', 2)).toBe(false);
  });

  it('trims the lines it reads, blank or heading', () => {
    expect(headingBefore('  ## Revisions  \n', 17)).toBe(true);
    expect(headingBefore('## Revisions\n   \n \t\n', 19)).toBe(true);
    expect(headingBefore('## Revisions  \n', 15)).toBe(true);
  });

  it('finds the heading on the first line of the description', () => {
    expect(headingBefore('## Revisions\n', 13)).toBe(true);
    expect(headingBefore('## Revisions', 12)).toBe(true);
  });

  it('is not fooled by a comment line with no opener, a text line, or nothing', () => {
    expect(headingBefore('x -->\n', 6)).toBe(false);
    expect(headingBefore('', 0)).toBe(false);
    expect(headingBefore('\n\n', 2)).toBe(false);
    expect(headingBefore('## Revisions\n<!-- a\nb -->\n', 26)).toBe(true);
    expect(headingBefore('## Revisions\n<!-- a -->\n', 24)).toBe(true);
    expect(headingBefore('text\n<!-- a -->\n', 16)).toBe(false);
  });

  it('wants exactly a level-two heading, a space, and nothing after', () => {
    expect(headingBefore('x ## Revisions\n', 15)).toBe(false);
    expect(headingBefore('## Revisions x\n', 15)).toBe(false);
    expect(headingBefore('##  Revisions\n', 14)).toBe(true);
    expect(headingBefore('##\tRevisions\n', 13)).toBe(true);
    expect(headingBefore('##Revisions\n', 12)).toBe(false);
    expect(headingBefore('### Revisions\n', 14)).toBe(false);
  });
});

describe('gitHubIo, commits and compare', () => {
  const api = (answer: (route: string) => unknown, calls: string[] = []) =>
    ((_method, route) => {
      calls.push(route);
      return answer(route);
    }) as Api;
  const io = (a: Api) => gitHubIo({ api: a, repo: REPO, number: 5, token: 't', log: () => {} });

  it('does not skip a commit that has no author and no committer, and takes the committer when there is no author', () => {
    const commits = io(
      api(() => [
        { sha: '1', commit: { message: 'a' }, parents: [{}], author: null, committer: null },
        {
          sha: '2',
          commit: { message: 'b' },
          parents: [{}],
          author: null,
          committer: { login: 'x[bot]' },
        },
        {
          sha: '3',
          commit: { message: 'c' },
          parents: [{}],
          author: { login: 'me' },
          committer: { login: 'x[bot]' },
        },
      ]),
    ).commits();
    expect(commits.map((c) => c.skipped)).toEqual([false, true, false]);
  });

  it('reads compare pages until a short one, and keeps the first page’s status', () => {
    const calls: string[] = [];
    const out = io(
      api((route) => {
        const page = Number(/&page=(\d+)/.exec(route)?.[1]);
        const n = page === 3 ? 50 : 100;
        return {
          status: page === 1 ? 'ahead' : 'diverged',
          behind_by: page,
          merge_base_commit: { sha: `base${page}` },
          commits: Array.from({ length: n }, (_, i) => ({ sha: `${page}-${i}` })),
        };
      }, calls),
    ).compare(A, B);
    expect(calls).toHaveLength(3);
    expect(out?.shas).toHaveLength(250);
    expect(out).toMatchObject({ status: 'ahead', behindBy: 1, base: 'base1' });
  });

  it('stops after exactly 100 commits only when the next page is empty, and at the page limit', () => {
    const calls: string[] = [];
    const exact = io(
      api((route) => {
        const page = Number(/&page=(\d+)/.exec(route)?.[1]);
        return {
          status: 'ahead',
          behind_by: 0,
          commits: Array.from({ length: page === 1 ? 100 : 0 }, (_, i) => ({ sha: `${i}` })),
        };
      }, calls),
    ).compare(A, B);
    expect(exact?.shas).toHaveLength(100);
    expect(calls).toHaveLength(2);
    const every: string[] = [];
    const endless = io(
      api(
        () => ({
          status: 'ahead',
          behind_by: 0,
          commits: Array.from({ length: 100 }, (_, i) => ({ sha: `${i}` })),
        }),
        every,
      ),
    ).compare(A, B);
    expect(every).toHaveLength(30);
    expect(endless?.shas).toHaveLength(3000);
  });

  it('answers with no commits when GitHub sends none', () => {
    const out = io(api(() => ({ status: 'identical', behind_by: 0 }))).compare(A, B);
    expect(out).toEqual({ status: 'identical', behindBy: 0, base: null, shas: [] });
  });
});

describe('revisions, writes and guards', () => {
  it('writes the first write’s heading, whether or not the description has one before the pair', () => {
    const [h1, h2] = [sha(1), sha(2)];
    const history = { pull: { headSha: h2 }, timeline: () => [forced(h1), forced(h2)] };
    const f = fake(history);
    expect(run(f, h1)).toBe(true);
    expect(f.body()).toContain('## Revisions');
    const withHeading = fake({
      ...history,
      body: BODY.replace(PAIR, `## Revisions\n\n${PAIR}`),
    });
    expect(run(withHeading, h1)).toBe(true);
    expect(withHeading.body().match(/## Revisions/g)).toHaveLength(1);
  });

  it('says nothing of the goal on row 1 when there is none', () => {
    const [h1, h2] = [sha(1), sha(2)];
    const f = fake({
      body: `## Goal\n\n${PAIR}\n`,
      pull: { headSha: h2 },
      timeline: () => [forced(h1), forced(h2)],
    });
    expect(run(f, h1)).toBe(true);
    expect(f.body()).not.toContain('| — |');
    const table = tableOf(f.body());
    expect(table.rows.every((r) => r.typed.length === 0)).toBe(true);
    expect(f.body()).not.toContain('Stryker');
  });

  it('compares each head with the one before it, never the first', () => {
    const [h1, h2, h3] = [sha(1), sha(2), sha(3)];
    const asked: string[][] = [];
    const f = fake({
      pull: { headSha: h3 },
      timeline: () => [forced(h1), forced(h2), forced(h3)],
      compare: (prev, head) => {
        asked.push([prev, head]);
        return { status: 'ahead', behindBy: 0, base: h1, shas: ['2'] };
      },
    });
    expect(run(f, h2)).toBe(true);
    expect(asked).toEqual([
      [h1, h2],
      [h2, h3],
    ]);
  });

  it('says an ahead range plainly, and a rewritten one with its dropped commits', () => {
    const [h1, h2, h3] = [sha(1), sha(2), sha(3)];
    const f = fake({
      pull: { headSha: h3 },
      timeline: () => [forced(h1), forced(h2), forced(h3)],
      compare: (prev) =>
        prev === h1
          ? { status: 'ahead', behindBy: 0, base: h1, shas: ['2'] }
          : { status: 'behind', behindBy: 3, base: h1, shas: ['2'] },
    });
    run(f, h2);
    const rows = tableOf(f.body()).rows;
    expect(rows.map((r) => r.note)).toEqual([
      `rewritten from <code>${h2.slice(0, 7)}</code> (3 commits dropped)`,
      '',
      "the first head GitHub's record of the PR names (earlier heads were replaced)",
    ]);
  });

  it('says only the note when the commits are on the PR, and the note alone for none of them', () => {
    const [h1, h2] = [sha(1), sha(2)];
    const onPr = fake({
      pull: { headSha: h2 },
      timeline: () => [forced(h1), forced(h2)],
      commits: () => [{ sha: 'x1', subject: 's', skipped: false }],
      compare: () => ({ status: 'ahead', behindBy: 0, base: h1, shas: ['x1', 'x2'] }),
    });
    run(onPr, h1);
    expect(onPr.body()).not.toContain('none of its commits');
    const gone = fake({
      pull: { headSha: h2 },
      timeline: () => [forced(h1), forced(h2)],
      commits: () => [{ sha: 'y1', subject: 's', skipped: false }],
      compare: () => ({ status: 'ahead', behindBy: 0, base: h1, shas: ['x1', 'x2'] }),
    });
    run(gone, h1);
    expect(tableOf(gone.body()).rows.find((r) => r.rev === 2)?.note).toBe('(none of its commits is on the PR now)');
  });

  it('does not rebuild a table that has rows, and does not read the timeline for it', () => {
    const [h1, h2] = [sha(1), sha(2)];
    const first = fake({
      pull: { headSha: h2 },
      timeline: () => [forced(h1), forced(h2)],
    });
    run(first, h1);
    let reads = 0;
    const h3 = sha(3);
    const next = fake({
      body: first.body(),
      pull: { headSha: h3 },
      timeline: () => {
        reads++;
        return [forced(h1), forced(h2), forced(h3)];
      },
    });
    expect(run(next, h2)).toBe(true);
    expect(reads).toBe(0);
    expect(tableOf(next.body()).rows).toHaveLength(3);
  });

  it('leaves a pair inside another tool’s block alone', () => {
    const body = `## Goal\n\nx.\n\n<!-- describe:visual-review:home -->\n${PAIR}\n<!-- /describe:visual-review:home -->\n`;
    const f = fake({ body });
    expect(run(f)).toBe(false);
    expect(f.writes).toEqual([]);
    const fenced = `## Goal\n\nx.\n\n\`\`\`\n${PAIR}\n\`\`\`\n`;
    const g = fake({ body: fenced });
    expect(run(g)).toBe(true);
    expect(g.body()).toContain('## Revisions');
  });

  it('keeps a CRLF description’s line endings whole when it writes', () => {
    const f = fake({ body: BODY.replace(/\n/g, '\r\n') });
    expect(run(f)).toBe(true);
    expect(f.body().replace(/\r\n/g, '')).not.toMatch(/\n/);
  });

  it('writes a description of exactly the most characters, and not one more', () => {
    const probe = fake();
    run(probe);
    const base = probe.body().length;
    const pad = (n: number) => `${BODY}${'x'.repeat(n)}`;
    const fits = fake({ body: pad(MAX_CHARS - base) });
    expect(run(fits)).toBe(true);
    expect(fits.body()).toHaveLength(MAX_CHARS);
    const over = fake({ body: pad(MAX_CHARS - base + 1) });
    expect(run(over)).toBe(false);
    expect(over.writes).toEqual([]);
  });

  it('writes nothing for a PR that is at its head or has no earlier one, whatever the pair', () => {
    const bare = BODY.replace(PAIR, '');
    for (const before of [null, B]) {
      const f = fake({ body: bare });
      expect(run(f, before)).toBe(false);
      expect(f.writes).toEqual([]);
      expect(f.body()).toBe(bare);
    }
  });
});

describe('the command line', () => {
  it('runs main when the file is the script, and fails on a missing repo', async () => {
    const file = new URL('./revisions-run.ts', import.meta.url).pathname;
    await expect(runAsScript(file, [], { GITHUB_REPOSITORY: 'nope', NUMBER: '1' })).rejects.toThrow(
      /needs GITHUB_REPOSITORY/,
    );
  });
});

describe('revisions, first write details', () => {
  const [h1, h2, h3] = [sha(1), sha(2), sha(3)];

  it('marks only the newest head as current', () => {
    const f = fake({
      pull: { headSha: h3 },
      timeline: () => [forced(h1), forced(h2), forced(h3)],
    });
    run(f, h2);
    expect(tableOf(f.body()).rows.map((r) => [r.rev, r.current])).toEqual([
      [3, true],
      [2, false],
      [1, false],
    ]);
  });

  it('warns of torn markers only when there are some', () => {
    const none = fake({ body: '## Goal\n\nx.\n' });
    run(none);
    expect(none.logs).toEqual([]);
    const torn = fake({ body: `## Goal\n\nx.\n\n<!-- pr-changes:revisions -->\n` });
    run(torn);
    expect(torn.logs.join()).toMatch(/torn or repeated/);
  });

  it('says why a read failed, whether it threw an error or something else', () => {
    const boom = (value: unknown) => () => {
      throw value;
    };
    const timeline = fake({ pull: { headSha: h2 }, timeline: boom(new Error('no timeline')) });
    run(timeline, h1);
    expect(timeline.logs.join('\n')).toContain("couldn't be read (no timeline)");
    const commits = fake({
      pull: { headSha: h2 },
      timeline: () => [forced(h1), forced(h2)],
      commits: boom('plain string'),
    });
    run(commits, h1);
    expect(commits.logs.join('\n')).toContain("commits couldn't be read (plain string)");
    const compare = fake({
      pull: { headSha: h2 },
      timeline: () => [forced(h1), forced(h2)],
      compare: boom(new Error('rate limit')),
    });
    run(compare, h1);
    expect(compare.logs.join('\n')).toContain("couldn't be compared (rate limit)");
  });
});
