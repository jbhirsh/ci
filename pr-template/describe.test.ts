import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe as suite, expect, it } from 'vitest';
import {
  describe,
  dropUnpushed,
  findPull,
  localCommits,
  localCompare,
  main,
  parseNumstat,
  repoOf,
  restoreRows,
  shIn,
} from './describe.ts';
import { changes, gitHubIo } from '../pr-changes/run.ts';
import type { Api } from '../lib/comment.ts';

// Tests that run git must not inherit the hooks' GIT_* variables.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')),
) as Record<string, string>;

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Dev',
      '-c',
      'user.email=dev@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd, env, encoding: 'utf8' },
  ).trim();

/**
 * A checkout of a repository with one commit on `main`, whose origin is a
 * bare clone of it, on a branch `feature` of its own.
 */
function repo() {
  const root = mkdtempSync(path.join(tmpdir(), 'describe-'));
  const origin = path.join(root, 'origin.git');
  const work = path.join(root, 'work');
  mkdirSync(work);
  git(work, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(work, 'a.txt'), 'one\n');
  git(work, 'add', 'a.txt');
  git(work, 'commit', '-q', '-m', 'First');
  git(root, 'clone', '-q', '--bare', work, origin);
  git(work, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
  git(work, 'config', `url.${origin}.insteadOf`, 'https://github.com/o/r.git');
  git(work, 'fetch', '-q', 'origin');
  git(work, 'checkout', '-q', '-b', 'feature');
  return work;
}

/** `git` and `gh` in a checkout, without the hooks' GIT_* variables. */
const at = (work: string) => shIn(work, env);

const commit = (work: string, file: string, text: string, message: string, ...extra: string[]) => {
  writeFileSync(path.join(work, file), text);
  git(work, 'add', file);
  git(work, ...extra, 'commit', '-q', '-m', message);
  return git(work, 'rev-parse', 'HEAD');
};

/** A GitHub that has the given PR for the branch, or none. */
const github = (pull: { number: number; head: string } | null): Api => {
  return (_method, route) => {
    if (route.includes('/timeline')) return [];
    if (route.includes('/pulls?')) {
      return pull
        ? [
            {
              number: pull.number,
              base: { ref: 'main' },
              head: { sha: pull.head },
              user: { login: 'jbhirsh' },
            },
          ]
        : [];
    }
    if (route.includes('/issues?')) return [{ number: 41 }];
    if (route === 'repos/o/r') return { default_branch: 'main' };
    throw new Error(`unexpected ${route}`);
  };
};

const BODY = [
  '## Goal',
  '',
  '- Make a thing. Closes #1.',
  '',
  '## Changes',
  '',
  '<!-- pr-changes:change:1 -->',
  '<!-- /pr-changes:change:1 -->',
  '',
  '- Why it matters.',
  '',
  '## Checklist',
  '',
  'Nothing to do.',
  '',
  '<!-- pr-changes:revisions -->',
  '<!-- /pr-changes:revisions -->',
  '',
].join('\n');

suite('repoOf', () => {
  it('reads the repository from any remote', () => {
    expect(repoOf('https://github.com/jbhirsh/ci.git\n')).toBe('jbhirsh/ci');
    expect(repoOf('git@github.com:jbhirsh/ci.git')).toBe('jbhirsh/ci');
    expect(repoOf('http://local_proxy@127.0.0.1:44021/git/jbhirsh/BoardGames')).toBe(
      'jbhirsh/BoardGames',
    );
    expect(repoOf('')).toBeNull();
  });
});

suite('parseNumstat', () => {
  it('reads files, binary files and renames', () => {
    const out = '3\t1\ta.txt\x00-\t-\timg.png\x005\t0\t\x00old.txt\x00new.txt\x00';
    expect(parseNumstat(out)).toEqual([
      { path: 'a.txt', added: 3, removed: 1 },
      { path: 'img.png', added: 0, removed: 0 },
      { path: 'new.txt', added: 5, removed: 0 },
    ]);
    expect(parseNumstat('')).toEqual([]);
  });
});

suite('localCommits', () => {
  it('lists the branch oldest first with its files, and tells bots and merges apart', () => {
    const work = repo();
    const one = commit(work, 'b.txt', 'x\ny\n', 'Add b');
    const bot = commit(
      work,
      'c.txt',
      'z\n',
      'Bot change',
      '-c',
      'user.name=dependabot[bot]',
      '-c',
      'user.email=1+dependabot[bot]@users.noreply.github.com',
    );
    const found = localCommits(at(work), 'origin/main');
    expect(found.map((c) => [c.sha, c.subject, c.bot, c.parents])).toEqual([
      [one, 'Add b', false, 1],
      [bot, 'Bot change', true, 1],
    ]);
    expect(found[0].files).toEqual([{ path: 'b.txt', added: 2, removed: 0 }]);
  });
});

suite('localCompare', () => {
  it('compares two heads the way GitHub does, and gives up on one it lacks', () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const second = commit(work, 'c.txt', 'y\n', 'Add c');
    const run = (c: 'git' | 'gh', a: string[]) =>
      execFileSync(c, a, { cwd: work, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    expect(localCompare(run, first, second)).toMatchObject({ status: 'ahead', shas: [second] });
    expect(localCompare(run, second, second)?.status).toBe('identical');
    expect(localCompare(run, 'f'.repeat(40), second)).toBeNull();
    git(work, 'checkout', '-q', '-b', 'other', first);
    const side = commit(work, 'd.txt', 'w\n', 'Add d');
    expect(localCompare(run, second, side)).toMatchObject({ status: 'diverged', behindBy: 1 });
  });
});

suite('findPull', () => {
  it('finds the open PR of a branch, or none', () => {
    expect(findPull(github({ number: 7, head: 'abc' }), 'o/r', 'feature')).toEqual({
      number: 7,
      base: 'main',
      head: 'abc',
      author: 'jbhirsh',
    });
    expect(findPull(github(null), 'o/r', 'feature')).toBeNull();
  });
});

suite('describe', () => {
  it('fills a first description: the commit under change 1, with the next free PR number', async () => {
    const work = repo();
    const sha = commit(work, 'b.txt', 'x\n', 'Add b');
    const out = await describe(BODY, { sh: at(work), api: github(null), log: () => {} });
    expect(out.body).toContain(
      `**1. Add b** [\`${sha.slice(0, 7)}\`](https://github.com/o/r/commit/${sha})`,
    );
    expect(out.body).toContain('https://github.com/o/r/pull/42/files#diff-');
    expect(out.todo).toEqual([]);
  });

  it("keeps the owner's tick of the Screens approved box, and an open box open, when it writes", async () => {
    const work = repo();
    commit(work, 'b.txt', 'x\n', 'Add b');
    for (const mark of ['x', ' ']) {
      const box = `- [${mark}] **You:** Screens approved`;
      const out = await describe(BODY.replace('Nothing to do.', box), {
        sh: at(work),
        api: github(null),
        log: () => {},
      });
      expect(out.body).toContain(box);
    }
  });

  it("writes the Revisions frame for the new head of a PR that already has one, and says the row is the author's", async () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const body = BODY.replace(
      '<!-- pr-changes:revisions -->\n',
      `<!-- pr-changes:revisions -->\n## Revisions\n\n<details open>\n<summary><b>👉 <a href="https://github.com/o/r/commit/${first}"><code>${first.slice(0, 7)}</code></a></b> (current) · Opened</summary>\n\n| What changed | Why |\n| --- | --- |\n| **Opened.** The first change | It is the goal |\n\n</details>\n`,
    );
    const second = commit(work, 'c.txt', 'y\n', 'Add c');
    const out = await describe(body, {
      sh: at(work),
      api: github({ number: 7, head: first }),
      log: () => {},
    });
    expect(out.body).toContain(`/commit/${second}`);
    expect(out.body).toContain(`compare/${first}...${second}`);
    expect(out.todo.join('\n')).toMatch(/fill Revisions' current revision/);
  });

  it("refuses a checkout whose origin it can't read", async () => {
    await expect(
      describe(BODY, {
        sh: () => '',
        api: github(null),
        log: () => {},
      }),
    ).rejects.toThrow(/repository/);
  });
});

suite('main', () => {
  it('prints its usage with no file, and writes the file, exiting 1 while the author has words to write', async () => {
    const work = repo();
    commit(work, 'b.txt', 'x\n', 'Add b');
    const file = path.join(work, 'body.md');
    const lines: string[] = [];
    expect(await main([], { log: (l) => lines.push(l) })).toBe(2);
    writeFileSync(file, BODY.replace('- Why it matters.\n', ''));
    const code = await main([file], {
      sh: at(work),
      api: github(null),
      log: (l) => lines.push(l),
    });
    expect(code).toBe(1);
    expect(readFileSync(file, 'utf8')).toContain('**1. Add b**');
    expect(lines.join('\n')).toMatch(/still to do[\s\S]*under change 1, write why/);
  });

  it('exits 0 for a description with nothing left to do', async () => {
    const work = repo();
    commit(work, 'b.txt', 'x\n', 'Add b');
    const file = path.join(work, 'body.md');
    writeFileSync(file, BODY);
    expect(await main([file], { sh: at(work), api: github(null), log: () => {} })).toBe(0);
  });
});

/** The Revisions block of a description, as a PR with these revisions (newest first) has it. */
const block = (...revisions: { sha: string; rows?: string[] }[]) =>
  `<!-- pr-changes:revisions -->\n## Revisions\n\n${revisions
    .map(
      ({ sha, rows = ['| x | y |'] }, i) =>
        `<details${i === 0 ? ' open' : ''}>\n<summary>${
          i === 0
            ? `<b>👉 <a href="https://github.com/o/r/commit/${sha}"><code>${sha.slice(0, 7)}</code></a></b> (current)`
            : `<a href="https://github.com/o/r/commit/${sha}"><code>${sha.slice(0, 7)}</code></a>`
        } · Opened</summary>\n\n| What changed | Why |\n| --- | --- |\n${rows.join('\n')}\n\n</details>`,
    )
    .join('\n\n')}\n<!-- /pr-changes:revisions -->`;

suite('dropUnpushed and restoreRows', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const c = 'c'.repeat(40);

  it('takes out the newest revision when its head is neither of the kept ones, keeping its rows', () => {
    const body = `text\n${block({ sha: c, rows: ['| mine | why |'] }, { sha: a })}\nmore`;
    const out = dropUnpushed(body, 'o/r', [a, b]);
    expect(out.rows).toEqual(['| mine | why |']);
    expect(out.body).not.toContain(c);
    expect(out.body).toContain(`<summary><b>👉 <a href="https://github.com/o/r/commit/${a}">`);
    expect(out.body.startsWith('text\n')).toBe(true);
    expect(out.body.endsWith('\nmore')).toBe(true);
  });

  it('leaves a description alone when the newest head is kept, or there is one revision, or no block', () => {
    const kept = `x\n${block({ sha: b }, { sha: a })}`;
    expect(dropUnpushed(kept, 'o/r', [b])).toEqual({ body: kept, rows: [] });
    const single = block({ sha: c });
    expect(dropUnpushed(single, 'o/r', [a])).toEqual({ body: single, rows: [] });
    expect(dropUnpushed('nothing', 'o/r', [a])).toEqual({ body: 'nothing', rows: [] });
  });

  it("puts rows into the head's revision only while it has none", () => {
    const empty = block({ sha: b, rows: ['|  |  |'] }, { sha: a });
    const out = restoreRows(`${empty}`, 'o/r', b, ['| kept | why |']);
    expect(out).toContain('| kept | why |');
    expect(restoreRows(empty, 'o/r', b, [])).toBe(empty);
    expect(restoreRows(empty, 'o/r', c, ['| kept | why |'])).toBe(empty);
    const filled = block({ sha: b }, { sha: a });
    expect(restoreRows(filled, 'o/r', b, ['| kept | why |'])).toBe(filled);
    expect(restoreRows('nothing', 'o/r', b, ['| kept | why |'])).toBe('nothing');
  });
});

suite('describe, run again before a push', () => {
  it('gives one new revision for one push, whatever was run for a commit since amended', async () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const pull = { number: 7, head: first };
    const body = BODY.replace(
      '<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->',
      block({ sha: first }),
    );
    const second = commit(work, 'c.txt', 'y\n', 'Add c');
    const once = await describe(body, { sh: at(work), api: github(pull), log: () => {} });
    expect(once.body).toContain(`/commit/${second}`);
    // The commit is amended and describe runs again, on what it wrote before.
    writeFileSync(path.join(work, 'c.txt'), 'z\n');
    git(work, 'add', 'c.txt');
    git(work, 'commit', '-q', '--amend', '-m', 'Add c, better');
    const third = git(work, 'rev-parse', 'HEAD');
    const again = await describe(once.body, { sh: at(work), api: github(pull), log: () => {} });
    const fresh = await describe(body, { sh: at(work), api: github(pull), log: () => {} });
    expect(again.body).not.toContain(second);
    expect(again.body).toContain(`/commit/${third}`);
    expect(again.body.match(/<details/g)).toHaveLength(2);
    expect(again.body.match(/\(current\)/g)).toHaveLength(1);
    expect(again.body).toBe(fresh.body);
  });
});

suite('describe and CI', () => {
  it('fill a change the same way, apart from the counts CI draws as pictures', async () => {
    const work = repo();
    const sha = commit(work, 'b.txt', 'x\ny\n', 'Add b');
    const local = await describe(BODY, { sh: at(work), api: github(null), log: () => {} });
    // The same commit as GitHub's API gives it.
    const api: Api = (_method, route) => {
      if (route === 'repos/o/r/issues/42') return { body: BODY };
      if (route.startsWith('repos/o/r/pulls/42/commits')) {
        return [
          {
            sha,
            commit: { message: 'Add b' },
            parents: [{}],
            author: { login: 'dev' },
            committer: { login: 'dev' },
          },
        ];
      }
      if (route.startsWith(`repos/o/r/commits/${sha}`)) {
        return { files: [{ filename: 'b.txt', additions: 2, deletions: 0 }] };
      }
      throw new Error(`unexpected ${route}`);
    };
    let written = '';
    const io = gitHubIo({ api, repo: 'o/r', number: 42, log: () => {} });
    await changes(
      {
        ...io,
        write: (text) => {
          written = text;
        },
      },
      { repo: 'o/r', number: 42 },
    );
    expect(written).not.toBe('');
    expect(local.body).toBe(written);
  });
});
