import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe as suite, expect, it, vi } from 'vitest';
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
import { copyInto, NO_TIDYING } from '../lib/test-copy.ts';
import { runAsScript } from '../lib/test-script.ts';
import { changes, gitHubIo } from '../pr-changes/run.ts';
import type { Api } from '../lib/comment.ts';

// body.ts is loaded here, outside any test, so every later fresh import gets this copy. Run inside a
// test, its module-level patterns would count as that test's alone to Stryker, not body.ts's tests.
const body = await vi.importActual<typeof import('./body.ts')>('./body.ts');
vi.doMock('./body.ts', () => body);

// Tests that run git must not inherit the hooks' GIT_* variables.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))) as Record<
  string,
  string
>;

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', ...NO_TIDYING, ...args],
    { cwd, env, encoding: 'utf8' },
  ).trim();

/**
 * A checkout with one commit on `main`, on its own branch `feature`, with a bare clone as origin.
 */
function repo() {
  const root = mkdtempSync(path.join(tmpdir(), 'describe-'));
  copyInto(root, 'origin and work', (made) => {
    const work = path.join(made, 'work');
    mkdirSync(work);
    git(work, 'init', '-q', '--template=', '-b', 'main');
    writeFileSync(path.join(work, 'a.txt'), 'one\n');
    git(work, 'add', 'a.txt');
    git(work, 'commit', '-q', '-m', 'First');
    git(made, 'clone', '-q', '--template=', '--bare', 'work', 'origin.git');
    // The clone's own origin, a path in this folder, which the copies don't share.
    git(path.join(made, 'origin.git'), 'remote', 'remove', 'origin');
    git(work, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
    git(work, 'config', 'url.../origin.git.insteadOf', 'https://github.com/o/r.git');
    git(work, 'fetch', '-q', 'origin');
    git(work, 'checkout', '-q', '-b', 'feature');
  });
  return path.join(root, 'work');
}

/** The commit a checkout is on, read from its files as `git rev-parse HEAD` would. */
const head = (work: string) => {
  const at = (file: string) => readFileSync(path.join(work, '.git', file), 'utf8').trim();
  return at(at('HEAD').replace('ref: ', ''));
};

/** `git` and `gh` in a checkout, without the hooks' GIT_* variables. */
const at = (work: string) => shIn(work, env);

const commit = (work: string, file: string, text: string, message: string, ...extra: string[]) => {
  writeFileSync(path.join(work, file), text);
  git(work, 'add', file);
  git(work, ...extra, 'commit', '-q', '-m', message);
  return head(work);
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
  '**Example:** none, a sample.',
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
    expect(repoOf('http://local_proxy@127.0.0.1:44021/git/jbhirsh/BoardGames')).toBe('jbhirsh/BoardGames');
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
    expect(out.body).toContain(`**1. Add b** [\`${sha.slice(0, 7)}\`](https://github.com/o/r/commit/${sha})`);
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

  it('marks only the newest of the revisions left as current', () => {
    const out = dropUnpushed(block({ sha: c }, { sha: b }, { sha: a }), 'o/r', [b, a]);
    expect(out.body.match(/👉/g)).toHaveLength(1);
    expect(out.body.match(/\(current\)/g)).toHaveLength(1);
  });

  it('leaves the block as it was written when there are no rows to put', () => {
    const loose = block({ sha: b, rows: ['|  |  |'] }).replace('\n<!-- /pr-changes', '\n\n\n<!-- /pr-changes');
    expect(restoreRows(loose, 'o/r', b, [])).toBe(loose);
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
    const body = BODY.replace('<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->', block({ sha: first }));
    const second = commit(work, 'c.txt', 'y\n', 'Add c');
    const once = await describe(body, { sh: at(work), api: github(pull), log: () => {} });
    expect(once.body).toContain(`/commit/${second}`);
    // The commit is amended and describe runs again, on what it wrote before.
    writeFileSync(path.join(work, 'c.txt'), 'z\n');
    git(work, 'add', 'c.txt');
    git(work, 'commit', '-q', '--amend', '-m', 'Add c, better');
    const third = head(work);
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

/** A `Sh` answering from a table, for the parts of `describe` that don't need a repository. */
const stub =
  (answers: Record<string, string>): Parameters<typeof localCommits>[0] =>
  (command, args) => {
    const key = `${command} ${args.join(' ')}`;
    for (const [prefix, out] of Object.entries(answers)) if (key.startsWith(prefix)) return out;
    throw new Error(`unexpected ${key}`);
  };

const record = (...fields: string[]) => `${fields.join('\x1f')}\x1e`;

suite('parseNumstat, only whole records', () => {
  it('reads a record from its start, and the path to the end', () => {
    expect(parseNumstat('junk 1\t2\tx\0')).toEqual([]);
    expect(parseNumstat('1\t2\ta\tb\nc\0')).toEqual([{ path: 'a\tb\nc', added: 1, removed: 2 }]);
  });
});

suite('localCommits, from the log', () => {
  const diff = { 'git diff-tree': '1\t0\tf.txt\0' };
  const run = (log: string) => localCommits(stub({ 'git log': log, ...diff }), 'origin/main');

  it('counts the parents of a root commit as none and of others by their spaces', () => {
    const found = run(
      record('r', '', 'Dev', 'd@x', 'Dev', 'd@x', 'Root') +
        record('p', ' a  b ', 'Dev', 'd@x', 'Dev', 'd@x', 'Two') +
        record('q', 'a', 'Dev', 'd@x', 'Dev', 'd@x', 'One'),
    );
    expect(found.map((c) => [c.sha, c.parents])).toEqual([
      ['r', 0],
      ['p', 2],
      ['q', 1],
    ]);
  });

  it('reads no files for a merge, and the files of any other commit', () => {
    const found = run(
      record('m', 'a b', 'Dev', 'd@x', 'Dev', 'd@x', 'Merge') + record('n', 'a', 'Dev', 'd@x', 'Dev', 'd@x', 'Plain'),
    );
    expect(found[0].files).toEqual([]);
    expect(found[1].files).toEqual([{ path: 'f.txt', added: 1, removed: 0 }]);
  });

  it('calls a commit a bot by its author, or by its committer when the author has no name', () => {
    const found = run(
      record('1', 'a', 'x[bot]', 'e@x', 'Dev', 'd@x', 's') +
        record('2', 'a', 'Dev', '1+x[bot]@users.noreply', 'Dev', 'd@x', 's') +
        record('3', 'a', '', 'e@x', 'ci[bot]', 'd@x', 's') +
        record('4', 'a', '', 'e@x', 'Dev', '1+ci[bot]@users.noreply', 's') +
        record('5', 'a', 'Dev', 'e@x', 'ci[bot]', 'd@x', 's') +
        record('6', 'a', '', 'e@x', 'Dev', 'd@x', 's') +
        record('7', 'a', 'Dev', 'e@x', 'Dev', 'd@x', 's'),
    );
    expect(found.map((c) => c.bot)).toEqual([true, true, true, true, false, false, false]);
  });
});

suite('localCompare, a head behind', () => {
  it('says behind when the new head is an ancestor of the old one, and diverged otherwise', () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const second = commit(work, 'c.txt', 'y\n', 'Add c');
    expect(localCompare(at(work), second, first)).toMatchObject({
      status: 'behind',
      behindBy: 1,
      base: first,
      shas: [],
    });
  });
});

suite('dropUnpushed and restoreRows, in place', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const c = 'c'.repeat(40);
  const d = 'd'.repeat(40);

  /** A Revisions block in the old shape, whose revisions carry their own numbers. */
  const old = (...revs: [number, string][]) =>
    `<!-- pr-changes:revisions -->\n## Revisions\n\n| Rev | Head | What changed | Why |\n| --- | --- | --- | --- |\n${revs
      .map(
        ([n, sha], i) =>
          `| ${n}${i === revs.length - 1 ? ' (current)' : ''} | [\`${sha.slice(0, 7)}\`](https://github.com/o/r/commit/${sha}) | w${n} | y${n} |`,
      )
      .join('\n')}\n<!-- /pr-changes:revisions -->`;

  it('takes out the revision with the highest number, whatever its place', () => {
    const body = old([1, a], [3, c], [2, b]);
    const out = dropUnpushed(body, 'o/r', [a]);
    expect(out.rows).toEqual(['| w3 | y3 |']);
    expect(out.body).not.toContain(c);
    expect(out.body).toContain(b);
  });

  it('marks as current the highest-numbered of the revisions left, and no other', () => {
    const body = old([1, a], [4, d], [3, c], [2, b]);
    const out = dropUnpushed(body, 'o/r', [a]);
    expect(out.body).not.toContain(d);
    expect(out.body.match(/\(current\)/g)).toHaveLength(1);
    expect(out.body).toMatch(new RegExp(`\\(current\\)[^\\n]*${c.slice(0, 7)}|${c.slice(0, 7)}[^\\n]*\\(current\\)`));
  });

  it("writes no second heading when the description's own sits above the block", () => {
    const framed = (inner: string) => `## Revisions\n\n${inner}\n`;
    const inside = block({ sha: c, rows: ['| mine | why |'] }, { sha: a }).replace('## Revisions\n\n', '');
    const body = framed(inside);
    const out = dropUnpushed(body, 'o/r', [a]);
    expect(out.body.match(/## Revisions/g)).toHaveLength(1);
    const empty = framed(block({ sha: b, rows: ['|  |  |'] }, { sha: a }).replace('## Revisions\n\n', ''));
    const restored = restoreRows(empty, 'o/r', b, ['| kept | why |']);
    expect(restored.match(/## Revisions/g)).toHaveLength(1);
    expect(restored).toContain('| kept | why |');
  });

  it('keeps the text around the block, and the description’s line endings', () => {
    const empty = block({ sha: b, rows: ['|  |  |'] }, { sha: a });
    const crlf = `before\r\n${empty.replace(/\n/g, '\r\n')}\r\nafter`;
    const restored = restoreRows(crlf, 'o/r', b, ['| kept | why |']);
    expect(restored.startsWith('before\r\n<!-- pr-changes:revisions -->')).toBe(true);
    expect(restored.endsWith('<!-- /pr-changes:revisions -->\r\nafter')).toBe(true);
    expect(restored.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    const dropped = dropUnpushed(
      `before\r\n${block({ sha: c, rows: ['| mine | why |'] }, { sha: a }).replace(/\n/g, '\r\n')}\r\nafter`,
      'o/r',
      [a],
    );
    expect(dropped.body.startsWith('before\r\n<!-- pr-changes:revisions -->')).toBe(true);
    expect(dropped.body.endsWith('<!-- /pr-changes:revisions -->\r\nafter')).toBe(true);
    expect(dropped.body.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  it('leaves a body whose rows are in its own spelling when there is nothing to put', () => {
    const odd = `x\n\n\n${block({ sha: b, rows: ['|  |  |'] }, { sha: a })}\n\n\ny`;
    expect(restoreRows(odd, 'o/r', b, [])).toBe(odd);
  });
});

suite('describe, what it asks of git and GitHub', () => {
  it('asks GitHub for the branch by its name, without the newline git ends it with', async () => {
    const work = repo();
    commit(work, 'b.txt', 'x\n', 'Add b');
    const asked: string[] = [];
    const api: Api = (method, route) => {
      asked.push(route);
      return github(null)(method, route);
    };
    await describe(BODY, { sh: at(work), api, log: () => {} });
    expect(asked[0]).toBe('repos/o/r/pulls?state=open&head=o%3Afeature');
  });

  it('writes no Revisions row for a PR a bot opened', async () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const body = BODY.replace('<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->', block({ sha: first }));
    commit(work, 'c.txt', 'y\n', 'Add c');
    const api: Api = (method, route) => {
      const answer = github({ number: 7, head: first })(method, route);
      return route.includes('/pulls?')
        ? (answer as { user: { login: string } }[]).map((p) => ({
            ...p,
            user: { login: 'dependabot[bot]' },
          }))
        : answer;
    };
    const out = await describe(body, { sh: at(work), api, log: () => {} });
    expect(out.body).not.toContain(`compare/${first}`);
    expect(out.body.match(/<details/g)).toHaveLength(1);
  });

  it('says a revision is no longer on the PR only when none of its commits is', async () => {
    const work = repo();
    const base = head(work);
    const one = commit(work, 'b.txt', 'x\n', 'Add b');
    git(work, 'reset', '-q', '--hard', base);
    const two = commit(work, 'c.txt', 'y\n', 'Add c');
    git(work, 'reset', '-q', '--hard', base);
    const three = commit(work, 'd.txt', 'z\n', 'Add d');
    const api: Api = (method, route) =>
      route.includes('/timeline')
        ? [
            { event: 'head_ref_force_pushed', commit_id: one },
            { event: 'head_ref_force_pushed', commit_id: two },
          ]
        : github({ number: 7, head: two })(method, route);
    const out = await describe(BODY, { sh: at(work), api, log: () => {} });
    expect(out.body).toContain(`compare/${one}...${two}`);
    expect(out.body).toContain(`compare/${two}...${three}`);
    expect(out.body.match(/\(none of its commits is on the PR now\)/g)).toHaveLength(1);
    expect(out.body).toMatch(new RegExp(`${two.slice(0, 7)}[^\\n]*none of its commits is on the PR now`));
  });

  it('asks for the pushed head only when the PR has one other than HEAD', async () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const same = await describe(BODY, {
      sh: at(work),
      api: github({ number: 7, head: first }),
      log: () => {},
    });
    const none = await describe(BODY, { sh: at(work), api: github(null), log: () => {} });
    commit(work, 'c.txt', 'y\n', 'Add c');
    const moved = await describe(BODY, {
      sh: at(work),
      api: github({ number: 7, head: first }),
      log: () => {},
    });
    expect(same.todo).not.toEqual(moved.todo);
    expect(none.todo).toEqual(same.todo);
  });
});

suite('main, its usage and its words', () => {
  it('refuses more than one file, naming the usage', async () => {
    const errors: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((line: string) => {
      errors.push(line);
    });
    try {
      expect(await main(['a.md', 'b.md'])).toBe(2);
      expect(await main([])).toBe(2);
    } finally {
      spy.mockRestore();
    }
    expect(errors).toEqual([
      'usage: node pr-template/describe.ts <description file>',
      'usage: node pr-template/describe.ts <description file>',
    ]);
  });

  it('says the file is in the shared shape when nothing is left', async () => {
    const work = repo();
    commit(work, 'b.txt', 'x\n', 'Add b');
    const file = path.join(work, 'body.md');
    writeFileSync(file, BODY);
    const lines: string[] = [];
    await main([file], { sh: at(work), api: github(null), log: (l) => lines.push(l) });
    expect(lines.at(-1)).toBe(`describe: ${file} is written and in the shared shape.`);
    expect(lines).toHaveLength(2);
  });

  it('logs to the console when given no log', async () => {
    const work = repo();
    commit(work, 'b.txt', 'x\n', 'Add b');
    const file = path.join(work, 'body.md');
    writeFileSync(file, BODY);
    const seen: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((line: string) => {
      seen.push(line);
    });
    try {
      await main([file], { sh: at(work), api: github(null) });
    } finally {
      spy.mockRestore();
    }
    expect(seen).toContain(`describe: ${file} is written and in the shared shape.`);
  });
});

suite('describe.ts as a command', () => {
  const script = fileURLToPath(new URL('./describe.ts', import.meta.url));

  it('takes the file from the arguments after the script', async () => {
    const missing = path.join(mkdtempSync(path.join(tmpdir(), 'describe-')), 'none.md');
    await expect(runAsScript(script, [missing], {})).rejects.toThrow(/ENOENT/);
  });

  it('prints its usage and exits 2 with no file', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await runAsScript(script, [], {})).toBe(2);
      expect(spy).toHaveBeenCalledWith('usage: node pr-template/describe.ts <description file>');
    } finally {
      spy.mockRestore();
    }
  });
});

suite('describe, more', () => {
  it('counts only its own commits as changes, leaving out bots and merges', async () => {
    const work = repo();
    const base = head(work);
    const own = commit(work, 'b.txt', 'x\n', 'Add b');
    git(work, 'checkout', '-q', '-b', 'side', base);
    commit(
      work,
      'c.txt',
      'z\n',
      'Bot change',
      '-c',
      'user.name=ci[bot]',
      '-c',
      'user.email=1+ci[bot]@users.noreply.github.com',
    );
    git(work, 'checkout', '-q', 'feature');
    git(work, 'merge', '-q', '--no-ff', '--no-gpg-sign', '-m', 'Merge side', 'side');
    const out = await describe(BODY, { sh: at(work), api: github(null), log: () => {} });
    expect(out.body).not.toContain('⚠️');
    expect(out.body).toContain(`/commit/${own}`);
    expect(out.todo).toEqual([]);
  });

  it('keeps the revision of the PR’s head and of HEAD, so running again changes nothing', async () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const body = BODY.replace(
      '<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->',
      block({ sha: first }, { sha: 'a'.repeat(40) }),
    );
    // The PR's head is the newest revision: nothing is dropped, though HEAD is another.
    commit(work, 'c.txt', 'y\n', 'Add c');
    const once = await describe(body, {
      sh: at(work),
      api: github({ number: 7, head: first }),
      log: () => {},
    });
    expect(once.body).toContain(`/commit/${first}`);
    expect(once.body).toContain('a'.repeat(7));
    const again = await describe(once.body, {
      sh: at(work),
      api: github({ number: 7, head: first }),
      log: () => {},
    });
    expect(again.body).toBe(once.body);
  });

  it('asks the description check about a head that moved only when the PR has another', async () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const torn = BODY.replace(
      '<!-- /pr-changes:revisions -->',
      '<!-- /pr-changes:revisions -->\n\n<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->',
    );
    const same = await describe(torn, {
      sh: at(work),
      api: github({ number: 7, head: first }),
      log: () => {},
    });
    expect(same.todo.join('\n')).not.toContain('keep exactly one');
    commit(work, 'c.txt', 'y\n', 'Add c');
    const moved = await describe(torn, {
      sh: at(work),
      api: github({ number: 7, head: first }),
      log: () => {},
    });
    expect(moved.todo.join('\n')).toContain('keep exactly one');
  });

  it('counts a parent field of spaces as no parent', () => {
    const run = (command: 'git' | 'gh', args: string[]) =>
      command === 'git' && args[0] === 'log' ? `r\x1f \x1fDev\x1fd@x\x1fDev\x1fd@x\x1fRoot\x1e` : '';
    expect(localCommits(run, 'origin/main')[0].parents).toBe(0);
  });

  it('keeps the heading of the Revisions block when the block holds it, and not twice', () => {
    const a = 'a'.repeat(40);
    const c = 'c'.repeat(40);
    const out = dropUnpushed(block({ sha: c }, { sha: a }), 'o/r', [a]);
    expect(out.body.match(/## Revisions/g)).toHaveLength(1);
    const kept = restoreRows(block({ sha: c, rows: ['|  |  |'] }, { sha: a }), 'o/r', c, ['| k | w |']);
    expect(kept.match(/## Revisions/g)).toHaveLength(1);
    const around = restoreRows(`before\n${block({ sha: c, rows: ['|  |  |'] }, { sha: a })}\nafter`, 'o/r', c, [
      '| k | w |',
    ]);
    expect(around.match(/before/g)).toHaveLength(1);
    expect(around.match(/after/g)).toHaveLength(1);
    expect(around.match(/pr-changes:revisions -->/g)).toHaveLength(2);
  });

  it('runs nothing when only imported', async () => {
    const { importOnly } = await import('../lib/test-script.ts');
    expect(await importOnly(fileURLToPath(new URL('./describe.ts', import.meta.url)))).toBeUndefined();
  });
});
