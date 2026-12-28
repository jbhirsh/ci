import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import type { Api } from '../lib/comment.ts';
import type { Download, Section } from './comment.ts';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let END: (typeof import('./comment.ts'))['END'];
let AUTHOR: (typeof import('./comment.ts'))['AUTHOR'];
let MARKER: (typeof import('./comment.ts'))['MARKER'];
let MAX_CHARS: (typeof import('./comment.ts'))['MAX_CHARS'];
let PAGES: (typeof import('./comment.ts'))['PAGES'];
let clean: (typeof import('./comment.ts'))['clean'];
let composeComment: (typeof import('./comment.ts'))['composeComment'];
let explain: (typeof import('./comment.ts'))['explain'];
let findComment: (typeof import('./comment.ts'))['findComment'];
let jobOrder: (typeof import('./comment.ts'))['jobOrder'];
let keepComments: (typeof import('./comment.ts'))['keepComments'];
let main: (typeof import('./comment.ts'))['main'];
let mergeSections: (typeof import('./comment.ts'))['mergeSections'];
let parseSections: (typeof import('./comment.ts'))['parseSections'];
let pullRequestsOf: (typeof import('./comment.ts'))['pullRequestsOf'];
let readSections: (typeof import('./comment.ts'))['readSections'];
let statusOf: (typeof import('./comment.ts'))['statusOf'];
let updateComment: (typeof import('./comment.ts'))['updateComment'];
beforeEach(async () => {
  vi.resetModules();
  ({
    END,
    AUTHOR,
    MARKER,
    MAX_CHARS,
    PAGES,
    clean,
    composeComment,
    explain,
    findComment,
    jobOrder,
    keepComments,
    main,
    mergeSections,
    parseSections,
    pullRequestsOf,
    readSections,
    statusOf,
    updateComment,
  } = await import('./comment.ts'));
});

const REPO = 'jbhirsh/BoardGames';
const HEAD = '69e83c5aa1b2c3d4e5f60718293a4b5c6d7e8f90';
const OLD = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d';

/**
 * A section.
 */
const sec = (
  workflow: string,
  job: string,
  text: string = `**${job}:** ✅ no step failed`,
  sha: string = HEAD,
): Section => ({
  workflow,
  job,
  sha,
  text,
});

const by = {
  workflow: 'CI',
  number: 412,
  url: 'https://github.com/jbhirsh/BoardGames/actions/runs/9',
};

/**
 * An HTTP error as gh reports one.
 */
const httpError = (status: number) =>
  Object.assign(new Error(`Command failed: gh api\ngh: Something (HTTP ${status})`), {
    stderr: `gh: Something (HTTP ${status})\n`,
  });

/**
 * A fake GitHub: a run with its jobs, its pull requests and their comments,
 * and the artifacts its jobs left.
 */
function fakeGitHub(
  opts: {
    workflow?: string;
    /** the run's pull_requests */
    listed?: { number: number; url?: string }[];
    /** what commits/<sha>/pulls answers */
    byCommit?: unknown[];
    /** the pull request's head now */
    prHead?: string;
    /** what pulls/7 answers, when not a head at prHead */
    pull?: unknown;
    comments?: { id: number; body: string }[];
    /** artifact slug to section.md */
    sections?: Record<string, string>;
    /** the run's jobs, in order */
    jobs?: string[];
    /** a route prefix ("POST repos/…") to the error it throws */
    fail?: Record<string, unknown>;
  } = {},
) {
  const workflow = opts.workflow ?? 'CI';
  const comments: { id: number; body: string; user: { login: string } }[] = (opts.comments ?? []).map((c) => ({
    ...c,
    user: { login: AUTHOR },
  }));
  const calls: string[] = [];
  const api: Api = (method, route, body) => {
    calls.push(`${method} ${route}`);
    for (const [prefix, error] of Object.entries(opts.fail ?? {})) {
      if (`${method} ${route}`.startsWith(prefix)) throw error;
    }
    if (route === `repos/${REPO}/actions/runs/9`) {
      return {
        name: workflow,
        run_number: 412,
        head_sha: HEAD,
        html_url: 'https://github.com/jbhirsh/BoardGames/actions/runs/9',
        pull_requests: opts.listed ?? [{ number: 7, url: `https://api.github.com/repos/${REPO}/pulls/7` }],
      };
    }
    if (route.startsWith(`repos/${REPO}/actions/runs/9/jobs`)) {
      return { jobs: (opts.jobs ?? []).map((name) => ({ name })) };
    }
    if (route === `repos/${REPO}/commits/${HEAD}/pulls`) return opts.byCommit ?? [];
    if (route === `repos/${REPO}/pulls/7`) {
      return 'pull' in opts ? opts.pull : { head: { sha: opts.prHead ?? HEAD } };
    }
    if (route.startsWith(`repos/${REPO}/issues/7/comments?`)) {
      const page = Number(/[?&]page=(\d+)/.exec(route)?.[1]);
      return page === 1 ? comments : [];
    }
    if (method === 'POST' && route === `repos/${REPO}/issues/7/comments`) {
      comments.push({
        id: 100 + comments.length,
        body: String(body?.body),
        user: { login: AUTHOR },
      });
      return {};
    }
    const edit = /^repos\/.+\/issues\/comments\/(\d+)$/.exec(route);
    if (method === 'PATCH' && edit) {
      const c = comments.find((x) => x.id === Number(edit[1]));
      if (c) c.body = String(body?.body);
      return {};
    }
    throw httpError(404);
  };
  const download: Download = (_runId, dir) => {
    const sections = opts.sections ?? {};
    if (!Object.keys(sections).length) throw new Error('no artifact matches any of the names or patterns provided');
    for (const [slug, text] of Object.entries(sections)) {
      mkdirSync(path.join(dir, `job-summary-${slug}`), { recursive: true });
      writeFileSync(path.join(dir, `job-summary-${slug}`, 'report.html'), '<p>report</p>');
      if (text !== '-') writeFileSync(path.join(dir, `job-summary-${slug}`, 'section.md'), text);
    }
  };
  return { api, download, comments, calls };
}

const env = { GITHUB_REPOSITORY: REPO, RUN_ID: '9' };

describe('parseSections', () => {
  it('reads each section back from a comment, in order, leaving out everything else', () => {
    const body = composeComment(
      REPO,
      HEAD,
      [sec('CI', 'ci', '**ci:** ✅\n- **Failed step:** x'), sec('E2E', 'e2e', 'two', OLD)],
      by,
    );
    expect(parseSections(body)).toEqual([
      sec('CI', 'ci', '**ci:** ✅\n- **Failed step:** x'),
      sec('E2E', 'e2e', 'two', OLD),
    ]);
    expect(parseSections('')).toEqual([]);
    expect(parseSections(body.replace(/\n/g, '\r\n'))).toHaveLength(2);
  });

  it('keeps the first of a job twice, and skips a marker that does not decode', () => {
    const one = `<!-- job-reports:section workflow=CI job=a sha=${HEAD} -->\nfirst\n${END}`;
    const two = `<!-- job-reports:section workflow=CI job=a sha=${HEAD} -->\nsecond\n${END}`;
    const bad = `<!-- job-reports:section workflow=%E0%A4%A job=b sha=x -->\nbad\n${END}`;
    expect(parseSections([one, two, bad].join('\n\n'))).toEqual([sec('CI', 'a', 'first')]);
  });

  it('reads markers only as lines of their own', () => {
    const own = `<!-- job-reports:section workflow=CI job=a sha=${HEAD} -->\nfirst\n${END}`;
    expect(parseSections(`quoted ${own}`)).toEqual([]);
    expect(parseSections(`${own} and more`)).toEqual([]);
  });
});

describe('mergeSections', () => {
  it("replaces the run's workflow's sections, keeps the others, by workflow then job order", () => {
    const existing = [sec('E2E', 'e2e'), sec('CI', 'ci', 'old'), sec('CI', 'gone', 'old')];
    const own = [sec('CI', 'ci', 'new'), sec('CI', 'build', 'new')];
    expect(mergeSections(existing, own, 'CI')).toEqual([
      sec('CI', 'ci', 'new'),
      sec('CI', 'build', 'new'),
      sec('E2E', 'e2e'),
    ]);
    expect(mergeSections([sec('Visual', 'v'), sec('CI', 'c')], [sec('E2E', 'e')], 'E2E')).toEqual([
      sec('CI', 'c'),
      sec('E2E', 'e'),
      sec('Visual', 'v'),
    ]);
  });
});

describe('mergeSections, in a longer list', () => {
  it('orders many workflows by name and each one’s jobs as they came', () => {
    const existing = [
      sec('Zeta', 'z2'),
      sec('Beta', 'b2'),
      sec('Zeta', 'z1'),
      sec('Alpha', 'a1'),
      sec('Beta', 'b1'),
      sec('Zeta', 'z3'),
    ];
    const own = [sec('Mid', 'm3'), sec('Mid', 'm1'), sec('Mid', 'm2')];
    expect(mergeSections(existing, own, 'Mid').map((s) => `${s.workflow}/${s.job}`)).toEqual([
      'Alpha/a1',
      'Beta/b2',
      'Beta/b1',
      'Mid/m3',
      'Mid/m1',
      'Mid/m2',
      'Zeta/z2',
      'Zeta/z1',
      'Zeta/z3',
    ]);
  });
});

describe('mergeSections and readSections, for any list', () => {
  it('orders the sections by workflow (by code unit), each one’s in the order they came', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.constantFrom('CI', 'E2E', 'Visual', 'a-flow', 'b', 'B'), { maxLength: 14 }),
        fc.array(fc.constantFrom('CI', 'E2E', 'Visual', 'a-flow', 'b', 'B'), { maxLength: 14 }),
        fc.constantFrom('CI', 'E2E', 'Visual', 'a-flow', 'b', 'B'),
        (before, mine, workflow) => {
          const existing = before.map((w, i) => sec(w, `old${i}`));
          const own = mine.map((_, i) => sec(workflow, `new${i}`));
          const kept = existing.filter((s) => s.workflow !== workflow);
          const expected = [...kept, ...own]
            .map((s, i) => ({ s, i }))
            .sort((a, b) => (a.s.workflow < b.s.workflow ? -1 : a.s.workflow > b.s.workflow ? 1 : a.i - b.i))
            .map(({ s }) => s);
          expect(mergeSections(existing, own, workflow)).toEqual(expected);
        },
      ),
    );
  });

  it('reads the jobs in the run’s order, the rest by name', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(fc.stringMatching(/^[a-z][a-z0-9-]{0,5}$/), { minLength: 1, maxLength: 9 }),
        fc.array(fc.nat(8), { maxLength: 9 }),
        (jobs, ranks) => {
          const dir = mkdtempSync(path.join(tmpdir(), 'read-sections-'));
          for (const job of jobs) {
            mkdirSync(path.join(dir, `job-summary-${job}`));
            writeFileSync(path.join(dir, `job-summary-${job}`, 'section.md'), `**${job}:** ok`);
          }
          const order = new Map(jobs.slice(0, ranks.length).map((job, i) => [job, ranks[i]] as const));
          const rank = (job: string) => order.get(job) ?? Infinity;
          const expected = [...jobs].sort(
            (a, b) => (rank(a) === rank(b) ? 0 : rank(a) < rank(b) ? -1 : 1) || (a < b ? -1 : a > b ? 1 : 0),
          );
          expect(readSections(dir, order, 'CI', HEAD).map((s) => s.job)).toEqual(expected);
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe('updateComment, on a pull request that moved on', () => {
  it('names both commits, seven characters of each', () => {
    const run = { name: 'CI', run_number: 3, head_sha: HEAD, html_url: 'u' };
    const api: Api = () => ({ head: { sha: OLD } });
    expect(updateComment(api, REPO, 7, run, [sec('CI', 'a')])).toBe(
      `::notice::job-reports: #7 is at ${OLD.slice(0, 7)} now, newer than this run's ${HEAD.slice(0, 7)}; its comment is left to that commit's runs.`,
    );
    const noHead: Api = () => ({});
    expect(updateComment(noHead, REPO, 7, run, [sec('CI', 'a')])).toContain('is at another commit');
  });
});

describe('composeComment', () => {
  it('heads it with the commit, marks each section and names the run that updated it', () => {
    const body = composeComment(REPO, HEAD, [sec('CI', 'ci', '**ci:** ✅ fine')], by);
    expect(body).toBe(
      [
        MARKER,
        '### Job reports · `69e83c5`',
        '',
        `<!-- job-reports:section workflow=CI job=ci sha=${HEAD} -->`,
        '**ci:** ✅ fine',
        END,
        '',
        '<sub>Updated by Job reports after each run, last after [CI #412](https://github.com/jbhirsh/BoardGames/actions/runs/9).</sub>',
      ].join('\n'),
    );
  });

  it("labels a section from an earlier commit, and escapes what it can't trust", () => {
    const body = composeComment(
      REPO,
      HEAD,
      [sec('Visual regression', 'visual', 'v <!-- x', OLD), sec('E', 'e', 't', 'nope')],
      { ...by, workflow: 'C[I]' },
    );
    expect(body).toContain('workflow=Visual%20regression job=visual');
    expect(body).toContain(`v &lt;!-- x\n${END}\n<sub>From an earlier commit, \`1a2b3c4\`.</sub>`);
    expect(body).toContain(`${END}\n<sub>From an earlier commit.</sub>`);
    expect(body).toContain('[C\\[I\\] #412]');
    expect(composeComment(REPO, 'x', [], by)).toContain('### Job reports · `unknown`');
    // A commit is the whole of its name: hex with more around it is none.
    expect(composeComment(REPO, `z${HEAD.slice(0, 9)}`, [], by)).toContain('`unknown`');
    expect(composeComment(REPO, `${HEAD.slice(0, 9)}z`, [], by)).toContain('`unknown`');
  });

  it("cuts a comment over GitHub's limit at a line, keeping the cut section's marker", () => {
    const line = 'y'.repeat(999);
    const big = Array.from({ length: 40 }, () => line).join('\n');
    const body = composeComment(REPO, HEAD, [sec('A', 'a', big), sec('B', 'b', big)], by);
    expect(body.length).toBeLessThanOrEqual(MAX_CHARS);
    expect(body).toContain("…cut here: the comment would be over GitHub's limit of 65,536 characters.");
    expect(body).toContain('[the reports site](https://jbhirsh.github.io/BoardGames)');
    const kept = parseSections(body);
    expect(kept.map((s) => s.job)).toEqual(['a', 'b']);
    expect(kept[1].text.split('\n').length).toBeLessThan(40);
    expect(body.endsWith('</sub>')).toBe(true);
    // A section with no line that fits is left out, and a repository with
    // no Pages address isn't linked.
    const one = composeComment('', HEAD, [sec('A', 'a', 'z'.repeat(MAX_CHARS))], by);
    expect(parseSections(one)).toEqual([]);
    expect(one).toContain("on its run's page.");
  });
});

describe("composeComment at GitHub's limit", () => {
  /** The note a cut comment ends its sections with. */
  let note = '';
  beforeEach(() => {
    note = /…cut here[^\n]*/.exec(composeComment(REPO, HEAD, [sec('A', 'a', 'z'.repeat(MAX_CHARS))], by))?.[0] ?? '';
    expect(note).not.toBe('');
  });
  /** The comment with a small section, then one of `n` characters. */
  const compose = (n: number) => composeComment(REPO, HEAD, [sec('A', 'a', 'small'), sec('B', 'b', 'x'.repeat(n))], by);

  it('keeps a section whole while the note would still fit after it', () => {
    // Every character of the section is one of the comment's.
    const n = 1 + MAX_CHARS - note.length - 2 - compose(1).length;
    const whole = compose(n);
    expect(whole).not.toContain('…cut here');
    expect(whole.length).toBe(MAX_CHARS - note.length - 2);
    expect(parseSections(whole).map((s) => s.text.length)).toEqual([5, n]);
    // One more and it doesn't fit: as one line, it's left out for the note.
    const over = compose(n + 1);
    expect(over).toContain(note);
    expect(parseSections(over).map((s) => s.job)).toEqual(['a']);
  });

  it('cuts at the last line that fits with the note, to the character', () => {
    /** A section whose first line is `k` characters, then one too long for any comment. */
    const cut = (k: number) =>
      composeComment(
        REPO,
        HEAD,
        [sec('A', 'a', 'small'), sec('B', 'b', `${'y'.repeat(k)}\n${'x'.repeat(MAX_CHARS)}`)],
        by,
      );
    const k = 1 + MAX_CHARS - cut(1).length;
    const full = cut(k);
    expect(full.length).toBe(MAX_CHARS);
    expect(parseSections(full).map((s) => s.text)).toEqual(['small', 'y'.repeat(k)]);
    expect(parseSections(cut(k + 1)).map((s) => s.job)).toEqual(['a']);
  });
});

describe('statusOf and explain', () => {
  it("reads a call's status from itself or gh's message", () => {
    expect(statusOf(Object.assign(new Error('x'), { status: 403 }))).toBe(403);
    expect(statusOf(httpError(422))).toBe(422);
    expect(statusOf(new Error('timeout'))).toBeNull();
    expect(statusOf('odd')).toBeNull();
  });

  it('is a notice when the token may not comment, a warning otherwise', () => {
    expect(explain(httpError(403), '#7')).toMatch(/^::notice::.*#7.*pull-requests: write/);
    expect(explain(httpError(500), '#7')).toBe('::warning::job-reports: no comment on #7: gh: Something (HTTP 500)');
    expect(explain('odd', 'run 9')).toBe('::warning::job-reports: no comment on run 9: odd');
  });

  it("gives gh's own words first, and the first line that says something", () => {
    const failed = (message: string, stderr?: unknown) =>
      explain(Object.assign(new Error(message), { stderr }), '#7').replace(
        '::warning::job-reports: no comment on #7: ',
        '',
      );
    expect(failed('Command failed: gh api', '\n  gh: Not Found (HTTP 404) \n')).toBe('gh: Not Found (HTTP 404)');
    // A blank stderr, or none, leaves the message.
    expect(failed('Command failed: gh api\n\n   \nconnect ETIMEDOUT', '  \n')).toBe('connect ETIMEDOUT');
    expect(failed('socket hang up', Buffer.from('bytes'))).toBe('socket hang up');
    // Nothing but the command line: that, as it is.
    expect(failed('Command failed: gh api')).toBe('Command failed: gh api');
  });
});

describe('pullRequestsOf', () => {
  const run = { name: 'CI', run_number: 1, head_sha: HEAD, html_url: '' };

  it("takes the run's own pull requests in this repository", () => {
    const { api } = fakeGitHub();
    const listed = [
      { number: 7, url: `https://api.github.com/repos/${REPO}/pulls/7` },
      { number: 3, url: 'https://api.github.com/repos/someone/else/pulls/3' },
      { number: 7 },
    ];
    expect(pullRequestsOf(api, REPO, { ...run, pull_requests: listed })).toEqual([7]);
  });

  it("else looks up open ones from this repository by the run's commit", () => {
    const { api } = fakeGitHub({
      byCommit: [
        { number: 7, state: 'open', head: { repo: { full_name: 'JBHirsh/BoardGames' } } },
        { number: 8, state: 'closed', head: { repo: { full_name: REPO } } },
        { number: 9, state: 'open', head: { repo: { full_name: 'fork/BoardGames' } } },
        { number: 10, state: 'open', head: { repo: null } },
      ],
    });
    expect(pullRequestsOf(api, REPO, run)).toEqual([7]);
    expect(pullRequestsOf(() => ({}), REPO, run)).toEqual([]);
    const headless = fakeGitHub({ byCommit: [{ number: 11, state: 'open' }] });
    expect(pullRequestsOf(headless.api, REPO, run)).toEqual([]);
  });
});

describe('readSections, in a folder of artifacts', () => {
  const folder = (jobs: string[]) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'read-sections-'));
    for (const job of jobs) {
      mkdirSync(path.join(dir, `job-summary-${job}`));
      writeFileSync(path.join(dir, `job-summary-${job}`, 'section.md'), `**${job}:** ✅ fine`);
    }
    return dir;
  };

  it('takes the jobs the order names first, and the rest by name', () => {
    const dir = folder(['zed', 'job-summary-x', 'beta', 'alpha', 'build']);
    const order = new Map([
      ['build', 0],
      ['alpha', 1],
    ]);
    expect(readSections(dir, order, 'CI', HEAD).map((s) => s.job)).toEqual([
      'build',
      'alpha',
      'beta',
      'job-summary-x',
      'zed',
    ]);
  });

  it('orders jobs the order does not name by name when it names none', () => {
    const dir = folder(['c', 'a', 'b']);
    expect(readSections(dir, new Map(), 'CI', HEAD).map((s) => s.job)).toEqual(['a', 'b', 'c']);
  });
});

describe('findComment and jobOrder', () => {
  it('finds the comment that starts with the marker, over pages, or none', () => {
    const bot = { login: AUTHOR };
    const page = Array.from({ length: 100 }, (_, i) => ({
      id: i,
      body: `> ${MARKER} quoted`,
      user: bot,
    }));
    const api: Api = (_m, route) =>
      route.endsWith('page=1')
        ? page
        : [
            { id: 500, body: null, user: bot },
            // The marker in someone else's comment doesn't make it this one.
            { id: 499, body: `${MARKER}\nplanted`, user: { login: 'someone' } },
            { id: 498, body: `${MARKER}\nno author` },
            { id: 501, body: `${MARKER}\nx`, user: bot },
          ];
    expect(findComment(api, REPO, 7)).toEqual({ id: 501, body: `${MARKER}\nx` });
    expect(findComment(() => ({}), REPO, 7)).toBeNull();
    let calls = 0;
    expect(
      findComment(
        () => {
          calls++;
          return page;
        },
        REPO,
        7,
      ),
    ).toBeNull();
    expect(calls).toBe(PAGES);
  });

  it("orders the run's jobs by artifact slug, or not at all when the API won't say", () => {
    const { api } = fakeGitHub({ jobs: ['ci', 'E2E Tests (Playwright)', 'ci'] });
    expect([...jobOrder(api, REPO, '9')]).toEqual([
      ['ci', 0],
      ['e2e-tests-playwright', 1],
    ]);
    expect(jobOrder(() => ({}), REPO, '9').size).toBe(0);
    const prefixed = fakeGitHub({ jobs: ['job summary x'] }).api;
    expect([...jobOrder(prefixed, REPO, '9')]).toEqual([['job-summary-x', 0]]);
    const failing = fakeGitHub({
      fail: { 'GET repos/jbhirsh/BoardGames/actions/runs/9/jobs': httpError(500) },
    });
    expect(jobOrder(failing.api, REPO, '9').size).toBe(0);
  });
});

describe('keepComments', () => {
  it('creates the comment on the first run, its sections in job order', () => {
    const gh = fakeGitHub({
      jobs: ['ci', 'Lint'],
      sections: {
        zeta: '**Zeta:** ✅',
        lint: '**Lint:** ✅',
        ci: '**ci:** ❌ 1 of 3 tests failed',
      },
    });
    expect(keepComments(env, gh.api, gh.download)).toEqual(['Posted the job reports comment on #7.']);
    expect(gh.comments).toHaveLength(1);
    expect(parseSections(gh.comments[0].body).map((s) => s.job)).toEqual(['ci', 'lint', 'zeta']);
  });

  it('edits it in place on a later run, and leaves it alone when nothing changed', () => {
    const gh = fakeGitHub({ sections: { ci: '**ci:** ✅' } });
    keepComments(env, gh.api, gh.download);
    const again = fakeGitHub({ comments: gh.comments, sections: { ci: '**ci:** ❌ broke' } });
    expect(keepComments(env, again.api, again.download)).toEqual(['Updated the job reports comment on #7.']);
    expect(again.comments).toHaveLength(1);
    expect(again.comments[0].body).toContain('**ci:** ❌ broke');
    expect(again.calls.some((c) => c.startsWith('PATCH repos/jbhirsh/BoardGames/issues/comments/100'))).toBe(true);
    const same = fakeGitHub({ comments: again.comments, sections: { ci: '**ci:** ❌ broke' } });
    expect(keepComments(env, same.api, same.download)).toEqual([
      'The job reports comment on #7 is already up to date.',
    ]);
    expect(same.calls.some((c) => /^(PATCH|POST) /.test(c))).toBe(false);
  });

  it("keeps the other workflow's sections, labelled when from an earlier commit", () => {
    const e2e = composeComment(REPO, OLD, [sec('E2E', 'e2e', '**E2E:** ✅', OLD), sec('CI', 'ci', 'old', OLD)], by);
    const gh = fakeGitHub({
      comments: [{ id: 1, body: e2e }],
      sections: { ci: '**ci:** ✅ new' },
    });
    keepComments(env, gh.api, gh.download);
    const sections = parseSections(gh.comments[0].body);
    expect(sections).toEqual([sec('CI', 'ci', '**ci:** ✅ new'), sec('E2E', 'e2e', '**E2E:** ✅', OLD)]);
    expect(gh.comments[0].body).toContain('<sub>From an earlier commit, `1a2b3c4`.</sub>');
    expect(gh.comments[0].body).toContain('### Job reports · `69e83c5`');
  });

  it('puts unordered jobs after the ordered ones, by name', () => {
    const gh = fakeGitHub({
      jobs: ['zeta', 'beta'],
      sections: { gamma: 'g', alpha: 'a', beta: 'b', zeta: 'z' },
    });
    keepComments(env, gh.api, gh.download);
    expect(parseSections(gh.comments[0].body).map((s) => s.job)).toEqual(['zeta', 'beta', 'alpha', 'gamma']);
  });

  it('reads only job-summary artifacts', () => {
    const gh = fakeGitHub({ sections: { ci: 'x' } });
    const download: Download = (runId, dir) => {
      gh.download(runId, dir);
      mkdirSync(path.join(dir, 'playwright-report'));
      writeFileSync(path.join(dir, 'playwright-report', 'section.md'), 'not a job');
    };
    keepComments(env, gh.api, download);
    expect(parseSections(gh.comments[0].body).map((s) => s.job)).toEqual(['ci']);
  });

  it('says so when the download itself fails, rather than that the run has no reports', () => {
    const gh = fakeGitHub({ sections: { ci: 'x' } });
    for (const message of ['HTTP 401: Bad credentials', 'spawnSync gh ETIMEDOUT']) {
      expect(
        keepComments(env, gh.api, () => {
          throw new Error(message);
        }),
      ).toEqual([`::warning::job-reports: no comment on run 9: ${message}`]);
    }
  });

  it('removes the folder it downloaded into, even one already gone', () => {
    const gh = fakeGitHub({ sections: { ci: 'x' } });
    let into = '';
    keepComments(env, gh.api, (runId, dir) => {
      into = dir;
      gh.download(runId, dir);
    });
    expect(into).not.toBe('');
    expect(existsSync(into)).toBe(false);
    expect(
      keepComments(env, gh.api, (_runId, dir) => {
        rmSync(dir, { recursive: true });
        throw new Error('no artifact matches any of the names or patterns provided');
      }),
    ).toEqual(['Run 9 has no job reports, so no comment.']);
  });

  it('skips a pull request it reads no head for', () => {
    for (const pull of [{}, null]) {
      const gh = fakeGitHub({ pull, sections: { ci: 'x' } });
      expect(keepComments(env, gh.api, gh.download)).toEqual([
        "::notice::job-reports: #7 is at another commit now, newer than this run's 69e83c5; its comment is left to that commit's runs.",
      ]);
    }
  });

  it("skips a run for a commit that's no longer the pull request's head", () => {
    const gh = fakeGitHub({ prHead: 'f'.repeat(40), sections: { ci: 'x' } });
    expect(keepComments(env, gh.api, gh.download)).toEqual([
      "::notice::job-reports: #7 is at fffffff now, newer than this run's 69e83c5; its comment is left to that commit's runs.",
    ]);
    expect(gh.comments).toEqual([]);
    expect(gh.calls.some((c) => c.includes('/comments'))).toBe(false);
  });

  it('logs a 403 as a notice and skips, and any other failure as a warning', () => {
    const denied = fakeGitHub({
      sections: { ci: 'x' },
      fail: { 'POST repos/jbhirsh/BoardGames/issues/7/comments': httpError(403) },
    });
    const [line] = keepComments(env, denied.api, denied.download);
    expect(line).toMatch(/^::notice::job-reports: no comment on #7: the token can't write it \(HTTP 403/);
    const broken = fakeGitHub({
      sections: { ci: 'x' },
      fail: { 'GET repos/jbhirsh/BoardGames/actions/runs/9': httpError(502) },
    });
    expect(keepComments(env, broken.api, broken.download)).toEqual([
      '::warning::job-reports: no comment on run 9: gh: Something (HTTP 502)',
    ]);
  });

  it('posts nothing without a pull request, sections or reports', () => {
    const push = fakeGitHub({ listed: [], sections: { ci: 'x' } });
    expect(keepComments(env, push.api, push.download)).toEqual(['Run 9 has no open pull request, so no comment.']);
    const old = fakeGitHub({ sections: { ci: '-', e2e: '  \n' } });
    expect(keepComments(env, old.api, old.download)).toEqual(['Run 9 has no job sections, so no comment.']);
    const none = fakeGitHub();
    expect(keepComments(env, none.api, none.download)).toEqual(['Run 9 has no job reports, so no comment.']);
    const needed = ['::warning::job-reports: GITHUB_REPOSITORY and RUN_ID are needed to comment.'];
    expect(keepComments({ RUN_ID: 'x' }, none.api, none.download)).toEqual(needed);
    // A run's id is digits, all of it.
    for (const RUN_ID of ['x', 'x9', '9x', '']) {
      expect(keepComments({ GITHUB_REPOSITORY: REPO, RUN_ID }, none.api, none.download)).toEqual(needed);
    }
    expect(keepComments({ RUN_ID: '9' }, none.api, none.download)).toEqual(needed);
    expect(keepComments({ ...env, RUN_ID: '912' }, none.api, none.download)).toEqual([
      'Run 912 has no job reports, so no comment.',
    ]);
    expect([...push.calls, ...old.calls, ...none.calls].some((c) => /^(PATCH|POST) /.test(c))).toBe(false);
  });
});

describe('keepComments, on workflow_run', () => {
  const alongside = { ...env, GITHUB_EVENT_NAME: 'workflow_run' };
  const sibling = (id: number, name: string) => ({
    id,
    run_number: id,
    name,
    event: 'pull_request',
    conclusion: 'success',
    head_branch: 'feat',
    head_sha: HEAD,
    created_at: '2026-10-29T11:00:00Z',
    html_url: `https://github.com/${REPO}/actions/runs/${id}`,
    head_repository: { full_name: REPO },
  });

  /** The fake GitHub, with the commit's other runs and no artifacts for `bare`. */
  const together = (others: ReturnType<typeof sibling>[], bare: string[] = []) => {
    const gh = fakeGitHub({ listed: [{ number: 7 }], sections: { check: '**check:** ✅ no step failed' } });
    const api: Api = (method, route, body) => {
      if (route.includes('head_sha=')) return { workflow_runs: others };
      return gh.api(method, route.replace(/runs\/1\d\/jobs/, 'runs/9/jobs'), body);
    };
    const download: Download = (runId, dir) => {
      if (bare.includes(runId)) throw new Error('no artifact matches any of the names or patterns provided');
      gh.download(runId, dir);
    };
    return { gh, api, download };
  };

  it("writes every workflow's sections in one edit, the newest run of each", () => {
    const { gh, api, download } = together([sibling(10, 'E2E'), sibling(11, 'E2E')]);
    const read: string[] = [];
    const lines = keepComments(alongside, api, (runId, dir) => {
      read.push(runId);
      download(runId, dir);
    });
    expect(lines).toEqual(['Posted the job reports comment on #7.']);
    expect(read).toEqual(['9', '10', '11']);
    const body = gh.comments[0].body;
    expect(new Set(parseSections(body).map((s) => s.workflow))).toEqual(new Set(['CI', 'E2E']));
  });

  it('keeps the newer of two runs of a workflow when the run that started it is the newer', () => {
    const older = { ...sibling(8, 'CI'), head_sha: 'f'.repeat(40) };
    const { gh, api, download } = together([older]);
    const jobsOfOlder: Api = (method, route, body) => api(method, route.replace('runs/8/jobs', 'runs/9/jobs'), body);
    keepComments(alongside, jobsOfOlder, download);
    expect(parseSections(gh.comments[0].body).map((s) => s.sha)).toEqual([HEAD]);
  });

  it('comments the others when the run that started it has no reports', () => {
    const { gh, api, download } = together([sibling(10, 'E2E')], ['9']);
    expect(keepComments(alongside, api, download)).toEqual(['Posted the job reports comment on #7.']);
    expect(parseSections(gh.comments[0].body).map((s) => s.workflow)).not.toContain('CI');
  });

  it('lets an older run stand in when the run that started it has no reports', () => {
    const { api, download } = together([sibling(8, 'CI')], ['9']);
    const jobsOfOlder: Api = (method, route, body) => api(method, route.replace('runs/8/jobs', 'runs/9/jobs'), body);
    expect(keepComments(alongside, jobsOfOlder, download)).toEqual(['Posted the job reports comment on #7.']);
  });

  /** `together`, with the download of the runs `broken` failing. */
  const unreadable = (others: ReturnType<typeof sibling>[], broken: string[]) => {
    const { gh, api, download } = together(others);
    const failing: Download = (runId, dir) => {
      if (broken.includes(runId)) throw new Error('HTTP 502');
      download(runId, dir);
    };
    return { gh, api, download: failing };
  };
  const warning = (id: number) => `::warning::job-reports: run ${id}'s reports weren't read: HTTP 502`;

  it('comments the rest when a sibling cannot be read, and says which', () => {
    const { gh, api, download } = unreadable([sibling(10, 'E2E')], ['10']);
    expect(keepComments(alongside, api, download)).toEqual(['Posted the job reports comment on #7.', warning(10)]);
    expect(parseSections(gh.comments[0].body).map((s) => s.workflow)).toEqual(['CI']);
  });

  it('never lets an older run stand in for an unread newer one of its workflow', () => {
    const { gh, api, download } = unreadable([sibling(8, 'E2E'), sibling(10, 'CI'), sibling(11, 'E2E')], ['10', '11']);
    expect(keepComments(alongside, api, download)).toEqual([
      'Run 9 has no job sections, so no comment.',
      warning(10),
      warning(11),
    ]);
    expect(gh.comments).toEqual([]);
  });

  it('keeps a newer run when only an older one of its workflow is unread', () => {
    const { gh, api, download } = unreadable([sibling(8, 'CI')], ['8']);
    expect(keepComments(alongside, api, download)).toEqual(['Posted the job reports comment on #7.', warning(8)]);
    expect(parseSections(gh.comments[0].body).map((s) => s.workflow)).toEqual(['CI']);
  });

  it('comments the siblings when the run that started it cannot be read', () => {
    const { gh, api, download } = unreadable([sibling(10, 'E2E')], ['9']);
    expect(keepComments(alongside, api, download)).toEqual(['Posted the job reports comment on #7.', warning(9)]);
    expect(parseSections(gh.comments[0].body).map((s) => s.workflow)).toEqual(['E2E']);
  });

  it('keeps an older run out when the run that started it is the newer unread one', () => {
    // Run 8 is an older run of CI, run 9's workflow. Unread 9 outranks it, and unread 7 doesn't lower that.
    const { gh, api, download } = unreadable([sibling(7, 'CI'), sibling(8, 'CI')], ['9', '7']);
    expect(keepComments(alongside, api, download)).toEqual([
      'Run 9 has no job sections, so no comment.',
      warning(9),
      warning(7),
    ]);
    expect(gh.comments).toEqual([]);
  });

  it('gives only the warnings when no run can be read', () => {
    const { api, download } = unreadable([], ['9']);
    expect(keepComments(alongside, api, download)).toEqual([warning(9)]);
  });

  it("still comments the run's own when the others can't be listed", () => {
    const { gh, api, download } = together([sibling(10, 'E2E')]);
    const unlisted: Api = (method, route, body) => {
      if (route.includes('head_sha=')) throw new Error('HTTP 502');
      return api(method, route, body);
    };
    expect(keepComments(alongside, unlisted, download)).toEqual([
      'Posted the job reports comment on #7.',
      "::warning::job-reports: the commit's other runs weren't listed: HTTP 502",
    ]);
    expect(parseSections(gh.comments[0].body).map((s) => s.workflow)).toEqual(['CI']);
  });

  it('says so when no run of the commit has reports', () => {
    const { api, download } = together([sibling(10, 'E2E')], ['9', '10']);
    expect(keepComments(alongside, api, download)).toEqual(['Run 9 has no job reports, so no comment.']);
  });
});

describe('main', () => {
  it('logs each line and never throws', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const gh = fakeGitHub({ sections: { ci: 'x' } });
    main(env, gh.api, gh.download);
    main(env, gh.api, () => {
      throw new Error('gone');
    });
    expect(log.mock.calls.map((c) => c[0])).toEqual([
      'Posted the job reports comment on #7.',
      '::warning::job-reports: no comment on run 9: gone',
    ]);
    log.mockRestore();
  });

  it('logs a failure outside the run as one too', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const broken = new Proxy(
      {},
      {
        get: () => {
          throw new Error('no environment');
        },
      },
    );
    const gh = fakeGitHub();
    main(broken, gh.api, gh.download);
    expect(log.mock.calls.map((c) => c[0])).toEqual(['::warning::job-reports: no comment on this run: no environment']);
    log.mockRestore();
  });

  it("runs as a script, downloading the run's job-summary artifacts with gh", async () => {
    // A gh that writes down what it was asked, and has no artifacts.
    const bin = mkdtempSync(path.join(tmpdir(), 'gh-'));
    const seen = path.join(bin, 'args');
    writeFileSync(
      path.join(bin, 'gh'),
      `#!/bin/sh\nprintf '%s\\n' "$@" '--' >> '${seen}'\necho 'no artifact matches any of the names or patterns provided' >&2\nexit 1\n`,
    );
    chmodSync(path.join(bin, 'gh'), 0o755);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const file = fileURLToPath(new URL('./comment.ts', import.meta.url));
      await runAsScript(file, [], {
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
        GITHUB_REPOSITORY: REPO,
        RUN_ID: '9',
      });
      expect(log.mock.calls.map((c) => c[0])).toEqual(['Run 9 has no job reports, so no comment.']);
    } finally {
      log.mockRestore();
    }
    // One call, and only the download.
    const args = readFileSync(seen, 'utf8').split('\n');
    expect(args.filter((a) => a === '--')).toHaveLength(1);
    expect(args.slice(0, 8)).toEqual(['run', 'download', '9', '--repo', REPO, '--pattern', 'job-summary-*', '--dir']);
    expect(path.basename(args[8])).toMatch(/^job-reports-comment-/);
    expect(args.slice(9)).toEqual(['--', '']);
  });
});

describe('clean', () => {
  it('trims, drops carriage returns and opens no marker', () => {
    expect(clean('  a\r\n<!-- b -->  ')).toBe('a\n&lt;!-- b -->');
  });

  it('mentions no one, and changes nothing the second time', () => {
    const once = clean('**Failed:** resolves @types/node for @jbhirsh, mail a@b.c, @ alone');
    expect(once).toBe('**Failed:** resolves @​types/node for @​jbhirsh, mail a@​b.c, @ alone');
    expect(clean(once)).toBe(once);
  });
});
